# The journeys

End-to-end tests of the whole app: the real build, in real browsers, used the way a person uses it.
Each device in a journey is a browser of its own with its own storage. The rules for writing them
are in `AGENTS.md` under "Tests".

```bash
npx playwright install chromium   # once
npm run e2e                       # all of them: about 11 minutes with three workers on a quiet machine, 20 to 40 with two on a busy one
npm run e2e -- sync               # one file
npm run e2e -- -g "tablet"        # one journey, by a part of its name
npm run e2e -- sync --headed      # and watch it
```

They need the release tags (`git fetch origin --tags`), as some devices run the release before this
one. The first run builds that release from its tag, which takes a minute more.

## Which journey covers which risk

| File | What it goes through | What it would notice |
|---|---|---|
| `everyday` | Entries of every kind, changed, corrected, deleted; forms with odd input; double presses; two tabs; an account whose currency changed on another device | A wrong balance, a value saved that wasn't typed |
| `recurring` | Recurring expenses and income of every kind over half a year; a payment that is there already, or in a balance that was corrected; three devices that add, stop, change and delete the same ones; a date that is a year ahead, two tabs, a phone that dies while it adds them | A payment added twice, never, with a wrong date or price, or back after it was deleted |
| `cards` | Two months of card statements with auto-pay, on two devices, also when each has its own exchange rates, and a card with recurring expenses: one is paid with it, and one is the bank's payment for it until the card's file comes; one more on a card whose paying account was corrected | A payment recorded twice, late or never |
| `investments` | A fund, a coin with a live price, one whose trades are taken out again, a deposit, what it paid put right afterwards, a flat that is let, all of it by currency | A wrong value, a payout or rent that gets lost |
| `import` | A bank's files that overlap, matching, undo. Files of two banks and a card, each written in its own way, and files that can't be used. A recurring payment that the bank has with another amount, and one beside an entry of the same amount that was typed | Rows doubled or lost, an undo that takes too much, a wrong sign, date or amount, a card payment or a recurring one that counts twice |
| `broker` | A broker's file with trades of all kinds, read again, corrected by hand, undone; the same file on two devices | Wrong units or cost, trades doubled, an estimate of what was there before that is lost |
| `wallets` | Two crypto wallets over some days, coins that come and go, services that are down, too busy, late, or answer with an error or with nothing, two devices | Money that drops to 0 because a service failed, a value typed by hand that is lost, a wallet counted twice |
| `sync` | Devices that were offline, a merge, its undo, a tablet away for months, a device on the release before | Lost, doubled or returning records, devices that don't agree |
| `password` | The folder's password changed, locked, mistyped, forgotten; backups from before and after a change, also of a second tab, on new devices; a password set or changed in one of two tabs | Being locked out, files nobody can open, an old password that comes back |
| `backup` | Backups with and without a password, damaged and foreign files, restore, a new device; one from before a change of password, on a locked device | A backup that can't be used, a refused file that changes something, an old password that comes back |
| `trouble` | A phone that dies half way or has no room left, a Drive that fails, stalls, loses answers, gets a file twice, is full or in the bin, a wrong date, wrong rates, cleared browser data | Half-written data, an entry that goes in twice, trouble that isn't told |
| `update` | From the release before to this one with a form open, and from this one to the next with the website in trouble | Records changed by an update, an app that no longer opens |

After every step that changes data, `safe()` compares each device with the journey's own book: every
entry by hand-worked amount (and by date, account and category where the book has them), every balance, nothing doubled, nothing that points at something gone,
the same on all devices, and all of it once more after a reload. For imports from a broker and for
wallets the book also has the net worth, and of every investment its units, cost, value and history.
Of every recurring expense or income the book has each payment by its due date. A device that has one
the book doesn't know, two entries for one due date, or one entry that stands for two, fails the check.

In a journey a phone dies at the first sign of a write on its disk, during an import, a merge and a
restore. What a journey can't do is stop the app at every single write and every single request.
`tests/crash/` does that without a browser: `interrupted.test.ts` breaks each of them in turn for
sixteen actions, and `random.test.ts` lets three devices live through months of random changes, merges
and faults. In `random-files.test.ts` two devices import the same files of a bank and a card, and take
some of them back. A short set is part of `npm test`. `npm run test:long` runs all of it, as a release does.

## How it is organised

| File in `support/` | What is in it |
|---|---|
| `test.ts` | `world`: the clock, the devices and the Drive folder of one journey |
| `devices.ts` | One device: open, close, kill, go offline, update, read what it stored |
| `screens.ts` | What a person does: add an entry, import a file, make a backup |
| `sync.ts` | What a person does with Drive: join, send, load, combine |
| `recurring.ts` | What a person does with recurring expenses and income: add, pause, stop, answer what is asked |
| `safety.ts` | `safe()`, the check after each step, and `untilFixed()` for known bugs |
| `google.ts`, `services.ts`, `wallets.ts`, `internet.ts` | The pretend Google, the price and rate services, the ones that say what a crypto wallet holds, and the wire between |
| `builds.ts` | Builds this code, the release before it and a made-up one after it, before the first journey |

When a journey fails, `e2e/.results/<journey>/` has what each device showed, as text and as a
picture. In Actions the pictures are in the report, under "Artifacts" on the page of the run.

## What they can't show: check by hand before a release

Google, the price, rate and wallet services and the clock are pretended, and the browser is Chromium on a
computer. So before a release, on real devices and with the real Drive:

1. Save a backup file on every device. Note the net worth and the number of entries.
2. Update one device. The figures are the ones noted. If not, stop, and don't sync. Six exceptions:
   - Net worth is lower by an investment that has a price but no buy or starting position left. Its
     card says that the price doesn't count (BUG-160).
   - Net worth is higher by an investment that had a dividend, rent or interest after its last value.
     It showed no value before (BUG-131).
   - Totals in other currencies change on a device whose date was once ahead. Its rates of later days
     no longer count (BUG-136).
   - A card's automatic payment is another one where a transfer in another currency went into the card
     (BUG-162).
   - The yearly return of an investment changes when its value is old. It goes up to today now, and is a
     dash in the first 30 days and above 1,000% a year (BUG-176).
   - Income and expenses in other currencies change by category, for this month and above the list in
     Transactions. Each entry counts at the rate of its own day now, as in the monthly chart (B07).
3. Add an entry there and sync. On a second device that isn't updated yet, sync: the entry arrives.
4. On an iPhone (Safari, and the app on the home screen): open it, add an entry, close it, open it
   without a connection. The entry is there. After the release, open it twice with a connection and
   once without: Settings names the new version each time from the second on.
5. Sign in to Google once more after an hour ("Reconnect"), and sync.
6. Put the Drive folder in the bin, change something, look at what the app says, and take the folder
   out again. How the real Drive answers for a folder in the bin isn't known.
7. Import a real file from your bank, and one from your broker, and undo both. The broker's trades
   have a price after the next refresh: Google Finance knows their names.
8. If you have a crypto wallet in the app: refresh, and compare each value with the wallet itself.
9. If you have a coin with a price from CoinGecko: refresh, and compare the price with their site.
10. In Settings, refresh the exchange rates, and compare one of them with another source.
11. On an iPhone, with changes on two devices: in "Combine both devices", a tap on one of the two choices
    in the first second does nothing.
12. The browser now refuses every website that isn't on the app's list (`src/lib/site-policy.ts`), and the
    journeys only know a pretend Google. So on a computer, an iPhone and an Android phone: disconnect Drive, sign
    in again, pick the folder, and sync. When one of them does nothing, the browser's console names what
    it refused.

The journeys only know the form of the answers that the app was written for, not whether the real
services still use it.
