# Personal Finance Calculators

## Live Demo

[https://mahendrahegde.github.io/personal-finance-calculators/](https://mahendrahegde.github.io/personal-finance-calculators/)

A collection of interactive personal-finance tools built with React, TypeScript, and Vite. It includes a **Retirement Calculator** and a **local-first Portfolio & Expenses tracker**, and is designed for easy extension with more tools in the future.

## Features

- **Portfolio & Expenses Tracker** — a privacy-first, local-first personal-finance app (see below).
- **Retirement Calculator** — estimate your retirement savings and plan for the future.
- **Modern Tech Stack** — React, TypeScript, Vite, and Tailwind CSS.
- **Responsive + installable** — works on desktop and mobile; installable as a PWA.
- **Tagged releases**: a version tag on `main` is tested, built and published to GitHub Pages; the app shows its version.

## Portfolio & Expenses Tracker

A privacy-first net-worth, investment, and expense tracker. **All data lives in your browser**
(IndexedDB) and is never uploaded. The app does look up public market data: live prices for your
tickers, and exchange rates, including the rate on or just before each buy, sell and dividend, so
returns include currency moves (a return that had to use a later rate is marked "approx."). Those
lookups send only tickers, currency codes and dates, never amounts or names. If you add a crypto
wallet's public address to an account, Refresh prices reads that wallet: balances and Aave positions
from public nodes (PublicNode, with Base's and OP Mainnet's own nodes as a fallback), Jupiter Lend
and Kamino positions from their public APIs, and prices from Jupiter and DefiLlama. Those requests
carry the wallet's address and token addresses, which are public on the chain anyway; never a key, a
seed phrase or anything else from the app. To keep requests few, a service that can answer for
several wallets at once (a node, Jupiter) is asked about them together, so it can see the addresses
belong together. These lookups also run by themselves once when the app opens if a holding's price
hasn't been read for 30 days. You can optionally sync an **end-to-end-encrypted** snapshot to a Google Drive
folder you choose, for backup and family sharing.

- **Accounts, transactions & categories** — income / expense / transfer, multi-currency (per-date
  FX), two-level categories, per-family-member ownership, and a yearly income/expense breakdown.
  Money lent to people you know is a cash account with their name: it is listed with what they
  still owe, counted in net worth but not as cash (or left out of it, with a tick), and
  repayments in parts take a few taps.
  A balance correction (the difference Correct balance records from the bank's figure) is its own
  type, left out of the list unless picked or one account is shown on its own. Corrections from
  before v1.1.0 are converted from Settings.
- **Recurring payments**: a subscription, rent or a salary is set up once, and the app adds an ordinary
  entry for each due date when it is opened on that day or later, dated the due date. Weekly, monthly,
  every 3 months or yearly, with a fixed amount in the account's currency. It can be paused, stopped,
  started again, and given a new price from a date. When an entry from a bank's file or typed by hand looks
  like one of the payments, the app asks whether they are the same. When a bank's or card's file lacks a
  payment that it should have, as after a price rise, the review of the import says so before anything is
  saved. The list under Transactions shows what they come to a month, by person and by account. Nothing
  happens while the app is closed, and two devices that add the same payment have it once after a sync.
- **Investments** — holdings with buys/sells/dividends, since-inception **XIRR**, data-quality
  badges, and multi-broker support (the same security held across brokers). Optional **live prices**
  for stocks/ETFs and Indian mutual funds (GOOGLEFINANCE via your own Google Sheet), crypto
  (CoinGecko), and MF NAV (mfapi.in). **Crypto wallets** are read by public address, with no keys:
  Solana (tokens, Jupiter Lend, Kamino) and Base and OP Mainnet (tokens, Aave v3). A bond or bill can
  have a maturity date, typed in or, for a US Treasury, looked up by CUSIP from the Treasury's
  public data service. Each holding shows the date of its value and where it came from, marked
  when old (7 days for a holding whose price is refreshed, 90 for one valued by hand), and why the last refresh couldn't
  read it; its detail adds units, price per unit, average buy price, the gain split into price and
  payouts, and since when it is held. A refresh saves nothing for a value that hasn't changed and
  never replaces a value you typed for today while it still counts. If a holding's price hasn't been read for 30 days,
  opening the app refreshes them all once, after sync has caught up.
- **Dashboard** — net worth, per-person and family rollups, asset allocation, per-account/broker
  concentration, monthly income-vs-expense trend, and spending/income by category. Sections are
  hidden by default and computed on demand; financial figures sit behind an eye toggle for privacy.
  Fixed deposits, and bonds or bills with a maturity date, that matured or mature within 30 days are
  listed at the top, and Record maturity settles a matured deposit there, with its date, amount and
  account filled in. A deposit, bond or bill linked to an account can instead be paid into it at
  maturity by itself: ticked, the app counts the payout in the account on that day until the real
  one is recorded.
- **Backup & sync** — encrypted `.pfdb` file export/restore, and conflict-safe Google Drive sync
  (no auto-merge; changes are reviewed via a diff before applying). A passphrase derives a
  key that stays in the browser (envelope encryption: your passphrase wraps a per-folder data
  key, so the password can be changed without re-encrypting or orphaning old backups — see
  `docs/MIGRATION_HISTORY.md`).
- **Archive, not delete** — a person/account/category still referenced by history can't be deleted
  (it would orphan records); archive it instead to hide it from menus while keeping history intact.

**Enabling Drive sync (optional):** create a Google Cloud OAuth **client ID** (and API key for the
Picker), enable the **Drive** and **Sheets** APIs in that project, then paste the client ID / API key
in the app's **Settings** and pick a folder. No client secret is used (a static site can't hold one).
See `docs/PLAN.md` for the full design, and `docs/MIGRATION_HISTORY.md` for the encryption model
(envelope encryption / keyring) and how data-format migrations are handled.

**Staying signed in to Google.** A static site can't hold a long-lived Google sign-in, so Google
signs the app out about every hour and the app shows **Reconnect**. That is one tap: Google's window
opens on the account this device syncs with and closes by itself. Each device remembers that
account, and a different one picked by mistake is refused before anything is read or written
(another account sees the folder as empty, which would otherwise look like a fresh start). To move
a device to another Google account on purpose, use **Settings → Google Drive sync → Use a different
Google account…**. It checks that the current folder is up to date, asks for the new account and,
when that account can't open the current folder, for a folder of its own, and changes nothing until
you confirm. A folder that already has synced data is reviewed before anything is loaded. Nothing is
deleted from either account, and the old folder gets a note so your other devices know this one
moved.

The sign-in token stays in this browser (localStorage) for at most an hour. On GitHub Pages every
project of one account shares the `<account>.github.io` origin, and with it that storage, so host
only projects you trust under the same account (or use a custom domain).

## Getting Started

### Prerequisites

- [Node.js](https://nodejs.org/) v22 or newer (what the deploy uses)
- [npm](https://www.npmjs.com/) (comes with Node.js)

### Installation

Clone the repository and install dependencies:

```bash
git clone https://github.com/mahendraHegde/personal-finance-calculators.git
cd personal-finance-calculators
npm install
```

### Running Locally

Start the development server:

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173) in your browser to view the app.

### Building for Production

To build the app for production:

```bash
npm run build
```

The output will be in the `dist` directory.

### Deployment

Only a release is deployed. A push to `main` deploys nothing. A tag `vX.Y.Z` on a commit of `main`, whose `package.json` says the same version, runs the GitHub Actions workflow (`.github/workflows/deploy.yml`). It checks the tag, type-checks, lints, runs all tests (the journeys in a browser and the long crash tests too), builds, and publishes the `dist` directory to the `gh-pages` branch. If any step fails, nothing is published. When the tests passed on `main` in the last 24 hours, at the first try, for that commit or for the one before a commit that only sets the version, the release leaves out the journeys and the linter (`.github/already-tested.mjs`).

To release version 1.2.0:

```bash
npm version 1.2.0 --no-git-tag-version
```

Commit the two changed files as "Release v1.2.0" on `main` and push. Then tag that commit and push the tag (for the first release, v1.0.0, skip the version step: `package.json` already says 1.0.0, so tag the commit on `main` that brought it):

```bash
git tag v1.2.0
```

```bash
git push origin v1.2.0
```

The app shows its version at the top right, and in Settings under App version with the time it was built. A copy left open when a release goes out shows "Version 1.2.0 of the app is ready" with Reload and Later; it never reloads by itself.

To roll back, open Actions, pick "Deploy to GitHub Pages", choose Run workflow and pick an older tag under "Use workflow from". Check the "Never roll back past" list in `CLAUDE.md` first.

## Project Structure

- `src/components/retirement_calculator.tsx` – Retirement Calculator component
- `src/features/portfolio/` – Portfolio & Expenses tracker
  - `model/` – entity types + storage schema
  - `domain/` – pure compute (XIRR, net worth, allocation, transactions)
  - `repo/`, `state/` – typed repositories + the reactive store & sync controller
  - `ui/` – React screens (Dashboard, Expenses, Investments, Accounts, Settings)
- `src/lib/` – app-agnostic, reusable: `storage/` (pluggable adapters), `money/`, `sync/`,
  `crypto/`, `google/` (Drive + Sheets)
- `tests/` – framework-free `tsx` test suites (`npm test`)
  - `crash/`: the app stopped at every write and request, and random months on three devices
- `e2e/`: journeys through the built app in real browsers, with several devices and a pretend
  Google Drive (see `e2e/README.md`)
- `docs/PLAN.md` – design plan, decisions, and divergences
- `docs/MIGRATION_HISTORY.md` – data-format / crypto migrations (envelope encryption + keyring) and their rationale

## Testing

```bash
npm test            # the unit tests, and a short set of the crash and random tests
npm run e2e         # the journeys, in a browser (first: npx playwright install chromium)
npm run test:long   # all crash and random tests
npx tsc -b          # type-check
```

All of them but the long set run on every push to `main` (`.github/workflows/test.yml`), and all of
them before a release is published.

## Contributing

Contributions are welcome! Please open an issue or submit a pull request.

## License

This project is licensed under the MIT License.
