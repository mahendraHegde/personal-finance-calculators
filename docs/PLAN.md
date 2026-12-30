# Portfolio & Expenses — Design Plan

A privacy-first, local-first personal finance tracker that lives **inside this repo**
alongside the retirement/FIRE calculator. Tracks expenses, investments (with XIRR),
net worth, multi-currency, **per family member + a consolidated family view**.

This is a lifetime-maintained tool, so the architecture is layered, modular, and the
storage + sync layers are **app-agnostic and reusable** by the FIRE calculator or any
future calculator we add.

---

## Decisions (locked)

| Area | Decision |
|---|---|
| **Home** | New module in `financial-calculators`; reuses Vite/Tailwind/React + GitHub Pages auto-deploy |
| **Storage** | IndexedDB. The adapter supports keyset pagination, but the app currently **loads each collection fully into memory** and filters/sorts/aggregates there — a family's data is tiny (even decades is a few thousand rows). On-disk pagination + secondary indexes are a **deferred** optimization (see *Indexes* below). No SQLite. |
| **Pluggable** | Domain depends only on a generic `StorageAdapter` interface → swap IndexedDB for SQLite/etc. later with zero domain changes |
| **IDs** | UUIDs on every record (stable across devices/merges) |
| **Sync** | Google Drive API, OAuth **client ID only, never a secret** (Google Identity Services token flow, i.e. the implicit grant: an access token for about an hour and no refresh token, so the user reconnects with one tap when it runs out), scope **`drive.file` + Picker** (pick the shared folder once; avoids restricted-scope verification) |
| **Sync model** | Immutable per-session snapshots in one shared folder ("the folder is the database") |
| **File creation** | Created **on first edit**, not on app open. View-only sessions write nothing. |
| **Within a session** | Auto-save (debounced) **updates that one session file**; past sessions' files are never touched (immutable across sessions) |
| **Filenames** | Neutral, time-sortable: `pf-<sessionStartUTC>.pfdb`. Author/version live in Drive `appProperties`, not the name |
| **"Latest"** | `max(appProperties.version)` — a monotonic counter, **not** wall-clock (device clocks drift) |
| **Load flow** | On app start, and again when the app comes back after 10 minutes or more out of sight (`SYNC.RETURN_LOOK_AFTER_MS`, since 2026-12-19): list folder (metadata only) → pick highest version → download just that one → **diff vs local** → prompt **[Load] / [Not now]**. On a return, a review that is needed is offered by the standing notice, not by moving to Settings, so a half-filled form isn't lost. Cost of a return: two listings (the snapshots, and any note that a device moved folder), as on start: a few KB for a young folder, about 390 KB (80 KB compressed) at the 1,000 snapshots kept. A snapshot is downloaded only when something new hasn't been looked at yet (about 5 MB at 20,000 transactions, 53 MB at 200,000), and the screen waits only while it is: not when this device has unsent changes (a review is certain), nor when an earlier look found that the same snapshot needs a review, or got it only after its 8 s limit (a slow link), and nothing here has changed since (remembered in memory only, until the app is closed): the standing notice and Review now offer it instead. A look on coming back leaves the snapshot alone if Review now is tapped while it runs. Card auto-pay waits while a return look runs. A return look that can't reach the folder keeps the count of snapshots waiting. |
| **Concurrency** | No auto-merge (last-writer-wins on *apply*), but conflict is **detected and user-mediated**: pull-before-push guard + post-push TOCTOU re-check (since 2026-12-18 any unread file of another device is a conflict, whatever its number: a file numbered below ours used to be counted as read without being read) + a diff/review modal before applying a remote snapshot. Guards are **session-scoped** (by session file, not device) so two tabs on one profile also conflict-check. Immutable files ⇒ neither side's snapshot is destroyed (recoverable). |
| **Secrets** | Passphrase → **KEK** (`PBKDF2-SHA-256`); the KEK wraps a random **DEK** that actually encrypts files. DEK held in IndexedDB as an **extractable** `CryptoKey` (extractable is required to re-wrap on a password change; sound because the local DB is plaintext anyway — see *Encryption* below). OAuth access token **persisted to `localStorage`** (the user's own ~1h Drive token) so a refresh reuses it — the GIS token flow is popup-based, so the background **never** opens a consent popup; a fresh token is fetched only on an explicit Connect/Reconnect click. |
| **Encryption** | **Envelope encryption.** A random per-folder **DEK** (AES-GCM-256) encrypts snapshots/backups (`pfdb-v2`, IV + ciphertext only). The passphrase-derived **KEK** wraps the DEK in a shared, versioned **keyring** file in the folder (`pf-keyring-v1`: `{version, dekId, kdf, wrappedDEK}`). Changing/resetting the password **re-wraps the same DEK** → old snapshots/backups stay decryptable and the shared folder never breaks. See *Vault: envelope encryption* below and `docs/MIGRATION_HISTORY.md`. |
| **Mobile** | Responsive (Tailwind mobile-first) + installable PWA + `navigator.storage.persist()`; **file backup is the durability backbone** |
| **Hosting** | Plain `github.io` for now (origin isolation + Public Suffix List already prevent cross-site reads); custom domain later, no code change |
| **Security** | Primary control = no XSS (React escaping, no `dangerouslySetInnerHTML`, minimal deps). Behind it a Content Security Policy that the build writes into the page (`src/lib/site-policy.ts`, in every release after v1.4.0, BUG-198): only own and Google's scripts, none written in the page, and requests only to the hosts listed there with their reasons. It is a `<meta>`, as GitHub Pages sends no headers of ours, so it can't forbid that another site shows the app in a frame, it doesn't cover where the page itself, a link or a new window goes, or the service worker's own requests, and anybody can receive data on Google's hosts. Key storage is secondary defense-in-depth |

## Legacy data / data-quality (locked)

- Existing holdings onboarded via an **`opening`** event (cost basis + approx start date) plus a
  **`valuation`** event (current value) → **estimated since-inception XIRR**, badged.
- XIRR **degrades gracefully**: no cost basis ⇒ no fake %, show value + a `value-only` badge.
- Default `incomeMode: "accumulating"` ⇒ **dividends embedded in NAV, never entered**.
- For `payout` holdings, reconcile later via an **`adjustment`** plug or bulk import — no rework,
  because XIRR is **derived from events**, events are **append-only + back-datable**.
- Per-holding badge: `complete` (real buys) / `cost-estimate` (opening) / `value-only`.

---

## Vault: envelope encryption (locked)

The vault protects **Drive snapshots and exported backups** (the local IndexedDB is
plaintext). It uses **envelope encryption** so the password can be changed/reset without
orphaning old files, and so a **single shared password across many devices/people** never
splits the shared folder. Full rationale, formats, migration, and the security trade-off
live in **`docs/MIGRATION_HISTORY.md`** (2026-07 entry). Summary:

- **DEK (Data Encryption Key)** — random AES-GCM-256, **one per folder, never changes**;
  encrypts every snapshot/backup. Identified by a stable random **`dekId`**.
- **KEK (Key Encryption Key)** — `PBKDF2(passphrase, salt)`; its only job is to **wrap**
  (AES-GCM-encrypt the raw bytes of) the DEK.
- **Keyring** — a shared, versioned file in the folder (`pfApp=portfolio-keyring`,
  immutable-latest-wins like snapshots): `{format:"pf-keyring-v1", version, dekId, kdf,
  wrappedDEK}`. Safe to be public (no passphrase → no KEK → `wrappedDEK` is noise). The
  successful unwrap *is* the passphrase check (AES-GCM authenticates) — supersedes the old
  `vaultCheck` sentinel.
- **Snapshots** — `pfdb-v2` = `{format, iv, ciphertext}`, DEK-encrypted, **no per-file kdf**.
  `pfdb-v1` (direct-keyed) is still readable for backward compat.
- **Change / reset password** = re-wrap the **same** DEK under the new passphrase → write a
  new keyring version. **No snapshot is rewritten**; every old file stays readable and every
  other device keeps syncing (it just needs the new password at next unlock).
- **Keyring sync** = same discipline as snapshots (monotonic `version`, pull-before-push,
  TOCTOU re-check). A deleted keyring is recoverable from any device holding the DEK. The
  invariant that keeps it safe: **the DEK never changes**, so the version guard only arbitrates
  *which passphrase is current*, never the data. Concurrent password changes resolve
  last-writer-wins on the *passphrase* (loser is told to re-enter), never on data.
- **Forgot-password recovery** = if any device holds the DEK (keystore), re-wrap it under a new
  passphrase and keep all files; if none does and all forgot, the Drive copy is unrecoverable
  (E2E, no backdoor) but local plaintext survives → export + fresh keyring.

---

## Architecture (layers, each independently testable)

```
src/
  lib/                       APP-AGNOSTIC, REUSABLE across calculators
    util/      id (uuid)
    storage/   StorageAdapter interface + IndexedDB & in-memory adapters   ← pluggable
    money/     xirr(), currency convert — pure, no React, no DOM
    sync/      diff (keyed) + SyncProvider/Codec interfaces                 ← reusable engine seam
  features/
    portfolio/                 THE NEW APP
      model/   entity types + storage schema (collections + indexes)
      repo/    typed repositories built ON the StorageAdapter interface
      domain/  pure compute: holding XIRR/cashflows, net worth, allocation, rollups
      ui/      React components + hooks (thin; call domain)   [later phase]
  features/retirement/  existing calc (can later adopt lib/sync for its own backup)
```

**Reusability seams**
- `StorageAdapter` / `Collection<T>` — generic CRUD + range queries + keyset pagination + bulk
  export/import. IndexedDB and in-memory implementations ship now; SQLite/other can be added.
- `SyncProvider` (transport) + `Codec<TDoc>` (encrypt/serialize) + `diffDatasets()` — the sync
  engine is generic over the document type, so the FIRE calculator could back up its own config
  to the same Drive folder model with a trivial diff.

---

## Data model (UUID-keyed)

- **Person** `{ id, name, color?, archived? }`
- **Account** `{ id, name, type(bank|cash|creditcard|brokerage|crypto|fd|realestate|liability), currency, personId|"shared", openingBalance?, openingInFavour?, openingBalanceDate?, interest?{ratePct,frequency}, autopay?(see below), archived? }`: `openingBalance` = money already in the account before the first tracked transaction (seeded to the owner, not a transaction, so it stays out of income reports), below 0 for what is owed on a card or loan; `openingInFavour` = the owner said a card's or loan's amount above 0 really is money in their favour, so the app doesn't ask; `interest` = read-time savings-interest auto-accrual; `autopay` = credit-card statement auto-pay (see the subsystem note below)
- **Category** `{ id, name, kind(expense|income), parentId?, archived? }` (two levels: parent + sub)
- **Transaction** `{ id, date, type(expense|income|transfer), accountId, personId|"shared", amount, currency, categoryId?, note?, transferToAccountId?, excludeFromBalance?, updatedAt, author? }` — `excludeFromBalance` = reporting-only (historical import; counts in reports, not in balances)
- **Holding** `{ id, name, personId|"shared", accountId?, assetClass, currency, incomeMode(accumulating|payout), ticker?, priceSource?(googlefinance|coingecko|mfapi), fd?{ratePct,compounding,maturityDate?}, archived? }` — `fd` = fixed-deposit auto-accrual (value computed by compound interest instead of manual valuations)
- **HoldingEvent** `{ id, holdingId, date, type(opening|buy|sell|dividend|valuation|adjustment), units?, price?, amount?, fee?, note?, createdAt? }`
- **FxRateSnapshot** `{ id, date, base, rates }` (cached; historical figures use period-appropriate rates)

**Live pricing** (optional, per holding via `ticker` + `priceSource`): equities/ETFs and Indian
mutual funds via **GOOGLEFINANCE** (driven through the user's own Google Sheet — same Drive OAuth),
crypto via **CoinGecko**, MF NAV via **mfapi.in**. Value = units × latest price; a refresh writes a
`valuation` event. Same-ticker holdings across brokers share one fetch. A quote with no reported
currency (e.g. mutual funds) is assumed to be in the holding's own currency.

**Indexes**: none currently. Secondary indexes were removed (schema v2) — the store loads each
collection fully into memory and filters/sorts/aggregates there, so they were pure write-overhead.
The adapter's index + keyset-pagination machinery remains, ready to re-introduce (with the specific
indexes: `transactions[date]`/`[personId,date]`/`[accountId,date]`/`[categoryId,date]`,
`holdingEvents[holdingId,date]`, etc.) if the dataset ever outgrows memory (tens of thousands of rows
over decades). The intended approach at that scale: materialized aggregates (running per-account /
-person / -month totals) with a reconcile-from-scratch check, keyset-paginated ledger reads, and
per-year-partitioned sync snapshots.

**XIRR rule**: cashflows are derived from events (opening/buy = outflow, sell/dividend/adjustment =
inflow) + current value as a final inflow at `asOf`; each converted to base at its own date's FX.

---

## Build phases

1. ✅ Data model + `StorageAdapter` (IndexedDB + in-memory) + pure domain (xirr, currency,
   holding/net-worth compute) + keyed diff + tests. No UI.
2. ✅ Expenses UI (add/list/filter, categories, multi-currency; year filter + totals)
3. ✅ Investments UI (holdings + events + XIRR + data-quality badges + opening-position onboarding)
4. ✅ Dashboard (net worth, per-person + **family view**, allocation, trend, FX)
5. ✅ File backup/restore (export/import) + encryption (later reworked to envelope encryption — see `docs/MIGRATION_HISTORY.md`)
6. ✅ Drive sync (auth + Picker + session snapshots + load-latest + version-compare + diff modal)
7. ✅ PWA + persistent-storage request
8. *(optional, not done)* feed holdings → FIRE calculator corpus buckets

## Shipped beyond the original plan

- **Live pricing** (GOOGLEFINANCE sheet oracle / CoinGecko / mfapi) + auto-revalue a holding on edit.
- **Multi-broker holdings** (same security across Schwab/IBKR/etc.) + per-account/broker **exposure**
  (concentration) view.
- **Historical import** without denting net worth (`excludeFromBalance` reporting-only txns);
  **by-person rollup** attributed by transaction owner; **yearly** income/expense totals;
  **spending & income by category**.
- **INR Lakh/Crore** localized numbering.
- **Archive-instead-of-delete** for referenced people/accounts/categories (hard-delete only when
  unreferenced; archived stays in history + totals, hidden from pickers).
- **Dashboard is hidden-by-default & lazy** (sections compute only when opened; eye for figures,
  chevron for charts) with hover tooltips on the donut + a legend/month-labels on the bar chart.
- **Dialog UX**: autofocus first field; Enter submits the primary action (never Delete); wider forms.
- **Envelope encryption + change/reset password** (see `docs/MIGRATION_HISTORY.md`): password is
  re-keyable and forgot-recoverable without orphaning old backups or splitting the shared folder.
- **Portfolio-wide money-weighted return (XIRR)** across all holdings (nominal, income excluded) to
  gauge whether the portfolio is beating inflation.
- **Read-time interest & opening balances** (`src/lib/money/interest.ts`): a savings account
  (`Account.interest`) or fixed deposit (`Holding.fd`) auto-accrues its value by the daily-balance /
  compound-interest math — computed on read, never persisted, always an ESTIMATE a manual figure
  overrides. `Account.openingBalance` seeds a starting balance without a fake income transaction.
- **Credit-card statement auto-pay** (`Account.autopay`) — see the subsystem note below.

## Credit-card statement auto-pay (read before editing `domain/autopay.ts`)

Opt-in per card (`Account.autopay = { fromAccountId, statementDay, dueDay, dueNextMonth?, since }`).
A card's statement payment is modelled as an ordinary **`transfer`** (payer → card), NOT a new record
type — so the ledger, reports, and the savings-interest engine treat it like any hand-entered payment.

How it works, and the invariants a future maintainer must not break:

- **Derive-then-reconcile.** `desiredAutopayTransfers()` (pure) computes the set of payoff transfers
  that *should* exist from each card's config + its real transactions. `PortfolioStore.reconcileAutopay()`
  makes the stored transfers match, using the pure `planAutopayReconcile()` for the create/update/delete
  decision. The `AutopayReconciler` effect (in `PortfolioProvider`) runs it on load and after changes.
- **Deterministic ids** `autopay:{cardId}:{closeDate}` — a **persisted schema contract**. Changing the
  format orphans every existing payoff across all synced devices (see the warning in `autopay.ts`).
- **Idempotency is load-bearing.** Reconcile must produce zero ops when nothing changed, or the
  reconciler effect (which fires on the `transactions` it writes) would loop. `commit` no-ops on empty
  ops; `planAutopayReconcile` skips matching rows (ignoring `updatedAt`/`author`).
- **Amount = statement balance as of the CLOSE date** (not the live balance), netted across cycles via
  a running `priorPaid` total (never by payoff dates — that caused a double-pay bug). Nothing owed → no
  transfer.
- **`since` = no retroactive backfill** (cycles closing before it aren't generated), preserved across
  config edits.
- **Create by the clock, delete by desire.** A payoff is *created* only once its due date passes
  (`date <= asOf`), but *deleted* only when structurally undesired — never merely because this device's
  clock is behind. This asymmetry prevents multi-device (timezone) ping-pong.
- Managed transfers are **read-only in the UI** (badged "auto-pay"); deleting the payer cascade-cleans
  them and clears the card's now-dangling config.
