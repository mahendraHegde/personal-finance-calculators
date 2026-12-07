// Portfolio domain entities. All UUID-keyed; all monetary values carry their
// own native currency (conversion to a base happens at read time via FxTable).

import type { CurrencyCode } from "../../../lib/money/currency";
import type { Entity } from "../../../lib/storage/types";
import type { Keyring } from "../../../lib/crypto/keyring";
import type { GoogleAccount } from "../../../lib/google/drive-identity";

export type ID = string;

/** Sentinel personId for assets/expenses shared by the whole family. */
export const SHARED = "shared";
export type Owner = ID | typeof SHARED;

export interface Person {
  id: ID;
  name: string;
  color?: string;
  archived?: boolean;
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
   *  so it never shows up as income in reports. */
  openingBalance?: number;
  /** ISO date the opening balance applies from — and where interest accrual starts.
   *  When absent, accrual anchors to the earliest transaction; with neither a date
   *  nor any activity there's nothing to anchor to, so no interest accrues (the
   *  opening balance is still counted, it just earns nothing until anchored). */
  openingBalanceDate?: string;
  /** Optional interest auto-accrual for a SAVINGS (bank) account — a fluctuating
   *  balance earning daily interest. Computed READ-TIME by the daily-balance method
   *  (interest on each day's balance, compounded at `frequency`) and added to this
   *  account's value — an ESTIMATE (banks round / deduct TDS). For exact figures,
   *  leave this off and record interest credits as income transactions instead.
   *  A FIXED DEPOSIT is NOT modelled this way — use a holding with `Holding.fd`
   *  (locked principal + maturity, and it counts in the portfolio return). */
  interest?: { ratePct: number; frequency: InterestFrequency };
  /** Opt-in auto-pay of this card's statement from another account (credit cards
   *  only). Materialised as managed `transfer` transactions — see AutopayTerms. */
  autopay?: AutopayTerms;
  /** A crypto wallet whose balances the app reads by its PUBLIC address (never a key or seed
   *  phrase). Each token or lending position found becomes a holding in this account. An "evm"
   *  address (stored in lower case) is read on every supported EVM chain (Base, OP Mainnet). */
  wallet?: { chain: "solana" | "evm"; address: string };
  archived?: boolean;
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
}

export type TxnType = "expense" | "income" | "transfer";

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
  /** The MIRROR of `excludeFromBalance`: when true this transaction DOES move the
   *  account balance / net worth but is EXCLUDED from income & expense reports
   *  (monthly trend, flow summary, category totals). For internal asset movements
   *  that aren't real earnings/spending — e.g. an FD settled into a bank account:
   *  the cash lands in the balance (net worth unchanged, it just moved) but must not
   *  masquerade as income (the interest already accrued inside the FD's return). */
  excludeFromReports?: boolean;
  /** ISO timestamp of last edit (for audit / future merge). */
  updatedAt: string;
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
  /** Fixed-deposit terms — when present, the value auto-accrues (see FdTerms). */
  fd?: FdTerms;
  /** Set on holdings the wallet refresh created: its value comes from this link. */
  onchain?: OnchainLink;
  archived?: boolean;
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
}

/** What a CSV import brought in — one undo record covers either kind. */
export type ImportKind = "holdings" | "transactions";

/** A record of one CSV import, kept DEVICE-LOCAL (never backed up or synced) so the import
 *  can be undone. Undo removes exactly what that import added:
 *   - holdings: delete `addedEventIds`, delete the `createdHoldingIds` with no other events
 *     left, and re-insert `replacedOpenings`;
 *   - transactions: delete `addedTransactionIds`, then delete the created accounts /
 *     categories / people that nothing surviving still references. */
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
  /** Full opening-estimate events the import DELETED (estimate-replace), to restore on undo. */
  replacedOpenings: HoldingEvent[];
  /** Transaction ids a TRANSACTION import inserted. */
  addedTransactionIds?: ID[];
  /** Accounts / categories / people a TRANSACTION import created for unknown banks,
   *  categories and owners — removed again on undo when nothing else references them. */
  createdAccountIds?: ID[];
  createdCategoryIds?: ID[];
  createdPersonIds?: ID[];
  /** For the history UI. `holdings`/`events` stay required so existing records read
   *  unchanged; the transaction counts are optional. */
  counts: {
    holdings: number;
    events: number;
    transactions?: number;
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
  importAliases?: Record<string, { id?: string; name: string; parent?: string }>;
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
}

export interface SnapshotProvenance {
  /** Author's `lastSyncedVersion`: every file strictly below it is in `data`. */
  watermark: number;
  /** Author's `seenSnapshots`: each `<fileId>@<version>` is in `data`. */
  seen: string[];
}
