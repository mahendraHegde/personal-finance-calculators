# Backlog: proposed next work

Date: 2026-12-06

This is a list of things the app could do next, most useful first. It was written by reading the code in the working tree as it stands today, including the uncommitted Google sync work. The app was not run and the tests were not run, so every statement about current behaviour comes from the code and is pointed at with a file and line.

**Every item below is PROPOSED unless its status says otherwise. Nothing gets built until you say so.**

How to approve: reply with the ids, for example "approve B01, B02, B07". You can also approve part of an item ("B11 without the automatic refresh") or decline one. Most items change Portfolio code. None of that starts before its item is Approved.

Status values: Proposed, Approved, In progress, Done, Declined.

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

Performance and efficiency impact: what the item does to speed and lightness once it exists. It covers the time to open the app and draw the screens touched, work done on every change or every sync, memory, network requests, and battery and data use on a phone. These ratings are reasoned from the code, not measured, because the app was not run.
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
| B01 | Undo for deletes, and a confirmation before deleting a holding | Anyone entering data on a phone: a mis-tap no longer destroys a transaction or a holding's whole history | S | low | Neutral | None | Proposed |
| B02 | Backup and storage health shown in the app | You: you can see when the last backup was made and whether this device has unsaved changes | S | low | Neutral | Negligible | Proposed |
| B03 | A way back after Replace, Merge or Restore | Every synced device: the app keeps a copy before it overwrites data, and can undo the last load | M | medium | Small cost | Medium (this device only) | Proposed |
| B04 | Balance per account, with a running-balance view | Whoever checks the app against a bank or card statement | M | none | Small cost | None | Proposed |
| B05 | Net worth over time | You: see whether the household is getting richer, month by month | M | none | Small cost | Small (this device only) | Proposed |
| B06 | Spending answers: parent categories, any period, comparisons | Whoever asks "where did the money go this month" | M | none | Small cost | None | Proposed |
| B07 | One exchange-rate rule for every total | Households with accounts in more than one currency: totals for the same period agree | S | none | Small cost | None | Proposed |
| B08 | Import that remembers each bank and suggests categories | Whoever imports statements: far less re-mapping and re-categorising each month | M | low | Small cost | Per device: Small. Synced: Small, in every snapshot | Proposed |
| B09 | Change several transactions at once | Whoever tidies up after an import | M | low | Improves | None | Proposed |
| B10 | Faster entry on a phone | Whoever adds expenses on the go: fewer taps per entry | S | none | Neutral | Negligible | Proposed |
| B11 | Holdings: how old each value is, plus figures the app already computes | Whoever reads the Investments screen: stale prices and failed refreshes become visible | M | low | Neutral. Automatic refresh option: Noticeable cost | None. Automatic refresh option: Large | Proposed |
| B12 | Plain-language explanations across the Portfolio screens | Phone users: every figure can be explained by a tap, not a mouse hover | M | none | Neutral | None | Proposed |
| B13 | Phone navigation, dialogs and charts | Phone and keyboard users: Back works, long forms are not lost, charts answer to a tap | M | none | Neutral | Negligible | Proposed |
| B14 | Safer releases: tests before deploy, and a "new version" prompt | Every device: a broken release is stopped, and old open tabs are told to reload | S | none | Neutral | None | Done |
| B15 | "Re-pick folder" with the same safeguards as changing account | Synced households: a device cannot quietly split off into another folder | S | medium | Neutral | Negligible | Proposed |
| B16 | Restore from an earlier Drive snapshot | You, after a bad import or delete noticed days later | M | medium | Small cost | None | Proposed |
| B17 | Retirement plan that survives a lost device | Whoever uses the retirement calculator: plan and scenarios are no longer tied to one browser | M | medium | Route A: Neutral. Route B: Small cost | Route A: None. Route B: Small (Drive) | Proposed |
| B18 | Retirement calculator kept in step with Portfolio | Same person: the plan shows how old its Portfolio numbers are and can refresh them | S | none | Neutral | Negligible | Proposed |
| B19 | Export as a spreadsheet file | You or an accountant: transactions and holdings in a file any spreadsheet opens | S | none | Neutral | None | Proposed |
| B20 | Gains, dividends and interest per financial year | You at tax time | L | none | Small cost | Negligible | Proposed |
| B21 | Repeating and upcoming items | Whoever tracks rent, SIPs, salary and subscriptions | L | medium | Step 1: Small cost. Step 2: Small cost | Step 1: None. Step 2: Small, in every snapshot | Proposed |
| B22 | Filters and screen settings kept until the page reloads | Anyone who moves between tabs: a filter, period or shown balance is still set on coming back | S | none | Small cost | None | Done |
| B23 | Tagged releases, and the version shown in the app | You: only a numbered release reaches the devices, each device shows which one it runs, and a bad release can be rolled back | S | low | Neutral | Negligible (a few bytes on each snapshot file's properties) | Done |

## B01. Undo for deletes, and a confirmation before deleting a holding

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

**Status (2026-12).** Merge is done: Settings offers Undo merge for the device's last merge, from a copy kept in a separate browser database (`pf-merge-undo`, see `docs/MIGRATION_HISTORY.md`). Replace, Restore and the automatic load at start-up still keep no copy. The merge keeps going if the copy can't be written, and says it can't be undone, instead of stopping as suggested below.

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

**What you get.** A line on the Dashboard with net worth at each month end, back to your first record. Tap a month to see the figure and its split into cash, investments and debts.

**Why it is worth doing.**
- Net worth is shown for today only (`P/ui/Dashboard.tsx:299`).
- The app saves a value per holding per refresh day (`P/domain/prices.ts:19`) and only ever reads the newest (`P/domain/holdings.ts:40-47`). The history is stored and unused.
- The balance function takes a date, but the date only drives interest; it adds up every transaction regardless of date (`P/domain/networth.ts:122-212`).
- The only charts are a donut and a 12-month bar chart (`P/ui/components.tsx:692`, `764`).

**What it would take.** A pure function "net worth at a date": account balances from transactions up to that date, each holding at its latest saved value on or before that date (cost so far when no value exists yet), deposits accrued to that date with the existing rule, converted at that month's rate. Computed only when the section is opened. A line chart that answers to a tap and has a table behind it. Files: `P/domain/networth.ts`, `P/domain/holdings.ts`, `P/ui/Dashboard.tsx`, `P/ui/components.tsx`. No new outside host. It asks `api.frankfurter.dev` for more past rates than today; what is sent stays the same (currency codes and dates). Size M.

**Risks and what must not break.** Read-only, nothing new is stored. The picture has honest limits that the chart must state: before a holding's first saved value it counts at cost, so early gains are understated, and "reports only" imports never moved a balance.

**Performance and storage.**
- Performance: Small cost. Built as one walk through transactions and holding events in date order, giving a point at each month end, the work grows with the number of records, not with records times months. It runs only when the section is opened, like the other Dashboard sections (`P/ui/Dashboard.tsx:174-186`). Past rates are fetched in ranges of up to a year, at most 12 requests per run, one second apart (`P/services/fx-history-service.ts:25-29`). Five years in three foreign currencies is about 15 requests the first time on a device, then none.
- Storage: Small, on this device only. Month-end rates are cached in localStorage (`P/services/fx-history-service.ts:20`): about 180 entries, around 5 KB, for five years and three currencies. Nothing is added to IndexedDB or Drive.

**Done when.**
- The last point equals today's net worth figure.
- One past month matches a figure worked out by hand in a test.
- Months that rest on cost instead of a saved value are marked.
- The chart works by tap and has a text alternative.
- No record is written.

**Not included.** Daily points. Comparison with an index. Storing net worth snapshots.

**Depends on.** B07 for the rate rule. B13 for the tap pattern on charts.

**Open questions for the owner.** Before a holding's first saved value, show it at cost or leave a gap?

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
- Performance: Small cost. Each transaction gets a rate lookup by date. The lookup is a quick search, but it rebuilds a converted rate table on every call (`P/ui/helpers.ts:122-151`). On a ledger of 10,000 rows the totals would redo that 10,000 times for each filter change. Keeping one converted table per rate date removes the repeat, and would also speed up the monthly chart that pays this cost today. The ledger already applies filters at low priority, so ticking and typing stay instant (`P/ui/Expenses.tsx:143-147`). No new network requests.
- Storage: None. It reads the rates this device already keeps.

**Done when.**
- For a fixed data set, the year's category totals, monthly bars and ledger total agree.
- Changing today's rate does not change a past month.
- A test uses hand-computed expected values.

**Not included.** Per-holding return in the display currency, which the code lists as a later step (`P/domain/holdings.ts:4-5`).

**Depends on.** Nothing.

**Open questions for the owner.** None, beyond accepting the one-time shift in past totals.

## B08. Import that remembers each bank and suggests categories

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

**What you get.** Each holding shows the date of its value, and old values are marked. The holding's detail view adds gain, units held, average cost and income received. A failed price refresh leaves its reason on the holding until the next success. A value you typed today is not replaced by a refresh.

**Why it is worth doing.**
- A value of any age counts as current (`P/domain/holdings.ts:56-67`), and no date is shown on the cards.
- The fund price source returns the date of the price (`src/lib/prices/mfapi.ts:36`). The refresh keeps only the price and currency (`P/services/price-service.ts:76`).
- Refresh is a manual button (`P/ui/Investments.tsx:479`). The quiet refresh after an edit discards its errors (`P/ui/Investments.tsx:457-461`).
- Gain and income are computed (`P/domain/holdings.ts:398-430`), as are units held (`P/domain/holdings.ts:88-107`). The detail view shows value, invested and return only (`P/ui/Investments.tsx:1421-1436`).
- A refresh protects only its own record if you edited it (`P/domain/prices.ts:74-79`). A value typed in separately for today loses to the refresh, because the later record wins (`P/domain/holdings.ts:32-37`).
- The quality badge prints a raw word such as "cost-estimate" on this screen (`P/ui/Investments.tsx:702`) and a friendly label on the Dashboard (`P/ui/Dashboard.tsx:511`).

**What it would take.** Take the value date from the newest valuation. One "old after N days" setting in `src/config.ts`. Extend the detail view. Keep the last refresh outcome per holding. Make the refresh skip a holding that has a hand-typed value for today. Files: `P/ui/Investments.tsx`, `P/ui/Dashboard.tsx`, `P/domain/holdings.ts`, `P/domain/prices.ts`, `P/services/price-service.ts`. No new outside host. Size M.

**Risks and what must not break.** One change to what a refresh writes (the skip rule), covered by a test. Nothing else touches stored data.

An optional part needs your decision: refresh prices by itself when the app opens, at most once a day. The same tickers and wallet addresses would go to the same hosts as today, but without a tap. It would also have to wait until the device has caught up with the shared folder. Two devices that refresh on the same day write different amounts under the same record id (`P/domain/prices.ts:19`), and a merge then asks about each holding (`src/lib/sync/merge.ts:177-180`).

**Performance and storage.**
- Performance, proposed parts: Neutral. The value date comes from the same scan that already finds the newest value (`P/domain/holdings.ts:40-47`), and the extra figures are already computed. The skip rule saves a write.
- Storage, proposed parts: None. The last refresh outcome stays in memory.
- Performance, automatic refresh option: Noticeable cost. Each first open of the day would send one request per mutual fund (`src/lib/prices/mfapi.ts:45-58`), a coin price request, a Google Sheets round trip, and the wallet reads, which are spaced out on purpose and take seconds. It then writes a commit and uploads the whole document.
- Storage, automatic refresh option: Large over time. A refresh saves one value of about 0.2 KB per holding per day (`P/domain/prices.ts:19`), in synced data, and nothing prunes them. Forty holdings on 300 days a year are about 12,000 records and 2.4 MB a year, repeated in every later snapshot. What would keep it down: refresh at most once a week, or show fresh prices without saving them, or show a "prices are N days old" line and leave the tap to you.

**Done when.**
- Every holding shows its value date, and values past the limit are marked.
- The detail view shows gain, units, average cost and income, each with a plain explanation.
- A failed refresh shows its reason on the holding.
- A hand-typed value for today survives a refresh (test).
- The badge wording is the same on both screens.

**Not included.** A value-over-time chart per holding. Searching for a fund by name.

**Depends on.** Nothing.

**Open questions for the owner.** When is a hand-entered value old (suggested: 90 days) and a live price old (suggested: 7 days)? Automatic refresh on open: yes or no? If yes, which limit keeps its cost down: at most once a week, or fresh prices shown without being saved?

## B12. Plain-language explanations across the Portfolio screens

**What you get.** Every figure, section and input in Portfolio opens a short explanation on tap, as the retirement calculator already does. A word means the same thing on every screen.

**Why it is worth doing.**
- The tap-to-explain control exists only in the retirement tool (`src/components/retirement/ui.tsx` and the retirement sections that use it).
- Portfolio puts explanations in hover text, which a phone cannot show: the stat cards (`P/ui/components.tsx:669`, used at `P/ui/Investments.tsx:505`, `511`, `521`), badges (`P/ui/components.tsx:389`), the sync pill (`P/ui/PortfolioApp.tsx:51`), auto-pay rows (`P/ui/Expenses.tsx:402`).
- Your standing rule is that every input, section and result has an accurate explanation readable on a phone. Portfolio does not meet it yet.

**What it would take.** Move the control to a shared place. Go through the Portfolio screens one by one, write each text, and remove information that exists only as hover text. Mostly writing and checking. Files: `P/ui/components.tsx` and the Portfolio screens. No outside host. Size M.

**Risks and what must not break.** No data risk. A wrong explanation is worse than none, so each text is checked against the calculation it describes. One small marker per figure, no extra buttons.

**Performance and storage.**
- Performance: Neutral. The explanations are text in the app's code, a few KB once compressed. They are fetched once and then served from the browser's cached copy of the app.
- Storage: None.

**Done when.**
- A written list of Portfolio figures exists, and each one has an explanation reachable by tap and by keyboard.
- No information is available only on hover.

**Not included.** A help page or tour.

**Depends on.** Nothing. B04, B05, B06 and B11 add figures that need the same treatment.

**Open questions for the owner.** Do you want to review the wording screen by screen before it ships?

## B13. Phone navigation, dialogs and charts

**What you get.** The phone's Back button closes the open dialog, or returns to the previous tab, and no longer leaves the app. A tap outside a half-filled form does not throw the form away. Charts show their figures on tap and have a list of numbers behind them for screen readers.

**Why it is worth doing.**
- The current tab lives in memory (`P/ui/PortfolioApp.tsx:174`) and the app writes no browser history, so Back exits. The app always opens on Portfolio (`src/App.tsx:8`).
- Any tap on the dimmed area closes a dialog (`P/ui/components.tsx:631`). That includes the import mapping and the transaction form.
- The dialog has no dialog role, no Escape key, and a close button with no name for screen readers (`P/ui/components.tsx:573-643`).
- The donut and bar charts reveal figures on mouse hover only (`P/ui/components.tsx:728`, `813`). The Dashboard tells phone users to "hover a month for the figures" (`P/ui/Dashboard.tsx:469`).

**What it would take.** A small history layer for tabs and dialogs. Dialog fixes in one shared component: role, name, Escape, focus returning to where it was, and a "discard changes?" question only when a form has been edited. Tap support and a hidden table for the two charts. Files: `P/ui/PortfolioApp.tsx`, `src/App.tsx`, `P/ui/components.tsx`. No outside host. Size M.

**Risks and what must not break.** No data risk. Back handling must not trap anyone in the app, and must not disturb the Google sign-in window. Dashboard sections must still start closed.

**Performance and storage.**
- Performance: Neutral. History entries live in the browser and involve no data work. The table behind each chart is a few dozen rows.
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
- Storage: None for your data. The icons add about 36 KB to the browser's cached copy of the app.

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

**What you get.** A transaction can be marked as repeating: rent, a monthly investment, salary, a subscription. The Dashboard lists what falls due in the next 30 days and offers one tap to add each. The app never adds one by itself.

**Why it is worth doing.**
- There is no repeating item in the data model (`P/model/types.ts`).
- The only "coming up" list is for maturing deposits (`P/ui/Dashboard.tsx:254-287`, `src/config.ts:36`).
- Regular items are typed in afresh each month.

**What it would take.** Two steps:
- Step 1 (size S to M, risk none): spot likely repeats from history, same category and similar amount about a month apart, and show a read-only "usual monthly items" list with what is still missing this month. No new stored data.
- Step 2 (size L, risk medium): saved schedules as a new synced collection, with a due list and one-tap add.

**Risks and what must not break.** Step 2 adds a collection to the database, to snapshots and to merge. An older open tab would skip a collection it does not know (`P/state/sync-controller.ts:2151-2159`). Step 1 has none of this.

**Performance and storage.**
- Step 1. Performance: Small cost. One grouped pass over the last 12 to 18 months of transactions, when its Dashboard section is opened. Storage: None.
- Step 2. Performance: Small cost. One more collection is read into memory at start (`P/state/store.ts:238-248`), tiny at this size, and the due list is worked out from a few dozen schedules.
- Step 2. Storage: Small, but in synced data. A schedule is about 0.3 KB. Thirty schedules are about 9 KB on each device and about 12 KB in every snapshot, so about 12 MB across a full folder of 1,000.

**Done when.**
- Step 1: for a data set with known monthly rent and salary, both are listed and a missing one is flagged.
- Step 2: a schedule made on one device appears on another after sync, and a due item is added only on tap.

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
- Measured in headless Chrome on the development container (not a phone), with made-up data over 10 years and 300 holdings, median of 7 returns to the tab. Manage with balances shown: 148 ms at 200,000 transactions, against 44 ms with them hidden. Dashboard with Net worth open: 371 ms at 100,000 transactions, against 42 ms with every section closed. The Dashboard could not be measured at 200,000: opening any of its figure sections there blanks the app, with or without this change (BUG-84).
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
- A bad release can be rolled back by running the deploy by hand on an older tag. `CLAUDE.md` lists the releases never to roll back past (none yet).
- After each push to `main`, Claude asks whether to release it and suggests the version (`CLAUDE.md`, Releases).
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
- `CLAUDE.md` Releases and `README.md` Deployment.

**Risks and what must not break.** Sync: the new file property is optional, read back only in the form the app writes, and never asked for by older copies (`tests/release.test.ts` lists files with it, without it and with junk in it). A tag that doesn't match `package.json` is refused, so the label can't disagree with the release. Rolling back past a data change is the one dangerous move; the list in `CLAUDE.md` is the guard, and it is a rule, not a check.

**Performance and storage.**
- Performance: Neutral. Nothing new runs while the app is used; the label is a constant.
- Storage: Negligible. About 20 bytes in each snapshot file's properties in Drive, outside the snapshot's contents.

**Done when.**
- A tag deploys and a push to `main` doesn't (the workflow's trigger).
- The tag check refuses a branch run, a tag of another form (v1.0.0-rc1, v1.0), a wrong version and a commit off `main` (checked by running the workflow's check step on this repo's history: a tag on `main` passed; the others were refused).
- The label shows the release at 390 px and on desktop without crowding the tab buttons. Measured at 320 px: 9 px clear of the Retirement button even for a version as long as v1.10.12.

**Not included.** A changelog in the app. Showing other devices' versions in the app (the data is there for it now).

## Considered and not recommended

- **Deletions that carry through a merge.** Done in 2026-12 for BUG-03 and BUG-04: each device remembers what it deleted, its snapshots carry the list, and a merge asks (`src/lib/sync/deletions.ts`, `docs/MIGRATION_HISTORY.md`). Deletions made by an older version still come back.
- **Thinning out the daily saved values.** One value per holding per refresh day is kept for good (`P/domain/prices.ts:19`). With 45 holdings refreshed weekly that is about 2,300 small records a year, which is not a problem yet. Deleting them in bulk would fill the deletion list (3,000 entries) and push out real deletions. B05 would also start using them.
- **Automatic bank feeds.** Needs a server, keys and a paid service.
- **Reminders while the app is closed.** Needs a server to send them. Notices inside the app are covered by B02 and B21.
- **Reading PDF or spreadsheet statements.** Large libraries and error-prone results. Banks offer CSV; B08 makes that route smoother.
- **Budgets per category.** New synced data and a new screen. The period comparison in B06 answers "am I spending more than usual" with no new data. Revisit after B06.
- **Goals inside Portfolio.** The retirement calculator already has linked goals and set-aside pools (`src/types/retirement.ts:13-17`). A second goals system would duplicate it.
- **Index comparison and target allocation.** Possible without keys, using an index fund's price history from the fund host already in use. It adds settings and charts for something glanced at a few times a year.
- **Finding a fund or coin by name.** The form sends you to another site to look up a code (`P/ui/Investments.tsx:137-142`). The same two hosts offer search, and the new information sent would be the text you type. Useful, but only on the day a holding is added.
- **Encrypting the "sync moved" note.** The note is a plain file holding the new account's email address (`src/lib/google/drive-provider.ts:217-231`). It sits in your own Drive folder, visible only to accounts that already have the folder, and a locked device must be able to read it. Little gain. If the address bothers you, the note could drop it and keep only the date.
- **Two tabs refreshing wallets at once.** The save step already re-reads storage inside the write lock (`P/state/store.ts:700-766`). What remains is request spacing across tabs and a view that lags until reload. Rare with one person per device. A browser lock around the refresh would close it in a few lines if it ever bites.
- **Receipt token that keeps its value.** If a position answers in full without listing its receipt token, and the token's own balance could not be read, the token keeps its last value (`P/domain/wallets.ts:434`). The same money can count twice until the next good read. It heals by itself. Worth a test and a small fix the next time that file is open, not a backlog item.
- **Remembering which Dashboard sections were open after a reload.** They start closed each time the app opens, on purpose, so figures are not on show when it is opened near others. Within one open page they now stay as you left them (B22).
- **Merging without review.** The review step is the guard against data loss.
