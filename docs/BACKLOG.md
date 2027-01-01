# Backlog: proposed next work

**Before you work on an item:** what is needed, why, and what the owner has decided count. In an item that isn't done yet, the rest is unverified: how to build it, its size, its risk, its cost in speed and storage, and the references to files and lines. They are estimates from older versions of the code. Research them again on the latest `main`, as `AGENTS.md` says under "Entries in `docs/BUGS.md` and `docs/BACKLOG.md`".

Date: 2026-12-06

This is a list of things the app could do next, most useful first. It was written by reading the code in the working tree as it stands today, including the uncommitted Google sync work. The app was not run and the tests were not run, so every statement about current behaviour comes from the code and is pointed at with a file and line.

**Every item below is PROPOSED unless its status says otherwise. Nothing gets built until you say so.**

How to approve: reply with the ids, for example "approve B01, B02, B07". You can also approve part of an item ("B11 without the automatic refresh") or decline one. Most items change Portfolio code. None of that starts before its item is Approved.

Status values: Proposed, Approved, In progress, Partly done, Done, Declined. Partly done means that some of the item is built and the rest still waits for approval; its Status line says which.

In the evidence below, `P/` stands for `src/features/portfolio/`. Other paths are from the repo root.

## How items were ranked

1. Does it stop you losing data or losing trust in a number? Your bar is that no data loss is acceptable, so these come first.
2. How often would a household that uses the app every week feel it?
3. Does it answer a question from data the app already holds, with no new outside host?
4. Cost and danger. Between two items of similar value, the smaller one with less risk to stored data, sync and merge ranks higher.
5. Does it keep the screens calm? Items that need new permanent buttons rank lower.
6. Performance and storage cost. An item that slows every open, change or sync, or that adds to synced data, ranks lower unless it protects data.

The order was checked again on 2026-12-06 after the performance and storage ratings were added, and it stands. No highly ranked item carries a Noticeable cost or Large storage. The heavy parts are options inside items and are flagged there: automatic price refresh in B11, and the synced routes in B08, B17 and B21, which already sat low. B09 is the one item that makes the app lighter. It stays behind B08 because it depends on B01 and matters most right after an import.

Size: S is about a day, M is a few days, L is a week or more. Sizes include tests and review.

Data-safety risk: "none" only reads existing data. "low" adds data that stays on one device or a small new write. "medium" changes what is written to synced data or how sync moves. "high" changes the stored format and merge together.

Performance and efficiency impact: what the item does to speed and lightness once it exists. It covers the time to open the app and draw the screens touched, work done on every change or every sync, memory, network requests, and battery and data use on a phone. The ratings of what isn't built are reasoned from the code, not measured. Where an item or a part of it is built, its section says what that costs, and says so where it was measured: with made-up data on a computer, not a phone, which is several times slower.
- Improves: less work or fewer network requests than today for the same task.
- Neutral: no change you could measure in everyday use. Any extra work is trivial, or a one-off at a rare moment.
- Small cost: a measurable extra pass over the data, or a few network requests, but only when you open the section or take the action that needs it. Not felt on a phone holding ten years of data, if built as described.
- Noticeable cost: extra work or network use on every open, every change or every sync, or a wait you would see. Acceptable only with a cap or an off switch.

Storage impact: how much the item adds, and where. There are three places: this device's database (IndexedDB), this device's small key-value storage (localStorage, about 5 MB for the whole site in most browsers), and the shared Drive folder.
- None: no new stored bytes.
- Negligible: under 1 KB in total, and nothing added to snapshots.
- Small: up to about 100 KB on a device, or up to about 10 KB added to each snapshot.
- Medium: about 100 KB to 10 MB on a device, or about 10 KB to 1 MB added to each snapshot.
- Large: more than that, or growth with no cap.

What the app costs today, as the baseline for both ratings:
- At start, every collection is read fully into memory (`P/state/store.ts:238-248`). Screens recompute their figures when any data changes (for example `P/ui/Dashboard.tsx:186`). The Dashboard does its heavy pass only for sections that are open (`P/ui/Dashboard.tsx:174-186`).
- A snapshot is the whole document with no compression, encrypted when a password is set (`src/lib/crypto/codec.ts:68-73`). The encrypted form is about a third larger than the data (`src/lib/crypto/vault.ts:105`).
- Every save to Drive uploads the whole document again, about 4 seconds after the last change (`src/lib/sync/engine.ts:66-88`, `src/config.ts:18`).
- The folder keeps up to 1,000 snapshots, and each device removes only its own old ones (`src/config.ts:6-9`, `src/lib/sync/engine.ts:107-133`). So a byte added to synced data is stored again on every device and in up to 1,000 files.
- Rough sizes: a transaction is about 0.3 KB and a saved holding value about 0.2 KB (`P/model/types.ts:103`, `248`). At 1,500 transactions a year, transactions alone add about 0.5 MB a year to the data and to each new snapshot.

## Summary

| Id | Title | Who benefits and how | Size | Data-safety risk | Performance | Storage | Status |
|---|---|---|---|---|---|---|---|
| B01 | Undo for deletes, and a confirmation before deleting a holding | Anyone entering data on a phone: a mis-tap no longer destroys a transaction or a holding's whole history | S | low | Neutral | None | Partly done |
| B02 | Backup and storage health shown in the app | You: you can see when the last backup was made and whether this device has unsaved changes | S | low | Neutral | Negligible | Proposed |
| B03 | A way back after Replace, Merge or Restore | Every synced device: the app keeps a copy before it overwrites data, and can undo the last load | M | medium | Small cost | Medium (this device only) | Partly done |
| B04 | Balance per account, with a running-balance view | Whoever checks the app against a bank or card statement | M | none | Small cost | None | Partly done |
| B05 | Net worth over time | You: see whether the household is getting richer, month by month | M | none | Small cost | Small (this device only) | Done |
| B06 | Spending answers: parent categories, any period, comparisons | Whoever asks "where did the money go this month" | M | none | Small cost | None | Proposed |
| B07 | One exchange-rate rule for every total | Households with accounts in more than one currency: totals for the same period agree | S | none | Improves | None | Done |
| B08 | Import that remembers each bank and suggests categories | Whoever imports statements: far less re-mapping and re-categorising each month | M | low | Small cost | Per device: Small. Synced: Small, in every snapshot | Partly done |
| B09 | Change several transactions at once | Whoever tidies up after an import | M | low | Improves | None | Proposed |
| B10 | Faster entry on a phone | Whoever adds expenses on the go: fewer taps per entry | S | none | Neutral | Negligible | Proposed |
| B11 | Holdings: how old each value is, plus figures the app already computes | Whoever reads the Investments screen: stale prices and failed refreshes become visible | M | low | Neutral | Small, but in synced data | Done |
| B12 | Plain-language explanations across the Portfolio screens | Phone users: every figure can be explained by a tap, not a mouse hover | M | none | Neutral | None | Partly done |
| B13 | Phone navigation, dialogs and charts | Phone and keyboard users: Back works, long forms are not lost, charts answer to a tap | M | none | Neutral | Negligible | Partly done |
| B14 | Safer releases: tests before deploy, and a "new version" prompt | Every device: a broken release is stopped, and old open tabs are told to reload | S | none | Neutral | None | Done |
| B15 | "Re-pick folder" with the same safeguards as changing account | Synced households: a device cannot quietly split off into another folder | S | medium | Neutral | Negligible | Proposed |
| B16 | Restore from an earlier Drive snapshot | You, after a bad import or delete noticed days later | M | medium | Small cost | None | Proposed |
| B17 | Retirement plan that survives a lost device | Whoever uses the retirement calculator: plan and scenarios are no longer tied to one browser | M | medium | Route A: Neutral. Route B: Small cost | Route A: None. Route B: Small (Drive) | Proposed |
| B18 | Retirement calculator kept in step with Portfolio | Same person: the plan shows how old its Portfolio numbers are and can refresh them | S | none | Neutral | Negligible | Proposed |
| B19 | Export as a spreadsheet file | You or an accountant: transactions and holdings in a file any spreadsheet opens | S | none | Neutral | None | Proposed |
| B20 | Gains, dividends and interest per financial year | You at tax time | L | none | Small cost | Negligible | Proposed |
| B21 | Repeating and upcoming items | Whoever tracks rent, SIPs, salary and subscriptions | L | medium | Step 1: Small cost. Step 2: Small cost | Step 1: None. Step 2: Small, in every snapshot | Partly done |
| B22 | Filters and screen settings kept until the page reloads | Anyone who moves between tabs: a filter, period or shown balance is still set on coming back | S | none | Small cost | None | Done |
| B23 | Tagged releases, and the version shown in the app | You: only a numbered release reaches the devices, each device shows which one it runs, and a bad release can be rolled back | S | low | Neutral | Negligible (a few bytes on each snapshot file's properties) | Done |
| B24 | Record a deposit's maturity from the Dashboard | Whoever holds fixed deposits: a matured one is recorded from the reminder, with the date, the amount and the account already filled in | S | low | Neutral | None | Done |
| B25 | A maturity date for bonds and bills, looked up for US Treasuries | Whoever holds bonds or treasury bills: they get the same reminder as deposits, and a US Treasury's date comes from its CUSIP | S | low | Neutral | Small, but in synced data | Done |
| B26 | Pay a deposit, bond or bill into its account at maturity, switched on per holding | Whoever holds treasuries or deposits with a linked account: once one matures, the money shows in the account and the holding closes, with nothing to record | M | medium | Neutral | Small, but in synced data | Done |
| B27 | Money lent to people you know | Whoever lends to family or friends without interest and is paid back in parts: what each person still owes is listed, counted in net worth but not as cash, and each repayment takes a few taps | M | low | Neutral | Small, but in synced data | Done |
| B28 | Balance corrections as their own type | Whoever corrects balances to the bank's figure: corrections are labelled, left out of the list unless picked, and never mixed up with money lent in cash or a deposit's payout | M | medium | Small cost | Small, but in synced data | Done |
| B29 | Money lent kept as a record only | Whoever wants to see who owes them, and how much, without counting it as wealth: a tick on the person's account leaves it out of net worth | S | low | Neutral | Negligible, but in synced data | Done |
| B30 | An import review you can trust | Everyone who imports: money in and out, the dates and the balance before and after are shown before anything is saved, and no choice is made for them | M | low | Small cost | None | Done |
| B31 | Imported money the right way round | Whoever imports a card or bank file: spending comes in as spending, proven by the bank's own running balance where the file has one | M | medium | Small cost | None | Done |
| B32 | Broker history into a holding you typed | Whoever typed a holding and then imports it: they choose replace or add, with both totals shown, so nothing doubles | M | medium | Neutral | Negligible (this device only) | Done |
| B33 | An undo that keeps your work | Whoever undoes an import: what they changed since stays, and the app says so | S to M | low | Neutral | Small (this device only) | Done |
| B34 | Import reads files as banks and brokers write them | Whoever has a file with lines above the header, semicolons, CR and DR or European numbers: it reads, or says why not | M | low | Small cost | None | Done |
| B35 | The same rows once, and a quick second import | Everyone who imports each month: the setup is remembered, and no row, account or holding is added twice, across devices too | L | medium | Small cost | Small, but in synced data | Done |
| B36 | Brokers' own words, splits and fees | Whoever imports trades: splits, bonus shares, buybacks and fees come in right | M | low | Neutral | None | Done |
| B37 | Transfers, card payments and corrections in an import | Whoever imports both the bank and the card file: a card payment is one transfer, not spending and income | M to L | medium | Small cost | None: one entry in place of two | Done |
| B38 | Finding import and understanding it | New users: they learn that import exists, where to get the file, and what each choice means | S | none | Neutral | None | Done |
| B39 | Wallet holdings to check | Whoever tracks a wallet: money that is no longer read, wasn't found, or counts twice is asked about | M | medium | Neutral | Small, but in synced data | Done |
| B40 | Allocation by currency | Whoever has money in more than one currency: how much of it is in each | S | none | Neutral | None | Done |

## B01. Undo for deletes, and a confirmation before deleting a holding

**Status.** Partly done (2026-12-25). "Delete holding" always asks first, in the holding's window. The question says how many entries go with it, what the holding is worth now, by how much the balance of a linked account changes, and that it can't be undone. Entries from a file can be imported again, and it says so. For a wallet's holding it says that the next refresh adds it again while the wallet still has it, and that Stop tracking is the way to leave it out. "Delete it" is on the other side than "Delete holding", so a double tap can't delete. When the holding changes while the question is open, also in another tab, the question goes and nothing is deleted. The words are in `P/domain/delete-question.ts`, the question in `P/ui/DeleteHoldingQuestion.tsx`. Tests: `tests/delete-question.test.ts`, and a browser at 320, 390 and 1280 px. Left: the Undo bar, for a transaction, a holding and one entry of a holding, and the retirement scenarios (Load and Delete still don't ask).

**What you get.** After you delete a transaction, a holding or one entry in a holding's history, a bar says "Deleted" with an Undo button for a short time. "Delete holding" asks once first and says how many history entries go with it. Deleting or loading a saved retirement scenario gets the same treatment.

**Why it is worth doing.**
- The Delete button in the transaction form removes the row at once: `P/ui/Expenses.tsx:476-482` and `864-872`, into a hard delete at `P/state/store.ts:500-505`.
- "Delete holding" (`P/ui/Investments.tsx:1509`, handler at `1390-1393`) removes the holding and every buy, sell and valuation under it in one step (`P/state/store.ts:561-580`). There is no question asked.
- The "remove" link on a history entry deletes it at once (`P/ui/Investments.tsx:1467-1475`).
- The only undo in the app today is for CSV imports (`P/state/store.ts:97-100`).
- With sync on, the change is published about 4 seconds later (`src/config.ts:18`), so the newest snapshot loses the rows too.
- In the retirement tool, Load replaces all current inputs and Delete removes a scenario, both without asking (`src/components/retirement/ScenarioPanel.tsx:137-153`).

**What it would take.** A small "last deleted" holder kept in memory by the app shell. Undo writes the same records back through the store. One new store method restores a holding and its events in a single commit. One confirmation dialog for "Delete holding", using the existing dialog. Files: `P/ui/Expenses.tsx`, `P/ui/Investments.tsx`, `P/ui/wallet-refresh.ts`, `P/ui/PortfolioApp.tsx`, `P/state/store.ts`, `src/components/retirement/ScenarioPanel.tsx`. No outside host. Size S.

**Risks and what must not break.** Undo must write back the same ids, so other devices see the same records and not copies. Card auto-pay rows are derived by the app, so undo must pass through the same step that maintains them. A deleted wallet holding already comes back on the next refresh (`P/ui/Investments.tsx:1283`); undo must not create a second one. Undo lives in one tab and ends on reload, and the bar must not suggest otherwise.

**Performance and storage.**
- Performance: Neutral. The deleted records wait in memory until the Undo bar closes. A holding with a long history is a few hundred small records. A delete and an undo inside the 4-second autosave wait (`src/config.ts:18`) lead to one upload at most.
- Storage: None. Nothing is written for undo, and it is gone on reload.
- The question that is built: Neutral. It is worked out only while it is open: 0.6 ms for a holding with 100 of 20,000 entries, 6 ms for one with 5,000 of them. The app's script is 3 kB larger, 1 kB compressed. Nothing is stored.

**Done when.**
- Deleting a transaction and tapping Undo brings back the same row with the same id, category, split and currency fields.
- Deleting a holding with 12 history entries asks first, and Undo restores all 12.
- A snapshot written after delete then undo holds the same records as before the delete.
- A test checks these with expected values worked out by hand, not copied from the code.

**Not included.** A trash that survives a reload. Making deletions carry through a merge (see "Considered and not recommended").

**Depends on.** Nothing.

**Open questions for the owner.** Is Undo alone enough for transactions (fewer taps), or do you also want a confirmation there? How long should Undo stay on screen?

## B02. Backup and storage health shown in the app

**What you get.** Settings shows when a backup file was last downloaded on this device and whether the browser has agreed to keep the app's data. The Dashboard shows one quiet line only when it matters: no backup for a long time on a device with no working sync, or changes on this device that are not yet saved to Drive.

**Why it is worth doing.**
- The app asks the browser for protected storage and throws the answer away (`P/state/PortfolioProvider.tsx:60`). A browser may clear a site's data when the device is short of space, and some phone browsers clear it for sites left unused for weeks, unless protection was granted.
- No "last backup" date is stored anywhere. The backup card has two buttons and no history (`P/ui/Settings.tsx:286-304`).
- The sync pill shows the time of the last folder check, held in memory only (`P/ui/sync-readings.ts:137-149`). It never says "you have changes that are not saved yet".
- On a device without Drive sync, the browser's database is the only copy.

**What it would take.** One device-only setting, written when "Download backup" succeeds. Settings never enter backups or snapshots (`P/state/store.ts:1470-1476`). Read the browser's storage answers and show them in plain words. One notice through the existing notice area in `P/ui/PortfolioApp.tsx`. No outside host. Size S.

**Risks and what must not break.** Nothing new may enter a snapshot or backup file. The line must not nag: one line, dismissible, back after a set number of days. It must not say "safe" when sync is set up but locked or signed out.

**Performance and storage.**
- Performance: Neutral. Two local browser calls at start. No network.
- Storage: Negligible. One date, about 40 bytes, in this device's settings record. That record is kept out of snapshots and backups (`P/state/store.ts:1470-1476`).

**Done when.**
- The last backup date shows after a download and survives a reload.
- With sync off and no backup for the chosen number of days, the line appears; with healthy sync it does not.
- Unsaved changes are shown as such.
- A backup file made before and after this change holds the same collections.

**Not included.** Scheduled backups to disk. A browser cannot write a file without a tap.

**Depends on.** Nothing.

**Open questions for the owner.** After how many days without a backup should the line appear (suggested: 30)? Should it stay silent whenever Drive sync is healthy (suggested: yes)?

## B03. A way back after Replace, Merge or Restore

**Status.** Partly done (2026-12-19). Merge is done: Settings offers Undo merge for the device's last merge, from a copy kept in a separate browser database (`pf-merge-undo`, see `docs/MIGRATION_HISTORY.md`). One copy is kept, not the last few. Left: Replace, Restore and the automatic load at start-up still keep no copy. The merge keeps going if the copy can't be written, and says it can't be undone, instead of stopping as suggested below.

The merge screen also shows, when you tap Show, what the merge does to your money: net worth and each account balance it changes, now and after, with the choices made so far (`P/ui/merge-figures.ts`). It works them out the way the dashboard does, from what the merge will write, card payments it records included. When a currency has no exchange rate, a balance can't be worked out, an investment has a current value on one side of the merge only, or the merge moves money into or out of an investment that has no current value (a buy, opening, adjustment or sale of it, linked to an account or not, such as a fund switch or a deposit settled into an entry or renewed into new deposits; one added or deleted with such trades; a link changed; or the entry a sale is tied to: that money would read as a gain or a loss), it shows no net worth rather than a wrong one. Other investments with no current value are named as left out, with their owner, as the dashboard leaves them out. The figures are worked out again when the day changes, also with the screen left open past midnight. Card auto-pay is worked out until it settles, as the app runs it after the merge.
- Performance: about 0.13 to 0.22 s each time it works them out for 200,000 transactions and 300 holdings on a computer (the higher figure with all 300 linked to an account, without a current value, and about 40,000 trades), more on a phone. Only while the section is open, and 0.3 s after the last change of a choice. The "now" figures are worked out once per review.
- Storage: none. It writes nothing.

**What you get.** Before the app replaces or merges the data on a device, it keeps a copy of what was there. Settings offers "Undo last load", showing the date and exactly what would come back. The last few copies are kept.

**Why it is worth doing.**
- The review dialog itself says rows a snapshot lacks "can't be recovered from the app afterwards" (`P/ui/DiffModal.tsx:232-243`). A comment there says that conflating two cases "cost real data" (`P/ui/DiffModal.tsx:153`).
- The merge dialog tells you to download a backup by hand first because "There's no one-tap undo" (`P/ui/MergeModal.tsx:312`).
- Restoring a backup file replaces all synced data with no copy kept (`P/ui/Settings.tsx:212` and `514`, `P/state/store.ts:1532` and `1644`). The restored data is then published to the shared folder by autosave.
- At startup, a snapshot that only adds records is applied without asking (`P/state/sync-controller.ts:2150-2162`). That is safe by design, yet it is also a load with no way back.

**What it would take.** A device-only store for the copies. I suggest a separate browser database, so the `portfolio` database layout does not change. The copy is made with the existing export code, inside the same step, before the replace or merge is written. "Undo last load" goes through the existing preview and the existing apply path. Files: `P/state/store.ts`, `P/state/sync-controller.ts`, `P/ui/Settings.tsx`, wording in `P/ui/DiffModal.tsx` and `P/ui/MergeModal.tsx`. No outside host. Size M.

**Risks and what must not break.** This sits on the path that overwrites stored data, so it carries your "no data loss" bar.
- The copy must be written and read back before the load starts. If the copy fails, the load stops and says why.
- After an undo, this device holds older data that counts as changed, and autosave would publish it. Other devices would then be offered a Replace that removes rows. Undo must show the same diff and warnings as a restore.
- The device's record of which snapshots it has taken in must go back together with the data. Otherwise the device would claim to include a snapshot whose contents were just undone.
- Copies must never enter a snapshot or a backup file. They roughly double the storage used per copy, so the count is capped.

**Performance and storage.**
- Performance: Small cost. Each Replace, Merge or Restore first exports and writes the full data once. It is the same export a snapshot already does (`P/state/store.ts:1486`), so expect a fraction of a second for a few MB. It happens on loads only, never on an edit or a normal save. If the automatic startup load also takes a copy, that cost lands on each start where another device has published.
- The part that is built (Undo merge): Small cost, at a merge only. One copy is kept, not three, as large as the data, on this device only and never in a snapshot. With 200,000 transactions it is 45 MB of text, about 0.2 s to write as text and 0.2 s to read back (measured on a computer; expect a second or more on a phone). It goes at the next merge, when it is used, or once it can't be used any more. What a merge does to your money is worked out only when you tap Show.
- Storage: Medium, on this device only. Each copy is as large as your data: three copies of 3 MB of data are about 9 MB in IndexedDB. What keeps it down: a limit on the number of copies, an age limit (the import undo log already uses 30 days, `P/state/store.ts:97-100`), the browser's built-in compression (text like this usually shrinks several times over), and never putting copies in snapshots.

**Done when.**
- After each of Replace, Merge and Restore, "Undo last load" returns every synced collection to its earlier contents, record for record. A test builds the expected state independently.
- A failed copy stops the load with a clear message and changes nothing.
- No copy appears in a backup file or snapshot.
- After an undo, the device again treats the undone snapshot as not yet loaded.

**Not included.** Choosing an older Drive snapshot (B16). Undo of single edits (B01 covers deletes).

**Depends on.** Nothing. B16 depends on this.

**Open questions for the owner.** How many copies to keep (suggested: 3)? Should the automatic startup load also take a copy (suggested: yes)? Each copy takes about as much space on the device as your data. Should copies also expire after a set time (suggested: 30 days)?

## B04. Balance per account, with a running-balance view

**Status.** Partly done (2026-12-15). The Accounts screen shows each account's balance in its own currency, hidden until Show balances is tapped, from the same scan as net worth (`scanBalances` in `P/ui/helpers.ts`). What is owed on a card or loan is said in words, and so is one in your favour (BUG-01). The transaction list, filtered to one account, shows that account's balance above its entries, with what it counts besides them: the opening balance, the money its linked investments moved, and the app's interest estimate. Tests: `tests/account-view.test.ts`. Left: a running balance on each row, and opening an account's transactions by tapping it (a tap opens its edit form).

**What you get.** The Accounts list shows each account's balance in its own currency: what is in each bank account, what is owed on each card and loan. Tapping an account opens its transactions with a running balance, so you can compare line by line with a statement.

**Why it is worth doing.**
- Account rows show name, type, currency and owner. No balance (`P/ui/Accounts.tsx:162-174`).
- The Dashboard shows debts as one total (`P/ui/Dashboard.tsx:299-306`). Its "by account / broker" view covers assets only and floors negatives at zero (`P/ui/Dashboard.tsx:102-132`).
- The per-account balances are already computed (`P/domain/networth.ts:122-212`). They feed the net worth figure and the retirement import (`src/utils/portfolioImport.ts:267`) and are shown nowhere.
- Without this, there is no way to notice that the app and the bank disagree. That comparison is how a missed or doubled import gets caught.

**What it would take.** Reuse the existing balance function and expose it per account. Add the balance to the Accounts rows. Opening an account shows the ledger filtered to it, with a running-balance column when exactly one account is selected. Imported rows marked "reports only" appear, labelled as not counted in the balance. Files: `P/ui/Accounts.tsx`, `P/ui/Expenses.tsx`, `P/domain/networth.ts`, `P/domain/transactions.ts`. No outside host. Size M.

**Risks and what must not break.** Read-only. The balances must come from the same function as net worth, so the two can never disagree. Savings interest that the app accrues on the fly must be shown as its own line, or the running balance cannot be explained.

**Performance and storage.**
- Performance: Small cost. The Accounts screen would run the balance pass over all transactions. Today only the Dashboard runs it, and only for open sections (`P/ui/Dashboard.tsx:174-186`). It is one pass per data change while the screen is shown, which should be a few milliseconds for 10,000 rows. The running balance is one more pass over a single account's rows, drawn 25 at a time (`P/ui/Expenses.tsx:53`). If balances are hidden until tapped, the pass waits for the tap.
- The part that is built: Small cost, only while balances are shown. Coming back to Manage takes 148 ms at 200,000 transactions with them shown, against 44 ms with them hidden (measured for B22). Nothing is stored.
- Storage: None. Every figure is derived.

**Done when.**
- The account balances add up to the cash and debt figures on the Dashboard.
- A card shows the amount owed in plain words.
- The last running-balance row equals the account's balance.
- "Reports only" rows do not move the running balance and say so.
- Each figure has a plain explanation reachable by tap.

**Not included.** Ticking rows as "cleared". Checking a statement's closing balance during import.

**Depends on.** Nothing.

**Open questions for the owner.** Dashboard sections stay hidden until opened. Should balances on the Accounts screen be hidden the same way?

## B05. Net worth over time

**Status.** Done (2026-12-31), approved by the owner with a second line for the money put in. The card "Net worth over time" on the Dashboard has both lines, the figures of the month you tap, step buttons, and a table that shows a year at a time. `P/domain/networth-history.ts` works the points out from the records, and the last point is the net worth figure itself. A month in which an investment counts at what was paid for it is dashed, and names the investment. An opening balance counts from its "As of" day, or from the account's first entry if that is earlier. An investment whose cost isn't known (coins read from a wallet, shares entered by quantity only) counts as money put in at its value, so it shows no growth, and the card names it. A month without an exchange rate for one of its currencies, or for the display currency, is a gap that says why. A sale in units takes off its share, or what it brought where part of the investment has no quantity. For coins read from a wallet, a buy or sale dated after the last reading counts in a month that is over. Today such coins count at that reading, as in net worth, and no growth is shown until the wallet is read again. Left as it is: an investment that needs a new value today is out of the last point, as it is out of net worth, and the card names it. The line reaches back 600 months at the most.

**What you get.** A line on the Dashboard with net worth at each month end, back to your first record. Tap a month to see the figure and its split into cash, investments and debts.

**Why it is worth doing.**
- Net worth is shown for today only (`P/ui/Dashboard.tsx:299`).
- The app saves a value per holding per refresh day (`P/domain/prices.ts:19`) and only ever reads the newest (`P/domain/holdings.ts:40-47`). The history is stored and unused.
- The balance function takes a date, but the date only drives interest; it adds up every transaction regardless of date (`P/domain/networth.ts:122-212`).
- The only charts are a donut and a 12-month bar chart (`P/ui/components.tsx:692`, `764`).

**What it would take.** A pure function "net worth at a date": account balances from transactions up to that date, each holding at its latest saved value on or before that date (cost so far when no value exists yet), deposits accrued to that date with the existing rule, converted at that month's rate. Computed only when the section is opened. A line chart that answers to a tap and has a table behind it. Files: `P/domain/networth.ts`, `P/domain/holdings.ts`, `P/ui/Dashboard.tsx`, `P/ui/components.tsx`. No new outside host. It asks `api.frankfurter.dev` for more past rates than today; what is sent stays the same (currency codes and dates). Size M.

**Risks and what must not break.** Read-only, nothing new is stored. The picture has honest limits that the chart must state: before a holding's first saved value it counts at cost, so early gains are understated, and "reports only" imports never moved a balance.

**Performance and storage.**
- Performance: Small cost. One walk through transactions and holding events in date order gives a point at each month end, so the work grows with the number of records, not with records times months. It runs only while the card is open, like the other Dashboard sections, on top of the pass they share. Measured in Node with made-up data over 10 years, in three currencies: about 0.45 s for 200,000 transactions, 300 holdings and 138,000 trades and saved values, where working out today's balances takes 0.6 s; 0.06 s for 10,000 transactions, 45 holdings and 20,000 trades and saved values. When past rates come in, the walk isn't done again, only the conversion (0.01 s) and the figures of the open cards. Past rates are fetched in ranges of up to a year, at most 12 requests per run, one second apart (`P/services/fx-history-service.ts:25-29`). One request asks for all currencies of its year, so ten years are about 10 requests the first time on a device, then one for a month that ended while the app wasn't opened.
- Storage: Small, on this device only. Month-end rates are cached in localStorage (`P/services/fx-history-service.ts:20`): about 180 entries, around 5 KB, for five years and three currencies. Nothing is added to IndexedDB or Drive.

**Done when.**
- The last point equals today's net worth figure.
- One past month matches a figure worked out by hand in a test.
- Months that rest on cost instead of a saved value are marked.
- The chart works by tap and has a text alternative.
- No record is written.

**Not included.** Daily points. Comparison with an index. Storing net worth snapshots.

**Depends on.** B07 for the rate rule. B13 for the tap pattern on charts.

**Open questions for the owner.** None left. Before a holding's first saved value it is shown at cost, and marked.

## B06. Spending answers: parent categories, any period, comparisons

**What you get.** In the category breakdown: subcategories add up under their parent and open on tap. You choose a month, a year or a custom range. Each line shows the change against the previous period. Tapping a category opens its transactions.

**Why it is worth doing.**
- The breakdown offers a year or "All years" and nothing else (`P/ui/Dashboard.tsx:527-563`).
- Totals are grouped by the lowest-level category only (`P/domain/transactions.ts:216-238`). With "Food > Groceries" and "Food > Eating out" there is no figure for Food.
- The rows cannot be tapped (`P/ui/Dashboard.tsx:589-607`).
- The monthly chart shows income against expenses for 12 months (`P/ui/components.tsx:778`) and says nothing about categories.
- The ledger already has date ranges and person filters (commits `807a9cb`, `b8f793e`), so the pieces exist. The breakdown does not use them.

**What it would take.** Add a parent rollup to the category totals. Reuse the ledger's date-range control. A hand-off that opens the ledger with a category and period already set. Files: `P/domain/transactions.ts`, `P/ui/Dashboard.tsx`, `P/ui/PortfolioApp.tsx`, `P/ui/Expenses.tsx`. No outside host. Size M.

**Risks and what must not break.** Read-only. The breakdown and the ledger must use one function, so a category's total equals the ledger total after the tap. "Uncategorised" must stay visible.

**Performance and storage.**
- Performance: Small cost. One pass over the chosen period and one over the comparison period, where today there is one pass over a year (`P/ui/Dashboard.tsx:537-547`). Only while the section is open.
- Storage: None.

**Done when.**
- A parent's total equals its children plus its own direct entries.
- Tapping a category opens the ledger showing the same total.
- The change against the previous period shows as an amount and a percentage.
- Each control and figure has a plain explanation.

**Not included.** Budgets (see "Considered and not recommended"). A chart per category over time.

**Depends on.** B07.

**Open questions for the owner.** Which comparison matters more to you: the previous month, or the same month last year?

## B07. One exchange-rate rule for every total

**Status.** Done (2026-12-31), approved by the owner. The monthly chart, the category list, "This month" and the totals above the ledger convert each entry, and each credit of estimated interest, at the rate of its own day (`ownDayRates` in `P/domain/fx-history.ts`). An ⓘ at each says so. A day whose saved rates lack a currency goes by the last rate of up to 6 days before (BUG-147). An entry without a rate for its currency by then, or for the display currency, is left out, and the total names the currency. Left at today's rate: the order of the ledger by amount, which says so, and what recurring payments come to in an average month.

**What you get.** Every spending and income total converts each transaction at the rate of its own day. A past month's total stops moving when today's rate moves, and two figures for the same period agree.

**Why it is worth doing.**
- The monthly chart uses own-day rates, and its comment explains why: today's refresh "must not retroactively re-price last January's bar" (`P/domain/transactions.ts:186-196`, `P/ui/Dashboard.tsx:211-217`).
- The category breakdown uses today's rates (`P/ui/Dashboard.tsx:537-547`, `P/domain/transactions.ts:216-238`).
- The ledger totals use today's rates too (`P/ui/Expenses.tsx:164-173`, `P/domain/transactions.ts:248-259`).
- So for one year, the bars and the category list can add up to different amounts whenever an account is not in the display currency.
- You asked for own-day rates on investment returns (commit `a411111`). This applies the same rule to spending.

**What it would take.** The two total functions take a "rate for this date" lookup, as the monthly one does. The callers pass the existing lookup. Files: `P/domain/transactions.ts`, `P/ui/Dashboard.tsx`, `P/ui/Expenses.tsx`. No new outside host. Size S.

**Risks and what must not break.** No stored data changes. Past totals for accounts in another currency will shift once, to the correct figure. An admitted limit remains: on a fresh device, dates older than the oldest saved rate use a recent one (`P/ui/helpers.ts:134-139`).

**Performance and storage.**
- Performance: Improves. No converted table is made any more: an amount is converted straight from the saved rates of its day, so a day that has all its rates needs no memory for it. Only a day that lacks a currency in use gets a table of its own, about 4 KB, for as long as the screen is open: under 1 MB when one currency is missing on one day of each month for ten years, and 8 MB when five are missing on every other day. Measured in Node with ten years of daily rates and 200,000 entries: the monthly chart takes 0.06 s where it took 1.9 s, the ledger totals 0.04 s where they took 0.01 s, and the category list 0.05 s. With 10,000 entries: 3 ms, 2 ms and 3 ms, where the chart took about 100 ms. No new network requests.
- Storage: None. It reads the rates this device already keeps.

**Done when.**
- For a fixed data set, the year's category totals, monthly bars and ledger total agree.
- Changing today's rate does not change a past month.
- A test uses hand-computed expected values.

**Not included.** Per-holding return in the display currency, which the code lists as a later step (`P/domain/holdings.ts:4-5`).

**Depends on.** Nothing.

**Open questions for the owner.** None, beyond accepting the one-time shift in past totals.

## B08. Import that remembers each bank and suggests categories

**Status.** Partly done (2026-12-23). Parts 1 and 3 were built in B35 and part 4 in B34. What stays here is part 2, the category suggestions.

**What you get.** The second time you import a file from the same bank, the columns, date format and account are already set. Each row comes with a suggested category, based on how you categorised similar descriptions before, and you review them before saving. Rows that look like something you already entered by hand are flagged.

**Why it is worth doing.**
- The import starts on the first account in the list (`P/ui/ImportTransactions.tsx:97`) and with "reports only" switched on (`:105`).
- Only value spellings are remembered (`P/ui/ImportTransactions.tsx:288`, `304`, `635`). The column choices, amount style and date format are picked again every time.
- That memory is device-only (`P/state/store.ts:1470-1476`), so what the laptop learned is unknown to the phone.
- No rule or learning sets a category.
- Duplicate detection compares the exact text of imported rows (`P/domain/import/transactions.ts:372-384`, `657`). A row you typed in by hand is never compared.
- The reader accepts commas only (`src/lib/util/csv.ts:47`).

**What it would take.** Four parts that can ship separately:
1. A saved profile per bank, recognised by the file's column names.
2. Category suggestions from your own earlier transactions with matching words. A pure function on the device. No outside service.
3. A "looks like an existing row" flag in the preview (same account, same amount, date within a few days).
4. Accept semicolon and tab separated files, and skip the lines some banks print above the header.

Files: `P/ui/ImportTransactions.tsx`, `P/domain/import/transactions.ts`, `P/domain/import/common.ts`, `src/lib/util/csv.ts`, `P/model/types.ts`. Size M for parts 1 to 3, S more for part 4.

**Risks and what must not break.** A suggestion is never saved without the review step. The duplicate flag is advice only and never skips a row by itself. "Undo import" must keep removing exactly one batch. Kept device-only, the profiles touch no synced data. Sharing them across devices needs a new synced collection, which raises the risk to medium.

**Performance and storage.**
- Performance: Small cost, at import time only. Suggestions need a word index over earlier transactions, built once when the import screen opens, then one lookup per imported row. Compared row against row, 200 new rows and 10,000 old ones are 2 million comparisons, so the index is what keeps this light. The duplicate flag needs the same kind of index by account and amount.
- The parts that are built: Small cost, at an import only. Matching 20,000 rows with 20,000 entries takes 200 ms and reading them 30 ms (measured in Node, see B34 and B35). A remembered file takes under 1 KB on this device, for 30 of them at most, and nothing is synced for it. An entry that was matched carries the file's row, 60 to 230 bytes, in every snapshot.
- Storage, kept per device: Small. A bank profile is about 0.5 KB in this device's settings. Category suggestions are worked out from existing transactions and store nothing.
- Storage, synced: Small, but paid in every snapshot. Five profiles are about 3 KB per snapshot, which is about 3 MB across a full folder of 1,000 snapshots.

**Done when.**
- Importing the same bank's file a second time needs no re-mapping.
- On one of your real past files, an agreed share of rows gets the category you gave similar rows before.
- Likely duplicates of hand-entered rows are listed before saving.
- "Undo import" still removes exactly that batch.

**Not included.** PDF or spreadsheet statements. Bank connections.

**Depends on.** Nothing. Works well with B09.

**Open questions for the owner.** Should bank profiles and category learning follow you to other devices (medium risk) or stay per device (low)? Imports leave out transfers on purpose today (`P/domain/import/transactions.ts:42`). Do you want card payments and moves between your own accounts offered as transfers?

## B09. Change several transactions at once

**What you get.** A "Select" mode in the ledger. Tick rows, or take everything in the current filter, then set the category, account or person for all of them, or delete them, in one step with Undo.

**Why it is worth doing.**
- The ledger edits one row at a time; there is no multi-select in `P/ui/Expenses.tsx`.
- It shows 25 rows per page (`P/ui/Expenses.tsx:53`). After importing a statement without categories, each row is an open, edit and save.

**What it would take.** Selection state in the ledger. One store method that updates many transactions in a single commit, so sync publishes once. Undo from B01. The entry point goes into the existing toolbar, with no new permanent button. Files: `P/ui/Expenses.tsx`, `P/state/store.ts`. No outside host. Size M.

**Risks and what must not break.** One commit that touches many rows must apply fully or not at all. Rows the app manages itself (card auto-pay, deposit settlements) must not be selectable.

**Performance and storage.**
- Performance: Improves. Forty rows changed one at a time are 40 commits and, when the edits are more than 4 seconds apart, up to 40 uploads of the whole document (`src/config.ts:18`, `src/lib/sync/engine.ts:66-88`). One bulk change is one commit (`P/state/store.ts:300-324`) and one upload.
- Storage: None. Rows are changed in place.

**Done when.**
- 40 selected rows change category in one action and one stored commit.
- Undo restores all 40.
- App-managed rows cannot be selected.
- Totals update at once.

**Not included.** Editing amounts or dates in bulk.

**Depends on.** B01.

**Open questions for the owner.** Is "set category" enough for a first version?

## B10. Faster entry on a phone

**What you get.** A new transaction starts with the account and person you used last on this device. An existing transaction has "Duplicate". The search box finds amounts, category names and account names as well as notes.

**Why it is worth doing.**
- A new transaction always starts on the first account in the list (`P/ui/Expenses.tsx:502`).
- Search looks at the note only (`P/domain/transactions.ts:87`; the box says "Search notes" at `P/ui/Expenses.tsx:282`).
- There is no way to copy a transaction.

**What it would take.** Last-used values kept as a device-only setting. "Duplicate" inside the edit form, so the list gains no button. A wider text match. Files: `P/ui/Expenses.tsx`, `P/domain/transactions.ts`. No outside host. Size S.

**Risks and what must not break.** One device-only setting. No synced data changes. A duplicate must get a new id and must not copy app-managed links.

**Performance and storage.**
- Performance: Neutral. The wider search checks three more short fields per row, next to the note check done today (`P/domain/transactions.ts:87`). The ledger already filters at low priority (`P/ui/Expenses.tsx:143-147`).
- Storage: Negligible. Two ids, about 100 bytes, in this device's settings. A duplicated transaction is an ordinary transaction of about 0.3 KB.

**Done when.**
- The form opens on the last-used account and person.
- "Duplicate" opens a filled form that saves as a new row.
- Typing an amount or a category name finds matching rows.

**Not included.** Templates and repeating entries (B21).

**Depends on.** Nothing.

**Open questions for the owner.** Should a duplicate take today's date or keep the original date?

## B11. Holdings: how old each value is, plus figures the app already computes

**Status.** Done (2026-12-22), approved by the owner with the automatic refresh at most once in 30 days, together with BUG-20 and BUG-22.

**What you get.**
- Each holding's card says where its value came from and its date: "Price of", "Wallet read on", "Value typed for" or "Interest worked out to". A value is marked old, in amber with its age in days, after 7 days for a holding a refresh can value (a wallet holding while an account reads its wallet, or a ticker with a price source, every unit recorded and some still held) and after 90 days for one valued by hand. A deposit's worked-out value is never old. The limits are `PRICES` in `src/config.ts`.
- A refresh that finds the value it would save already shown saves nothing. This device notes when it checked, and the card then reads "unchanged on" that day, counting the age from it. The note counts only for the value as it was then: once that value is edited, or a newer one is saved, the card counts from the value's own date again. The note stays on this device: another device still counts from the value's own date.
- When a refresh can't read a holding, the card keeps the reason ("Last refresh: ...") until a later refresh reads it or a newer value is saved or edited (on any device), and the detail view says "Last price refresh: ...". The reason is kept on this device, so it outlasts a reload. That covers the quiet refresh after an edit, whose errors were thrown away before. Today's value kept because it was typed or edited by hand today is not a failure and shows no reason. A holding sold out or paid out at maturity isn't asked for, and a reason kept from before it was isn't shown.
- The badge uses the Dashboard's words (exact, estimate, value-only, needs value) instead of the raw "cost-estimate".
- The detail view adds a Figures block with one ⓘ (a 44 px tap target): value as of (date, then its source on its own line, unchanged on, how old), units held, price per unit, average buy price, gain, the gain split into "from the price" and "paid out" (when there are dividends or interest), and held since. When part of a holding tracked in units was entered as an amount with no units, units held and the price per unit read "not known" (counting only the units recorded would show a wrong figure), and so does the average buy price when a buy or the opening has a cost but no units. The gain shows where the top row counts a return: not for a settled deposit with no sale on record, or a holding no longer tracked. An old value says "tap Refresh prices" only when a refresh can value it, else "add a new value". In the history, a saved price shows its price per unit. A price under 1 keeps four significant figures, so a token at 0.0000001234 doesn't read 0.00.
- A value typed for today, or today's refresh value edited by hand, is kept while it counts: a refresh skips the holding and says so. Once something recorded after a typed value means it no longer counts, a refresh writes today's value beside it, as it did before. The refresh's own record edited by hand is never written over; when it no longer counts, the refresh says so as a failure.
- When a value no longer counts though it is dated on or after every record, the card and the detail say so under the dash: "The value of D no longer counts: a buy was recorded after it. Add a new value." That is a buy, sale, dividend, adjustment or opening saved later the same day (a buy saved with the form's default date, say), or a buy or sale dated earlier (BUG-22). Correcting an opening's cost, date or quantity leaves a typed value, unless the opening is dated the value's own day. The refresh's own "no longer counts" isn't said again under that line. The import preview reads the records it adds as recorded last, as applying them does, so it shows the dash too, with a warning.
- The Refresh banner reads "Updated N · M unchanged · skipped K".
- The transaction form warns when the date is after today: a value then is the one shown until that day and a refresh won't replace it; a buy, sale or dividend then leaves the holding at "needs value" until that day.
- Prices refresh by themselves when the app opens, if a holding that a refresh can value (held today, counting a payout at maturity) hasn't been read for 30 days (on any device, or found unchanged on this one) and no full refresh that read anything ran on this device in that time, and none was tried on this device today. One holding read after its records changed doesn't hold the others off: only a refresh of every holding counts as this device's last refresh. A holding whose price never comes is tried again once in 30 days when the refresh reads anything else; when it reads nothing at all (offline, or the only such holding has no price), it tries again at the next day's first opening. With only wallets, it runs when no full refresh ran here for 30 days; a wallet read that answered in full counts as one, even with nothing tracked to read. It runs only once a look at the shared folder (on opening, after unlocking or Reconnect, or on coming back after 10 minutes or more away) found nothing new or loaded it, or when there is no folder: not when the folder couldn't be read, a review is waiting or the vault is locked. It reads what the button reads. A Google Sheet price that needs Google signed in again is skipped without a sign-in window, with the reason on the holding. It never makes the Google price sheet: on a device with none yet those holdings don't make it due, and when they are read with others they are skipped with "this device has no price sheet yet, tap Refresh prices to make one" (or "...was deleted, ... to make a new one"). If storage can't keep this device's record (full or blocked), the open tab still knows it tried today. The Investments screen then shows one line: "Prices were refreshed by themselves on D, as some hadn't been for 30 days: N updated, M unchanged, K not refreshed (the reason is on each one)", or why it failed, followed by what the wallet read had to say (holdings it added, services it couldn't read, notes such as a share token another position already counts). The line stays on this device until dismissed. The Refresh prices button is unchanged.

**Why it was worth doing.**
- A value of any age counted as current, and no date was shown on the cards.
- Refresh was a manual button only, and the quiet refresh after an edit discarded its errors.
- Gain, income and units held were computed but not shown; the detail view showed value, invested and return only.
- A value typed in for today lost to the next refresh, because the later record wins.
- The quality badge printed a raw word on this screen and a friendly label on the Dashboard.
- Every refresh saved a value for every holding, changed or not (about 0.25 KB each, in synced data).

**What it took.**
- `P/domain/marks.ts`: the markers of a refresh's values (`AUTO_VALUATION_NOTE`, `WALLET_VALUATION_NOTE`, `autoValuationId`, `isAutoMark`, moved from `prices.ts`) and `isPricedMark` (a refresh's value with its price).
- `P/domain/prices.ts`: `EDITED_TODAY`, `ENTERED_TODAY` and `KEPT_TODAY`, the reasons a refresh keeps today's own value; `refreshTarget` picks the record a refresh writes to on a day, or the reason it can't (today's value typed by hand while it is the one shown and counts; the refresh's own record edited by hand, `OVERTAKEN_TODAY` once it no longer counts; a value or a buy, sale, dividend, opening or adjustment dated after the day, naming its date; a later refresh value is written over, its id and date kept). `shownAlready` compares the amount with the value shown, to the cent. `buildValuations` uses both and returns `unchanged`. `P/domain/wallets.ts` does the same for wallets (a holding read at 0 with 0 already showing is unchanged), and `P/state/store.ts` checks again inside the write and says which holdings it wrote (`addValuations` with the day and a list it fills, `applyWalletRefresh` returning `written`).
- `P/domain/holdings.ts` (BUG-22): `currentHoldingValue` reads a refresh's value as units held now times its price. On a holding tracked in units it drops a typed value when a buy or sale (with or without units) was recorded after it (not an opening, which is saved anew when its cost, date or quantity is corrected), and a refresh's value when the units held now can't price it and a buy, sale or opening was recorded after it; a deposit's worked-out value, rebuilt on every read, never. `overtakenBy` names the value and the latest record added after it (the same day, or a trade dated earlier), and `overtakenText` (`holding-figures.ts`) is the line the screens show. `shownFailure` there leaves out the refresh's `OVERTAKEN_TODAY` where that line is shown. The import plan (`P/domain/import/holdings.ts`) gives the records it adds a time after every other in its preview.
- `P/domain/holding-figures.ts`: `refreshCanValue` (one rule for the due check, the old limit and the hint; a wallet holding counts while `walletReadsHolding` in `P/domain/wallets.ts` finds an account that reads it), `valueAge` (this device's check counts only when it came after the value was saved or edited), `stillFailing` (a reason counts until a newer value) and `holdingFigures` (`partNoUnits`).
- `P/ui/price-news.ts`: what the screens show about refreshes, and this device's record (`pf-price-checks-v1` in localStorage: the day of the last try, the time of the last full refresh, the time each holding was last read, why and when a refresh last couldn't read one, and the automatic refresh's news until dismissed), read again from storage before each due check so a second tab sees the first one's try, keeping the same object when nothing changed; `lastReads`, `autoRefreshDue`, `afterRun`, `dismissAutoNews`. `P/ui/price-refresh.ts`: `readPrices` (moved from `Investments.tsx`; asks only for holdings still held), `runOutcome` (from what the store really wrote; a wallet line names its holding by id; whether the wallets answered in full; when they can't be read, a reason only for holdings a wallet read would read), `autoRefreshLive` (the holdings the due check goes by), `keepRun`, `autoRefreshMayStart` (the start-up rule), `autoRefresh`. `P/ui/PortfolioApp.tsx` starts it after the start-up look or the look on returning to the app, with a price sheet oracle that may not make a sheet (`create: false`, `NoPriceSheetError` in `src/lib/google/sheets-oracle.ts`).
- `P/ui/Investments.tsx`: the card lines (worked out apart from the per-holding XIRR, so a refresh's record changing doesn't work those out again), the badge, the automatic refresh line and the banner (sharing `WalletNews`), the Figures block, the price per unit in the history, the date warning.
- `src/lib/util/format.ts`: `formatSmallMoney` (four significant figures under 1). `formatDate` and `formatMoney` make their formatter once instead of on every call (checked to give the same text for every day from 2015 to 2030 in seven time zones, and for 18,153 amounts in nine currencies). Without that, the date lines made the Investments screen about 40 ms slower with 300 holdings.

**Risks and what must not break.**
- A value typed by hand is never written over: today's, or one dated later (tests).
- "Any device" for the 30 days is read from each holding's newest saved refresh value's write time, which syncs, this device's checks and its own last full refresh. A refresh on another device that found a price unchanged saves nothing, so this device doesn't know about it and may refresh too; that run saves nothing for prices still unchanged.
- Two devices fall due at the same time. If one refreshes by itself and is closed before its upload (a few seconds), and the other opens later that day and finds nothing newer, it refreshes too. Both write today's value under the same record id with different write times, so the next sync asks about each such holding, even when the amounts match. Nothing is lost: it asks. A later change could let a merge keep the newer of two refresh values for the same day without asking.
- Only a trade recorded after a value overtakes it. Editing an older trade (its units, say) leaves a typed value counting until a newer one is entered, as the date rule did before.
- A same-day record orders by when each was first saved, as before: editing a value typed today after a buy saved later that day doesn't make it count again, and once a refresh has written today's value beside it, the refresh's is the one shown. The line and the history say to add a new value; editing a value that isn't the one shown never changed the figure.
- An older copy of the app shows a refresh's saved amount, not units times its price, and still keeps a typed value after a late trade, so the two copies can show different values for such a holding until it is updated (`docs/MIGRATION_HISTORY.md`).

**Performance and storage.**
- Performance: Neutral on screens, less work per refresh. Measured on the development container (not a phone) in headless Chrome at 390 px, with 200,000 transactions over 10 years, 300 holdings priced from the fund-price site (stubbed), 3,000 trades and 9,000 saved prices. Investments tab: median 177 and 188 ms in two runs, against 184 and 187 ms on the build without this change (the medians move by about 20 ms from run to run on either build). Opening a holding's detail: 94 and 93 ms, against 104 and 98 ms. Refresh prices with nothing changed: 435 to 642 ms, against 653 to 987 ms (that build saved 300 values each time). The automatic refresh sent its 300 requests and finished as the Dashboard appeared; opening took 7.7 to 7.9 s on both builds. Working out whether it is due is one pass over the holding entries on opening.
- Storage: Small, but in synced data. A refresh now saves about 0.25 KB only for a holding whose value changed, so the button writes less than before. The automatic refresh adds at most one run in 30 days without a tap: 40 holdings that all changed are about 10 KB, about 120 KB a year at most. This device's record is not synced: about 67 bytes per holding read (20 KB for 300 holdings) in localStorage, about 100 more per holding a refresh couldn't read (a reason is cut to 300 characters), plus under 1 KB of news until it is dismissed.

**Done when.**
- Domain tests (`tests/holding-values.test.ts`, worked out by hand): BUG-22 for refresh values and typed values; `refreshTarget` for each reason; `buildValuations` (a new price saved, an unchanged one not, to the cent, a typed value today kept, a later refresh value written over, a later typed value skipped); the store's check inside the write; `autoRefreshDue` (20 cases: the 30-day boundary, one holding read recently and another 60 days ago, a partial run, a holding never read, wallets only); `lastReads`; this device's record (bad entries, reasons and news dropped, `afterRun` for a full and a partial run and with reasons, the news kept and dismissed, a second tab's try seen, the same object when nothing changed); `refreshCanValue`; `stillFailing`; `autoRefreshMayStart` for every kind of look and the locked vault; the automatic refresh on a store with a fund paid out at maturity, a fund sold out and a wallet holding no account reads (not due, nothing asked), then with a fund 40 days old added (only it asked, no reasons for the others); a try kept when storage can't save it; no price sheet made by the automatic refresh, a deleted one not made again, and the reason the holding gets; `refreshCanValue` for wallet holdings (read, not read, another account, the other kind of wallet, no longer tracked); a value overtaken by a trade recorded after it (the value and the trade named, the latest recorded one, the line for a buy and a sale, none when it counts or a trade is dated after it, today's typed value and an earlier day's written beside, a deposit's worked-out value counting after a later top-up); a record added later the same day as today's typed value (the line for a buy and a dividend, the refresh writing 110 x 16 = 1,760 and it showing, a buy dated tomorrow named, no line when the order isn't known or it is sold out, the latest recorded of two named under either rule, the refresh's own record edited by hand kept, a failure once it no longer counts, the old reason once edited into a buy, a buy dated tomorrow named before it, and a later refresh value beside it written over, a sold-out holding's typed value kept, a later refresh value beside a typed one written over, a typed value dated tomorrow named whether or not today's counts, a second refresh the same day writing 110 x 17 = 1,870, an adjustment named, no line for a deposit's worked-out value; `shownFailure`); the import preview reading its records as recorded last, with its warning and its words, and none for rows that sell it out or a buy dated after the value; Google Sheet prices counted only on a device with a price sheet; a wallet read in full counting as a refresh, a partial one not, and no offline reason for a wallet holding no wallet reads; `runOutcome` (a planned value the store dropped, today's typed value not a failure, an edited one that no longer counts a failure, two wallet holdings with the same name); `valueAge` (both limits on their boundary, a check after and before the value's date, on its own day, before it was saved, and a value edited after the check, wallet, worked out, no value); `holdingFigures` (units, price, average with fees, gain split, held since from an opening, part with no units from an opening, a buy or a sale, oversold, no cost, units with no cost). BUG-20 for wallets, and a holding read at 0 with 0 showing, in `tests/solana.test.ts`. `formatSmallMoney`. Of 28 mutants of the value rules, 22 of the figures and 94 of the six reviews' fixes, all fail a test (several only after tests were added; one became the same code once incomplete units were ruled out, and that check was removed).
- Checked in a browser at 320 px, 390 px and 1280 px with made-up holdings and the fund-price site stubbed: no automatic refresh when it was tried today; a late sale shows 50 x 15 = 750; ages and badges on the cards; on opening with the try allowed, one request per fund, the line with what it did, a new price saved, an unchanged one not (its card "unchanged on" today), a missing price with its reason on the card, a value typed for tomorrow kept with its date named; no second run when reopened the same day, the line still there until dismissed and gone after, a reason still on its card after a reload; the wallet news on the line; saving a buy reads that holding once without counting as a full refresh; a holding with part of its quantity missing (units "not known", no price per unit or average, its gain, "add a new value", its reason); no gain for a holding no longer tracked; a sold-out fund never asked for, with no reason on its card or in its detail; a wallet holding no account reads, 20 days old and not marked old, with no hint to tap Refresh prices; a holding whose value typed today was overtaken by a buy recorded after it, saying so on its card and in its detail, with the refresh's "no longer counts" not said twice; one with a buy dated today saved after today's value, saying so too, its "needs value" badge on one line next to a long name at 320 px; the button then gives "Updated 0 · 2 unchanged · skipped 3"; the detail figures (units 50, ₹16.00, average ₹10.00, gain +₹400.00, held since) and the price per unit in the history; the date warnings; 44 px dismiss button and ⓘ, the source on its own line, and nothing scrolls sideways. Thirty-six mutants of the screens (no age line, never old, not amber, this device's checks ignored, no reason on the card, the raw badge, no automatic line, no unchanged count, no date warning, no Figures block, no price per unit in the history, the automatic refresh never started or started only with a folder, the try, the run, the checks or the dismissal not kept, the average without fees, one holding counted as a full refresh, the gain always shown, the hint by ticker alone, units guessed, reasons not reloaded, no wallet news on the line, a small ⓘ, the source inline, a reason on a sold-out card or in its detail, a wallet holding's age or hint not asking whether an account reads it, a sold-out fund asked for, no "no longer counts" line on the card or in the detail, the refresh's reason said twice on the card or in the detail, the badge wrapping) each fail it.
- Nothing stored changes shape (`docs/MIGRATION_HISTORY.md`).

**Not included.** A value-over-time chart per holding. Searching for a fund by name. Keeping the fund price's own date (the value is dated the day it was read).

## B12. Plain-language explanations across the Portfolio screens

**Status.** Partly done (2026-12-22). The shared ⓘ control (`InfoTip` in `P/ui/components.tsx`) is there and opens on tap. The screens and dialogs built or changed since then use it: accounts, interest terms, balance corrections, money lent, settling a deposit, the merge review, and parts of Investments, Transactions and Settings. Left: most Dashboard sections, the written list of figures, and what shows only on a mouse hover, for example the exact amounts behind the rounded Investments totals, the reason an auto-pay row can't be edited, and the details of the sync status at the top.

**What you get.** Every figure, section and input in Portfolio opens a short explanation on tap, as the retirement calculator already does. A word means the same thing on every screen.

**Why it is worth doing.**
- The tap-to-explain control exists only in the retirement tool (`src/components/retirement/ui.tsx` and the retirement sections that use it).
- Portfolio puts explanations in hover text, which a phone cannot show: the stat cards (`P/ui/components.tsx:669`, used at `P/ui/Investments.tsx:505`, `511`, `521`), badges (`P/ui/components.tsx:389`), the sync pill (`P/ui/PortfolioApp.tsx:51`), auto-pay rows (`P/ui/Expenses.tsx:402`).
- Your standing rule is that every input, section and result has an accurate explanation readable on a phone. Portfolio does not meet it yet.

**What it would take.** Move the control to a shared place. Go through the Portfolio screens one by one, write each text, and remove information that exists only as hover text. Mostly writing and checking. Files: `P/ui/components.tsx` and the Portfolio screens. No outside host. Size M.

**Risks and what must not break.** No data risk. A wrong explanation is worse than none, so each text is checked against the calculation it describes. One small marker per figure, no extra buttons.

**Performance and storage.**
- Performance: Neutral. The explanations are text in the app's code, a few KB once compressed. They are fetched once and then served from the browser's cached copy of the app. That holds for the part that is built too: a text is drawn only while its ⓘ is open (read in the code, not measured).
- Storage: None.

**Done when.**
- A written list of Portfolio figures exists, and each one has an explanation reachable by tap and by keyboard.
- No information is available only on hover.

**Not included.** A help page or tour.

**Depends on.** Nothing. B04, B05, B06 and B11 add figures that need the same treatment.

**Open questions for the owner.** Do you want to review the wording screen by screen before it ships?

## B13. Phone navigation, dialogs and charts

**Status.** Partly done (2026-12-19). A tap on a month in the income and expense chart shows its figures, and a dialog's close button has a name and a 44 px target. Since v1.2.0 every dialog has its role, closes with Escape and keeps the Tab key inside, and in the two import wizards Back goes a step back and leaving asks first. Left: the Back button everywhere else, a tap outside any other half-filled form, a tap on the donut chart, and the numbers behind the charts for screen readers.

**What you get.** The phone's Back button closes the open dialog, or returns to the previous tab, and no longer leaves the app. A tap outside a half-filled form does not throw the form away. Charts show their figures on tap and have a list of numbers behind them for screen readers.

**Why it is worth doing.**
- The current tab lives in memory (`P/ui/PortfolioApp.tsx:174`) and the app writes no browser history, so Back exits. The app always opens on Portfolio (`src/App.tsx:8`).
- Any tap on the dimmed area closes a dialog (`P/ui/components.tsx:631`). That includes the import mapping and the transaction form.
- The dialog has no dialog role, no Escape key, and a close button with no name for screen readers (`P/ui/components.tsx:573-643`).
- The donut and bar charts reveal figures on mouse hover only (`P/ui/components.tsx:728`, `813`). The Dashboard tells phone users to "hover a month for the figures" (`P/ui/Dashboard.tsx:469`).

**What it would take.** A small history layer for tabs and dialogs. Dialog fixes in one shared component: role, name, Escape, focus returning to where it was, and a "discard changes?" question only when a form has been edited. Tap support and a hidden table for the two charts. Files: `P/ui/PortfolioApp.tsx`, `src/App.tsx`, `P/ui/components.tsx`. No outside host. Size M.

**Risks and what must not break.** No data risk. Back handling must not trap anyone in the app, and must not disturb the Google sign-in window. Dashboard sections must still start closed.

**Performance and storage.**
- Performance: Neutral. History entries live in the browser and involve no data work. The table behind each chart is a few dozen rows. The part that is built is one listener for keys in an open dialog and one for Back in an open import, and stores nothing (read in the code, not measured).
- Storage: Negligible. Only if the app reopens on the last tab: one short value on this device. Otherwise None.

**Done when.**
- Back closes a dialog, then returns to the previous tab, then leaves.
- An edited form survives a tap outside it.
- Each chart figure can be reached by tap and read by a screen reader.
- Every dialog can be closed from the keyboard.

**Not included.** A redesign of the tab bar.

**Depends on.** Nothing.

**Open questions for the owner.** Should the app reopen on the tab you used last, or always on the Dashboard?

## B14. Safer releases: tests before deploy, and a "new version" prompt

**Status.** Done (2026-12-19), approved by the owner together with B23.

**What you get.** A release that fails the type-check, the lint or the tests does not reach anyone's device. A copy left open across a release shows "Version 1.1.0 of the app is ready" at the top, with Reload and Later. Later hides it until another version comes out, and Settings, App version keeps the Reload. The app never reloads by itself. The installed app and the browser tab show the app's own icon.

**Why it is worth doing.**
- The deploy job installs, builds and publishes (`.github/workflows/deploy.yml:25-28`). It never runs the 14 test files behind `npm test` (`package.json:10`).
- Every device loads the same build the next time it opens, so one bad push reaches the whole household.
- The project's own notes say an old open tab gets no "reload to continue" prompt after a release (`docs/MIGRATION_HISTORY.md:122-128`).
- The service worker takes over at once and never tells the page (`public/sw.js:25`, `35`).
- The home-screen icon is still the build tool's sample icon (`public/manifest.webmanifest:12`).

**What it took.**
- `.github/workflows/deploy.yml` runs the gate (type-check, lint, tests) before the build, on release tags only (B23).
- The build writes its version and build time into `public/sw.js` (`vite.config.ts`, `src/lib/release.ts`), so each release's worker is a different file and the browser installs it when it next checks. Once it has taken over, the new worker tells every open page which build now serves it, and a page that starts under a worker asks it the same, so a page the browser loaded from its cache or the offline copy hears too. A page offers only a build of another version made after its own (`src/lib/release.ts`, `otherRelease`): a new page that opens while the old worker is still in charge hears of an older build and offers nothing. Each deploy builds afresh, so a rollback to an older version is still the later build and is offered. A build of the page's own version made after the offer takes it back (a rollback to this version), and nothing older than the offer can undo it (`src/lib/app-update.ts`, `src/components/UpdateNotice.tsx`).
- The notice sits above both tabs (`src/App.tsx`), not in the Portfolio notice area, so a copy left on the retirement calculator gets it too.
- An open page asks the browser to check for a release when it comes back into view, at most once every ten minutes. Without that, a phone that keeps the app open for days would hear of a release only on a reload.
- An icon drawn for the app: a white rising line on a blue rounded square (`public/icon.svg`), and PNGs rendered from it for phones (192 and 512, a 512 with room for round masks, and 180 for an iPhone home screen). The build tool's sample icon is gone.
- The local `npm run deploy` script and its `gh-pages` package are removed: it published whatever was on the computer, untested and untagged.

**Risks and what must not break.** No stored data is touched (the version on sync files is B23). The page never reloads by itself: the notice's Reload is the only caller (`tests/release.test.ts` checks the worker's message, the page's wiring and the ten-minute rule). Copies from before 1.0.0 have no listener, so they get no prompt, as before, and pick up the new release on their next load. The cache name is the same in every release, so a page still open on an older one keeps finding its own files. A passing test run is a floor, not proof, since tests here have agreed with wrong code before.

**Performance and storage.**
- Performance: Neutral for the app. One small request to the app's own site when the app comes back into view, at most every ten minutes, and none while it stays out of view. It is the same check the browser makes on every load. A release takes about two minutes longer for the gate (measured on the development container).
- Storage: None for your data. The icons add about 36 KB to the browser's cached copy of the app. That copy keeps the files of every past release: it grew from 1.33 to 2.58 MB with one update (measured) and is never cleared. A release that met a website in trouble could also spoil it, up to 1.2.0 (BUG-142 in `docs/BUGS.md`).

**Done when.**
- A failing step stops the deploy: the gate runs before the build and the publish step.
- A copy open across a release shows the prompt and reloads only on tap (checked in a browser: version 1.0.0 open, 1.0.1 built into the same site, the tab brought back into view).
- The installed app shows its own icon.

**Known limit.** Offline, a page can start from the older copy the browser kept, when the new release's worker could not store the new page as it installed. The notice then offers Reload, and a reload while still offline brings the same older page back. Online, Reload loads the new release.

**Not included.** Preview builds. Automatic rollback (a rollback by hand is in B23).

**Depends on.** Nothing.

**Open questions for the owner.** None.

## B15. "Re-pick folder" with the same safeguards as changing account

**What you get.** Changing the sync folder first checks that this device has saved and loaded everything, shows what will change, asks you to confirm, and leaves a note for your other devices. This is what "Use a different Google account" already does.

**Why it is worth doing.**
- "Re-pick folder" switches folder in one step (`P/ui/Settings.tsx:344-358`, `P/state/sync-controller.ts:1340-1370`).
- The change-account path refuses when the device is locked, signed out, behind, or holding unsaved changes (`P/state/sync-controller.ts:1443-1475`), then leaves a note and looks at the new place (`1518-1553`).
- Without those checks, changes not yet saved to the old folder stay on this device only, and the other devices keep syncing to the old folder with no hint that this one moved.

**What it would take.** Send the folder change through the same readiness check and the same confirmation dialog. Extend the move note to describe a folder change. Files: `P/state/sync-controller.ts`, `P/ui/Settings.tsx`, `P/ui/AccountSwitchModal.tsx`, `src/lib/google/drive-provider.ts`, `P/ui/sync-readings.ts`. No new outside host. Size S.

**Risks and what must not break.** This is sync orchestration, so medium. Nothing in Drive may be deleted. A device must not get stuck: keep the "continue anyway" way out that the account dialog has. A changed note format must be ignored safely by a tab still running the old build. The uncommitted Google reconnect work touches the same files, so this goes after it.

**Performance and storage.**
- Performance: Neutral. A folder change costs a few extra Drive requests, once: the readiness check runs a sync (`P/state/sync-controller.ts:1452`), then a note is written and the new folder is read. Normal use is unchanged.
- Storage: Negligible. One note file of about 150 bytes in the old folder per move (`src/lib/google/drive-provider.ts:217-231`), outside snapshots. A note is taken back when its device returns to that folder (`P/state/sync-controller.ts:1562-1573`). Otherwise it stays.

**Done when.**
- With unsaved changes or unloaded snapshots, the folder change stops and says what to do first.
- A confirmed change leaves a note that another device shows.
- Nothing is removed from either folder.
- A test for each refusal reason exists.

**Not included.** Moving old snapshots from one folder to another.

**Depends on.** The Google reconnect work in the working tree being finished.

**Open questions for the owner.** Would you prefer one entry, "Change where this device syncs", covering account and folder, in place of two? That is one button fewer. Should a move note that nobody takes back be removed after a set time (suggested: 90 days)?

## B16. Restore from an earlier Drive snapshot

**What you get.** Settings gains "Earlier versions": the snapshots in the shared folder, by date and device. Pick one, see exactly what would change, and restore it.

**Why it is worth doing.**
- The folder keeps up to 1,000 snapshots (`src/config.ts:9`), yet the app only ever loads the newest (`P/state/sync-controller.ts:2358-2363`).
- The code says of an older snapshot that it "is unreachable through the UI" (`P/ui/DiffModal.tsx:155-158`).
- So the history that could rescue a bad import or delete noticed days later exists and cannot be used.

**What it would take.** List the folder with the existing listing call. Decode a chosen file with the existing reader and key store. Show it through the existing backup preview, with the restore wording. Apply it through the existing path. Files: `P/state/sync-controller.ts`, `P/ui/Settings.tsx`, `src/lib/sync/engine.ts`. No new outside host. Size M.

**Risks and what must not break.** A restore is a deliberate step back that autosave then publishes to every device, so it carries the same warnings as a backup restore and needs B03 to be reversible. A password change keeps the same data key (`src/config.ts:10-16`), so older snapshots should still open. Any file that cannot be opened must be marked as such in the list, not hidden. Each session updates its own file in place (`src/lib/sync/engine.ts:61-88`), so there is one version per session, not one per edit.

**Performance and storage.**
- Performance: Small cost, on demand. Listing the folder is one Drive request for up to 1,000 files (`src/lib/google/drive-provider.ts:139`). Opening an old version downloads one full snapshot, which is several MB of mobile data once the data has grown, and holds a second copy of the data in memory while the difference is shown. Nothing happens until you open the list.
- Storage: None new. It uses snapshots that are already kept. That retention is the largest storage cost the app has today: up to 1,000 full copies in Drive (`src/config.ts:6-9`), so about 3 GB when a snapshot reaches 3 MB.

**Done when.**
- The list shows date, device and whether each snapshot can be opened.
- Choosing one shows the full difference before anything changes.
- After the restore, "Undo last load" brings back the earlier state.
- No file in Drive is changed or deleted by browsing.

**Not included.** Restoring single records from an old snapshot.

**Depends on.** B03.

**Open questions for the owner.** How far back should the list go (suggested: 90 days, with "show all")? The folder keeps up to 1,000 full snapshots. Would you prefer a thinner history, for example every snapshot for 30 days and then one a month? That would change the pruning rule, which is a separate sync change with medium risk.

## B17. Retirement plan that survives a lost device

**What you get.** Your retirement inputs and saved scenarios are no longer tied to one browser. They can be moved to another device and are covered when you back up.

**Why it is worth doing.**
- The plan and its scenarios live in the browser's local storage only (`src/utils/storage.ts:59-60`). The help text says "They are not synced to other devices" (`src/components/retirement/help.ts:23`).
- The backup file holds Portfolio collections only (`P/state/store.ts:1470-1476`).
- Clearing site data or changing phone loses the plan, while Portfolio comes back from Drive.
- The plan notes that the sync engine was built so the calculator "could back up its own config" (`docs/PLAN.md:102`).

**What it would take.** Two routes:
- Route A (size S, risk none): "Export plan" and "Import plan" as a file inside the retirement tool. Nothing in Portfolio changes.
- Route B (size M, risk medium): the plan becomes its own document in the same Drive folder, encrypted with the same password and synced by the same engine. The Portfolio snapshot format stays as it is.

Files for B: `src/utils/storage.ts`, `src/lib/sync/`, `P/state/sync-controller.ts`, `P/ui/Settings.tsx`. No new outside host. The plan would go to your own Drive folder, encrypted when a password is set.

**Risks and what must not break.** Route B adds a second kind of file to the shared folder. Older open tabs and the snapshot count limit must ignore it. Two devices editing the plan need a rule; I suggest choosing one whole plan or the other, never a blend. Route A has no such risks.

**Performance and storage.**
- Route A. Performance: Neutral. Storage: None in the app. The exported file is a few KB wherever you save it.
- Route B. Performance: Small cost. One more small file to list and read at start, and one small upload when the plan changes. The calculator saves to the browser 0.4 seconds after each change (`src/components/retirement_calculator.tsx:77-82`). Uploads to Drive must wait far longer, as Portfolio's do, or typing would cause a stream of uploads.
- Route B. Storage: Small, in Drive. The plan is its own file, so it is not repeated inside every Portfolio snapshot. Each saved scenario holds a full copy of the inputs (`src/components/retirement/ScenarioPanel.tsx:39-47`) and the number of scenarios has no limit, so the file grows with them. Old versions of the plan need their own keep limit.

**Done when.**
- Route A: a plan exported on one device and imported on another gives identical results.
- Route B: a plan edited on the laptop appears on the phone after the usual review, and Portfolio sync behaves exactly as before in its existing tests.

**Not included.** Merging two edited plans field by field.

**Depends on.** Nothing for route A. Route B should follow the Google reconnect work.

**Open questions for the owner.** Everyone who shares the Drive folder would see the plan under route B. Is the plan a household document, or private to one person? That decides the route. Under route B, how many old versions of the plan should Drive keep (suggested: 20), and should the number of saved scenarios have a limit?

## B18. Retirement calculator kept in step with Portfolio

**What you get.** The plan says when its Portfolio figures were brought in. "Update" shows what would change before applying it. The plan offers a monthly spending figure taken from your real expenses, which you can accept or ignore.

**Why it is worth doing.**
- The import copies figures once and keeps no date (`src/components/retirement_calculator.tsx:103-119`). Months later the plan runs on old balances and nothing says so.
- Choosing "replace" on a later import swaps out every bucket, including ones you added by hand (`src/components/retirement_calculator.tsx:115`).
- Monthly spending is typed in, while Portfolio holds the actual figure.
- The project plan lists feeding holdings into the calculator as optional and not done (`docs/PLAN.md:147`).

**What it would take.** Store the import date and the imported figures with the plan. A before-and-after view on update that keeps hand-made buckets. A read-only average of the last 12 months of expenses. Files: `src/components/retirement_calculator.tsx`, `src/components/retirement/PortfolioImportPanel.tsx`, `src/utils/portfolioImport.ts`. No outside host. Size S.

**Risks and what must not break.** Portfolio data is only read. The plan's local storage gains two fields and must still open plans saved before the change.

**Performance and storage.**
- Performance: Neutral. The suggested spending is one pass over a year of transactions when the import panel opens. Applying an update re-runs the projection, as any edit to the plan already does.
- Storage: Negligible. The import date and the imported figures add well under 1 KB to the plan in localStorage. Each saved scenario carries the same fields.

**Done when.**
- The import date is shown and survives a reload.
- "Update" lists each changed bucket and leaves hand-made buckets alone.
- The suggested spending matches a hand-computed average in a test.
- A plan saved before the change still opens.

**Not included.** A live link that changes the plan without a tap.

**Depends on.** Nothing.

**Open questions for the owner.** Which expenses count as living costs for the suggestion: everything, or everything except loan payments and one-off items?

## B19. Export as a spreadsheet file

**What you get.** "Export CSV" for the transactions currently filtered in the ledger, and for holdings with their history. The retirement year-by-year table can be exported the same way.

**Why it is worth doing.**
- The only export is the backup file, which nothing else can open (`P/ui/Settings.tsx:292-304`).
- The retirement year-by-year table is shown in a scroll box with no way to take it out (`src/components/retirement_calculator.tsx:1192-1201`).
- An accountant, or your own spreadsheet, needs rows.

**What it would take.** A CSV writer next to the existing reader in `src/lib/util/csv.ts`. Export entries inside existing menus. Files: `P/ui/Expenses.tsx`, `P/ui/Investments.tsx`, `src/components/retirement_calculator.tsx`. No outside host. Size S.

**Risks and what must not break.** Read-only. The file is not encrypted, and the button's explanation must say so. A file exported here should import back through the existing import without re-mapping.

**Performance and storage.**
- Performance: Neutral. The file is built in memory from the filtered rows at the moment you tap. Ten thousand rows make a file of roughly 1 MB.
- Storage: None in the app. The file goes to your downloads folder.

**Done when.**
- The exported rows match the filtered ledger total.
- The file opens in a spreadsheet with dates and amounts recognised.
- Importing it into an empty copy reproduces the same transactions.

**Not included.** PDF reports. Scheduled exports.

**Depends on.** Nothing.

**Open questions for the owner.** Which columns does your accountant ask for?

## B20. Gains, dividends and interest per financial year

**What you get.** A report per financial year: gain on each sale, split into short and long term, plus dividends and interest from deposits and savings.

**Why it is worth doing.**
- The app lumps sales, dividends and adjustments into one "income" figure, and reports a gain only for a fully sold holding (`P/domain/holdings.ts:398-430`).
- There is no rule for which units a sale uses up, so a part sale has no gain figure.
- Deposit and savings interest is worked out when shown and never recorded (`src/lib/money/interest.ts:1-3`). The money from settling a deposit is kept out of reports (`P/state/store.ts:615-630`).
- The only yearly report is spending by category, by calendar year (`P/ui/Dashboard.tsx:527-563`).

**What it would take.** A cost rule (first bought, first sold, per holding). Long or short term by asset type and holding period. A setting for when the financial year starts. A report screen and a CSV. Files: `P/domain/holdings.ts`, a new report module, `P/ui/`. No outside host. Size L.

**Risks and what must not break.** Nothing stored changes. The danger is a wrong tax figure. The report must show every sale with the purchases it was matched to, so it can be checked, and must call itself a working sheet, not tax advice. Wallet holdings have no cost recorded, and sales entered without units cannot be matched: both must be listed as left out.

**Performance and storage.**
- Performance: Small cost. Opening the report matches sales to purchases, one pass over each holding's buys and sells. Daily saved values are skipped. Interest re-runs the existing estimate per account for the chosen year. All of it runs for one year at a time, when the report is opened.
- Storage: Negligible. One setting for the start of the financial year. The report is derived and never stored.

**Done when.**
- A holding with three purchases and two part sales gives the gains a hand calculation gives.
- The year boundary follows the setting.
- Everything left out is listed with the reason.
- Totals agree with the transactions and events they come from.

**Not included.** Tax owed. Rules that depend on your tax slab.

**Depends on.** B19 for the CSV writer.

**Open questions for the owner.** Which tax years matter: April to March, the calendar year, or both? Is "first bought, first sold" right for your case? Is this for filing, or for a rough view?

## B21. Repeating and upcoming items

**Status.** Partly done (2026-12-28). Step 2 is built for expenses and income of a fixed amount, and the owner chose that the app adds each payment by itself on its due date: weekly, monthly, every three months or yearly, with pause, stop, start again and a new price from a date (`P/domain/recurring.ts`, the store's `saveRecurring` and the methods after it). Stored as in `docs/MIGRATION_HISTORY.md`, "Recurring expenses and income". An entry that looks like a payment (the same amount, or the rule's name) is a question, under Transactions and in an import's review, and the review names a payment that the file should have and doesn't (`P/domain/import/not-in-file.ts`). Tests: `tests/recurring*.test.ts`, `tests/import-recurring.test.ts`, the two random ones in `tests/crash/`, and `e2e/journeys/recurring.spec.ts`. Left, none of it approved:
- Bills with a changing amount: the app would ask for the amount when one is due.
- A price in another currency than the account's.
- Transfers between own accounts, and monthly investments (SIP).
- Reminders before a payment is due, and a forecast of what is coming.
- Step 1, likely repeats found in the history.

**What you get.** A transaction can be marked as repeating: rent, a monthly investment, salary, a subscription. The app adds each payment by itself on its due date, as the owner chose for step 2, and the list under Transactions shows what is next.

**Why it is worth doing.**
- Before step 2 there was no repeating item in the data model.
- The only "coming up" list is for maturing deposits (`P/ui/Dashboard.tsx:254-287`, `src/config.ts:36`).
- Regular items had to be typed in afresh each month.

**What it would take.** Two steps:
- Step 1 (size S to M, risk none): spot likely repeats from history, same category and similar amount about a month apart, and show a read-only "usual monthly items" list with what is still missing this month. No new stored data.
- Step 2 (size L, risk medium): saved schedules as a new synced collection. Built, with payments that are added by themselves instead of a tap for each.

**Risks and what must not break.** Step 2 added a collection to snapshots and to merge, and keeps it in an object store that was there, so that an older copy in the same browser still opens. Step 1 has none of this.

**Performance and storage.**
- Step 1. Performance: Small cost. One grouped pass over the last 12 to 18 months of transactions, when its Dashboard section is opened. Storage: None.
- Step 2. Performance: Small cost. Measured with 200,000 entries and 40 schedules: the pass that adds what is due, also when nothing is, takes about 50 ms more with a year of payments on record and about 200 ms more with five years (110 ms without schedules), and up to 0.3 s more again when files have confirmed several thousand of them. A merge takes 35 to 45% more (0.9 s without). Opening and saving take the same within what differs from run to run. Without a schedule the pass costs nothing more.
- Step 2. Storage: Small, but in synced data. A schedule is about 0.4 KB, and 0.2 KB more for each new price. Thirty schedules are about 12 KB on each device and about 16 KB in every snapshot, so about 16 MB across a full folder of 1,000.

**Done when.**
- Step 1: for a data set with known monthly rent and salary, both are listed and a missing one is flagged.
- Step 2: a schedule made on one device appears on another after sync, and a payment that both add is there once. Checked in `e2e/journeys/recurring.spec.ts`.

**Not included.** Notifications when the app is closed. Forecasting future balances.

**Depends on.** B10 for "Duplicate", which covers part of the need.

**Open questions for the owner.** Would step 1 alone be enough?

## B22. Filters and screen settings kept until the page reloads

**Status.** Done (2026-12-19), asked for by the owner.

**What you get.** What a screen was set to show is still set when you come back to its tab: on Transactions the year, month or date range, types, search, the other filters and whether the Filters panel is open, and the sort order; on Investments the search, filters, Active or Closed and the sort; on Manage "Show balances"; on the Dashboard the sections opened, the owner and kind under By account / broker, and the year of the category breakdown. A reload, or opening the app again, starts every screen afresh, with the Dashboard sections closed and balances hidden.

**Why it was worth doing.**
- A tab's screen is removed when you leave it (`P/ui/PortfolioApp.tsx`, one screen drawn at a time), so every filter went back to its default on each visit.

**What it took.** `P/ui/screen-memory.ts`: a `useState` whose value is also kept in memory under a fixed name, and read back when the screen is drawn again. The four screens use it for the settings above. Forms, dialogs, the item open or being edited, the holding detail's own toggles and "Load more" paging are not kept: they belong to one visit. The Dashboard's link to fixed deposits that are due ("Open Investments to settle or renew") clears the Investments search, filters and Active or Closed first, so a kept setting can't hide the deposits it points at; the sort stays.

**Risks and what must not break.** Nothing is stored or synced. A kept filter can name a person, account or category deleted since; every filter already keeps only the picks that still exist (`P/domain/choice.ts`, `effectiveChoice`), so such a pick drops out instead of hiding everything (`tests/screen-memory.test.ts`).

**Performance and storage.**
- Performance: Small cost. The settings are a map of 17 small entries, written when one changes. The cost is in what stays open: a Dashboard section or Manage's balances kept open are worked out again each time you come back to the tab, where before each visit started closed and paid nothing until a tap. That is the same work as a tap on the eye, so only sections you opened pay it.
- Measured in headless Chrome on the development container (not a phone), with made-up data over 10 years and 300 holdings, median of 7 returns to the tab. Manage with balances shown: 148 ms at 200,000 transactions, against 44 ms with them hidden. Dashboard with Net worth open: 371 ms at 100,000 transactions, against 42 ms with every section closed. The Dashboard could not be measured at 200,000 at first: opening any of its figure sections there blanked the app, with or without this change (BUG-84). Measured again once BUG-84 was fixed (2026-12-20): Dashboard with Net worth open, 737 ms at 200,000 transactions, against 50 ms with every section closed.
- Storage: None. Nothing is written to the database, local storage or Drive.

**Done when.**
- A filter, period, sort, open section or shown balance set on one tab is still set after visiting other tabs (checked in a browser at 390 px and on desktop, against the build before the change, where each went back to its default).
- A reload brings back every default.
- The tests mount a screen's setting for real and fail when a change is not kept (`tests/screen-memory.test.ts`; a mutation check that stops the hook from keeping values fails 6 checks).

**Known limit.** The settings outlive a change of Google account or folder in the same open page, as they outlive a merge or a restore. Picks that no longer exist drop out; shown balances stay shown until the page reloads.

**Not included.** Keeping settings across a reload or between devices.

## B23. Tagged releases, and the version shown in the app

**Status.** Done (2026-12-19), asked for by the owner together with B14. The first release is v1.0.0.

**What you get.**
- A push to `main` no longer reaches anyone. Only a version tag such as v1.0.0, on a commit of `main` whose `package.json` says the same version, is checked, built and published.
- The app shows its version at the top right ("v1.0.0"), and Settings, App version shows it with the time it was built. A development copy says "dev".
- A bad release can be rolled back by running the deploy by hand on an older tag. `AGENTS.md` lists the releases never to roll back past.
- After each push to `main`, Claude asks whether to release it and suggests the version (`AGENTS.md`, Releases).
- Each sync file records the app version that wrote it, for later changes that need to know which version another device runs.

**Why it was worth doing.**
- Every push to `main` went live on every device at its next open (`.github/workflows/deploy.yml` before this change). Work pushed half done reached the household.
- Nothing on screen said which build a device ran, so "is the phone updated yet?" had no answer.
- A planned data change (a type of its own for balance corrections) needs to know whether every device runs a version that understands it.

**What it took.**
- `package.json` version 1.0.0. The build puts the version and build time into the page (`vite.config.ts`, `src/version.ts`).
- `.github/workflows/deploy.yml` runs on `v*` tags and by hand. It refuses a branch, a tag that isn't `v` and three numbers, a tag that doesn't match `package.json`, and a commit that isn't on `main`, and runs one deploy at a time.
- The label (`src/components/UpdateNotice.tsx`, `src/App.tsx`) and the App version card (`P/ui/Settings.tsx`).
- `appVersion` on each snapshot file (`src/lib/sync/engine.ts`, `src/lib/google/drive-provider.ts`, `P/state/sync-controller.ts`), recorded in `docs/MIGRATION_HISTORY.md`.
- `AGENTS.md` Releases.

**Risks and what must not break.** Sync: the new file property is optional, read back only in the form the app writes, and never asked for by older copies (`tests/release.test.ts` lists files with it, without it and with junk in it). A tag that doesn't match `package.json` is refused, so the label can't disagree with the release. Rolling back past a data change is the one dangerous move; the list in `AGENTS.md` is the guard, and it is a rule, not a check.

**Performance and storage.**
- Performance: Neutral. Nothing new runs while the app is used; the label is a constant.
- Storage: Negligible. About 20 bytes in each snapshot file's properties in Drive, outside the snapshot's contents.

**Done when.**
- A tag deploys and a push to `main` doesn't (the workflow's trigger).
- The tag check refuses a branch run, a tag of another form (v1.0.0-rc1, v1.0), a wrong version and a commit off `main` (checked by running the workflow's check step on this repo's history: a tag on `main` passed; the others were refused).
- The label shows the release at 390 px and on desktop without crowding the tab buttons. Measured at 320 px: 9 px clear of the Retirement button even for a version as long as v1.10.12.

**Not included.** A changelog in the app. Showing other devices' versions in the app (the data is there for it now).

## B24. Record a deposit's maturity from the Dashboard

**Status.** Done (2026-12-20), asked for by the owner.

**What you get.** In the Dashboard's list of fixed deposits that matured or mature soon, each one on or after its maturity date has a Record maturity button. It opens the Settle dialog with the maturity date, the value on that date and the account the money goes to already filled in: the account the deposit is linked to on that date, otherwise the account it is held in if money can be paid into it, otherwise the first such account by name (in another currency, at that day's rate). You check it, change what differs (tax the bank kept, or Renewed instead of Withdrew) and tap Settle. The deposit moves to Closed and the Dashboard says so. Before, the same took Investments, finding the deposit, its detail and Settle FD.

**Why it was worth doing.**
- The reminder only linked to Investments ("Open Investments to settle or renew" in `P/ui/Dashboard.tsx`), so recording a maturity took four screens.
- The Settle dialog already fills in all three values (`defaultSettleDate` in `P/domain/fd-settle.ts`, the value on that date and the account in `P/ui/SettleFd.tsx`), so the shorter path needed no new rules for the money.

**What it took.**
- `maturityToRecord` in `P/domain/fd-settle.ts`: the maturity date when the deposit can be settled on it (a real date, today or before, and not before money was last added), else none. `defaultSettleDate` now uses it, so the button is offered exactly when the dialog will start at the maturity date.
- `P/ui/Dashboard.tsx`: the button on those rows, the same Settle dialog Investments opens, a line once it is settled, and an ⓘ on the list. A long name without spaces (a receipt number) wraps inside its row instead of running under the button. Each deposit gets a dialog of its own, so one opened over another (a row's button is still reachable by keyboard) starts from its own date and amount, not the first one's.
- `P/ui/components.tsx`: a dialog's backdrop has no margin. In the Dashboard's spaced list it took a 16 px bottom margin, which left a strip of the tab bar uncovered and tappable under the dialog.

**What it covers.** Any holding entered with "This is a fixed deposit", a rate and a maturity date, which can be a bond or a treasury bill entered that way. A bond or bill entered otherwise gets its own maturity date with B25 and is listed too, without the button: its payout is recorded as a sale.

**Risks and what must not break.** Nothing new is written. The button opens the existing dialog, which writes only when you tap Settle, through the same store call as Investments, in one commit. The dialog reads the deposit as it is now, not as it was when the list was drawn. Settle is refused for a deposit settled meanwhile, in another tab say ("This fixed deposit is already settled"), and a deposit deleted meanwhile closes its dialog with nothing recorded. A deposit with money added after its maturity date gets no button, because its dialog would start at today; it is settled from Investments as before.

**Performance and storage.**
- Performance: Neutral. One more pass over the holding events for each deposit in the list, to pick out its own. Measured in headless Chrome on the development container (not a phone), with made-up data over 10 years (200,000 transactions, 300 holdings of which 40 matured deposits, each with a button): back to the Dashboard took 54 ms (median of 7) both with and without the change, and opening the dialog took 55 ms.
- Storage: None.

**Done when.**
- A matured deposit has the button; one that matures later, has no valid maturity date or was topped up after maturity has none (`tests/fd-settle.test.ts`, "Record maturity", dates worked out by hand; six mutants of the rule each fail it).
- Checked in a browser at 320 px, 390 px and 1280 px wide: the button is 44 px tall and sits beside its row; the dialog opens with 01/01/2026, ₹1,16,664.60 (100,000 at 8% a year from 2024-01-01: 100,000 x 1.08^(731/365)) and the account the deposit is held in, or with the linked account for a linked deposit; Cancel writes nothing; Settle archives the deposit, records its closing sale and the credit to the account, and the row leaves the list. A second deposit's dialog opened over the first starts at its own maturity date and value (₹1,20,794.86: 100,000 x 1.08^(896/365) from 2024-01-01 to 2026-06-15), and the backdrop covers the whole screen; both checks fail with either fix taken out.

**Not included.** Recording a maturity with no dialog at all, and paying out on its own at maturity (planned separately, switched on per holding).

## B25. A maturity date for bonds and bills, looked up for US Treasuries

**Status.** Done (2026-12-21), asked for by the owner.

**What you get.** A holding of the debt, gold or other class that isn't a fixed deposit (a bond, a treasury bill, a gold bond) can have a maturity date, under Maturity date (optional) in its form. For a US Treasury bill, note or bond entered as debt, type its CUSIP or ISIN and tap Look up (or press Enter): the date comes from the US Treasury's public auction records and fills the field, where it can still be changed. Any other date, Indian T-bills and G-secs included, is typed in from the statement. The holding's card and detail show the date, and the Dashboard lists it with the deposits from 30 days before, until its payout is recorded as a sale on or after that day. One entered with a quantity also leaves the list once all of it is sold; one entered without a quantity and sold before its date leaves it when the date is cleared in Edit details.

**Why it was worth doing.**
- Only "This is a fixed deposit" stored a maturity date (`FdTerms.maturityDate` in `P/model/types.ts`), so a treasury bill entered with units and prices never reached the Dashboard's reminder.
- A US Treasury's date is public and tied to its CUSIP, so typing it can be skipped. Indian securities have no source a web page can read: OpenFIGI has them (ISIN IN0020230085 is "IGB 7.18 08/14/33") but lets only its own site read its answers, and RBI publishes PDF lists.

**What it took.**
- `Holding.maturityDate`, read through `holdingMaturityDate` (`P/domain/holdings.ts`): a deposit's from its terms, any other holding's from the new field, only for the classes that take one (`takesMaturityDate`). The card, the detail and the Dashboard read it through `fdMaturityInfo` as before.
- `maturityOpen` (`P/domain/holdings.ts`): a holding's maturity is still to be dealt with while it isn't settled, isn't sold out, and, for a bond or bill, has no sale on or after its maturity date. Only a sale counts: a last coupon recorded as a dividend, or a valuation, doesn't. One tracked by amount only sells out when a sale is marked as everything (BUG-23), so that sale, one on or after the maturity date, or clearing the date, is what ends its reminder. `offersMaturityDate` and `maturityDateToSave` decide where the form offers the date and what it saves: the date typed, or none where the field isn't offered. `fdMaturityWatch` lists any holding with a date that is due, not only deposits; deposits without a date are still the only ones flagged as missing one.
- `P/services/treasury-maturity.ts`: checks the CUSIP's or ISIN's check digit and that it is a Treasury one (starts with 912) before anything is sent, asks the Treasury's Fiscal Data API (`api.fiscaldata.treasury.gov`, auctions, filtered on the CUSIP) and takes the maturity date only when every auction of that CUSIP agrees on it.
- `P/ui/Investments.tsx`: the field and, for debt, the lookup in the holding form, the date on the card and the detail, gone once the payout is recorded. Save waits while a lookup runs. Typing in the date field, even half a date, picking another class or ticking it as a deposit stops the lookup, and its answer is then ignored. `P/ui/Dashboard.tsx`: when the list holds more than deposits, its heading says Investments and its link no longer offers to settle or renew; its ⓘ explains the rule. A bond or bill gets no Record maturity button.

**Risks and what must not break.**
- Deposits work as before: they read only their own terms, and a plain sale doesn't end a deposit's reminder (settling does). One difference: a deposit that is closed but not archived (reachable only through a merge) no longer shows its maturity line on its card and detail either, as the Dashboard already left it out.
- The lookup sends only the CUSIP, only on a tap or Enter, to a US government service. A typo, an Indian ISIN or another company's CUSIP is refused in the form and sends nothing. No background requests. Nothing is cached.
- An older copy ignores the date and keeps it when it edits the holding (`docs/MIGRATION_HISTORY.md`).

**Performance and storage.**
- Performance: Neutral. The Dashboard's maturity list looks at every holding's date instead of only deposits', and reads events only for the ones that are due. Measured on the development container (not a phone): the list's rule takes 0.45 ms in Node for 300 holdings, 40 of them bonds with dates (21 due), and 3,000 holding entries. In headless Chrome at 390 px with 200,000 transactions, 300 holdings and 3,000 holding entries, coming back to the Dashboard with every section closed (median of 11, three runs): with 40 dated bonds, 19 of them listed, 52, 49 and 48 ms, against 32, 47 and 45 ms on the build without this change, which lists none; with the same 40 entered as deposits, 21 listed on both builds, 49 against 48 ms. A listed bond costs what a listed deposit does: drawing its row.
- Storage: Small, but in synced data. One optional date on the holdings that have one, about 30 bytes each, in every snapshot: 40 dated bonds add about 1.2 KB to each snapshot, about 1.2 MB across a full folder of 1,000.

**Done when.**
- Domain tests: which holdings are listed and in what order, the payout rule for unit and amount-only bonds, a coupon or valuation not ending it, archived holdings, deposits unaffected, the classes that take a date, where the form offers one and what it saves (`tests/portfolio.test.ts`, "[fdMaturityWatch] a bond or bill with a maturity date of its own"); the CUSIP and ISIN check digits worked out by hand, what is refused before sending, reading the Treasury's answer, what the request carries, and no answer in time (`tests/prices.test.ts`, "[treasury]"). Of 30 mutants of the new rules, 29 fail a test; the one left (a holding with no date counted as dealt with) changes nothing any caller shows.
- Checked in a browser at 320 px, 390 px and 1280 px, with made-up holdings and the Treasury mocked: the bill due in 29 days is listed without a button next to a matured deposit with one, and a paid-out bill, a far bond and an equity holding with a stray date are not; the list's link and ⓘ label don't offer to settle or renew the bill; the cards say the same; the form offers the date for debt and gold and not for equity or a ticked deposit, and only debt's ⓘ mentions the lookup; a typo and a non-Treasury CUSIP are refused with nothing sent; US912797WQ64 typed in lower case fills 19/01/2027 with one request carrying only the CUSIP; Enter in that field looks up instead of saving; with a slow answer, Save waits, a date typed meanwhile, even half of one, stays when the answer comes, and picking another class frees Save at once and fills nothing in; the Look up button is 44 px tall and nothing scrolls sideways; saving stores the date, and saving an equity holding drops a stray one. Six form mutants (Enter, the save rule, typing in the date field not stopping a lookup, another class not stopping one, Save open during one, the lookup sentence on every class) each fail it.
- The real lookup, from the browser: CUSIP 912797WQ6 filled 19/01/2027.
- The 1.0.0 build, renaming a holding that has the date, kept it.

**Not included.** Indian lookups (no readable source), paying a bond out on its own at maturity (since done as B26), and a Record maturity button for bonds.

## B26. Pay a deposit, bond or bill into its account at maturity, switched on per holding

**Status.** Done (2026-12-22), asked for by the owner.

**What you get.** A holding whose cash is linked to an account (Edit details, Cash) and that has a maturity date (a fixed deposit's, or a bond's or bill's from B25) offers "Pay it into <account> at maturity" (not a deposit that pays its interest out: its value on the day isn't known). Ticked, from the maturity date on, the app counts the holding as sold on that day into that account: the account's balance goes up by what it pays, the holding moves to Closed with a "paid out" badge and "Paid into <account> on <date>", its gain and XIRR include the payout, the Dashboard stops listing it as due, and the account's ledger shows a "Paid out at maturity" row. A fixed deposit pays its value on that day, worked out from its terms; anything else pays the amount typed under "It pays at maturity" (a bill's face value). Recording the real payout (settling the deposit, or a sale dated on or after the maturity date) ends it, and that record counts instead. The holding's detail says what the app counts and how to record the real one, when it will count one, or, once the date has come, why it can't (the link starts after that day, money was put in on or after it, the amount isn't known, or a bond or bill entered without a quantity had a sale before that day). The form works out the same as you type: once the date has come it says what will be paid and how much, or why nothing will be and what to change. Off unless ticked.

**Why it was worth doing.**
- A treasury bill on a broker pays its face value into the broker's cash on the maturity date by itself. Until the user recorded that sale, the app kept the bill as held at its last value and left the broker's cash short, so the broker's balance didn't match the statement.
- Nothing needs to be stored for it: like the cash link, it is worked out when the data is read, so it can't be counted twice on another device and turning it off takes it away again.

**What it took.**
- `Holding.autoPayout?: { amount?: number }` (`P/model/types.ts`), present only when ticked. `autoPayoutToSave` (`P/domain/holdings.ts`) decides what the form saves: nothing where the switch isn't offered or isn't ticked, `{}` for a deposit, `{ amount }` for anything else.
- `P/domain/cash-link.ts`: `autoPayoutState` (the payout on a day, or why none: off, not yet, done, sold before maturity with nothing to say what is left, money added, link, amount), `autoPayoutSale` (a sale with id `auto-payout:<holding>`, on the maturity date, for the payout's amount, marked as ending the position, all units sold when units are tracked), `withAutoPayouts` and `withAutoPayout` (the events to read, with those sales added once), and `withPayoutOrAccrual` (the sale when one applies, a deposit grown to today otherwise; the growth adds nothing once a sale is on record). `cashMovements` takes the day to work out (`asOf`, today) and counts the payout's sale like any sale of a linked holding, so every balance, net worth, Total return and the merge figures see it.
- The figures read the same events: the shared scan's `byHolding` (`eventsByHoldingOn` in `P/ui/helpers.ts`) and the Investments list, the Dashboard's maturity list, the holding's detail, a price refresh (a paid-out holding holds nothing to price), the Correct balance count of held investments, and the retirement import. The account balance on a day (`balanceOn`) counts a payout due by that day; the rows after a correction's day (`laterOn`) count one due by today, as the balance shown does.
- `P/domain/balance-correction.ts`: the buy form's shortfall check (`balanceBeforeBuy`) leaves out a payout that the buy itself stops (a buy on or after the maturity date).
- `P/state/store.ts` refuses to save an event with the payout's id, so it is never stored, and deleting a holding whose payout moved its account asks first, as for its trades.
- `P/ui/Investments.tsx`: the switch and the amount in the Cash part of the holding form, with an ⓘ, and a line under them worked out by `autoPayoutState` on the holding as Save would store it (the holding's build and a new holding's first entry are now shared by Save and that line); the card's badge and line; the detail's note. `P/ui/Expenses.tsx`: the ledger row's wording. `P/ui/merge-labels.ts`: a merge names the setting "pay out at maturity" and shows "off", "on", or "on, pays <amount>".

**Risks and what must not break.**
- Counted twice: if the credit is also entered or imported on the account, both count. The ⓘ says so, and the import's warning about bank lines that match a linked holding's trade now includes the payout.
- A deposit the bank renews by itself would be counted as paid out. The ⓘ says it isn't for those.
- A bond tracked in units and sold in part before maturity still pays the amount typed; its detail asks to check it. One with part of it entered or sold as an amount without a quantity (a statement import can write such a sale), or with more units sold than put in, isn't paid out at all once a sale before maturity is on record: the app can't tell what is left, and a sale of all of it would otherwise count twice. A sale marked as everything (BUG-23) says that nothing is left, and no payout follows it. Its detail says so.
- An older copy ignores the field: there the holding stays held and the account's balance lacks the payout until the real payout is recorded, so two devices on different versions show different net worth for it (`docs/MIGRATION_HISTORY.md`).
- Net worth is unchanged at maturity for a deposit, with the switch on or off (tested): the money moves from the deposit to the account.

**Performance and storage.**
- Performance: Neutral. With nothing switched on, nothing more runs than a look at each holding for the switch. With it on, one more pass over the holding entries. Measured on the development container (not a phone) in headless Chrome at 390 px, with 200,000 transactions, 300 holdings and 3,000 holding entries, 40 of the holdings linked bonds (median of 11 per run): coming back to the Dashboard with Net worth open took 686 and 664 ms on the build without this change, 717 and 663 ms with the switch off on every bond, and 703 and 644 ms with it on (20 bonds paid out); Investments took 100 and 114 ms, 114 and 114 ms, and 93 and 97 ms; the Dashboard with every section closed took 52 and 51 ms, 49 and 51 ms, and 35 and 38 ms (the paid-out bonds leave its maturity list).
- Storage: Small, but in synced data. Only on holdings switched on: about 30 bytes for a bond (`"autoPayout":{"amount":10000}`), 15 for a deposit, in every snapshot. 40 bonds add about 1.2 KB to each snapshot, about 1.2 MB across a full folder of 1,000.

**Done when.**
- Domain tests (`tests/cash-link.test.ts`, "[cash-link] automatic payout at maturity"): a bill tracked in units paid on its day and not before, its sale, the broker's balance, the bill read as sold with its gain, the real payout ending it, sold out, in part or more than bought before maturity, one without a quantity paid when unsold and not after a sale before maturity (of units or of an amount), one in units not paid after a sale of an amount before maturity, every reason for no payout, reading twice, only the holding switched on, the balance on a day and after it, the buy form's shortfall check; a deposit paying its value from its terms, ignoring a typed amount and a value typed after maturity, net worth the same with the switch on or off, settled or closed, one that pays its interest out or had money taken out; what the form saves. Also the shared scan, the ledger row and the held count (`tests/account-view.test.ts`), the store refusing the payout's sale and asking before a delete (`tests/store.test.ts`), the retirement import counting it once (`tests/retirement-extras.test.ts`), and the merge wording (`tests/merge.test.ts`). Of 49 mutants of the new rules, 48 fail a test; the one left (checking every holding for a payout, not only those switched on) changes only how much work is done.
- Checked in a browser at 320 px, 390 px and 1280 px, with made-up holdings: the Dashboard's net worth counts each payout once and its maturity list drops the paid-out deposit and bill but keeps a deposit not switched on and a bond whose link starts too late; the broker and bank balances include the payouts; the paid-out holdings are under Closed with their badge and line; the details say what was paid, how to record the real one, when a future one will count, and why one can't; the form offers the switch only with a link and a date and not for a deposit that pays its interest out, asks for the amount for a bond and not for a deposit, refuses Save without one, drops the setting when unticked, says what a date that has come will pay and how much, or why nothing (a link from today on a bill that already matured, a buy after maturity, a cost typed with "Since" left empty, which dates it today) and changes as the link's date is moved back, and its ⓘ covers when it starts, the end, a sale before, the double count and older copies; a bill entered without a quantity and sold before maturity isn't paid again, in the ledger, and its detail says why; the ledger shows the payout row; the switch's tap target is 44 px tall and nothing scrolls sideways. Seven mutants of the screens (the switch without a date or for a deposit paying its interest out, no amount accepted, the form's line promising a payout whenever the date has come, the detail growing the deposit instead, the Dashboard and the Investments list reading the stored events only) each fail it.
- The 1.0.0 build, renaming a holding with the switch on, kept it.

**Not included.** Bonds that pay coupons along the way (record those as dividends as before), and a payout into an account in another currency (the cash link takes only the holding's own currency).

## B27. Money lent to people you know

**Status.** Done (2026-12-22), asked for by the owner.

**What you get.** A cash account can carry the name of who you lent its money to (Edit the account, "Lent to"). Its balance is then what that person still owes you: what you lent, less what they paid back. It still counts in net worth (B29 added a tick to leave it out), but the Dashboard's allocation shows it as its own "Owed to you" slice rather than cash, and the retirement calculator's import leaves it out and says why. The Manage screen lists everyone who owes you under "Owed to you", with the account and the last day they paid something back, and the amount once balances are shown (then an archived account that still has a balance is listed too, marked archived). Record opens a dialog with three choices:
- Paid back: into one of your accounts in the same currency (a transfer from the lent account), or "Cash I don't track" (an entry that lowers the lent account alone, kept out of income and spending).
- Lent more: from one of your accounts (a transfer into the lent account), or "Cash I don't track" (an entry that raises the lent account alone, kept out of income and spending).
- Forgive: what they owed on the chosen day becomes spending in a category you pick (Gifts, say), the one point where the money is lost. Entries dated after that day stay, and the dialog says by how much they change it. When nothing would be left, it offers to archive the account.
The dialog counts what is owed as the list and net worth do (an entry dated after today included), says what each choice records and what net worth does, and what is owed after it. It refuses a day in the future or before the account's opening balance, and saves once however often Save is tapped. Nothing is lent or repaid unless you record it.

**Why it was worth doing.**
- The owner lends money to people they know, with no interest, and is paid back at random times in parts. An expense loses the money from net worth and the reports; an expense marked for reporting only leaves net worth wrong in the other direction. A cash account per person already gave the right balance, but counted the money as cash on hand, ready to spend or retire on.
- Lending and repayments are ordinary transfers and entries, so every balance, the ledger, the reports and sync handle them as before.

**What it took.**
- `Account.lentTo?: string` (`P/model/types.ts`), read only on a cash account, as a name.
- `Transaction.lentCash?: boolean`: on an entry in cash you don't track, kept by the edit form.
- `P/domain/lent.ts`: `isLentAccount`, `lentToSave` (what the form stores: the trimmed name on a cash account, or on any account that already had one, since the form then shows the field whatever the type), `lentEntry` (the entry each choice records), `lastRepayments` and `lastRepayment` (the last transfer out of the lent account, or the last entry lowering it that is kept out of reports; forgiving isn't paying back).
- `P/domain/networth.ts`: a money-lent account's positive balance goes to `owedToYou` instead of the "cash" slice of `byAssetClass`. Net worth and assets are unchanged.
- `P/ui/Dashboard.tsx`: the "Owed to you" slice, and the allocation's slices now named in code ("Real estate" where it read "Realestate"), so neither legend nor donut title-cases a name. `P/ui/components.tsx`: the donut's centre label shows a name as written.
- `src/utils/portfolioImport.ts`: the retirement import skips a money-lent account with a reason, also when more was paid back than lent.
- `P/ui/Accounts.tsx`: the "Lent to" field with an ⓘ (for a cash account, or an account that already has a name, with a line saying only cash counts), "cash lent to <name>" on the account's row, and the "Owed to you" list with its ⓘ. `P/ui/MoneyLent.tsx`: the Record dialog, with the balance on a day and the entries after it worked out as Correct balance does (`balanceOn`, `laterOn`). `P/ui/merge-labels.ts`: a merge names the field "lent to".

**Risks and what must not break.**
- A repayment in cash the app doesn't track lowers net worth, and money lent that way raises it, as with a balance correction: the money leaves, or comes into, what the app tracks. The dialog says so before Save.
- Total return counts money lent like idle cash: it earns nothing, so it drags the figure, as it did when the account was plain cash. An entry in cash you don't track counts there as money put in or taken out, as a balance correction does.
- An older copy ignores the field: there the account is plain cash, counted as cash in the allocation and in the retirement import, so the two copies show different allocations and retirement figures until it is updated (`docs/MIGRATION_HISTORY.md`). Net worth is the same on both.
- Entries in cash you don't track are income or expenses kept out of reports, the shape a balance correction had before B28. Each carries a mark of its own (`Transaction.lentCash`), so B28 never takes one for a correction, whatever its note and even once the account's "Lent to" is cleared or its type changed. An older copy's edit form drops the mark (and keeps the entry); then the account decides: on a money-lent account only an entry with Correct balance's own note converts.

**Performance and storage.**
- Performance: Neutral. Net worth looks at each account's name field once more; the Manage screen makes one pass over the entries to find each person's last repayment, only when there is a money-lent account to list. The Record dialog works out the balance on the day, as Correct balance does. Measured on the development container (not a phone) in headless Chrome at 390 px, with 200,000 transactions over 10 years, 15 accounts and 300 holdings (median of 11 per run): coming back to the Dashboard with Net worth open took 767 ms on the build without this change, 686 ms with no money lent and 714 ms with two money-lent accounts; Manage with balances shown took 140, 144 and 158 ms; the Dashboard with every section closed took 50, 48 and 51 ms. The Record dialog opened in 160 ms (median of 7).
- Storage: Small, but in synced data. Only on money-lent accounts: about 15 bytes plus the name (`"lentTo":"Ravi"`), in every snapshot. Each loan or repayment is one ordinary transaction, the same as entering it by hand; one in cash you don't track adds `"lentCash":true` (about 16 bytes).

**Done when.**
- Domain tests (`tests/lent.test.ts`, worked out by hand): which accounts are money lent and what the form stores (an existing name kept on another type until cleared); the entry for each choice (transfers each way, cash you don't track each way, forgiving with and without a category, a note typed, nothing for 0, a negative or broken amount); a year of lending with balances, net worth, the "Owed to you" figure, the cash slice and income and spending after each step (lent from the bank, repaid twice, lent and repaid in cash, forgiven); the last repayment (not lending more, not forgiving, not a reporting-only entry, several accounts in one pass); overpaid; dollars lent counted in rupees at the rate; without the name it is cash again; the retirement import leaving it out with the reason, also when overpaid. Of 33 mutants of the new rules, all fail a test (two only after tests were added: lending more in cash isn't paying back, and the one pass lists only the accounts asked about).
- Checked in a browser at 320 px, 390 px and 1280 px, with made-up accounts: "Owed to you" lists the person, the account and the last repayment, with the amount only once balances are shown; the account row says who it was lent to; the field shows the name, stays with a line saying only cash counts when that account is switched to bank, and isn't offered for a new bank account; a new account saved through the form stores the name trimmed; the dialog offers your accounts in the same currency and cash you don't track, but not an account in another currency or another money-lent account, asks for an amount, refuses a future date and a day before the opening balance, counts a repayment dated after today as the list does, says what each choice records and what is left; a double tap on Save stores one entry; a repayment into savings, money lent in cash and forgiving the rest into Gifts are stored as described; forgiving on a past day, or today with a repayment dated after today, writes off that day's figure, names the later entries with their sign and offers no archive box while something would be left; an account with a name saved as a bank account keeps it; the forgiven account is archived and leaves the list, while an archived one still owing is listed, marked, once balances are shown; the Dashboard shows an "Owed to you" slice and cash without it; Record, the three choices, Cancel, Save and the archive box are 44 px tall and nothing scrolls sideways. Twenty mutants of the screens (the field for every type, the name not saved or dropped when the type changes, any currency or a money-lent account offered, a future date or a day before the opening balance allowed, later entries left out of the figure or of what is left, the archive box ignored or offered while something is left, forgiving a typed amount, today's figure or later entries, no busy state on Save, no slice, amounts shown with balances hidden, archived accounts always or never listed, a small Record button) each fail it.
- The 1.0.0 build, renaming a money-lent account, kept `lentTo`, and listed it as plain cash.

**Not included.** Interest on money lent, reminders, a loan in another currency than the account's, and money you borrowed (a liability account already covers that).

## B28. Balance corrections as their own type

**Status.** Done (2026-12-22), asked for by the owner.

**What you get.**
- Correct balance records the difference from the bank's figure as a balance correction, an entry type of its own that moves the account's balance and is never income or spending. Before, it was income or an expense kept out of reports, the shape money lent in cash and a deposit's payout also have.
- Transactions labels it "balance correction", with + when it raises the balance and − when it lowers it, in plain colour (not green like income) and without "not in reports".
- The Type filter offers "Balance corrections". With no type picked, the list leaves them out when it shows more than one account (the Type button says "All but corrections"), and lists them when one account is shown on its own, so its entries add up to its balance. Leaving them out that way doesn't call the list filtered. Any type picked replaces it. Corrections still in the old form are found by their shape and treated the same.
- Settings, "Balance corrections", while the data holds old corrections and none of the new type: "Convert N" changes their type in one write and every balance and report stays the same. With a sync folder it first checks that every other device's latest file came from v1.1.0 or later, and otherwise names each device (who, when, which version) with "Check again" and "Convert anyway" (which asks first and says what an older copy will do). Without a folder it converts at once. Money lent or repaid in cash, deposit and sale payouts and reporting-only entries are not converted.
- Once converted, Correct balance writes the new type, and old corrections another device adds later (one that hadn't updated, or hadn't yet received the converted data) convert by themselves, after the app's first look at the sync folder and not while a review is open. A merge converts the ones it brings in its own write, so it can still be undone, and its message says how many it converted. Restoring a backup from before converting brings the old form back, and the card offers to convert again.
- Editing a correction keeps its type and offers "Raises the balance" or "Lowers the balance", with no category, person, currency, split or reporting-only fields; saving keeps the owner, split and category it had, and what was paid in another currency while the amount stays the same. Moved to another account, it takes that account's owner, as Correct balance gives it.
- The review and merge screens name the type "balance correction" and the field "way the correction moves the balance": "raises it" or "lowers it" on a correction, and by its type on income or an expense, so a converted expense shows only its change of type, and a correction that raises the balance against an expense shows that the choice also decides the direction.

**Why it was worth doing.**
- The owner wanted corrections hidden by default but reachable through the filter. Hiding everything kept out of reports would also hide money lent or repaid in cash and deposit payouts, which belong in the list.
- A type of its own lets the list, the merge screen and the form say what the entry is, and drops the category and currency fields that never applied to it.

**What it took.**
- `P/model/types.ts`: `TxnType` gains `"correction"`; `Transaction.lowersBalance?: boolean` (missing means it raises the balance).
- `P/domain/corrections.ts` (new): which entries are old corrections (`isOldCorrection`, `txnKind`), converting one (`asCorrection`), whether the data is converted (`correctionsConverted`: it holds one of the new type), and the device check (`isFrom`, `devicesBehind`).
- `P/domain/networth.ts` (`accountTxnDelta`, so balances, net worth and total return), `balance-checks.ts` (`entryEffect`), `transactions.ts` (reports skip corrections; the Type filter matches by `txnKind`; `ledgerFilter` leaves corrections out by default unless one account is shown), `lent.ts` (a lowering correction counts as a repayment, as the old expense did), `balance-correction.ts` (the new type once converted).
- `P/model/schema.ts`: `docSchemaVersion`, 4 for a snapshot that holds a correction and 3 otherwise. The IndexedDB version stays 3. `P/state/sync-controller.ts` loads 4 by itself and gains `devicesNotReadingCorrections`. `P/state/store.ts`: `convertCorrections`, and the exports carry `docSchemaVersion`.
- `P/state/PortfolioProvider.tsx`: `CorrectionConverter`, held like the card auto-payments. `P/state/merge-result.ts`: a converted merge converts the old ones it holds (`withCorrectionsConverted`). `P/ui/Settings.tsx`: the card. `P/ui/Expenses.tsx`: the label, sign, filter and form. `P/ui/CorrectBalance.tsx`, `P/ui/merge-labels.ts` (`changesToShow`), `P/ui/DiffModal.tsx`. `P/ui/components.tsx`: `MultiSelect` takes a short summary for its button.

**Risks and what must not break.**
- An older copy reads `"correction"` as money leaving whatever its direction, and saving a correction from its edit form drops `lowersBalance`, so a lowering correction becomes a raising one (checked on the 1.0.0 build, `docs/MIGRATION_HISTORY.md`). The device check before converting is the guard; it can only see devices that wrote to the folder. Rolling back past v1.1.0 is ruled out in AGENTS.md.
- An older copy's start doesn't load a version 4 snapshot by itself, but its review, backup restore and merge undo don't check the version.
- Converting is one write over every old correction. A device that receives it gets a review at its next start, as for any changed records.
- Every figure must be the same before and after converting: balances, net worth, total return, interest, reports, the checks and the last repayment of money lent (tested on one ledger both ways).

**Performance and storage.**
- Performance: Small cost. The list works out each entry's kind (one type test, then a few field tests and two set lookups only for entries kept out of reports), and the Settings card makes one pass over the entries. Measured on the development container (not a phone) in headless Chrome at 390 px, with 200,000 transactions over 10 years on 15 accounts, 2,000 of them corrections in the old form and 1,000 money lent or repaid in cash (median of 9 per run, two runs each): coming back to Transactions took 287 and 267 ms on the build without this change, 305 and 259 ms with it, and 277 ms after converting; Settings took 53 and 55 ms without it, 69 and 66 ms with it. Opening the app to the Dashboard took 7,562 ms without it and 7,072 ms with it (median of 9, alternating builds). Converting the 2,000 took 262 ms and left the 1,000 money-lent entries as they were.
- Storage: Small, but in synced data. A converted correction changes its type string and, when it lowers the balance, adds `"lowersBalance":true` (about 21 bytes), in every snapshot.

**Done when.**
- Domain tests (`tests/corrections.test.ts`, worked out by hand): which entries are old corrections (income and expenses out of reports; not reporting-only ones, payouts tied to a sale or with a payout's note (a deposit's settling or renewal), or money lent or repaid in cash, also once "Lent to" is cleared; a money-lent account's entry with Correct balance's note is one); converting keeps everything but the type and the direction; balances, net worth, money owed, income, spending, months, categories and the last repayment are the same before and after; an entry with no out-of-reports mark that a hand edit turned into a correction stays out of reports; interest is the same; Correct balance writes the new type once converted; the snapshot version; which versions read the new type; the devices that must update first (this device skipped, untagged files as one device, each device's latest file, oldest first); the Type filter's default and pick by kind; the merge labels, read by the entry's type, with a direction row left out when it reads the same and added when only the type changes it; a merge that brings converted data converting this device's old ones in its own write, saying how many, and still undoable; the store converting in one write with this device's name and edit time, then nothing, then a later arrival. `tests/two-devices.test.ts`: two devices with the fake Google; the check names the other device (a development copy); one converts, the other loads it after a review; a correction written in the new form goes back the other way and loads by itself (an addition in a version 4 snapshot); both agree on every record and balance. Of 58 mutants of the new rules, 57 fail a test (five only after tests were added: two files of one version from one device, a raising correction on a money-lent account, the edit time on converted entries, a payout tied to its sale with a note of its own, and where the direction row goes among the others); the last, skipping the early return when there is nothing to convert, changes nothing, as the store writes nothing for an empty change.
- Checked in a browser at 320 px, 390 px and 1280 px with made-up accounts: with two accounts the list leaves the corrections out and says "All but corrections" (the words fit at 390 px and 1280 px, and are cut short at 320 px), without calling the list filtered, but keeps money lent in cash and a payout; with every type ticked the corrections show "balance correction", the sign, no "not in reports" and no green; one account on its own lists them and its balance is 101,050; Settings counts 3 and, with no folder, converts them, says so and stores c1 raising, c2 and the lent account's correction lowering, with money lent in cash and the payout untouched; the balance is the same after; the form shows the type, "The correction" set to lowers, and no category, paid-in or reporting-only field; after converting the list shows c2 as −250 and c1 as +300, labelled; saved unchanged, c2 still lowers and the balance is the same; switching it to raise stores it so and the balance moves by twice the amount; Correct balance, told the bank shows 101,000, records a correction lowering it by 550 in the new form; an old correction added afterwards converts by itself on the next start; "Only Balance corrections" lists them alone; saved unchanged, a correction split between two people keeps its owner, split and category, and one paid in dollars before converting is edited in rupees and keeps the 10 dollars paid, which a new amount drops; moved to Ravi's account, a correction becomes Ravi's; the Convert button is 44 px tall and nothing scrolls sideways. Of 28 mutants of the screens (the card, the list, the form, Correct balance and converting on arrival), each fails one of these checks (one only after Correct balance's entry was read as soon as it was stored: written in the old form, it would be converted by itself a moment later).

**Not included.** A way to undo converting (restoring a backup from before brings the old form back), and converting money lent or repaid in cash (it stays income or an expense kept out of reports).

## B29. Money lent kept as a record only

**Status.** Done (2026-12-22), asked for by the owner.

**What you get.** An account for money lent (B27) has a tick under the name, "Leave out of net worth", off unless you tick it. Ticked, the person stays under "Owed to you" on the Manage screen with what they owe and when they last paid back, and the account keeps its balance and its entries, but net worth and everything worked out from it leaves the balance out: the total, assets and liabilities, each family member's share, the allocation (no "Owed to you" slice for it), By account / broker and the total return. The account's row and the list say "not in net worth". What each action then does to net worth, which the Record dialog says before Save:

| Action | Counted (as in B27) | Record only |
|---|---|---|
| Lend from one of your accounts | No change | Down: the money left that account |
| Paid back into one of your accounts | No change | Up: the money is back |
| Lend, or paid back, in cash the app doesn't track | Up, or down | No change |
| Forgive what is left | Down | No change; still recorded as spending |

**Why it was worth doing.**
- The owner doesn't want net worth to depend on money that may never come back, and wants a plain list of who owes what. An entry marked for reporting only can't do it: it moves no balance, so nothing would say what is still owed.
- Forgiving a loan that was never counted should not lower net worth again.

**What it took.**
- `Account.lentRecordOnly?: boolean` (`P/model/types.ts`), stored only when ticked, and read only on a money-lent account by `isRecordOnly` (`P/domain/lent.ts`). The form keeps it for as long as it keeps the name, and drops both together.
- `P/domain/networth.ts`: `netWorth` skips such an account; the total return leaves it out like a card or loan, so money moved to or from it leaves or comes into what is measured instead of cancelling. `P/domain/exposure.ts`: its balance isn't counted for the account; investments filed under it still are, as in net worth.
- `P/domain/lent.ts`: `lentEffect`, the line in the Record dialog, moved out of the dialog so the tests can hold it to what net worth really does.
- `P/ui/Accounts.tsx`: the tick with its ⓘ, the marks on the row and the list, and the line under the opening balance. `P/ui/MoneyLent.tsx`, `P/ui/Expenses.tsx`, `P/ui/Dashboard.tsx`: words that said net worth counts the account. `P/ui/merge-labels.ts` names the field; `P/ui/merge-figures.ts` gives net worth even when such an account's own balance can't be worked out, and says "not in net worth" beside a balance the merge changes on one.
- `firstOwnAccount` (`P/domain/lent.ts`): settling a deposit with no account, a new entry, a buy's "Paid from" and an import now start on an account that isn't money lent. They took the first by name or as stored, so a payout could land on what someone owes, and with the tick on leave net worth.

**Risks and what must not break.**
- Without the tick every figure is as before (tested beside it, step by step).
- Ticking or unticking changes net worth at once by what is owed, on past entries too: nothing is recorded for it.
- An older copy ignores the tick and counts the account, so two devices on different versions show different net worth for it (`docs/MIGRATION_HISTORY.md`).

**Performance and storage.**
- Performance: Neutral. One more field test per account. Measured on the development container (not a phone) in headless Chrome at 390 px, with 200,000 transactions over 10 years, 15 accounts (two of them money lent) and 300 holdings (median of 11 per run): coming back to the Dashboard with Net worth open took 792 ms on the build without this change, 689 ms with both counted and 594 ms with both ticked; Manage with balances shown took 152, 139 and 146 ms; the Dashboard with every section closed took 49, 47 and 53 ms; the Record dialog opened in 168, 158 and 153 ms (median of 7). Differences of that size are run-to-run noise.
- Storage: Negligible, but in synced data. 22 bytes on each account ticked (`"lentRecordOnly":true`), in every snapshot. Nothing on any other account.

**Done when.**
- Domain tests (`tests/lent.test.ts`, worked out by hand): which accounts it applies to; B27's year of lending again with the account left out, checking the amount owed, net worth, the slices, the assets and the owner's share after each step, and that the dialog's line says what net worth did, both ways; forgiving still being spending; overpaid; By account / broker with and without an investment filed under it; the total return (5% with 100,000 idle, 10% with it left out) and a repayment in another currency counted as the money that came in; the retirement import unchanged; what the form stores for the tick; the account a form starts on; the merge's words. `tests/portfolio.test.ts`: what a merge that only brings the tick does to net worth, the line for a balance it changes on such an account, and an unknown balance on one. All 22 mutants of the new rules fail a test.
- Checked in a browser at 320 px, 390 px and 1280 px with made-up accounts: net worth 105,000 counted and 65,000 with the tick, 70,000 after 5,000 repaid into savings and still 70,000 after forgiving the rest; the allocation, By account / broker and the total return without it; the marks on the row and the list, and not on the other person's; the dialog's line for each choice, and the old words for a counted account; the tick off at first, ticked from its words, kept when the account is opened and saved again, kept on another type while the name stays (the account then counts, and the form says so), gone with the name, nothing stored when unticked; 44 px tall and nothing scrolls sideways; settling a deposit with no account, a new entry and a buy's "Paid from" starting on savings when a money-lent account comes first. Fifteen mutants of the screens each fail it.
- The 1.0.0 build, renaming an account with the tick, kept it.

**Not included.** Leaving any other kind of account out of net worth. Interest: money lent has none (B27), but an account that keeps an interest rate from before it was made money lent still shows the estimate as income in the reports.

## B30 to B38. Import, in nine packages

**Status.** Done (2026-12-23), all nine in one change. Each says below what was built, with its figures. The owner's answers to the four questions are at the end. They come from a second check of the CSV import on v1.1.0, asked for by the owner: every open import entry of `docs/BUGS.md` was run again, and BUG-85 to BUG-107 were added. Each package can be released on its own. They are listed in the order to build them.

BUG-02 was the only Critical one left, and B32 closed it. Two packages come before it because its question needs the new review, and because statements are imported far more often than trades.

**What a good import looks like.** Choose the account, then the file. The app works out the layout and asks only about what is in doubt, each time with a real row from the file. The review says, for example: "Hilltop Bank, 1 to 31 January. Money out 28,200. Money in 150,000. Balance 100,000 to 221,800, the same as the bank's last line." Every row can be left out. The result has "Show them" and "Undo". The next month it is: choose the file, look at the review, import.

### B30. An import review you can trust

- **What you get.** Totals, dates, the account, and the balance before and after, on the review. All rows with a tick each. A question, "Should these rows change your balance?", in place of a box ticked in advance. No currency or account assumed for trades. Nothing lost by a tap outside.
- **Closes.** BUG-50, BUG-85, BUG-91, BUG-107. On the screens: "Reporting only" ticked by default; a list that looks empty after importing an earlier year (a "Show them" button); the dead end when there is no account yet; the two wizards asking in a different order, with the owner starting as Shared; sentences that promise more than the code does ("Any CSV works", "Everything stays on this device").
- **Risk.** Low. The same records are written, minus the rows left out.
- **Performance and storage.** One balance calculation per review, 20 rows drawn at a time. Nothing stored.
- **Done when.** The balance on the review equals the balance after the import, a row left out isn't written, no holding is saved in a currency nobody chose, and a tap outside asks first.
- **Built** (2026-12-23). Both imports start with the account, then the file. The review opens with the account, the owner, the dates, money out and money in with a row of each, and the balance before and after. All rows are there with a tick each, 20 at a time, and skipped rows with their reason (the first 500). "Should these rows change your balance?" is asked every time with nothing picked, and a "Likely" line when the statement's last balance or the opening date makes it plain. A new holding takes no currency or account by itself. Closing asks first once a file is chosen, and is off while it writes. The phone's Back button goes one step back, and on the first step it does what × does (`P/ui/use-back-button.ts`, checked with the browser's Back, not on a phone). The result has "Show them" and "Undo".
- **Performance:** 20,000 rows next to 20,000 stored entries, in Node on the development container: finding the direction 380 to 440 ms, matching with what is there 200 ms, both once per file or changed column; then under 100 ms after each answer. Trades: 10,000 into 100 holdings in 15 to 20 ms, balances with 20,000 entries about 10 ms.
- **Storage:** nothing new.

### B31. Imported money the right way round

- **What you get.** Income as income and spending as spending.
- **How.** Each row must equal the change in the file's running balance. Tried on five made-up files, this picked the right direction in the four bank files, worked out that a file runs newest first, and showed where a row was missing. On a card file the balance is what is owed, so the account type decides which way it goes. With no running balance: the account type, then one question about a real row.
- **Closes.** BUG-12, BUG-42, BUG-99, and the gap in BUG-13.
- **Risk.** Medium. Turning rows imported backwards changes stored rows, so it is offered and never automatic.
- **Performance and storage.** One pass over the file for each reading tried. No new fields.
- **Done when.** Every layout gives totals worked out by hand, in both orders, and a file imported backwards and then corrected is there once.
- **Built** (2026-12-23). See BUG-12, 42 and 99. The review says "Checked: the amounts add up to the balance in the file" with the last balance, or names the rows where it doesn't. A row that went the other way, or that no balance shows, has a button that turns it round.
- **Performance:** in the figures under B30: each way the file can be read is tried once.
- **Storage:** no new field.

### B32. Broker history into a holding you typed

- **What you get.** For each holding with entries that didn't come from an import: "Replace mine with the file" or "Add to mine", with both totals. One card per holding on a phone, where the cost column is cut off today. Any bank balance the trades move is named.
- **Closes.** BUG-02, BUG-18, BUG-43, BUG-45, BUG-69, BUG-92.
- **Risk.** Medium. Replace deletes typed entries: it must be chosen, and undo must bring them back.
- **Performance and storage.** None worth noting. Replaced entries stay in the undo record on this device until it expires.
- **Done when.** A typed 100 units and 146,000 stay 100 and 146,000 after Replace, undo gives the original back, a cancelled purchase adds 0, and amounts in another currency are skipped with a reason.
- **Built** (2026-12-23). See BUG-02, 18, 43, 45, 69 and 92.
- **Performance:** as B30.
- **Storage:** no new field. Replaced entries stay in the undo record on this device, about 85 bytes each, until it expires. Replacing makes the synced data smaller by the entries taken out, less the record of their deletion.

### B33. An undo that keeps your work

- **What you get.** Undo takes out what the import added and keeps what you changed since, and says what it kept.
- **Closes.** BUG-41, BUG-63, BUG-66, BUG-88, BUG-100, BUG-101, BUG-105, BUG-106.
- **Risk.** Low. The worst case is an empty account left behind, with a message.
- **Performance and storage.** About 65 bytes per row in the undo record on this device (652 KB for 10,000 rows). Snapshots get smaller after a big undo. The list of deletions keeps its shape.
- **Done when.** An account or holding edited after the import stays, a row that two imports hold stays until both are undone, and a deletion made by hand is still remembered after a large undo.
- **Built** (2026-12-23). One planner for both kinds of import (`planUndo` in `P/domain/import/undo.ts`), with its words in `P/ui/import-undo.ts`. Undo also brings back entries an import took out (one that a later import has too waits for that import) and sets back what it changed, and says what stayed and why, in Settings and on the import's own last screen. The last 100 imports can be undone, for 30 days each. A tab that still runs v1.1.0 can't undo an import of this version: it says so and changes nothing.
- **Performance:** undoing 10,000 rows takes 0.8 to 1.0 seconds in Chrome on the test machine, from tap to list. It was 0.5 to 0.7 before. The difference is reading the stored records again before deleting. Deciding what goes takes under 10 ms of it, also with 99 other imports in the history or with every row in a later import too; 20 to 30 ms when the import had taken out card bills that auto-pay records, with 20,000 entries.
- **Storage:** on this device only: 50 to 65 bytes per row an import added or found already there (about 510 KB for 10,000 rows with short notes), a copy of each record it created, and up to 100 records in place of 25. Snapshots: nothing for an import undone before the next upload or backup. Before, 4,000 such rows put 3,000 entries (427 KB) on the list in every snapshot. One undone row adds 14 bytes for its mark.

### B34. Import reads files as banks and brokers write them

- **What you get.** Files with lines above the header, no header, semicolons or tabs, CR and DR, "Rs. 500" and European numbers read right. What can't be read is listed with the reason. Two sample values from the file under each column choice.
- **Closes.** BUG-44, BUG-48, BUG-49, BUG-64, BUG-65, BUG-67, BUG-68, BUG-94, BUG-95, BUG-96, BUG-97, BUG-103.
- **Risk.** Low. Anything in doubt becomes a question or a skipped row. Rows already imported must keep their ids, or a repeat import adds them again.
- **Performance and storage.** A few more passes over the text. Nothing stored.
- **Done when.** Every shape tried reads right or says why not, and the ids of the files in today's tests don't change.
- **Built** (2026-12-23). See the entries it closes. The columns step shows the line with the names, two values of each column, and how dates and numbers are read, each with a real example. Cells copied from a spreadsheet can be pasted.
- **Performance:** a file of 20,000 rows is read in about 30 ms.
- **Storage:** none. The ids of the files in the tests are the same as before.

### B35. The same rows once, and a quick second import

- **What you get.** The second import from the same bank goes straight to the review. No doubles across devices, tabs, renamed or archived holdings, and rows typed by hand.
- **How.** Ids of created accounts, holdings and categories made from their content. The file's own symbol kept on the holding (one new optional field, synced). The column choices kept per layout on this device. A second comparison by account, date, amount and direction that only asks.
- **Closes.** BUG-14, BUG-15, BUG-16, BUG-51, BUG-70, BUG-86, BUG-87, BUG-90, BUG-102.
- **Risk.** Medium. Matching decides where rows go. It needs an entry in `docs/MIGRATION_HISTORY.md`, and a check that an older copy keeps the new field.
- **Performance and storage.** One lookup by date and amount, built once per review. Under 1 KB per remembered layout on this device, and a short text per imported holding in synced data.
- **Done when.** The same file on two devices, in two tabs, after a rename and after archiving adds nothing twice, and a typed row in the file is asked about.
- **Built** (2026-12-23). See the entries it closes. Next month's file of the same bank goes from choosing it straight to the review, when every name in it is known and nothing is in doubt; one line there says how it was read, with an example and a way to change it. Entries that past imports put in twice are listed in Settings under "Look for doubles". The list changes nothing by itself: each pair has "Delete" for either one, and "Both are right" hides it. Pairs that stand for one row of a file (two devices answered differently) come first, are listed without a tap, and the Dashboard says which account or holding they are in.
- **Performance:** bank: in the figures under B30. Trades: working out the review for 10,000 in 100 holdings takes about 15 ms when all are new and about 30 ms when all are there already; with all 10,000 asked about, about 40 ms. The list of doubles takes about 75 ms for 40,000 entries, only when asked for. Measured in Node.
- **Storage:** synced: `importedAs`, 60 to 230 bytes, only on an entry that was answered "the same" or that became a transfer, and the same again on the list of deletions when such an entry is deleted. `importSymbols`, about 25 bytes a holding. Entries of a holding that an import creates are a little smaller than before, 258 bytes and not 292, because its id is shorter and stands in every entry twice. On this device only: under 1 KB per remembered layout, at most 30.

### B36. Brokers' own words, splits and fees

- **What you get.** Splits and bonus shares add units at no cost, a buyback is a sale, "Bought" and "Sold" are understood, unknown words are asked about, and a fee already inside the total isn't added again.
- **Closes.** BUG-46, BUG-47, BUG-98, BUG-104.
- **Risk.** Low. Units at no cost are a buy at 0, which the app already knows. No screen may show it as an unknown cost.
- **Performance and storage.** None.
- **Done when.** 100 units and a split that adds 150 give 250, and the fee cases give 1,005 and 1,012.
- **Built** (2026-12-23). See BUG-46, 47, 98 and 104: 250 units, 1,005 and 1,012.
- **Performance:** none that can be measured (10,000 rows are read in about 30 ms, as before).
- **Storage:** no new field. A reinvested dividend is two entries, about 290 bytes each.

### B37. Transfers, card payments and corrections in an import

- **What you get.** Likely pairs (the same amount, opposite directions, two of your accounts, a few days apart) offered as one transfer. A warning for rows from before a balance correction, and for payments that card auto-pay already makes.
- **Closes.** BUG-17, BUG-89, BUG-93.
- **Risk.** Medium. A wrong pair hides real spending, so nothing is paired without a tap. The second file must recognise its side of the pair, or it comes back at the next import.
- **Performance and storage.** Uses the lookup of B35. One entry in place of two.
- **Done when.** A bank and a card file with one payment give 20,000 spending and no income, with the right balances, with and without auto-pay, and when both files are imported twice.
- **Built** (2026-12-23). See BUG-17, 89 and 93. Nothing is paired, taken out or left out without an answer, each pair can be ticked off, and undo sets back what was changed. Card files imported in any order give each month its own auto-payment, and a payment the bank's file has too keeps the bank's amount.
- **Performance:** in the figures under B30. Working out what auto-pay will add takes about 60 ms with 20,000 card and bank entries, after each answer.
- **Storage:** one entry in place of two, with the ids of both files' rows in `importedAs`.

### B38. Finding import and understanding it

- **What you get.** A line and a button on the empty screens, "Where do I get this file?", ⓘ on each choice, "Step 2 of 4" in place of cut-off names, undo linked from the list with both its limits, and errors that say what to do. The window works with a keyboard and a screen reader, and its controls are 44 px high.
- **Risk.** None. **Performance and storage.** None. It doesn't depend on the others.
- **Done when.** Checked at 320 and 390 px for sizes, names and focus.
- **Built** (2026-12-23). The Dashboard, Transactions and Investments say on their empty screens that a file can be brought in, with a button that opens the import. Both imports have an ⓘ next to the title, "Where do I get this file?", an ⓘ on each choice and a link to undo with both its limits. On a phone the steps read "Step 2 of 4: Columns". Every dialog in the app is now announced as one with its title, keeps the Tab key inside, closes with Escape (or asks, when something would be lost), and gives the focus back to the button that opened it. Boxes and buttons in dialogs are 44 px high. Checked at 320, 390 and 1280 px.
- **Performance:** none. **Storage:** none.

**Not included.** Reading Excel or PDF files (cells copied from a spreadsheet can be pasted instead), a ready-made profile for each bank, and dropping likely duplicates without asking.

**Open questions for the owner.**
1. Should a new statement change the balance? Suggested: ask each time, with the likely answer picked from the dates.
2. Broker history onto a typed holding: replace or add? Suggested: always ask, with nothing picked.
3. A row that looks like one typed by hand: skip it or import it? Suggested: show them together and ask once.
4. Should the app look for doubles from past imports, after B35? Suggested: a list that changes nothing by itself.

**The owner's answers** (2026-12-23).
1. Should a new statement change the balance? Ask each time, with nothing picked.
2. Broker history onto a typed holding: always ask, replace or add.
3. A row that looks like one typed by hand: ask, with the details of both so it is clear what each one is.
4. Doubles from past imports: a list that changes nothing by itself.

## B39. Wallet holdings to check

**Status.** Done (2026-12-24), approved by the owner as the fix of BUG-21, BUG-34 and BUG-35. How it works, with examples, tests and limits: their Status lines in `docs/BUGS.md`.

**What you get.** The panel "Wallet holdings to check" on Investments and a line on the Dashboard; the question when an account that has wallet holdings is archived or loses its address; "not read", "not found" and "not counted" badges; "Stop counting", "Count again", "It's gone" and "Keep it at this value" in the holding; a line in the Refresh banner for every holding that drops to 0, comes back, or counts again, also when the wallet was read because a transaction was added; when a value typed today counts, the line names that one. When two holdings count the same money, or may, both amounts are shown wherever the app asks, and before "Count again" is saved.

**Why it was worth doing.** Net worth kept money of wallets that nothing reads any more, and lost money when a service answered with an empty list. Both without a word.

**Performance and storage.**
- Performance: Neutral. Measured with 200 wallet holdings and 20,000 entries. Working out what is in doubt takes 1.5 ms when all is well and up to 10.9 ms when all 200 are, once per change of the data, and nothing for people with no wallet. With 400 holdings in two accounts, 200 of them asked about beside another one, it takes 13.2 ms. The plan of a refresh takes 5.6 ms (2.5 ms before), the gain of every holding 1.6 ms (0.4 ms before), the flows of the return 4.2 ms (1.6 ms before). Saving an answer for all 200 takes 33 ms (stop) or 127 ms (keep). No new request to any service.
- Storage: Small, but in synced data. 25 bytes more per value read from a wallet, for the mark of the wallet (ten holdings refreshed every week: 13 kB a year). About 90 bytes per holding that is stopped, 230 bytes per answer "keep" or "gone", and about 45 bytes more when it was kept beside another holding. On the device, not synced: 65 bytes per holding that wasn't found. Nothing for anyone without a wallet.

**Not included.** Recognising a deposit's own token in one account and the deposit in another as the same money.

---

## B40. Allocation by currency

**Status.** Done (2026-12-30), approved by the owner.

**What you get.** The Dashboard's Allocation card has a switch, "By type" and "By currency", as soon as your accounts and investments are in more than one currency. By currency, each row says how much there is of it, in that currency and in the display one, and its share. Both lists show shares now, and add up to the same total. What you choose stays until the app is opened again.

**How it works.** `netWorth` adds up `byCurrency` in the same pass and from the same figures as the split by type, so neither can count money that the other doesn't. An investment counts under the currency it is recorded in, whatever it owns; the ⓘ beside the switch says so.

**Performance and storage.**
- Performance: Neutral. With 60 accounts and 400 holdings the net worth calculation takes 0.04 ms where it took 0.03 ms, once per change of the data while such a card is open. No request.
- Storage: None. The choice is kept in memory only.

**Tests.** "the same assets split by currency" in `tests/portfolio.test.ts` (debts, money lent, a record only, a settled holding, one without a value, money above zero on a card, a currency without a rate) and a step in the journey "a deposit that pays out, and a flat that is let".

**Not included.** What an investment owns inside it. Money above zero on a credit card or a loan is in net worth but, as before, in neither split. One person's share: "By account / broker" has that choice.

---

## Considered and not recommended

The ratings here are reasoned from the code, except where a figure is said to be measured.

- **Deletions that carry through a merge.** Done in 2026-12 for BUG-03 and BUG-04: each device remembers what it deleted, its snapshots carry the list, and a merge asks (`src/lib/sync/deletions.ts`, `docs/MIGRATION_HISTORY.md`). Deletions made by an older version still come back. Performance: Neutral, one look at the list for each record in a merge. Storage: Medium, in synced data: about 106 bytes for each deletion and 3,000 at most, so up to 300 to 430 KB on each device and in every snapshot.
- **Thinning out the daily saved values.** One value per holding per refresh day is kept for good (`P/domain/prices.ts:19`). With 45 holdings refreshed weekly that is about 2,300 small records a year, which is not a problem yet. Deleting them in bulk would fill the deletion list (3,000 entries) and push out real deletions. B05 would also start using them. Performance: Neutral, as the values are read at each start but there are few. Storage: it would save about 0.5 MB a year for those 45 holdings, and add up to 300 KB of deletions to each snapshot.
- **Automatic bank feeds.** Needs a server, keys and a paid service. Performance: Small cost, a few requests each time it looks for new entries. Storage: Small, in synced data, about 0.3 KB for each entry as with an import. The keys to the bank would lie on a server.
- **Reminders while the app is closed.** Needs a server to send them. Notices inside the app are covered by B02 and B21. Performance: Neutral on the device. Storage: Negligible on the device, but the server would have to know what is due and when.
- **Reading PDF or spreadsheet statements.** Large libraries and error-prone results. Banks offer CSV; B08 makes that route smoother. Performance: Noticeable cost for whoever uses it, as a library for such files has to be loaded first; the whole app is 395 KB compressed today, and a library for PDF may well be as large again (not measured). Storage: None in your data; the browser's copy of the app grows by that library.
- **Budgets per category.** New synced data and a new screen. The period comparison in B06 answers "am I spending more than usual" with no new data. Revisit after B06. Performance: Small cost, one pass over the month while the section is open. Storage: Small, in synced data, one short record for each category with a budget, in every snapshot.
- **Goals inside Portfolio.** The retirement calculator already has linked goals and set-aside pools (`src/types/retirement.ts:13-17`). A second goals system would duplicate it. Performance: Small cost, only while the section is open. Storage: Small, in synced data, one record for each goal, in every snapshot.
- **Index comparison and target allocation.** Possible without keys, using an index fund's price history from the fund host already in use. It adds settings and charts for something glanced at a few times a year. Performance: Small cost, one more request for each index and one more line in a chart, only while it is open. Storage: Small on this device for the prices of the index, and a few bytes for each target in synced data.
- **Finding a fund or coin by name.** The form sends you to another site to look up a code (`P/ui/Investments.tsx:137-142`). The same two hosts offer search, and the new information sent would be the text you type. Useful, but only on the day a holding is added. Performance: Neutral, one request for each search, after a pause in the typing. Storage: None.
- **Encrypting the "sync moved" note.** The note is a plain file holding the new account's email address (`src/lib/google/drive-provider.ts:217-231`). It sits in your own Drive folder, visible only to accounts that already have the folder, and a locked device must be able to read it. Little gain. If the address bothers you, the note could drop it and keep only the date. Performance: Neutral. Storage: None, the note stays one small file of about 150 bytes.
- **Two tabs refreshing wallets at once.** The save step already re-reads storage inside the write lock (`P/state/store.ts:700-766`). What remains is request spacing across tabs and a view that lags until reload. Rare with one person per device. A browser lock around the refresh would close it in a few lines if it ever bites. Performance: Improves a little, as the second tab would send no requests of its own. Storage: None.
- **Receipt token that keeps its value.** If a position answers in full without listing its receipt token, and the token's own balance could not be read, the token keeps its last value (`P/domain/wallets.ts:434`). The same money can count twice until the next good read. It heals by itself. Worth a test and a small fix the next time that file is open, not a backlog item. Performance: Neutral, one more test at a refresh. Storage: None.
- **Remembering which Dashboard sections were open after a reload.** They start closed each time the app opens, on purpose, so figures are not on show when it is opened near others. Within one open page they now stay as you left them (B22). Performance: Noticeable cost, as an open section is worked out at each start: with Net worth open the Dashboard takes 737 ms at 200,000 transactions, against 50 ms with all closed (measured for B22). Storage: Negligible, one short setting on this device.
- **Questions in your own words, read by a model on the device.** Built and tried in 2026-12, and left out before any release. Fixed rules read a question right or ask back, but people put things in more ways than rules can know. A model takes any wording, and then gives a wrong figure that looks right. Of 184 English questions written by somebody else, the rules got 108 right and none wrong, and asked back for the other 76. A model of 0.3 GB, trained for this, got 110 right and 63 wrong, and Gemma 4 E2B (2.8 GB) 95 right and 88 wrong. A model that is good enough runs on a server, and the data would have to go there. Look again when small models are much better, with the same kind of test. Performance: Noticeable cost, 3 to 6 s for the first question with the small one and about 1 s for the next ones, measured on a computer with one processor; a phone is slower. Storage: Large, 0.3 to 2.8 GB on each device that has it, nothing in synced data.
- **Merging without review.** The review step is the guard against data loss. Performance: Neutral, the same merge without the screen. Storage: None. What it would cost is the check, not time or space.
