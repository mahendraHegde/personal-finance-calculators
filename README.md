# Personal Finance

Track your accounts, spending and investments, and plan your retirement. It runs in the browser on a
phone or a computer. There is no sign-up and no server: your data stays on your device.

**Open the app: [mahendrahegde.github.io/personal-finance-calculators](https://mahendrahegde.github.io/personal-finance-calculators/)**

The app isn't connected to your bank and never moves money. It keeps the books: you type things in, or
bring them in from files, and it does the sums.

- [Getting started](#getting-started)
- [What it can do](#what-it-can-do)
- [Keep your data safe](#keep-your-data-safe)
- [What leaves your device](#what-leaves-your-device)
- [Sync with Google Drive](#sync-with-google-drive)
- [Questions and problems](#questions-and-problems)
- [For developers](#for-developers)

## Getting started

1. Open the app. On a phone, add it to your home screen first (on an iPhone with Safari's Share button, on
   Android from the browser's menu) and use it from there. Once it has been opened there with a connection,
   it also works without internet.
2. In **Settings**, choose your **Display currency**, in which totals are shown. It is US dollars at first. Set
   a **Backup password** too.
3. In **Manage**, add yourself and anyone else whose money you track, and an account for each bank, card,
   broker or wallet. The opening balance is what the account held before the first entry you bring in. For a
   card, it is what you owed.
4. Bring in what you have. **Transactions** and **Investments** read the CSV files that banks, cards and
   brokers let you download. You see what will be added, and what it does to your balances, before anything is
   saved, and you can undo an import within 30 days. You can also type things in by hand.
5. Read [Keep your data safe](#keep-your-data-safe), and download a backup or set up sync.

Tap an ⓘ anywhere in the app to read what something is for.

## What it can do

### Spending and income

- **Entries**: expenses, income and transfers, with categories, for each person or shared. Accounts can be in
  dirhams, Chilean pesos, euros, pounds, rupees, Singapore dollars, baht or US dollars.
- **Recurring payments**: set up a subscription, the rent or a salary once. When you open the app on the
  day it is due, or later, the entry is added for you, with the right date.
- **Credit card bills**: tell the app when a card's bill is due and which account pays it ("Auto-pay the
  statement" on the card's form). It then writes that payment into both. You still pay the bill yourself.
- **Money lent**: put a name under "Lent to" on a cash account, and the app keeps track of what that person
  still owes you, also when it comes back in parts.
- **Correct the balance**: when an account is off, type what the bank shows. The app records the difference as a
  correction, which doesn't count as spending.

### Investments

- **What you own**: shares, funds, gold, property, fixed deposits, bonds and crypto, with their value, gain and
  yearly return (XIRR).
- **Live prices** for crypto and Indian mutual funds. Shares and ETFs work too, once
  [sync](#sync-with-google-drive) is set up, as those prices come through a Google Sheet of your own.
- **Crypto wallets**: type a wallet's public address (Solana, Base or OP Mainnet), and **Refresh prices** reads
  which of the coins that the app knows are in it. You can add more coins in Settings. It never asks for a key
  or a seed phrase.
- **Deposits and bonds**: the Dashboard says when one matures. If you like, its payout is counted in your account
  from that day.

### Dashboard

Net worth, how it is spread by type, by currency and by account, and income against spending by month and by
category. It shows no amounts until you tap a card. Transactions and Investments show them right away.

**Net worth over time** is a line with your net worth at the end of each month since your first record, beside a
line with the money you put in, so you can tell what grew from what you saved. Tap a month to see what was in
accounts, in investments and owed, or open the table. An investment counts at the last value the app had by then.
Months before its first value count it at what you paid, and the line is dashed there.

Income and spending in another currency count at the exchange rate of their own day, so a month that is over
stays the same when today's rate changes. The app saves the rates on the days you use it. For days before the
first ones it saved, it uses those.

### Retirement calculator

Tap **Retirement** at the top. It opens with example numbers for you to replace, and shows your savings year by
year. It replays the plan with thousands of random good and bad years to show how likely the money is to last,
and works out how much more to save, or how much later to retire, for the odds you want. It can take what you own
from the Portfolio tab. Amounts are in rupees, and the tax settings start from Indian rules.

## Keep your data safe

Your data is in this browser, on this device. Nobody else has a copy, so nobody can restore it for you.
Clearing the browser's website data deletes it. A browser can also delete it by itself when the device runs out
of room.

**On an iPhone or iPad, use the app from the home screen.** Safari deletes what a website has stored when you
use Safari for 7 days without opening that site. An app on the home screen is left alone. It keeps data of its
own, so if you started in Safari, download a backup there and restore it in the app on the home screen. Safari on
a Mac deletes in the same way, so there a copy somewhere else matters most.

Wherever you use it, do at least one of these:

- **Download a backup** in Settings now and then, and keep the file somewhere else.
- **Sync with Google Drive**, so that there is a copy outside this device.

About the **backup password**:

- Without one, anyone who gets hold of a backup file can read it. Sync always needs one.
- It protects the backups and the files in Drive, not the app itself. Whoever can use your phone can open the app
  and see your data.
- The app doesn't store it, so nobody can tell you what it was. If you forget it, choose a new one on a
  device where it is still open. **Then download a new backup at once**: on any other device, a file made before
  still needs the old password.
- If you have forgotten it and no device has it open any more, nobody can open the backups and the files in Drive.
  What is in the app itself stays.

Not in a backup, and not in sync: what you typed into the retirement calculator, and this device's settings, such
as the display currency, exchange rates you typed, and the Google fields.

## What leaves your device

Your names, amounts, notes and accounts never do, except encrypted into your own Google Drive if you turn on
sync. To run and to look up public figures, the app asks these services:

| For | It asks | They see |
|---|---|---|
| The app itself, and new versions of it | GitHub, where it is hosted | Nothing about you |
| Today's exchange rates | open.er-api.com | Nothing about you |
| Exchange rates of past days | frankfurter.dev | Currencies, and between which dates you had money, entries or investments in another currency |
| Prices of crypto and Indian funds | CoinGecko, mfapi.in | Which coin or fund |
| Prices of shares and ETFs | Google, through a sheet in your own Drive | Which share or ETF, under your Google account |
| When a US Treasury bond matures | The US Treasury | The bond's number (CUSIP) |
| Crypto wallets | Public blockchain nodes, Jupiter, Kamino, DefiLlama | The wallet's public address, and which addresses are looked up together |
| Sync, if you turn it on | Google | Your Google account, and when you save. The files are encrypted |

Think twice before you add a crypto wallet: whoever has its public address can see what is in it.

Today's exchange rates are asked when you open the app, and at most once an hour while it is open. Those of past
days are asked when the app works out a return, in Investments or on the Dashboard, and when you open net worth over
time. Prices are looked up when you tap **Refresh prices**, when you add or change an investment that has a live
price, and by themselves when the app opens and hasn't read them for 30 days. Wallets are read along with the
prices, and again when you change or delete one of their coins, or stop or start tracking it.

As with any website, a service that is asked also sees your internet address. There are no ads and no
tracking, and your browser blocks the app from connecting to anyone who isn't in this table.

## Sync with Google Drive

Sync keeps your phone and your computer on the same data. Each device saves an encrypted copy to one folder in
your Google Drive. When two devices have both changed something, the app keeps what is new on either side and
asks you about what both of them changed.

It works through a Google Cloud project of your own, which you set up once:

1. In the [Google Cloud console](https://console.cloud.google.com/), create a project.
2. Turn on these three in the API library: **Google Drive API**, **Google Picker API** (to choose the
   folder) and **Google Sheets API** (for prices of shares).
3. Under **Google Auth Platform**, fill in the app's name and your email address, and choose **External**.
   Under **Audience**, add your Google account as a test user.
4. Under **Clients**, create a client of the type **Web application**. As **Authorized JavaScript origin**, add
   `https://mahendrahegde.github.io`. Copy the **client ID**. The app never needs the client secret.
5. Under **APIs & Services > Credentials**, create an **API key**. Restrict it to the websites
   `https://mahendrahegde.github.io/*` and `https://docs.google.com/*`, and to the Google Picker API.
6. In Google Drive, create a folder for the app.
7. In the app's **Settings**, set a backup password if you haven't yet. Then paste the client ID and the API
   key under **Google Drive sync**, tap **Connect & pick folder**, and choose the folder.

On every other device, paste the same client ID and API key (Settings on the first device shows them), tap
**Connect & pick folder**, sign in with the same Google account and choose the same folder. After that, type the
same password under **Backup password** and tap **I already have one**.

**Good to know**

- Google signs the app out after about an hour. From then on, what you add is on this device only, until you tap
  **Reconnect**.
- While your Google project is in testing, Google asks for your permission again every 7 days. **Publish app**
  under **Audience** ends that.
- The app can only open the folder you choose and files it made itself, not the rest of your Drive.
- To move to another Google account, use **Use a different Google account** in Settings.

## Questions and problems

Open an [issue](https://github.com/mahendraHegde/personal-finance-calculators/issues). Everyone can read issues,
so leave out names, real amounts and screenshots of your own data.

## For developers

React, TypeScript, Vite and Tailwind. You need Node.js 22 or newer.

```bash
git clone https://github.com/mahendraHegde/personal-finance-calculators.git
cd personal-finance-calculators
npm install
npm run dev
```

The app is then on [http://localhost:5173](http://localhost:5173).

| Command | What it does |
|---|---|
| `npm test` | Unit tests |
| `npm run e2e` | Tests in a real browser, 10 to 40 minutes. First run `npx playwright install chromium` |
| `npm run test:long` | The long random and crash tests |
| `npm run lint` | Checks the code style |
| `npm run build` | Builds the site into `dist/` |

Where to find things:

- [AGENTS.md](AGENTS.md): the rules for every change, how to release and how to roll back.
- [docs/PLAN.md](docs/PLAN.md): how the app is built, and why.
- [docs/MIGRATION_HISTORY.md](docs/MIGRATION_HISTORY.md): the stored data, its changes and the encryption.
- [docs/BACKLOG.md](docs/BACKLOG.md) and [docs/BUGS.md](docs/BUGS.md): what is planned, and what is known to be wrong.
- [e2e/README.md](e2e/README.md): the browser tests, and what to check by hand before a release.
- [src/lib/site-policy.ts](src/lib/site-policy.ts): every address the app may connect to.
- `src/features/portfolio/`: the tracker. `src/components/`: the retirement calculator. `src/lib/`: what both
  could use, such as storage, sync, encryption and Google.

If you host a copy yourself, use its own address in steps 4 and 5 of the sync setup. On GitHub Pages all sites
of one account share the browser's storage, the sign-in to Google included. Host only sites you trust under the
same account, or use a domain of its own.

Pull requests are welcome.

## License

MIT
