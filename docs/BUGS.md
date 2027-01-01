# Portfolio app: bug audit

**Before you work on an entry:** what happens, the steps, and what the owner has decided count. In an entry that is still open, the rest is unverified: the cause, the suggested fix, the effort, the risk, its cost in speed and storage, and the references to files and lines. They are estimates from older versions of the code. Reproduce it on the latest `main` and research them again, as `AGENTS.md` says under "Entries in `docs/BUGS.md` and `docs/BACKLOG.md`".

## What this is

An audit of the Portfolio (investment) app at commit 3b065d6, the version that is deployed. The aim was to find and document problems, not to fix them. No source or test file was changed.

There are 214 entries: 3 Critical, 44 High, 87 Medium and 80 Low. 144 are fixed and 69 are still open. 1 stays as it is, as the owner decided. BUG-80 and BUG-81 were added on 2026-12-18 by a later review of sync, BUG-82 and BUG-83 on 2026-12-19, and BUG-84 on 2026-12-19 while measuring B22 on the large test data. BUG-85 to BUG-107 were added on 2026-12-23 by a second check of the CSV import, which also ran every open import entry again on v1.1.0. All of them still happened there. `docs/BACKLOG.md` groups them into B30 to B38, which fixed them the same day. BUG-108 and BUG-109 were added on 2026-12-24 by the last review of what a deletion leaves behind. BUG-110 to BUG-125 were added on 2026-12-25 and 2026-12-26 by the reviews of the changes planned as v1.2.0, and are open. BUG-126 to BUG-129 were added on 2026-12-26 by the review before that release. BUG-130 to BUG-149 were added on 2026-12-26, after it, by a round of tests that use the app in a browser as a person does. All of them were seen there. BUG-130 to BUG-143 were fixed on 2026-12-26 and 2026-12-27. BUG-150 and BUG-151 were added the same day, each the cause of a journey that failed now and then: one in the browser, when the app is killed in the middle of a write, and one in the app, when "Review now" is tapped twice. BUG-152 was seen the same day, while testing what a lost answer from Drive does. BUG-153 to BUG-156 were found while the first 14 of them were fixed. BUG-157 to BUG-159 were found on 2026-12-27, while the journeys for broker files, bank files and wallets were written, and BUG-160 the same day, while checking what BUG-157 leaves behind. BUG-161 to BUG-174 were found the same day by the reviews of the fixes for BUG-150 to BUG-160. BUG-175 was found on 2026-12-28 by the first run of the journeys on GitHub, and fixed that day. BUG-176 to BUG-180 were found the same day by the reviews before the next release. BUG-176 was fixed that day, the others are open. BUG-181 to BUG-184 were found on 2026-12-29 by the last reviews of recurring payments. BUG-181 was fixed on 2026-12-31, the others are open. BUG-185 to BUG-197 were found the same day by two more reviews, GitHub's test run and the fixes for both, before recurring payments were released. BUG-185, BUG-186 and BUG-192 were fixed that day, BUG-187 and BUG-188 on 2026-12-31, and the others are open. BUG-198 was found on 2026-12-28, while a new feature was planned, and fixed that day. BUG-199 was found on 2026-12-29 and fixed that day. BUG-200 and BUG-201 were found at that time too, and are open. BUG-202 was found on 2026-12-30 by the review of B40, and fixed the day after. BUG-203 to BUG-211 were found on 2026-12-31 by the reviews of net worth over time (B05) and of the bug fixes of that day. BUG-203 was fixed that day, the others are open. BUG-212 was found by the last of those reviews, and fixed on 2027-01-01. BUG-213 and BUG-214 were found that day by the review before v1.6.0, and are open. What to fix first is in "Order of work" below the summary. Several entries are small and share one cause, so the number of separate fixes is lower than the number of entries.

**In scope.** Everything under `src/features/portfolio/` and the libraries it uses (`src/lib/money`, `fx`, `prices`, `sync`, `storage`, `crypto`, `google`, `solana`, `evm`, `util`), and how `src/App.tsx` mounts it. The retirement calculator was out of scope.

**How it was done.**
- Five passes: the money and returns logic, CSV import, sync merge and backup, the six known sync items, and wallets. The last four were done by helper reviewers. Their key probes were run again and their line references spot-checked before a finding was entered here.
- Reading the code from first principles. The existing tests were not trusted, because they were written to match the code. They all pass at this commit (14 suites, type check clean), including for every bug below.
- Probes: small scripts that load the real modules and print what they return, next to a value worked out by hand. Each finding says which probe shows it and what it printed. The probes are kept outside the repository by the owner and run with `npx --prefix <repo> tsx <probe file>`; they import the app's modules from a frozen copy of this commit. They are not needed to fix anything: each entry gives the steps and the expected figures.
- Sync, backup, wallet and import probes use an in-memory database and a pretend Google or a pretend network. No real account, wallet address or network service was used.
- Two findings were also checked in a browser: a private headless Chrome with a throwaway profile and made-up sample data, driven by script (`ui_*.js` in the probe folder). The other findings about forms are from reading the form code, and say so.

**How to read the labels.**
- Paths. `P/` stands for `src/features/portfolio/`.
- Severity. Critical: a wrong money figure a person would act on, or lost or damaged data, in a normal flow. High: the same in an unusual but realistic situation, or a seriously misleading display. Medium: wrong in edge cases, or confusing, with limited harm. Low: wording, cosmetics, minor robustness.
- Confidence. "Confirmed by probe", "Confirmed by reading" (the exact lines are given), or "Suspected" (with the reason it was not confirmed).
- Effort. S: under an hour. M: a few hours. L: a day or more.
- Fix risk. How likely a fix is to break something else. It says when stored data would need a repair.
- Performance and storage. The line under the first line of each entry, and the column "Speed and storage" in the summary. It says what the fix costs or saves: when the app opens, at each change, at each sync, in requests, and in what is stored on this device and in each snapshot. For an open entry that is the fix it suggests, for a fixed one the fix that is in the app. What isn't mentioned is unchanged. "None" means no work worth noting, no request more and nothing stored differently, so there is nothing to convert and an older version reads the data as before. "Measured" figures come from made-up data on a computer, not a phone, which is several times slower. "Read in the code, not measured" says so.
- **Needs OK.** A fix that makes the app slower or changes what is stored, or changes figures that people see today, is built only after the owner has agreed to that cost.
- The six open items from the earlier sync review are included and marked "known, from the sync review". Each was checked again and is still true at this commit.

## Summary

| ID | Title | Area | Severity | Confidence | Effort | Fix risk | Speed and storage | Worth fixing |
|---|---|---|---|---|---|---|---|---|
| BUG-01 | A loan or card debt typed as a normal (positive) number is counted as money you own | Net worth, Accounts | Critical | Confirmed by probe and in the browser | M | Medium (existing accounts need a one-time review, no schema change) | Small: 23 bytes on an account in your favour | Fixed |
| BUG-02 | Importing broker history into a holding that was added by hand doubles its units and cost, with no warning | Import, holdings | Critical | Confirmed by probe | M | Medium (replacing hand-entered buys must be an explicit, undoable choice) | At an import only: 20 ms for 10,000 trades | Fixed |
| BUG-03 | Correcting a holding's quantity on one device, then merging on another, counts the holding twice, and the first device takes the result back without asking | Sync, merge | High | Confirmed by probe | S to M for the direct causes, L for a general fix | Low for the direct fixes, High for recording deletions in general (changes stored data and merge together) | List of deletions: at most 300 to 430 KB in each snapshot | Fixed |
| BUG-04 | A backup restore is undone by any other device that merges, and the restoring device takes the removed rows back without asking | Sync, restore | High | Confirmed by probe | S for the wording, M for the guard | Low | Uses the list of BUG-03 | Fixed |
| BUG-05 | On merge, an edit to an account, holding, person, category or holding entry made on the other device is pre-selected to be thrown away | Sync, merge | High | Confirmed by probe | M | Medium (more starts would show a review unless bookkeeping fields are ignored in the comparison) | Small: 38 bytes on each record saved | Fixed |
| BUG-06 | "By family member" ignores money moved between two people's accounts | Net worth by person | High | Confirmed by probe | M | Medium (changes every per-person figure, nothing stored changes) | None | Fixed |
| BUG-07 | A holding entered by cost only, then given a buy with units, is priced as if only the new units exist | Investments, live prices | High | Confirmed by probe | S | Low | None | Fixed |
| BUG-08 | A fixed deposit with a value typed by hand ignores every deposit added after that value | Investments, fixed deposits | High | Confirmed by probe | S | Low | None | Fixed |
| BUG-09 | A holding's currency can change after it has history, and choosing an account changes it without asking | Investments, holding form | High | Confirmed in the browser | S | Low | None | Fixed |
| BUG-10 | Settling a fixed deposit erases the interest it earned from both return figures | Returns, fixed deposits | High | Confirmed by probe | M | Medium (a repair of already settled deposits is optional and needs care) | New optional fields: 120 bytes on a closing sale | Fixed |
| BUG-11 | Switching card auto-pay off, archiving the card or changing the paying account rewrites every past auto-payment | Accounts, card auto-pay | High | Confirmed by probe | M | Medium (every synced device rebuilds these rows, so all must run the new rule) | None | Fixed |
| BUG-12 | Transaction import turns expenses into income for card exports and for expense sheets that contain one refund | Import, transactions | High | Confirmed by probe | S | Low | At an import only: 0.4 s for 20,000 rows | Fixed |
| BUG-13 | Negative numbers in separate debit and credit columns flip the direction of every such row | Import, transactions | High | Confirmed by probe | S | Low | None | Fixed |
| BUG-14 | Importing the same file twice doubles everything if one column is mapped differently the second time | Import, duplicates | High | Confirmed by probe | M | Low (the extra check must only warn, never drop rows) | At an import: 0.2 s. New optional field on matched entries | Fixed |
| BUG-15 | An account created by an import is not remembered, so the next import can land in another person's account of the same name and add every row again | Import, transactions | High | Confirmed by probe | S | Low | Small, on this device only | Fixed |
| BUG-16 | A repeat import creates a second copy of a holding that was archived, renamed, or first imported under another account choice | Import, holdings | High | Confirmed by probe | M | Medium (a new optional field on holdings that syncs) | Small: 25 bytes a holding | Fixed |
| BUG-17 | Importing both a bank and a card statement counts card payments twice in reports and invents income | Import, transactions, reports | High | Confirmed by probe (a known design limit: the wizard does not mention it) | S for a warning, M to L for pairing | Low | At an import only. One entry in place of two | Fixed |
| BUG-18 | Importing part of a holding's history deletes the owner's cost estimate and collapses the cost basis | Import, holdings | High | Confirmed by probe | M | Medium (keeping an estimate can count money twice, so the choice must be visible) | At an import only | Fixed |
| BUG-19 | Restoring a damaged plain backup can wipe most of the local database while the screen still shows the old data | Storage, restore | High | Confirmed by reading (the browser database was not run; rests on standard IndexedDB behaviour) | S to M | Low | None | Fixed |
| BUG-20 | A price or wallet refresh has no visible effect when a value with a later date exists, and still says "Updated" | Investments, refresh | High | Confirmed by probe (wallet refresh), confirmed by reading (ticker price refresh) | S to M | Medium (the rule "never overwrite a value entered by hand" must stay intact) | Less: a refresh saves only what changed | Fixed |
| BUG-21 | Wallet holdings keep counting at their last value, with no warning, once no account reads the wallet any more | Wallets | High | Confirmed by probe | M | Low (do not archive holdings automatically, their cost records live on them) | Small: 25 bytes on a wallet value | Fixed |
| BUG-22 | A buy or sell dated in the past leaves the saved value at the old quantity | Investments, valuation | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-23 | A sale can leave a holding with negative units: property or gold entered by value cannot be sold, and overselling is accepted | Investments, sell | Medium | Confirmed by probe | M | Low | Small: one more record after a part sale | Fixed |
| BUG-24 | A fixed deposit shows no value for the rest of the evening after an entry dated today, for people west of UTC | Investments, fixed deposits, time zones | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-25 | The "As of" date of an opening balance is ignored: older transactions added later are counted on top of it | Accounts, balances | Medium | Confirmed by probe | M | Medium (changes balances of accounts that have rows before the date) | Needs OK: balances change. 9 ms at 200,000 entries | Partly fixed. The rest: Yes |
| BUG-26 | Editing the amount of a transfer between two currencies keeps the old amount on the receiving side | Transactions, transfers | Medium | Confirmed by reading | S | Low | None | Fixed |
| BUG-27 | Number fields do not accept a decimal comma, and two places drop the typed value silently | Forms | Medium | Confirmed by reading | S | Low | None | Fixed |
| BUG-28 | Card auto-pay pays a statement a second time when it was paid by hand before the due date | Accounts, card auto-pay | Medium | Confirmed by probe | M | Medium (auto-pay rows are derived on every device) | Needs OK: payments change on every device | Later |
| BUG-29 | Restore applies any JSON that parses: a file without a numeric version cuts the device off from sync while it says "synced" | Sync, restore | Medium | Confirmed by probe | S to M | Low (files that load today could be refused, so keep accepting numbers written as text) | Small: 90 ms per file at 200,000 entries | Fixed |
| BUG-30 | "Change password" says existing backups stay readable, but a backup downloaded earlier opens on a new device only with the old password | Backup, password | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-31 | A restore cannot be completed when the folder holds a snapshot this device has not read | Sync, restore | Medium | Confirmed by probe | M | High (it is exactly the overwrite the upload guard exists to stop) | Needs OK: one upload, on a tap | Partly fixed. The rest: Later |
| BUG-32 | The merge dialog lists conflicts that are not real differences | Sync, merge | Medium | Confirmed by probe | S | Low | Less: 60 ms for a merge, not 69 | Fixed |
| BUG-33 | If a save or delete fails, the form still closes and nothing is said | Forms, robustness | Medium | Confirmed by reading | M | Low | None | Fixed |
| BUG-34 | A lending service that answers "OK" with an empty or partial list sets real positions to 0, with no warning | Wallets, Solana lending | Medium | Confirmed by probe for the app's behaviour. Not known whether the services ever answer this way (no live service was contacted) | S for a banner line, M for the rest | Low for the banner line. Medium for the rest (a closed position could keep its value if a service really drops closed rows) | Small, on this device only | Fixed |
| BUG-35 | Recording a buy dated today on a wallet holding blanks its value, and a failed re-read says nothing | Wallets | Medium | Confirmed by probe | S | Low | Small: 25 bytes on a wallet value | Fixed |
| BUG-36 | Returns show a total loss after money moves between two positions of the same wallet | Wallets, returns | Medium | Confirmed by probe | S for a note, M to L for a "moved to" action | Low for the note | None for the note | Yes |
| BUG-37 | After a forgotten-password reset, reloading the same tab stalls sync on "Vault doesn't match" (known, from the sync review) | Sync, folder password | Medium | Confirmed by probe (known, from the sync review; still true) | S | Low | Small: 1 request more per sync | Fixed |
| BUG-38 | An interrupted forgotten-password reset leaves no way forward in the app after reopening (known, from the sync review) | Sync, folder password | Medium | Confirmed by probe (known, from the sync review; still true) | M | Medium (touches the rule for dropping a key and the check before every upload) | None | Fixed |
| BUG-39 | A device gives up the folder's key when the newest snapshot from another device is damaged and the password file is missing (known, from the sync review) | Sync, folder password | Medium | Confirmed by probe (known, from the sync review; still true) | M | Medium (this check is what stops a device putting its password file into someone else's folder) | Only after a failed proof: up to 5 downloads | Yes |
| BUG-40 | "Turn on protection" can start a second key over a folder that is already encrypted | Sync, folder password | Medium | Confirmed by probe | S | Medium (the guard decides when a device may create a key) | One request, at the first set-up | Fixed |
| BUG-41 | Undoing an import deletes the account it created, together with the opening balance the owner added afterwards | Import, undo | High | Confirmed by probe | S | Low | On this device only: undo records | Fixed |
| BUG-42 | "Type" column mode misreads common values and ignores the sign of the amount | Import, transactions | High | Confirmed by probe | S to M | Low | At an import only | Fixed |
| BUG-43 | A reversed buy (negative quantity and negative amount) adds cost instead of being skipped | Import, holdings | Medium | Confirmed by probe | S | Low | At an import only | Fixed |
| BUG-44 | European number formats are half accepted: some rows are skipped and others come in wrong by a factor of 1000 | Import, number parsing | Medium | Confirmed by probe | S to M | Low | None | Fixed |
| BUG-45 | Holdings import writes amounts of another currency into a holding without converting, with only a warning line | Import, holdings | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-46 | Share splits, bonus shares and reinvested dividends cannot be imported correctly, and the defaults drop or misfile them | Import, holdings | Medium | Confirmed by probe | S to M | Low | None. No new field | Fixed |
| BUG-47 | Import fees: a fee column written as negative numbers is dropped, and a fee is added twice when the amount already includes it | Import, holdings | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-48 | A CSV file that breaks the quoting rules can change amounts or lose rows with nothing reported | Import, file reading | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-49 | The "which currency is this file in" question is skipped when a currency column exists but does not hold currency codes | Import, transactions | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-50 | Choosing the file in the transaction import jumps past the options of step 1 | Import, transactions | Medium | Confirmed by reading | S | Low | None | Fixed |
| BUG-51 | A real purchase is dropped as a duplicate when an identical row arrives in another file for the same holding | Import, duplicates | Medium | Confirmed by probe | M | Low | At an import only | Fixed |
| BUG-52 | A transaction dated in the future already changes today's balance and net worth | Accounts, balances | Low | Confirmed by probe | S | Low | Needs OK: balances change. 9 ms at 200,000 entries | Later |
| BUG-53 | Yearly return (XIRR) gives a wrong or missing answer in three edge cases | Returns | Low | Confirmed by probe | S | Low | None | Partly fixed. The rest: Later |
| BUG-54 | A fee typed on a dividend, value or adjustment entry is saved but never used | Investments, entries | Low | Confirmed by probe | S | Low | None | Later |
| BUG-55 | Google Finance prices are matched by row position, so two refreshes at once could swap prices | Live prices, Google Sheet | Low | Confirmed by reading | S | Low | None | Later |
| BUG-56 | The first deposit or cost of a holding can only be edited through "Set quantity held", which demands a quantity | Investments, holding detail | Low | Confirmed by reading | S | Low | None | Later |
| BUG-57 | A manual exchange rate is applied on every keystroke while it is being typed | Settings, exchange rates | Low | Confirmed by reading | S | Low | Less: saved once, not at every key | Fixed |
| BUG-58 | The amber message in Settings stays after the folder's password has been accepted (known, from the sync review) | Settings, sync messages | Low | Confirmed by reading (known, from the sync review; still true) | S | Low | None | Fixed |
| BUG-59 | Restoring a backup with the folder's password leaves the "different password" banner up (known, from the sync review) | Sync, restore | Low | Confirmed by probe (known, from the sync review; still true) | S | Low | None | Fixed |
| BUG-60 | Password messages contradict each other, and say "your data" where the folder's password is meant (known, from the sync review) | Sync, wording | Low | Confirmed by probe (known, from the sync review; still true) | S | Low | None | Fixed |
| BUG-61 | The reset's "this device is behind" message tells the owner to use a control that does not exist | Sync, wording | Low | Confirmed by reading | S | Low | None | Fixed |
| BUG-62 | A crash between two writes can leave the device's key and its password record out of step | Sync, folder password | Low | Suspected (by reading, the window is one step wide and was not reproduced) | M | Medium | New optional field, on this device only | Fixed |
| BUG-63 | The import undo list keeps only the last 25 imports, while the screen says "kept for 30 days" | Import, undo | Low | Confirmed by probe | S | Low | On this device only: up to 100 undo records | Fixed |
| BUG-64 | Import date edge cases: future dates in holdings, two-digit years, trailing characters, silent day-first guess | Import, dates | Low | Confirmed by probe | S | Low | None | Fixed |
| BUG-65 | Common ways of writing amounts are refused, so rows or whole files are skipped | Import, number parsing | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-66 | Undo can leave an empty holding behind, or restore an old cost next to a newer one | Import, undo | Low | Confirmed by probe | S | Low | On this device only | Fixed |
| BUG-67 | A cell that equals a built-in JavaScript property name (such as "constructor") crashes the transaction import | Import, robustness | Low | Confirmed by probe | S | Low | None | Fixed |
| BUG-68 | The import's column guesses can pick the wrong column | Import, column mapping | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-69 | Smaller gaps between the import preview and what is written | Import, holdings | Low | Confirmed by probe | S | Low | At an import only | Fixed |
| BUG-70 | An imported row that the owner deleted comes back on the next import of the same file | Import, duplicates | Low | Confirmed by probe | S to M | Low | Small: uses the list of deletions | Fixed |
| BUG-71 | A device with a wrong clock wins merge defaults and is labelled "edited more recently" | Sync, merge | Low | Confirmed by probe | S | Low | None | Fixed |
| BUG-72 | The review before a replace or restore lists at most 50 rows of each kind, and applies all of them | Sync, review dialog | Low | Confirmed by reading | S | Low | None until the tap | Later |
| BUG-73 | A damaged encrypted backup is reported as a wrong password | Backup, wording | Low | Confirmed by probe | S | Low | None | Fixed |
| BUG-74 | A restore does not check whether the data changed while its review dialog was open | Sync, restore | Low | Confirmed by reading | S | Low | None | Fixed |
| BUG-75 | Picking sides per conflict can produce a category three levels deep, which the two-level screens cannot show | Sync, merge | Low | Confirmed by probe | S | Low | None: 0.01 ms per merge | Later |
| BUG-76 | Saving the key in the browser would never finish if its database transaction were aborted | Storage, key store | Low | Confirmed by reading | S | Low | None | Later |
| BUG-77 | Two listed lending positions that map to the same key: the second is dropped without a word | Wallets, Kamino | Low | Confirmed by probe for the app's behaviour. Not known whether the service ever lists two entries with one key | S | Low | None | Later |
| BUG-78 | Address checks: a mistyped EVM address is accepted, and a 32-byte secret has the same shape as a Solana address | Wallets, address entry | Low | Confirmed by probe | S to M | Low | None | Later |
| BUG-79 | Smaller wallet robustness points | Wallets, robustness | Low | Confirmed by probe or by reading, as marked | S each | Low | None | Later |
| BUG-80 | A card payment that fell due while the app was closed turns a simple catch-up into a review | Sync, card auto-pay | Medium | Confirmed by probe | S | Low | None. A due payment can wait 30 s | Fixed |
| BUG-81 | A card payment is recorded with this device's old card settings when another device changed them before the due date | Sync, card auto-pay | Medium | Confirmed by probe | M | Medium (when auto-pay runs is shared by every review path) | None | Fixed |
| BUG-82 | A merge asks which amount to keep for a card payment that auto-pay works out again anyway | Sync, merge, card auto-pay | Low | Confirmed by probe | S | Low | None | Fixed |
| BUG-83 | A tab keeps showing data another tab has since changed, such as a merge that tab undid | Sync, two tabs | Low | Confirmed by probe | S | Low | Small: one read when a tab is shown | Fixed |
| BUG-84 | With a large history, opening Net worth, Holdings, a return or a breakdown on the Dashboard blanks the whole app | Returns, Dashboard | High | Confirmed in the browser | S | Low | Less: large data opens at all | Fixed |
| BUG-85 | Holdings import stores a rupee trade book in dollars unless the person notices | Import, holdings | High | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-86 | The same file on two devices, or in two tabs, doubles what it creates | Import, duplicates, sync | High | Confirmed by probe and in the browser | M | Medium | Less: ids are shorter | Fixed |
| BUG-87 | A row typed by hand that is also in the file counts twice | Import, duplicates | High | Confirmed by probe | M | Low | At an import: 0.2 s. New optional field on matched entries | Fixed |
| BUG-88 | Undoing one import takes out rows a later import also contained | Import, undo | Medium | Confirmed by probe | M | Low | On this device only | Fixed |
| BUG-89 | A statement imported into an account with a balance correction counts the money twice | Import, balances | Medium | Confirmed by probe | S | Low | At an import: 60 ms per answer | Fixed |
| BUG-90 | Rows imported as "Reporting only" can't be switched by importing again | Import, duplicates | Medium | Confirmed by probe | S to M | Low | None. An existing field | Fixed |
| BUG-91 | The advice about trade rows gives wrong reports | Import, transactions | Medium | Confirmed by probe | S | Low | At an import only | Fixed |
| BUG-92 | A holdings import can move a bank balance or stop a deposit's payout, and the review doesn't say so | Import, holdings, linked accounts | Medium | Confirmed by probe | S to M | Low | At an import: 10 ms per answer | Fixed |
| BUG-93 | Card auto-pay plus an imported statement pays the card twice | Import, card auto-pay | Medium | Confirmed by probe | M | Medium | At an import: 60 ms per answer | Fixed |
| BUG-94 | Common file shapes can't be imported, and the screen doesn't say why | Import, file reading | Medium | Confirmed by probe and in the browser | M | Low | None | Fixed |
| BUG-95 | A currency sign that disagrees with the account is ignored | Import, currency | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-96 | An account column overrides the account the person chose | Import, transactions | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-97 | Rejected orders and pending card rows are imported | Import, file reading | Medium | Confirmed by probe | S | Low | None | Fixed |
| BUG-98 | Several brokers' words, and files without an action column, don't import | Import, holdings | Medium | Confirmed by probe and in the browser | S to M | Low | None | Fixed |
| BUG-99 | Correcting the direction and importing again adds the file a second time | Import, duplicates | Medium | Confirmed by probe | S | Low | At an import only | Fixed |
| BUG-100 | Undoing a big import makes the device forget what else was deleted | Import, undo, sync | Medium | The list confirmed by probe, the effect on a merge by reading | S to M | Medium | Less: smaller snapshots after a big undo | Fixed |
| BUG-101 | Undo deletes a holding the person has set up since | Import, undo | Medium | Confirmed by probe | S | Low | On this device only | Fixed |
| BUG-102 | A row the bank put in another category is imported again | Import, duplicates | Medium | Confirmed by probe | S | Low | At an import only | Fixed |
| BUG-103 | Older Windows text files store broken letters | Import, file reading | Low | Confirmed in the browser | S | Low | None | Fixed |
| BUG-104 | Only one fee column can be chosen | Import, holdings | Low | Confirmed by probe | S | Low | None | Fixed |
| BUG-105 | Undo doesn't forget the choices that were wrong | Import, undo | Low | Confirmed by probe | S | Low | On this device only | Fixed |
| BUG-106 | An empty account or category stays after undoing two imports | Import, undo | Low | Confirmed by probe | S | Low | On this device only | Fixed |
| BUG-107 | The result of an import can be lost or look like a failure | Import, robustness | Low | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-108 | A record deleted on one device and kept on another comes back on the first without a question | Sync, merge | Medium | Confirmed by probe | S | Low | Small: 30 ms per look, not 15 | Fixed |
| BUG-109 | The first unlock of a folder from 2026-07 or earlier can bring back a deleted entry | Sync, upgrade | Low | Confirmed by probe | M | Medium (the only way in for such a folder) | None: one download more, once | Later |
| BUG-110 | A backup with a damaged field in an entry is accepted, and one without a date blanks the Transactions tab | Backup, restore | Low | Confirmed in the browser | S | Low (a check that is too strict would refuse a good backup) | Small: 14 ms per file at 200,000 entries | Later |
| BUG-111 | A merge can forget a deletion without noting that it did, when the list of deletions is full | Sync, merge | Low | Confirmed by probe | S | Low | None | Later |
| BUG-112 | After a password reset that was cut short, the device says all is well while no other device can open the folder | Sync, password | Low | Confirmed by probe | S | Medium (password and key code) | None | Later |
| BUG-113 | A deposit with a part taken out pays the last typed value at maturity, without the interest since | Investments, fixed deposits | Medium | Confirmed by probe | S to M | Medium (changes what counts as paid out) | Needs OK: payouts change | Later |
| BUG-114 | Two investment forms go through all records on every key | Investments, performance | Low | Confirmed by probe | S | Low | Less: 9 ms and 37 ms saved per key | Later |
| BUG-115 | Some badly written amounts in an import file are read instead of refused | Import, file reading | Low | Confirmed by probe | S | Low | None | Later |
| BUG-116 | A row can be left out when two files each hold a part of the same day | Import, duplicates | Medium | Confirmed by probe | M | Medium (a looser rule adds rows twice) | None | Later |
| BUG-117 | The forms for a transaction and for a holding's entry drop fields they don't know | Forms, older copies | Low | Confirmed by probe | S | Low | None. Keeps later fields | Before the next new field on an entry |
| BUG-118 | A buy that was stored with only an amount can't be saved again | Investments, forms | Low | Confirmed by reading | S | Low | None | Later |
| BUG-119 | Three guards on saving have no test | Tests | Low | Confirmed by probe | S | None | None | Later |
| BUG-120 | The import review shows a wrong figure for the "No" answer while "Yes" is chosen | Import, review | Low | Confirmed in the app | S | Low | At an import: 60 ms more per answer | Later |
| BUG-121 | An old statement's payment can move money between two paying accounts | Accounts, card auto-pay | Low | Confirmed by probe | S | Low | None | Later |
| BUG-122 | A card file that has only the payment of an old statement can't be imported with "auto-pay records it" | Import, card auto-pay | Low | Confirmed by probe | S | Low | None | Later |
| BUG-123 | The first opening of v1.2.0 can change a bank's estimated interest, without a message | Accounts, card auto-pay, estimated interest | Low | Confirmed by probe | S | Low | None | Later |
| BUG-124 | Undoing an import after a card's auto-pay was changed brings a payment back from the wrong account, or not at all | Import undo, card auto-pay | Medium | Confirmed by probe | M | High (three attempts each broke a rarer case) | On this device only | Later |
| BUG-125 | Undoing a card file can drop or move the payment for entries typed into that old statement since | Import undo, card auto-pay | Medium | Confirmed by probe | M | High (five attempts each broke a rarer case) | At an undo only | Later |
| BUG-126 | A bank or broker file with one date after today is read month first, without a question | Import, dates | Critical | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-127 | A value typed before a file came to that device counts for the units in the file after a sync | Investments, import, sync | High | Confirmed by probe | S | Medium (a rule that asks too often breaks BUG-86) | Small: one look per merge or load | Fixed |
| BUG-128 | "A different payment" about one row adds the row that is the typed entry, without a question | Import, duplicates | High | Confirmed by probe | S | Low | At an import only | Fixed |
| BUG-129 | A transfer matched to the bank's row and the card's own row are never listed as a double | Import, duplicates, transfers | High | Confirmed by probe | S | Low | None | Fixed |
| BUG-130 | The same deposit payout, renewal or balance correction recorded on two devices counts twice after a merge | Sync, fixed deposits, balance corrections | High | Confirmed by probe and in the browser | M | Medium (record ids, which merges go by) | 22 bytes more on a payout, 39 less on a renewal, new records only. The note in a merge: 50 to 200 ms once with 200,000 entries | Fixed |
| BUG-131 | Recording a dividend, rent or interest takes a value typed by hand out of net worth | Investments, net worth | High | Confirmed by probe and in the browser | S | Low to Medium (net worth figures change) | No extra time. Net worth goes up for those affected; the owner agreed | Fixed |
| BUG-132 | Moving an entry to an account in another currency keeps the number | Transactions, currencies | High | Confirmed by probe and in the browser | S to M | Low | None | Fixed |
| BUG-133 | A date that can't be read is saved as today | Forms, dates | High | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-134 | "1.500" in a currency without decimals is saved as 1.5 | Forms, amounts | Medium | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-135 | The currency of an account can be changed while an investment uses it only as its cash account | Accounts, currencies | Medium | Confirmed by probe and in the browser | S | Low | None: 0.07 ms when an account form opens | Fixed |
| BUG-136 | Exchange rates freeze after the device's date was once ahead | Exchange rates, prices | High | Confirmed by probe and in the browser | S | Low | None: 0.1 ms when the app opens, 0.3 ms at a fetch | Fixed |
| BUG-137 | An open form saves its old copy over a newer change | Forms, sync, several tabs | High | Confirmed by probe and in the browser | M | Medium (every form that saves goes through it) | 0.2 ms in a save. A tab that is behind another one loads the data first in some cases | Fixed |
| BUG-138 | The question before an account is deleted says "Nothing uses it" though it holds money | Accounts, deleting | High | Confirmed by probe and in the browser | S | Low | None: 0.7 ms while the question is open | Fixed |
| BUG-139 | A full Google Drive only says "Couldn't sync just now" | Sync, messages | Medium | Confirmed by probe and in the browser | S | Low | Less network while Drive is full | Fixed |
| BUG-140 | When the browser clears the app's data while the app is open, nothing in the app can save what is on the screen | Storage, messages, backup | High | Confirmed by probe and in the browser | M | Medium (a backup from another source) | None until it happens. A backup reads one row more | Fixed |
| BUG-141 | The header says "Synced" before anything was sent | Sync, messages | Medium | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-142 | A failed answer during an app update replaces the offline copy of the app | App update, offline use | Medium | Confirmed by probe and in the browser | S to M | Medium (a mistake here reaches every device and is hard to take back) | No request more. BUG-153 has since added a few milliseconds at each opening | Fixed |
| BUG-143 | A Drive folder in the bin still says "Synced" | Sync, Google Drive | High | Confirmed by probe and in the browser | S to M | Low | One small request, only when the folder lists nothing | Fixed |
| BUG-144 | Correcting the price of a purchase made in another currency leaves the charge as it was | Transactions, currencies | Medium | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-145 | An expense marked "reporting only" starts to move money when it is made a transfer | Transactions, transfers | Medium | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-146 | The bank entry of a settled deposit can be changed or deleted without a hint | Transactions, fixed deposits | Medium | Confirmed by probe and in the browser | S | Low | None: 0.03 ms when a form opens | Fixed |
| BUG-147 | The exchange rate service is believed whatever it answers | Exchange rates | Medium | Confirmed by probe and in the browser | S | Low | Under 0.5 ms per answer and when the app opens. Up to 2 ms with ten years of stored rates | Fixed |
| BUG-148 | A merge can suggest an older name over a newer one, for a record that was deleted and kept | Sync, merge | Medium | Confirmed by probe and in the browser | S | Low to Medium (what a merge suggests) | About 65 bytes on a record that a merge keeps against a deletion | Fixed |
| BUG-149 | The form for a category drops fields it doesn't know | Forms, older copies | Low | Confirmed by probe and in the browser | S | Low | None. Keeps later fields | Before the next new field on a category |
| BUG-150 | After the browser was killed in the middle of a write, it can lose the whole database at a later start | Storage, backup | High | Confirmed by probe, without the app | S to L (see the options) | Medium | A note of 34 characters. Needs OK for the rest: a second copy takes storage | Partly fixed. The rest: Later |
| BUG-151 | "Review now" tapped twice opens the question a second time, after it was answered | Sync | Low | Confirmed by probe | S | Low | None | Yes, small |
| BUG-152 | A new file that the browser sent twice reads as another device's, and sending stops | Sync, messages | Medium | Confirmed by probe | S | Low | None. One request more in this rare case, to delete the second file | Fixed |
| BUG-153 | A new release whose page arrives without its scripts opens empty, also offline for ten minutes | App update, offline use | Medium | Confirmed by probe and in the browser | S | Medium (a mistake here reaches every device and is hard to take back) | A few milliseconds at each opening (measured in the entry); the owner agreed | Fixed |
| BUG-154 | An entry in another currency than its account counts with its bare number | Accounts, balances, merge | Medium | Confirmed in the browser | S to M | Low (nothing is converted) | About 2 ms in a merge and 3 ms in the balance check with 200,000 entries | Partly fixed. The rest: Later |
| BUG-155 | After an older backup is restored, the other device's merge deletes a deposit's payout but keeps the deposit ended, so its money is nowhere | Sync, restore | High | Confirmed by probe | S to M | Medium (the app's own prices must not get a new edit time) | At a restore 0.6 to 1.1 s more with 200,000 entries, up to 38 bytes on a record that it changes back, and 70 more on a value of an investment. The owner agreed | Fixed |
| BUG-156 | The second press of a double one confirms or deletes what comes up under it, for example a backup over newer data | Restore, investments, Manage | High | Confirmed in the browser | S | Low | Six buttons are off for a second. One timer each time | Fixed |
| BUG-157 | Undoing an import that two devices made says "you changed them" about records nobody changed, and leaves them there | Import, undo, sync | Low | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-158 | A bank file whose date column has an unusual name loses its Dr/Cr column when the app guesses the columns | Import | Low | Confirmed by probe and in the browser | S | Low to Medium (which columns are guessed) | None | Fixed |
| BUG-159 | The first refresh of a wallet doesn't say that Kamino answered with an error | Wallets | Low | Confirmed by probe and in the browser | S | Low | None | Yes, small |
| BUG-160 | An investment whose last trade is taken out keeps its last live price and goes on counting | Investments, live prices, import undo | Medium | Confirmed by probe and in the browser | S | Low (only figures that are wrong today change) | None: not measurable with 200,000 entries. The net worth of those affected goes down. Nothing stored | Fixed |
| BUG-161 | The app goes on asking about coins of a wallet that it has just found, when they have no price | Wallets, messages | Medium | Confirmed in the browser | S | Low | None | Yes, small |
| BUG-162 | Two devices take turns in changing a card's automatic payment, without end | Accounts, card auto-pay, sync | High | Confirmed by probe and in the browser | S to M | Medium (a recorded payment can change once) | About 4 ms at each look at the card payments with 200,000 entries | Fixed |
| BUG-163 | A double press on "Check" also answers "Do you owe this?", and one on "Both are right" answers for the next pair too | Cards and loans, import | Low | Confirmed in the browser | S | Low | Three buttons are off for a second. One timer each time | Fixed |
| BUG-164 | A value typed before an import doesn't count again after that import is undone, when a live price was saved since | Import undo, live prices | Low | Confirmed in the browser | S | High without a note in the import's record, Medium with one | About 40 bytes for such an investment, on the device only | Won't fix: the simple ways counted money that isn't there, and the one that is right stores about 40 bytes for each investment. The owner decided on 2026-12-27 |
| BUG-165 | Nothing on the screen says that a backup is being restored, or that it is done | Restore, messages | Low | Confirmed in the browser | S | Low | None | Yes, small |
| BUG-166 | A double press on "Next" in an import leaves a row out, or answers a question, and one on "Import" can undo it at once | Import | Medium | Confirmed in the browser | S | Low | Each step of an import is off for its first second. One timer each time | Fixed |
| BUG-167 | A double press on "Merge" also agrees to "Combine both devices", before anybody has read its choices | Sync, merge | Medium | Confirmed in the browser | S | Low | That window is off for its first second. One timer | Fixed |
| BUG-168 | A double press on "Track again" or "Count again" counts a wallet's holding twice | Wallets, net worth | Medium | Confirmed in the browser | S | Low | None | Fixed |
| BUG-169 | A review that takes the place of another one can be agreed to at once | Sync, restore | Low | Confirmed in the browser | S | Low | None | Fixed |
| BUG-170 | Small points on screens | Import, investments, Manage, keyboard | Low | Seen in the browser | S each | Low | None | Yes, small |
| BUG-171 | A bank file with a column for what is still to be paid can come in with that in place of the amounts | Import | Medium | Confirmed by probe and in the browser | S | Low to Medium (which columns are guessed) | None | Fixed |
| BUG-172 | A double press on a line of the list also answers for that holding in its window, and one on "delete" in Manage archives | Investments, wallets, Manage | Medium | Confirmed in the browser | S | Low | Seven buttons are off for a second. No timer more | Fixed |
| BUG-173 | A double press on the bin of a row in the retirement calculator removes the next row too | Retirement calculator | Low | Confirmed in the browser | S | Low | Needs OK: the bins are off for a second after each. One timer | Yes, small |
| BUG-174 | A merge asks about one entry again and again, on three devices, after a correction, a deletion and the same file again | Sync, merge, import | Medium | Confirmed by probe | S to M | Medium (which copy a merge suggests) | About 65 bytes on a copy that a merge keeps over one that was written later, and a merge changes its time. The owner agreed to the 65 | Fixed |
| BUG-175 | Help that nobody asked for opens when an ⓘ comes up under a resting mouse, and can cover the × of the window | Every screen with an ⓘ | Low | Confirmed in the browser | S | Low | None | Fixed |
| BUG-176 | The yearly return of an investment is far too high once rent, a dividend or interest came in after its last value | Returns, investments, Dashboard | High | Confirmed by probe and in the browser | S | Low to Medium (returns of holdings with an old value change) | None | Fixed |
| BUG-177 | Help can stay open after the page was scrolled with the mouse wheel | Every screen with an ⓘ | Low | Confirmed in the browser | S | Low | None | Yes, small |
| BUG-178 | The journey for a broker's file fails when the browser has a wider font | Tests | Low | Confirmed in the browser | S | Low | None | Yes, small |
| BUG-179 | A device that never synced isn't told that the folder it picks is in Drive's bin | Sync, Google Drive | Low | By reading only | S | Low | One request more when such a device connects | Later |
| BUG-180 | A deposit can be left unarchived beside its closing sale, after a restore on one of three devices | Sync, restore, deposits | Low | Confirmed by probe | S to M | Medium (what a merge suggests) | None | Later |
| BUG-181 | Two payments of one amount on nearly the same day: the import can ask about the rows the wrong way round | Import | Medium | Confirmed by probe | S | Medium (which entry a row is asked about) | At an import: 0.50 s instead of 0.43 s with 200,000 entries and 3,000 rows | Fixed |
| BUG-182 | Two recurring payments of one amount: near the end of a file the import can ask about the wrong one | Import, recurring payments | Low | Confirmed by probe | S | Low | None | Yes, small |
| BUG-183 | The question about two entries for one recurring payment is long, and doesn't say what the bank took | Recurring payments, wording | Low | Confirmed in the browser | S | Low | None | Yes, small |
| BUG-184 | "No, keep both" is asked again after each sync, for a payment that a merge kept after a deletion | Recurring payments, sync | Low | Confirmed by probe | S | Medium (what a merge takes of two answers) | None | Yes |
| BUG-185 | Undo merge deletes every recurring payment's rule when a tab with version 1.3.0 did the merge | Recurring payments, sync | High | Confirmed by probe and in the browser | S | Low | None | Fixed |
| BUG-186 | Recurring payments from before a balance correction count twice, and nothing asks | Recurring payments, balances | High | Confirmed by probe and in the browser | S to M | Low | Up to 5 ms for each change in the form with 200 corrections among 200,000 entries, more for a card with auto-pay | Fixed |
| BUG-187 | After "No" or "a different payment", a later entry for the same recurring payment is never asked about | Recurring payments, import | Medium | Confirmed by probe | M | Medium (what a "No" means for entries that come later) | None measured with 200,000 entries. 29 bytes after a second "No" about one payment | Fixed |
| BUG-188 | The import can bring a row in twice after a truthful "It is this one" too, not only after "A different payment" | Import, recurring payments | Medium | Confirmed by probe | S | Medium (which entry a row is asked about) | As BUG-181 | Fixed |
| BUG-189 | An entry "for reporting only" is never compared with a recurring payment, and nothing says so | Recurring payments, wording | Low | Confirmed by probe | S | Low | None | Yes, small |
| BUG-190 | A rule that can't be added at the moment still counts in "a month" | Recurring payments, wording | Low | Confirmed by probe | S | Low | None | Yes, small |
| BUG-191 | A hand-edited file with a weekly rule from 1970 passes the check and plans 2,974 entries at once | Recurring payments, backup, sync | Low | Confirmed by probe | S | Low | None | Later |
| BUG-192 | A recurring rule that this version can't read is deleted without a word by a merge, a load or a restore | Recurring payments, sync, restore | Medium | Confirmed by probe | S | Low | One read of the rules at each merge, load and restore: 2.5 ms | Fixed |
| BUG-193 | A rule with an id that the storage can't hold passes the check, and the restore then fails with a general message | Recurring payments, restore | Low | Confirmed by probe | S | Low | None | Later |
| BUG-194 | Merging categories in a tab that is behind can leave the old category in a rule that another tab just added | Recurring payments, Manage, two tabs | Low | Confirmed by probe | S | Low | One read of the rules and entries when categories are merged | Yes, small |
| BUG-195 | Some unit tests fail on a computer set to English (India) or to India's time | Tests | Low | Confirmed by running them | S | Low | None | Yes, small |
| BUG-196 | A reload in the second after a new release was fetched can hang until the page is reloaded once more | Update, service worker | Medium | Confirmed in the browser | M | High (how every update reaches people) | None expected | Yes, after 1.4.0 |
| BUG-197 | An entry can be saved on an account that another tab has just removed | Entries, two tabs | Low | Confirmed by probe | S | Low | One read of the account for each entry that is saved | Yes, small |
| BUG-198 | The docs speak of a strict Content Security Policy, and the app has none | Security, build | Medium | Confirmed in the built page | S | Medium (a list that is too short breaks sign-in or sync) | None | Fixed |
| BUG-199 | A new release deletes what other apps on the same website have kept | Offline, release | Low | Confirmed in the browser | S | Low | None | Fixed |
| BUG-200 | A name that is one very long word makes the Manage screen wider than the phone | Manage, layout | Low | Confirmed in the browser | S | Low | None | Yes, small |
| BUG-201 | The search under Transactions can miss a note with an accent | Transactions, search | Low | Confirmed by probe | S | Low | Small cost while searching | Yes, small |
| BUG-202 | An account that was emptied can show as "€0" on the Dashboard, with a warning about its cash | Dashboard, Allocation and By account / broker | Low | Confirmed in the browser | S | Low | None | Fixed |
| BUG-203 | A second tab brings an old password back, without a word | Password, two tabs | Medium | Confirmed by probe and in the browser | S | Medium (every way to set, change, reset or enter a password) | None | Fixed |
| BUG-204 | Undoing an import takes out the payout of a settled deposit without a word | Import, fixed deposits | Medium | Confirmed by probe and in the browser | S to M | Low | Next to nothing, at an undo only (estimate) | Yes |
| BUG-205 | A payout in another currency can't be corrected: Total return goes on by what was recorded first | Returns, fixed deposits | Medium | Confirmed by probe and in the browser | M | Medium (Total return is worked out from it) | None (estimate) | Later |
| BUG-206 | The "Sell" of a settled deposit doesn't say that the bank has an entry for the same money | Investments, fixed deposits | Medium | Confirmed in the browser | S | Low | Next to nothing (estimate) | Yes, small |
| BUG-207 | "Review" of a settled deposit says "No matching entry" when the bank entry is marked Shared | Investments, fixed deposits | Low | Confirmed by probe and in the browser | S | Low | None (estimate) | Yes, small |
| BUG-208 | A wrong exchange rate of a past day is believed, and kept for good | Exchange rates, returns | Medium | Confirmed by probe and in the browser | S to M | Low to Medium (a check that is too strict refuses a currency that really fell) | Next to nothing, perhaps a few more requests (estimate) | Later |
| BUG-209 | An old transfer between two currencies is missing from both accounts when its day has no rate | Accounts, transfers, exchange rates | Low | Confirmed by probe | S to M | Medium (balances change) | None, or one small field on each such transfer (estimate) | Later |
| BUG-210 | An exchange rate typed in Settings doesn't reach another open tab | Settings, exchange rates, two tabs | Low | Confirmed by probe and in the browser | S | Low | Next to nothing (estimate) | Yes, small |
| BUG-211 | A new password that Google Drive didn't confirm isn't put into the folder by the next sync of another tab | Sync, password, two tabs | Low | Confirmed by probe | S | Medium (which password file counts in a shared folder) | At most one small request more at a sync (estimate) | Yes, small |
| BUG-212 | Restoring an older backup brings its old password back, without a word | Password, backup | Medium | Confirmed by probe and in the browser | S | Medium (what a restore does on a new, a locked and an open device) | About 0.1 s more at a restore. Storage: none | Fixed |
| BUG-213 | A forgotten password can't be reset while Google has signed the app out, and the button to sign in again is hidden | Password, Google sign-in | Medium | Confirmed by probe, the hidden button by reading | S | Low | None (estimate) | Yes, small |
| BUG-214 | After a password change on another device, a backup from this one still needs the old password | Password, backup, several devices | Medium | Confirmed by probe | S to M | Medium (which password file a device goes by) | None (estimate) | Yes |

## Order of work

Everything that is still open, first things first. Ordered by the harm it does in ordinary use. An entry marked "Needs OK" in the summary waits for that answer.

1. **BUG-25.** The rest of a partly fixed entry: a balance is wrong when older entries are typed later. Needs OK.
2. **BUG-150.** The app now says it when the browser has lost the data. A second copy on the device is still missing, so somebody with neither Drive nor a backup file loses everything. Rare. Needs OK.
3. **BUG-52.** An entry dated ahead changes today's balance. Needs OK.
4. **BUG-28.** A card is paid twice for some days when it was paid by hand first. Needs OK, all devices together.
5. **BUG-113.** A deposit pays out without its interest after a part was taken out. Needs OK.
6. **BUG-161.** A wallet's question that stays after the coins were found. The wrong answer takes them out of the total until the next good refresh. Small.
7. **BUG-154.** The app names the entries whose account has another currency, and changes none. The merge could ask once for each account which currency was meant. Rare. Needs OK.
8. **BUG-36.** Returns show a loss that never happened, for people who move coins between positions.
9. **BUG-204.** Undoing an import can take out the payout of a settled deposit without a word. The money is gone from net worth, and counts as income once the file is imported again. Rare.
10. **BUG-206.** The "Sell" of a payout doesn't name the bank entry that has to be changed with it. A change of text. The other half of BUG-146.
11. **BUG-116.** An imported row can be left out, though the review lists it.
12. **BUG-115.** Rare ways to write an amount are read wrongly in an import.
13. **BUG-196.** A reload can hang for a moment when a release comes out. Another reload helps, and no data is touched. A change to how updates arrive.
14. **BUG-31.** After a restore, sync can only go on in a roundabout way. Needs OK and care.
15. **BUG-214.** After the password was changed on another device, a backup from this one still needs the old one. Nothing says so, and it shows when the backup is needed.
16. **BUG-165.** Nothing says that a restore is running, or that it is done. Small.
17. **BUG-173.** Two presses on a bin in the retirement calculator remove two rows. One timer. Needs OK.
18. **BUG-205.** Total return is off after a payout in another currency was corrected. Rare, and there is a way round it.
19. **BUG-213.** A forgotten password can't be reset until Google is signed in again, and the button for that is hidden. There is a way round it that nothing names.
20. **BUG-39.** One damaged file makes a device give up its key. Rare.
21. **BUG-208.** A wrong rate of a past day would spoil the returns for good. Not seen in real use.
22. **BUG-124.** Undoing an import can bring a card payment back for too much. Rare, and hard to fix.
23. **BUG-125.** The same place as BUG-124, rarer.
24. **BUG-121.** A payment can move between two paying accounts. Needs an unusual history.
25. **BUG-184.** A question about a recurring payment comes back after each sync. Rare, and the money is right.
26. **BUG-194.** Needs two tabs and two changes within a moment.
27. **BUG-197.** Needs two tabs and a restore while a form is open.
28. **BUG-210.** Needs two tabs and a rate typed by hand.
29. **BUG-211.** Needs two tabs and a Google Drive that fails while the password is changed. No data is touched.
30. **BUG-183.** A wrong amount typed by hand stays without a word about it. A change of text.
31. **BUG-189.** A sentence in the help is missing.
32. **BUG-190.** A total has something in it that isn't added at the moment. A change of text.
33. **BUG-182.** The wrong one of two recurring payments of one amount is named. One condition.
34. **BUG-207.** "Review" of a settled deposit misses some bank entries and suggests an amount that can be too high. Rare, and it can be typed over.
35. **BUG-178.** A release can be held up by a test that depends on a font.
36. **BUG-195.** Tests only, but the whole run fails on such a computer.
37. **BUG-159.** Money at Kamino is missing from a new wallet without a word, until the next good refresh. Whether the real service ever answers that way isn't known.
38. **BUG-122.** One kind of card file can't be imported.
39. **BUG-120.** A wrong figure on the review, next to an answer that wasn't chosen.
40. **BUG-170.** Small points on screens: a wrong word, small buttons, where the keyboard goes on.
41. **BUG-177.** Help that stays on the screen after scrolling with a mouse, until Escape or a click.
42. **BUG-123.** A small change of estimated interest isn't explained.
43. **BUG-110.** A damaged backup is accepted. Files that the app wrote are fine.
44. **BUG-191.** Only a file that somebody edited by hand.
45. **BUG-193.** Only a file that somebody edited by hand, and nothing is changed.
46. **BUG-112.** Only after a password reset that was cut short.
47. **BUG-111.** Only with a full list of 3,000 deletions.
48. **BUG-179.** A folder in the bin, picked on a new device. Whether Google offers one isn't known.
49. **BUG-109.** Only for folders from July 2026 or before.
50. **BUG-180.** Needs three devices, a deleted payout and a restore. The money is right.
51. **BUG-117.** No harm today. To be fixed before the next new field on an entry.
52. **BUG-149.** The same for categories; together with BUG-117.
53. **BUG-114.** Typing is slow in two forms with very large data.
54. **BUG-151.** A question that comes twice. Its answer is refused, so nothing is lost.
55. **BUG-118.** One kind of old entry can't be edited.
56. **BUG-209.** One kind of old transfer, on a day without a rate. Net worth is right.
57. **BUG-56.** The amount of a deposit is corrected in a form that asks for a quantity. A detour.
58. **BUG-54.** A fee that is typed and not used.
59. **BUG-53.** Rare cases of the yearly return: a total loss, tiny amounts, and the huge figure in the total return.
60. **BUG-72.** A review that shows 50 rows of each kind only.
61. **BUG-75.** Needs an unusual choice in a merge.
62. **BUG-78.** A mistyped address shows an empty wallet.
63. **BUG-79.** Small points about wallets.
64. **BUG-77.** Not seen in real use.
65. **BUG-55.** Needs two price refreshes at the same moment.
66. **BUG-76.** Not seen in real use.
67. **BUG-119.** Tests only; nothing a person can notice.
68. **BUG-200.** The Manage screen with a name that is one very long word. Rare, and one line of code.
69. **BUG-201.** The search and accents that are stored in two ways. Rare, and two lines of code.

## The bugs in detail

### BUG-01. A loan or card debt typed as a normal (positive) number is counted as money you own

Area: Net worth, Accounts. Severity: Critical. Confidence: Confirmed by probe and in the browser. Effort: M. Fix risk: Medium (existing accounts need a one-time review, no schema change). Worth fixing: Yes, soon.

- **Performance and storage.** The note is one look at each account. With 200,000 entries the Dashboard with Net worth open took 179 and 186 ms, against 173 and 174 ms before (measured, more below). An answer "in my favour" adds 23 bytes to that account, here and in every snapshot. Nothing was converted, and v1.1.0 keeps the mark and doesn't use it.

**What happens.** Net worth decides "asset or debt" only from the sign of each account's balance. The account type ("liability", "creditcard") is ignored. The account form asks for "Opening balance (optional)" with the example "e.g. 50000" and the help text "Money already in the account before your first tracked entry". Nothing says that a debt must be typed with a minus sign. On a phone the number pad for this field has no minus key at all (iPhone decimal pad), so a debt cannot even be typed correctly there.

**Who it affects and when.** Anyone who adds a home loan, car loan or any "liability" account, or a credit card that already had a balance, and types what they owe. This is the normal way to add a loan.

**Steps.** Accounts, Add account. Type "Home loan", type liability, opening balance 500000. Have a bank account holding 100000. Open the Dashboard.

**Expected vs actual.** Expected: net worth minus 400,000, liabilities 500,000. Actual: net worth 600,000, assets 600,000, liabilities 0. The error is twice the debt. A repayment (transfer from bank to loan) then makes the "asset" grow, and net worth never improves as the loan is paid down. The loan is also left out of the allocation chart, so the chart and the total disagree. For a card, auto-pay never pays a debt typed this way.

**Evidence.**
- `src/features/portfolio/domain/networth.ts:248-251`: `if (v >= 0) assets += v; else liabilities += -v;` with no look at `a.type`.
- `src/features/portfolio/ui/Accounts.tsx:465-475`: the field, its placeholder and help text. `src/features/portfolio/ui/helpers.ts:83-84`: the number is stored exactly as typed.
- `src/features/portfolio/ui/components.tsx:535-542`: `inputMode="decimal"`.
- `src/features/portfolio/domain/autopay.ts:156`: a card's debt is `max(0, -(balance))`, so a positive balance is "nothing owed".
- Probe `probe_networth.ts` case 1 printed: `expected net worth 100000 - 500000 = -400000; liabilities 500000` then `actual { total: 600000, assets: 600000, liabilities: 0 }`, and the same after a 10,000 repayment.
- Probe `probe_accounts.ts` case 5 (card typed as 2000 owed, bank 10000): `expected net worth 8000. actual: { total: 12000, assets: 12000, liabilities: 0 }` and no auto-pay.
- Browser check (`ui_loan.js`, `ui_dash_and_holding.js`, a private headless Chrome with sample data): with type "liability" chosen, the field still reads "Opening balance (optional)", placeholder "e.g. 50000", `inputMode` "decimal", same help text. After saving "Home loan" with 500000 next to a bank account of 100,000 and a holding of 12,000, the Dashboard showed `NET WORTH (USD) US$612k / ASSETS US$612k / LIABILITIES US$0`. Expected: minus 388,000.
- The repo's own fixtures disagree about the sign, which shows how easy the mistake is: `tests/retirement-extras.test.ts:363` builds a home loan with `openingBalance: 500_000`, while `tests/portfolio.test.ts:402-415` passes a loan as a negative balance.

**Suggested fix.** For "liability" and "creditcard" accounts, label the field "Amount you owe" and store it as a negative number (keep accepting a typed minus sign). Show each account's balance on the Accounts list with the words "you owe" or "you have", so a wrong sign is visible (this is backlog item B04). Do not change `netWorth` to force a sign by type: a card can truly be in credit after a refund.

**Effort and risk.** M. Risk Medium. The sign rule is shared by net worth, auto-pay, total return and the retirement import, so the change belongs in the form and in a review step, not in the maths. A fix must not flip accounts where the owner already typed a minus sign.

**Stored data.** Yes, a repair is needed for people already affected. Offer a one-time prompt for every "liability" or "creditcard" account whose opening balance is positive: "Is this an amount you owe?" and flip the sign on confirmation. It cannot be done silently.

**Worth fixing.** Yes, soon. It is the largest error found: a normal step puts twice the size of a loan into net worth, and no screen shows the balance that would reveal it.

**Status. Fixed** (2026-12-23). The maths is unchanged: net worth, auto-pay and every balance still go by the sign alone, as a card can truly be in credit. The rules are in `src/features/portfolio/domain/owed.ts`.

- **Typing it.** On a card or loan the account form asks for the "Amount you owe" as a plain number, with two buttons under it: "I owe this" (picked on a new account) and "It's in my favour" (you paid too much, or got a refund). The button gives the sign, so nothing depends on a minus key, and -5000 typed under "I owe this" is still a debt of 5,000. A line says what will be saved, in words. Text the app can't read as a number ("5000,50") stops Save there, instead of dropping the debt.
- **Seeing it.** A card or loan above 0 now says "in your favour" after its balance, as one below 0 says "owed": on the Accounts list, above an account's transactions, and beside the opening balance in the merge screen.
- **Repairing it.** A note, "Do you owe this?", names each card or loan (archived ones too, as net worth counts them) whose opening balance is above 0 and not confirmed. It is on the Dashboard above net worth and over the list of accounts in Manage, with no amounts. Check opens the question for one account and says what a yes changes: its balance, net worth, the card payments, and the account they come from. Yes turns the sign. No keeps the amount and marks the account (`openingInFavour`), so no device asks again. Nothing changes without an answer.
- **Changing the type.** Turning a bank account with money in it into a loan picks neither button, and Save waits for one. A debt turned into a bank account shows its number with the minus. There and back gives the same amount; a bank account's own amount returns whatever button was picked on the way, unless it was typed over.
- **Before Save.** When a save would turn a stored amount from a debt into money you have, or the other way, on any type of account, the form lists what it changes. It is worked out from the very record Save stores (`toSave` in `src/features/portfolio/ui/Accounts.tsx`), so a date, a currency or an auto-pay setting changed at the same time counts too.
- **Editing anything else** leaves the opening balance exactly as stored.

**Card auto-pay.** A payment's amount follows its statement (BUG-11), so once the opening balance is a debt, past statements owe more. With no payment recorded, each past statement since auto-pay was turned on gets its payment, dated on its due date. With some recorded, a statement from before them that now owes something gets its payment too, as long as the recorded ones were made under the settings of today; otherwise the first recorded one that now owes more takes the rest, on the date it already has (since 2026-12-23, BUG-93). Either way the total is what auto-pay would have paid had the debt been typed right, and the paying account goes down by it. The question says how many payments, their dates and that account's balance before and after, and what to do if that balance was already right (delete the entry or correction that made up for it). Turning the amount back in the form takes the same payments away again. With auto-pay off, no payment is added, and those already recorded still follow their statements.

Two tabs that both answer: the first answer counts, and the second tab says the account was changed meanwhile (`answerOpening` in `store.ts` checks what is stored). Two devices that answer the same way agree with nothing to choose; if they differ, the merge asks, starting on the later answer.

Tests: `tests/owed.test.ts` (typing, editing the name only, type changes, the question, the figures with and without auto-pay, two tabs, the merge wording), "[two devices] a card's 5,000 debt typed without its minus" in `tests/two-devices.test.ts` (both answers, Undo merge, an edit on a device that hasn't loaded the answer), and the mark in the backup round trip (`tests/backup.test.ts`). `tests/retirement-extras.test.ts` now builds its home loan below 0; its overpaid card still shows that a positive one is left out of the retirement import. Also checked in a browser at 320, 390 and 1280 px, and with a repaired account edited on 1.0.0 and 1.1.0.

- Performance: Neutral. The note is one look at each account. Measured on the development container (not a phone) in headless Chrome at 390 px, with 200,000 transactions over 10 years and 15 accounts (median of 15 per run, two runs each): coming back to the Dashboard with Net worth open took 179 and 186 ms, against 173 and 174 ms on 1.1.0. Opening the question took 0.48 s for a card with auto-pay and 0.33 s for a loan, only on the tap; with 20,000 transactions the same sum takes about 25 ms. The form works it out only when a save would turn the sign, after a pause in the typing.
- Storage: Negligible, but in synced data. 23 bytes on an account answered "in my favour" (`"openingInFavour":true`), in every snapshot. Nothing on any other account; a yes changes only the sign.

**Left.** A loan with no opening balance but with repayments reads as in your favour and isn't asked about: there is no amount to turn, so what was owed at the start has to be typed. An account form left open while the account is answered elsewhere saves the whole account as it was, as every form does (a whole record is saved, BUG-137); the question then comes back. An older copy that changes the amount of an account marked in your favour to another positive one isn't asked about again. A decimal comma is still not read as one (BUG-27).

### BUG-02. Importing broker history into a holding that was added by hand doubles its units and cost, with no warning

Area: Import, holdings. Severity: Critical. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (replacing hand-entered buys must be an explicit, undoable choice). Worth fixing: Yes, soon.

- **Performance and storage.** The review of 10,000 trades for 100 holdings is worked out in 15 to 20 ms (measured), only at an import. No new field. Typed entries that a file replaces stay in the undo record on this device, about 85 bytes each.

**What happens.** Adding a holding by hand with a quantity and a cost stores a normal buy. The import protects against double counting only when the existing entry is an "opening" estimate. With a hand-entered buy, the imported buys are added on top and the plan carries no warning. After the next price refresh the holding is valued at twice its real size.

**Who it affects and when.** Anyone who typed their holdings first and later imports the broker's trade file for the same account. That is the natural order for a new user.

**Steps.** Holding with ticker NSE:INFY and one manual buy of 100 units at 1,460. Import a file with buys of 60 and 40 units of INFY (the same 100 shares).

**Expected vs actual.** Expected: 100 units and a cost of 146,000, or a question before writing. Actual: 200 units and 292,000. The review table does show "100 -> 200", but nothing marks it as a problem. With a quantity-only opening the same doubling happens with one warning line.

**Evidence.**
- `src/features/portfolio/ui/Investments.tsx:988-998`: quantity plus cost is saved as a `buy`.
- `src/features/portfolio/domain/import/holdings.ts:512-538`: only openings are looked at (`canReplace` needs `!existingHasBuys`). The file header (lines 8-11) names "no double-count on merge" as a goal.
- Probe `probe_import_holdings.ts` printed: `plan: merge= h1 newEvents= 2 replaced= 0 warnings= []`, `plan before->after units: 100 -> 200  invested: 146000 -> 292000`, `after import: {"events":3,"units":200,"invested":292000}  (true position: 100 units, cost 146000)`.

**Suggested fix.** When the target holding has buys or unit openings that did not come from an import (their id does not start with `import:`), stop and ask per holding: "replace my manual entries with the file's history" or "add on top". Keep the replaced entries in the import's undo record, as is already done for replaced openings.

**Effort and risk.** M. Risk Medium: replacing real manual buys by mistake would lose data, so it must be a choice and undo must restore them.

**Stored data.** A repair is needed for people already affected and cannot be automatic. A check that lists holdings whose hand-entered units equal their imported net units would find most cases.

**Worth fixing.** Yes, soon. The most natural way to start using the import doubles every holding it touches.

**Status. Fixed** (2026-12-23), with B32. When the file adds trades to a holding that has buys, sales, a starting position or an adjustment typed by hand, its card on the review asks "Does the file replace them, or add to them?" (`mineQuestion` in `P/domain/import/holdings.ts`, `MineQuestion` in `P/ui/ImportHoldingsReview.tsx`). It lists each typed entry with its date, units, price, amount and note, says what the file adds, and shows the units and cost after either answer. Nothing is picked in advance, though a "Likely" line says when the file makes it plain. Replace is said to be likely only when each entry it takes out surely has its own new row in the file: the same kind of trade, 4 days off at most, with the same quantity within 0.5% and the same money within 1%, with or without the fee (without a quantity, the same amount within 0.5%; without a price, the same quantity on the same day; a typed price of 0 is never the file's). A row with the day, the quantity and the money of an entry (within 0.01%) is that entry before anything else. If some are exact like that, one on another day counts only with the same money, as the days and prices were typed as they are. An entry dated before the file's first trade or after its last is never taken as in the file, however well a row fits, as the file may not cover that day. One order that the file has in several rows of one day counts too. Where entries and rows fit each other in more than one way, as in a plan that buys the same every week, there must be as many entries as rows, none of them exact, and they must fit in order of date without the prices saying another order. With more than 200 rows of a kind within a few days nothing is sure. A starting position counts only when the file's trades up to its day leave its units at its cost within 1% (without units, its cost within 0.5%), and nothing from an earlier import is in the holding. Nothing is recommended when a row of the holding is left out because it was deleted by hand, or when Replace would open a holding again that was sold entirely. Add is said to be likely only when the file sells more than it buys, the typed entries cover that, and all of them are from before its first new trade.

Each entry that Replace takes out and that isn't surely in the file is named in the first note, as one that Replace loses if the file doesn't have it: a trade, a dividend, a starting position with or without a quantity, one that looks like a row of an earlier import, and one typed again after its row was deleted. The note gives the closest row, or what the file has up to the day of a starting position, and says which are dated outside the file. What Add would count twice comes after what Replace loses. Three notes are shown, and the others behind "more notes".

Limits: a starting position is taken for the file's trades when both agree within those bounds, so 470 units typed and 472 in the file count as the same. What else can't be told apart is a trade that isn't in the file, when the file has another one of the same quantity a few days off at most and with money within 1%, and no other typed trade is exact (or the money is the same); and a trade from just before the file that was typed late, onto a day the file covers. A plan that buys at one price every day, typed a day late throughout, looks like exact entries a day further on, so notes can land on the next row.

Two faults on the way here. The first version compared only the units of the whole holding, and the second compared each trade's quantity and day but not its price or the file's dates. So a buy typed on 30 March and another one of the same quantity in the April file were called the same trade, and Replace lost the March one. Import stays off until every such holding is answered or left out, and the store refuses a plan with an open question. In the case above: Replace gives 100 units and 146,000, Add gives 200 and 292,000.

What Replace takes out: the typed buys, sales, starting positions and adjustments, and typed dividends only when the file has dividends of its own for that holding. Values stay, and so do entries from an earlier import and typed entries that were matched to a row of a file before. Money a typed entry moved in a linked account goes back, as when the entry is deleted by hand, and the file's rows move theirs. Undo puts every entry back as it was, except for the time it was last saved. When a later import brought the same trade itself (the same kind and units or money, within 4 days), the typed one waits until that import is undone too, so it is never there twice. Each trade goes with one row (`P/domain/import/stand-ins.ts`). In a run of equal purchases, such as a monthly plan, the whole run is matched in order of date, so a trade typed on the day it settled isn't taken for the next one, and a rounded price doesn't matter. So only the trades a later file has wait, and one whose own row goes with the undo is back at once. A trade that is several rows in the file, as an order filled in parts, waits when one of those parts stays. A starting position or an adjustment waits while a later import has buys or sales in that holding. The screen says what waits and for which import. Tests: "[replace or add]" in `tests/import-holdings.test.ts`. A row that is surely a typed trade (as above, but also outside the file's dates and at another price on the same day, as the person has chosen Replace) keeps what the file can't say (`withMarks`): the note, that its money is on record elsewhere, and on a sale that it was everything and the account entry it was paid as. So a holding without units that was sold entirely stays sold. Limits: an entry with no such row loses its marks, and the card says so; fees that were typed and that the file doesn't have, and the note of a starting position, are not kept (said too); the sale that settled a deposit can be replaced by a row that isn't surely it, and then the entry it paid into the account stays, and with a linked account the file's row pays the money in a second time (said too). A row that only may be the trade gets none of the marks: "Everything" on the wrong sale would hide what is still held. If the file has no sale that is surely the one marked "Everything", the card says that Replace opens the holding again, with its last value, and that the file's sale can be edited and "Everything" chosen. A value typed for what was left after a part was sold stays, but no longer belongs to a sale: the holding says so. A file that adds only dividends isn't asked about (B35). Nothing stored changes shape. An older copy of the app can undo the import too.

### BUG-03. Correcting a holding's quantity on one device, then merging on another, counts the holding twice, and the first device takes the result back without asking

Area: Sync, merge. Severity: High. Confidence: Confirmed by probe. Effort: S to M for the direct causes, L for a general fix. Fix risk: Low for the direct fixes, High for recording deletions in general (changes stored data and merge together). Worth fixing: Yes, soon.

- **Performance and storage.** Each deletion takes about 106 bytes on this device and in every snapshot, for at most 3,000 of them: about 300 KB, or 430 KB when they are rows of a file. A merge looks each record up in the list once. Nothing was converted. A version before v1.0.0 ignores the list, so its merge can still bring a deleted record back.

**What happens.** "Set quantity held" does not edit the opening entry. It deletes it and writes a new one under a new id. A merge keeps every record that exists on either device and never deletes, so a device that still has the old opening ends up with both: 10 plus 12 units where 12 is right. The merge dialog shows 0 conflicts, so there is nothing to review. The merged data is uploaded. The device that made the correction was fully synced, sees "only additions" at its next start and loads them without a dialog, with only a "Loaded the latest changes" notice. The README says changes are reviewed before applying, which is not true for this path.

**Who it affects and when.** Two devices. One corrects a quantity and syncs. The other has any unsynced edit of its own, is refused an upload, sees that "Replace" would drop its own edit, and picks "Merge", which is what the app steers people to. A holdings import that replaces a cost estimate deletes and adds in the same way (`store.ts:898-905`), so the estimate and the imported buys would both count after a merge (that case by reading only).

**Expected vs actual.** Expected: 12 units on both devices. Actual: 22 units on both, the value nearly doubled, no conflict shown, no question on the first device.

**Evidence.**
- `src/features/portfolio/state/store.ts:790-817` (delete plus `id: newId()`), `src/features/portfolio/domain/holdings.ts:88-107` (every opening and buy is added up), `src/lib/sync/merge.ts:151-202` (union by id), `src/features/portfolio/state/sync-controller.ts:2462-2487` (loads by itself when this device is clean and the difference is only additions).
- Probe `probe_sync_opening_double.ts` printed: `tablet merge plan summary: {"onlyHere":2,"onlyOther":1,"identical":4,"conflicts":0,"totalAfter":7} | conflicts shown: 0`, `TABLET after merge: units 22 | openings: ...:12u, O1:10u`, `PHONE startup check: applied | units 22`.
- That deleted rows come back after a merge is documented (`merge.ts:17-20`, the merge dialog, `docs/BACKLOG.md:725`). What is not documented: here the owner deleted nothing, the result is a doubled position, and the correcting device gets it back with no review.

**Suggested fix.** Make "Set quantity held" update the existing opening in place (same id), so two versions become an ordinary conflict. For the import case, keep the old estimate's record and mark it replaced so that valuation ignores it. Keep a small list on each device of ids it deleted since its last sync, and show the review instead of loading by itself when a snapshot would bring one of them back. Longer term, carry deletions in the snapshot and honour them in the merge.

**Effort and risk.** S to M for the first three. The general fix is L and the riskiest change in the app: older versions would treat a "deleted" marker as a live row, so it needs a schema step and a "made by a newer app" guard.

**Stored data.** Affected holdings have more than one opening entry. No safe automatic repair. A one-time check that lists holdings with two or more openings would let the owner delete the stale one.

**Worth fixing.** Yes, soon. A correction made to get the number right ends with the number doubled on every device.

**Status. Fixed.** "Set quantity held" rewrites the earliest opening under its own id (`setOpeningPosition` in `src/features/portfolio/state/store.ts`), so a device that still has the old opening sees one record in two versions: one conflict to review, never 22 units. A holding's first opening gets the id `opening-{holdingId}`, so two devices that each set the first quantity also write one record in two versions. Every device now remembers what it deleted (`settings.deletions`, `src/lib/sync/deletions.ts`) and its snapshots carry that list. A merge lists a record one device deleted with a delete or keep choice, suggesting delete unless it was edited after the deletion, the deletion is dated more than a day ahead of this device's clock, or this is the device's first merge in that folder. A record that a staying record points at (an expense's account, a trade's investment and the like, `src/features/portfolio/domain/references.ts`) is kept whatever is chosen, so a merge never leaves a record pointing at nothing, and an investment kept that way comes back with the trades deleted together with it. Start-up asks instead of loading a record this device deleted. That covers the holdings import that replaces a cost estimate too: it deletes through the same write path. Tests: "[store] BUG-03" in `tests/store.test.ts`, `tests/deletions.test.ts`, and "[google/deletions]" in `tests/google.test.ts` (two devices on the pretend Google). Limits: deletions made before this version, or on a device still on an older version, aren't known, so those records still come back in a merge; holdings that already have two openings from an earlier merge keep them until the next "Set quantity held". See `docs/MIGRATION_HISTORY.md`, "Deletions remembered".

### BUG-04. A backup restore is undone by any other device that merges, and the restoring device takes the removed rows back without asking

Area: Sync, restore. Severity: High. Confidence: Confirmed by probe. Effort: S for the wording, M for the guard. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** A restore puts each record it removes on the list of deletions, about 106 bytes each and within the limit of BUG-03. No request more, and nothing was converted. A device on a version before v1.0.0 still brings the records back when it merges.

**What happens.** Same cause as the previous item, in the recovery path. A device restores a backup to get rid of bad rows and uploads the result. Another device has one unsynced row. Its review says "Replace" would remove 4 rows (the three bad ones and its own), so the owner merges to keep that row. The merge brings the three bad rows back. The restoring device then loads them at its next start without a dialog, because they are "only additions".

**Expected vs actual.** Expected: a restore stays restored, or the restoring device is asked. Actual: `phone after restore: t1`, then `tablet after merge: bad1,bad2,bad3,t-tablet,t1`, then `PHONE startup check: applied | phone now holds: bad1,bad2,bad3,t-tablet,t1`.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:2462-2487`, `src/lib/sync/merge.ts:151-202`, `src/features/portfolio/ui/Settings.tsx:183-217`. Probe `probe_sync_restore_flow.ts` part A.

**Suggested fix.** The deleted-id list from the previous item makes the silent load a review. Until then, say in the restore dialog that other devices with unsynced changes will bring removed records back if they merge.

**Effort and risk.** S for the text, M for the guard. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. Restore is the last line of defence after a bad import, and it does not hold in a two-device household.

**Status. Fixed.** A restore remembers every record it removes as deleted (`recordRemoved` in `applyDocument`), and the list travels in this device's snapshots. Another device that merges is offered to delete those records too (suggested), and the restoring device asks at start-up instead of loading them back when a device that doesn't know the list (an older version) merges them in. The restore confirmation says that a device still on an older version brings them back when it merges (`src/features/portfolio/ui/DiffModal.tsx`). The other way round holds too: rows a restore, or a load the user confirmed, brings back over this device's own deletion get an edit time after it, so the next merge suggests keeping them. Tests: "[google/deletions] BUG-04" and "r17 MEDIUM-1" in `tests/google.test.ts`. See BUG-03 for the limits.

### BUG-05. On merge, an edit to an account, holding, person, category or holding entry made on the other device is pre-selected to be thrown away

Area: Sync, merge. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (more starts would show a review unless bookkeeping fields are ignored in the comparison). Worth fixing: Yes.

- **Performance and storage.** The edit time takes 38 bytes on each person, account, category, holding and holding entry saved since, here and in every snapshot. Transactions had one already. Nothing was converted: a record without it is read as before, and a version before v1.0.0 ignores it in a merge.

**What happens.** Only transactions record when they were last edited. For the five other kinds of record the merge cannot tell which copy is newer and pre-selects this device's copy. If the other device made the edit, accepting the defaults reverts it. The device that made the edit has nothing unsynced, so its review then says "This device has no unsynced changes, so this just brings it up to date" although its own edits are being reverted. The merge dialog does explain that undated conflicts start on this device's copy, and each one can be changed by hand.

**Steps.** Phone: settle a fixed deposit (holding archived, 535,000 paid into the bank) and correct the bank's opening balance to 2,500. Tablet (has not seen this, has one unsynced edit): merge and accept the pre-selected choices.

**Expected vs actual.** Expected: the newer edits win, or at least are not the default loser. Actual on the tablet: the deposit is active again while the 535,000 payout is kept, so that money counts twice, and the opening balance is back to 1,000. The phone is then offered this as a simple update.

**Evidence.** `src/lib/sync/merge.ts:177-180` (`bothTimestamped && bAt > aAt ? "theirs" : "mine"`), `src/features/portfolio/model/types.ts` (only `Transaction` has `updatedAt`), `src/features/portfolio/ui/MergeModal.tsx:107-117`, `src/features/portfolio/ui/DiffModal.tsx:225-226`. Probe `probe_sync_untimed_default.ts` printed `conflict holdings/FD1: fields=archived pre-selected=mine fromTimestamps=false mine=[null] theirs=[true]`, `TABLET after merge with the pre-selected choices: FD archived: undefined | bank opening: 1000 | settle txns: income 535000 into A1`, `phone diff: {"added":1,"removed":0,"modified":2,"changed":true} | hasLocalChanges: false`.

**Suggested fix.** Stamp an edit time in every save method for all six kinds of record. The merge already prefers the newer copy when both have a stamp. Change the "just brings it up to date" text when the difference contains changed records.

**Effort and risk.** M. Risk Medium: the comparison counts a stamp-only difference as "changed", so it must ignore bookkeeping fields or more starts will show a review.

**Stored data.** No migration. Records without a stamp behave as today.

**Worth fixing.** Yes. The default choice is wrong exactly when two people use the app.

**Status. Fixed** for records saved from now on. Every local write stamps the people, accounts, categories, holdings and holding entries it puts with `editedAt` (`stampEdits`, called from `commit` in `src/features/portfolio/state/store.ts`; a merge, pull or restore writes records as they arrived). Since 2026-12-23 what the app writes by itself (a row or record from a file, a mark, a converted correction, what an undo puts back) is not an edit (`writtenByApp` in `src/lib/sync/merge.ts`): an import that only recognised an entry used to be suggested over an edit made on another device. The merge reads `editedAt` where a record has no `updatedAt`, so it pre-selects the newer copy as it does for transactions, and a copy that differs only in its edit time is no conflict and no change in the pull review (`src/lib/sync/merge.ts`, `src/lib/sync/diff.ts`). The pull review no longer says "just brings it up to date" when records changed; it asks the user to check them. Since 2026-12-18 it also counts the changed records whose copy on this device is the newer one by the merge's own rule (a later edit time, or the only one: `newerHere` and `suggestFor` in `src/lib/sync/merge.ts`). When there are any it warns that loading puts the older copies back and offers Merge, which pre-selects this device's copies, also on a device with nothing unsynced: the device that made an edit used to be offered only the load, after a merge elsewhere had kept the older copy. It still names the case where the other device's copy is right (kept there on purpose, or changed with an older version of the app). A device on an older version of the app still offers only the load there. Test "a merge elsewhere kept an older copy" in `tests/two-devices.test.ts`. A different name from `updatedAt` on purpose: an older copy keeps the stamp unchanged when its forms edit a record, and its merge would then prefer that stale time. Test "[store] BUG-05" in `tests/store.test.ts` replays the steps above: the phone's two edits and the tablet's own rename are each pre-selected. Limits: a record last saved before this change has no stamp. Since 2026-12-18 a merge pre-selects the copy that has one (BUG-71), so the first edit made on a current copy is kept, while an edit made with an older version, which records none, loses that default, also on a device updated after making it (the row says to check it); the stamp is the device's clock; and one stamp covers the whole record, so edits to different fields of one record on two devices are still one conflict. See docs/MIGRATION_HISTORY.md.

### BUG-06. "By family member" ignores money moved between two people's accounts

Area: Net worth by person. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (changes every per-person figure, nothing stored changes). Worth fixing: Yes.

- **Performance and storage.** The same pass over the entries, which gives each side of a transfer to the owner of its own account. Nothing stored. Read in the code, not measured.

**What happens.** Account money is split between people by the person named on each transaction, not by who owns the account. Every transfer is saved with the person "Shared", on both sides. So when money moves from one person's account to another's, neither person's figure changes: the sender keeps the credit and the receiver gets none. Spending marked "Shared" from a joint account pushes the "Shared" figure below zero while the people who paid the money in keep their full income.

**Who it affects and when.** Any household with more than one person that moves money between members, pays into a joint account, or pays a card from someone else's bank account. The family total is correct. The per-person numbers are not.

**Steps.** Two people, Asha and Ravi, each with a bank account. Asha gets income 1,000. Asha transfers 400 to Ravi's account. Ravi spends 100. Open the Dashboard, "By family member".

**Expected vs actual.** The accounts really hold 600 (Asha) and 300 (Ravi). Expected: Asha 600, Ravi 300. Actual: Asha 1,000, Shared 0, Ravi minus 100. Second case: Asha earns 5,000, moves 2,000 to a joint account, 1,500 of shared bills are paid from it. Accounts hold 3,000 and 500. Actual: Asha 5,000, Shared minus 1,500.

**Evidence.**
- `src/features/portfolio/ui/Expenses.tsx:644`: transfers are saved with `personId: SHARED`. `src/features/portfolio/domain/autopay.ts:165` does the same for card payments.
- `src/features/portfolio/domain/networth.ts:179-182`: both legs of a transfer go to the transaction's person, so they cancel inside "Shared".
- The retirement import already works around this. `src/utils/portfolioImport.ts` says: "Splitting by who made each transaction doesn't work for this: the Portfolio files every transfer as "shared", so a person's own transfers would be stranded under "shared"", and uses the account owner there.
- Probe `probe_networth.ts` case 2 printed `actual byPerson { asha: 1000, shared: 0, ravi: -100 } total 900`. Case 3 printed `actual byPerson { asha: 5000, shared: -1500 } total 3500`.

**Suggested fix.** Attribute the two legs of a transfer to the owners of the two accounts (source leg to the source account's owner, destination leg to the destination's owner). Income and expenses keep the person named on them. Then a transfer moves money between people exactly as it moves between accounts.

**Effort and risk.** M. Risk Medium. Every per-person net worth figure changes, and the meaning of the "Shared" bucket must be decided for joint accounts. The family total must stay identical, which is easy to test.

**Stored data.** No repair. The figures are calculated on the fly.

**Worth fixing.** Yes. A person reading "my share" gets a number that can be far from what their accounts hold, and "Shared" can show a large negative amount that is not a debt.

**Status. Fixed.** Each leg of a transfer now goes to the owner of its own account (the source leg to the source account's owner, the destination leg to the destination's), so money moved between two people's accounts moves between them; income and expenses keep the person named on them. A joint account is owned by "Shared", so money paid into it moves to "Shared". That includes paying off a card owned by "Shared": Asha earns 1,000, spends 100 on the shared card (an expense in her name) and pays the card 100 from her bank, so Asha shows 800 and Shared 100 (before: 900 and 0). The total is the same. The audit's cases now give Asha 600, Ravi 300, and Asha 3,000, Shared 500; totals are unchanged. Rule in `accountBalancesByPerson` (`src/features/portfolio/domain/networth.ts`); test "[networth] BUG-06" in `tests/portfolio.test.ts`. Nothing stored changes. The Dashboard's "By account / broker" filter by person follows the same split.

### BUG-07. A holding entered by cost only, then given a buy with units, is priced as if only the new units exist

Area: Investments, live prices. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** A refresh looks at a holding's own entries once before it prices them, only at a refresh. Nothing stored. Read in the code, not measured.

**What happens.** A holding can be started with "what I paid" and a current value, with no quantity. If a buy with units is added later and the holding has a ticker, "Refresh prices" multiplies the price by the units it can see. Those are only the units from the new buy. The saved value replaces the earlier full value.

**Who it affects and when.** Someone who added an existing fund or share by amount (the quick way) and then records a new purchase properly with units and price. Common for monthly fund purchases started before the app was used.

**Steps.** Create a fund with opening cost 100,000 (no quantity) and a value of 130,000. Add a buy of 10 units at 200. Set a ticker. Refresh prices (price 210).

**Expected vs actual.** Expected: about 132,100 (130,000 old part plus 10 x 210), or a refusal to price until the quantity is set. Actual: value 2,100, shown as complete data. Gain shows minus 99,900 on 102,000 invested. Net worth drops by about 130,000.

**Evidence.**
- `src/features/portfolio/domain/holdings.ts:88-107`: `netUnits` adds up only the events that carry units, and returns a number as soon as one event has units.
- `src/features/portfolio/domain/prices.ts:59-68`: the refresh writes `units x price` whenever `netUnits` is a positive number.
- Probe `probe_holdings.ts` case 2 printed: `netUnits: 10`, `refresh result: [ 2100 ] skipped: []`, `actual value after refresh: 2100  quality: complete`, `pnl: { invested: 102000, value: 2100, income: 0, absoluteGain: -99900 }`.

**Suggested fix.** Treat a holding as "units not tracked" when it has any opening or buy that carries an amount but no units. In that state the refresh should skip the holding with the existing message that asks the owner to set the quantity held.

**Effort and risk.** S. Risk Low. The only behaviour change is that such holdings stop being priced until their quantity is set.

**Stored data.** Wrong values already saved are ordinary valuation entries named "auto: live price". They stop mattering once the quantity is set and prices are refreshed. No migration, but affected holdings should be listed for the owner (the skip message does this).

**Worth fixing.** Yes, soon. A single normal action makes most of a holding vanish from net worth with no warning.

**Status. Fixed.** A refresh now skips a holding when part of it has no quantity (an opening, buy or sale with an amount and no units, next to events with units), and says why: "part of it has no quantity: open the holding and add the quantity to each buy, sale or opening without one". The commit-time recompute checks the same. The audit's case is skipped instead of valued at 2,100; once the opening carries its units, the whole quantity is priced. Rule `unitsIncomplete` in `src/features/portfolio/domain/holdings.ts`, used in `domain/prices.ts` and `state/store.ts`; test "[prices] BUG-07" in `tests/prices.test.ts`. Values already saved wrongly stay as they are until the quantity is set and prices are refreshed (they are ordinary "auto: live price" valuations).

### BUG-08. A fixed deposit with a value typed by hand ignores every deposit added after that value

Area: Investments, fixed deposits. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Worked out on reading: each later deposit grows from its own date in the pass that is made anyway. Nothing stored. Read in the code, not measured.

**What happens.** A fixed deposit grows by itself from its deposits. If the owner ever types a value (for example to match a bank statement), the app grows that typed value from then on and stops looking at deposits. A deposit added after the typed value is counted as money invested but adds nothing to the value.

**Who it affects and when.** Anyone who uses one deposit holding for a recurring deposit or tops up a deposit, and has reconciled it with a typed value at least once.

**Steps.** Deposit 100,000 on 2025-01-01 at 7% compounded quarterly. Type a value of 107,000 on 2026-01-01. Add a top-up of 50,000 on 2026-06-01. Look at the holding on 2026-12-09.

**Expected vs actual.** Expected: about 166,037 (the 107,000 grown to today, plus the 50,000 grown from June). Actual: 114,188.50, the same as before the top-up. Invested shows 150,000, so the holding shows a loss of 35,811 and a return of minus 17.5% a year. Net worth is short by about 51,850.

**Evidence.**
- `src/features/portfolio/domain/holdings.ts:276-281`: when a manual valuation exists, the value is `fdValue(manual.amount, ...)` and the loop over deposits is skipped.
- Probe `probe_holdings.ts` case 1 printed: `value before top-up: 114188.50`, `expected after a 50000 top-up on 2026-06-01: about 166037.53`, `actual after top-up: 114188.50  (difference from before: 0.00 )`, `absoluteGain: -35811.50`, `xirr: -0.1745`.

**Suggested fix.** When a manual valuation is the base, also add every deposit dated after it (or dated the same day and recorded later), each grown from its own date.

**Effort and risk.** S. Risk Low. Deposits with no typed value, and typed values with no later deposit, give the same result as today.

**Stored data.** No repair. The value is calculated on the fly.

**Worth fixing.** Yes. The holding silently shows a large loss on a product that cannot lose money, and net worth is understated.

**Status. Fixed.** A typed value is still the base, and every deposit made after it (dated later, or the same day and recorded strictly later by its time stamp; a renewal writes its opening and value with one stamp, and that value already stands for the opening) is added, each grown from its own date. The audit's case now gives 1,66,037.53. A typed value that is edited later keeps its first time stamp, so a same-day deposit recorded between the two is still added on top of the edited figure. Rule in `fdAccrualValuation` (`src/features/portfolio/domain/holdings.ts`), test "[fd] BUG-08" in `tests/portfolio.test.ts`. Nothing stored changes.

### BUG-09. A holding's currency can change after it has history, and choosing an account changes it without asking

Area: Investments, holding form. Severity: High. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** A look at the holding's entries when its form opens. Nothing stored. Read in the code, not measured.

**What happens.** All amounts of a holding (buys, sells, values) are stored as plain numbers in the holding's currency. The edit form lets the currency be changed at any time. Worse, picking a different account in the same form sets the currency (and the owner) to the account's, without a message. Nothing is converted: 10,000 US dollars become 10,000 rupees.

**Who it affects and when.** Anyone who edits a holding to assign or change its account when the account's currency differs from the holding's. For example a US share held through an account kept in another currency, or a holding created before its account existed (a new holding defaults to the display currency).

**Steps.** Create a holding in USD with a buy of 10 units at 1,000 and a value of 12,000. Create a brokerage account in INR. Edit the holding and pick that account. Save.

**Expected vs actual.** Expected: the currency stays USD, or the app refuses or asks. Actual: the currency field flips to INR in the form and is saved. The holding is now worth 12,000 rupees (about 130 US dollars at 90 rupees per dollar) where it was worth 12,000 US dollars. With currencies of similar size (EUR, USD, GBP, SGD) the change is 10 to 30 percent and easy to miss.

**Evidence.**
- `src/features/portfolio/ui/Investments.tsx:798-805`: `pickAccount` calls `setCurrency(acc.currency)` and `setPersonId(acc.personId)` for new and existing holdings alike.
- `src/features/portfolio/ui/Investments.tsx:1057-1063`: the Currency select is only disabled for wallet holdings.
- `src/features/portfolio/ui/Investments.tsx:958-973`: the save writes the new currency. Events are untouched.
- Browser check (`ui_holding_currency.js`): a USD holding with a value of 12,000. Edit details, pick the account "Broker INR (INR)". The Currency field changed from `USD` to `INR` by itself, with no message. After Save the card read `₹12,000` and the summary `US$129.5` (it was `US$12k`).
- The same hazard is already blocked for accounts: `src/features/portfolio/ui/Accounts.tsx:405-459` locks an account's currency once it has history.

**Suggested fix.** Lock the currency of a holding that has any event, as accounts do. `pickAccount` should only set currency and owner for a new holding.

**Effort and risk.** S. Risk Low. Owners who truly picked the wrong currency at creation would need a separate, explicit "correct the currency" action.

**Stored data.** No automatic repair is possible (the app cannot know which holdings were changed). The owner must check holdings whose currency differs from what they expect.

**Worth fixing.** Yes, soon. A routine edit silently re-labels every amount of a holding.

**Status. Fixed.** A holding's Currency is locked once it has any event, with a note saying why (as accounts do), and picking an account fills in the currency and owner only for a new holding. Checked in the browser at 390 px and 1280 px: the audit's USD holding stays USD after picking the INR account and saving; a holding with no events can still change. Rule in `HoldingForm` (`src/features/portfolio/ui/Investments.tsx`). Holdings already re-labelled can't be found automatically; the owner has to check them.

### BUG-10. Settling a fixed deposit erases the interest it earned from both return figures

Area: Returns, fixed deposits. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (a repair of already settled deposits is optional and needs care). Worth fixing: Yes.

- **Performance and storage.** Settling a deposit adds one more record, its closing sale, with up to three optional fields of about 120 bytes together, here and in every snapshot. Nothing was converted. A version before v1.0.0 keeps the sale, but its form drops the three fields when that sale is edited there.

**What happens.** "Settle" archives the deposit and, for a withdrawal, adds the money to a bank account. Archived holdings are left out of every return calculation, including their past. No sale is recorded on the deposit. So the gain it made disappears from "Portfolio return". In "Total return" the money arriving in the bank is treated as new money put in on the settlement day, so the gain disappears there too.

**Who it affects and when.** Everyone who uses fixed deposits, each time one matures. Net worth stays correct. The return percentages and gain are too low from then on.

**Steps.** A deposit of 100,000 at 8% for two years. On maturity choose Settle, Withdraw to bank, amount 116,640.

**Expected vs actual.** Before settling: gain 16,640, return 7.9% a year. Expected after: the same history, with the deposit shown as closed. Actual after: Portfolio return has no holdings counted (rate and gain blank). Total return shows value 116,640 and no rate, and from the next day treats the 116,640 as a fresh contribution.

**Evidence.**
- `src/features/portfolio/state/store.ts:615-658`: `settleFd` archives the holding and writes an income transaction flagged `excludeFromReports`. No sell event.
- `src/features/portfolio/ui/Dashboard.tsx:64` and `:137-142`: returns are computed from `activeHoldings` (not archived). `src/features/portfolio/ui/Investments.tsx:354-360` does the same, and its comment says "Archived (settled) holdings have no realized-exit event".
- `src/features/portfolio/domain/networth.ts:343-417`: the settlement income is an outside contribution in the account's flows.
- Probe `probe_returns.ts` case 4 printed, before: `portfolio { xirr: 0.0790..., gain: 16640.00, value: 116640.00 }`. After: `portfolio { xirr: null, gain: null, value: 0, included: 0 } total { xirr: null, value: 116640, included: 1, approximate: 0 }`.

**Suggested fix.** On a withdrawal, record a sell on the deposit for the amount received, so it becomes a normal closed position that returns already understand. Keep closed deposits in the return calculation. In "Total return", do not count the settlement transaction as outside money (it is a move from a holding to an account).

**Effort and risk.** M. Risk Medium. Fixed deposit growth is switched off once a sell exists (`holdings.ts:275`), which is what a closed deposit needs, but the settled deposit must not start counting toward net worth again. "Renew" has no amount today and needs a decision.

**Stored data.** Optional repair. Deposits already settled by withdrawal could get the missing sell from their settlement transaction (same owner, note "FD settled: name"), but the link is by text only, so it should be offered for review, not applied silently.

**Worth fixing.** Yes. For a household whose savings are mostly deposits, the lifetime return figure loses most of its history every time a deposit matures.

**Status. Fixed.** Settling now records a closing sale on the deposit (a `sell` marked `closes`), dated the settle date, for what it paid out, and archives it. A settled deposit with that sale counts in Portfolio return and Total return as a closed position; net worth still leaves it out. The money arriving in the account cancels the sale in Total return (for a credit in another currency, through the rate saved on the sale). Renew records the same sale and opens the new deposits in the same commit. Deposits settled before this have no sale: Investments lists them and adds each sale only after the user checks and confirms it, from the matching "FD settled: name" entry or from the value at maturity. Rules in `src/features/portfolio/domain/fd-settle.ts`, tests in `tests/fd-settle.test.ts`. The stored data change is in `docs/MIGRATION_HISTORY.md`.

### BUG-11. Switching card auto-pay off, archiving the card or changing the paying account rewrites every past auto-payment

Area: Accounts, card auto-pay. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (every synced device rebuilds these rows, so all must run the new rule). Worth fixing: Yes, soon.

- **Performance and storage.** Payments on record are kept instead of being made again from the settings of today, which is no more work. No new field, and nothing was converted. A version before v1.0.0 still rewrites them. Read in the code, not measured.

**What happens.** The transfers that auto-pay creates are rebuilt from the card's settings on every change. When the card no longer has auto-pay (switched off) or is archived, the rule is "no payment is wanted", so every past payment is deleted, back to the first one. The bank account gets all that money back on paper and the card shows its whole lifetime of spending as owed. The deletions sync to the other devices. Changing "Pay from" to another account moves every past payment to the new account in the same way. The help text under the setting says "change these settings or turn this off to edit them", which invites exactly this.

**Who it affects and when.** Anyone with card auto-pay who closes a card and archives it, switches to paying by hand, or follows the help text. Net worth as one number does not change, because both sides move by the same amount. "Assets" and "Liabilities" on the Dashboard are each too high by everything ever paid on that card, the paying account's balance is wrong (and so is the interest estimated on it, and what the retirement calculator imports as cash), and "By account / broker" shifts.

**Steps.** Bank with 10,000. Card with auto-pay from that bank. Spend 500 a month for ten months, so ten statements are paid. Then archive the card, or untick auto-pay and save.

**Expected vs actual.** Expected: nothing in the past changes (bank 5,000, card 0, assets 5,000, liabilities 0). Actual: bank 10,000, card minus 5,000, assets 10,000, liabilities 5,000, zero auto-pay rows left. Changing the paying account instead (old bank 10,000 at the start, new bank 1,000): expected old 5,000 and new 1,000, actual old 10,000 and new minus 4,000, so the new bank account shows as a debt of 4,000.

**Evidence.**
- `src/features/portfolio/domain/autopay.ts:128` (`if (!terms || card.archived) continue;`) and `:226` (every stored row that is not wanted is deleted). The comment at `:200-201` lists "auto-pay off, card archived" as reasons to delete.
- `src/features/portfolio/state/PortfolioProvider.tsx:118-131`: the rebuild runs by itself after any account change.
- `src/features/portfolio/ui/Accounts.tsx:583-588`: the help text. `src/features/portfolio/ui/helpers.ts:99`: switching it on again starts from today (`since: existingSince ?? today`), so the old payments do not come back.
- Probe `probe_autopay_off.ts` printed for both cases: `before: | auto-pay rows: 10 | bank: 5000 card: 0 | assets: 5000 liabilities: 0 net: 5000` and `after:  | auto-pay rows: 0 | bank: 10000 card: -5000 | assets: 10000 liabilities: 5000 net: 5000`.
- Probe `probe_autopay_payer.ts` printed: `before: | old bank: 5000 new bank: 1000 card: 0 | assets: 6000 liabilities: 0 net: 6000` and `after:  | old bank: 10000 new bank: -4000 card: 0 | assets: 10000 liabilities: 4000 net: 6000`. The cause is `autopay.ts:179-188`: a stored payment whose paying account differs from the current setting is rewritten.

**Suggested fix.** Treat a payment whose due date has passed as history: never delete it or move it to another account because a setting changed. When auto-pay ends for a card (off or archived), only stop creating new payments. A changed paying account, statement day or due day should apply from the change onward. Delete a past payment only when its statement truly owes nothing. Correct the help text.

**Effort and risk.** M. Risk Medium. A device still on the old version would delete the rows again and sync that, so the change needs the "new version" prompt (backlog B14) or a version check.

**Stored data.** People who already switched off have lost those rows on every device. Archived cards get them back when unarchived (the settings are still stored). For a card that was switched off there is no automatic repair: the start date is gone. A repair would have to ask for the date auto-pay originally began.

**Worth fixing.** Yes, soon. Archiving a closed card is ordinary housekeeping, and it silently rewrites years of payments.

**Status. Fixed.** A payment once recorded is history. The reconcile keeps every recorded payment with its paying account and date, and a change of settings (auto-pay off, card archived, another paying account, statement or due day) applies only to statements after the last recorded payment (`desiredAutopayTransfers` in `src/features/portfolio/domain/autopay.ts`). A recorded payment's amount still follows the card's real transactions, and it goes only when its statement owes nothing (since 2026-12-23 one that an imported file has too keeps its amount, and an older statement can get its own payment: BUG-93). Turning auto-pay on again counts the recorded payments in the running total, so the first new payment covers only what is still owed (the trap described before this fix). Deleting an account that has recorded auto-payments is refused with a pointer to Archive, as the delete dialog already did. The help text says this. Test "[autopay] BUG-11" in `tests/portfolio.test.ts` replays the steps above: archived or switched off, the bank stays at 5,000 and the card at 0; with another paying account the old bank stays at 5,000 and the next payment comes from the new one. The agreed design said settings would need dates; they don't, because the app records each payment when it falls due, so every payment made before a change is already recorded when the change is saved. Limits: a device still on an older version rebuilds the payments its old way and syncs that (the user accepted this on 2026-12-14: update every device after deploying); payments it deleted are not brought back. Cards switched off before this fix keep their lost payments (none in the user's data). See docs/MIGRATION_HISTORY.md.

### BUG-12. Transaction import turns expenses into income for card exports and for expense sheets that contain one refund

Area: Import, transactions. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** Finding out which way the money goes takes 380 to 440 ms for 20,000 rows next to 20,000 entries (measured in Node), once for each file or changed column. Nothing stored.

**What happens.** If any amount in the file is negative, the wizard picks "the sign decides" with "negative means expense". A card export where purchases are positive and the payment is negative then comes in with every purchase as income. A hand-kept list of expenses with one negative refund row does the same.

**Who it affects and when.** People importing card statements, or their own expense sheet. The choice can be changed on step 2, and the review shows counts of expenses and income, but no money totals.

**Steps.** Rows: Rent 25000, Groceries 3200, Shoes 4000, Shoes returned minus 4000. Balances switched on, bank opening balance 100,000.

**Expected vs actual.** Expected: three expenses and one refund, balance 71,800. Actual: Rent, Groceries and Shoes as income, the refund as an expense, balance 128,200.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:115` and `:169-176` (mode choice), `src/features/portfolio/domain/import/transactions.ts:252-262`. Probe `probe_import_more.ts` printed: `mode picked: sign`, `Rent:income:25000 | Groceries:income:3200 | Shoes:income:4000 | Shoes returned:expense:4000`, `bank balance after import: 128200 (true: 100000 - 28200 = 71800)`.

**Suggested fix.** Treat the more frequent sign as the expense side. Show "money out" and "money in" totals on the review step.

**Effort and risk.** S. Risk Low. A file with more credits than debits would be guessed wrong, but the totals would show it.

**Stored data.** Affected rows have the wrong type. Undo and import again within the undo window, otherwise fix by hand.

**Worth fixing.** Yes, soon. A whole statement lands inverted and only the counts hint at it.

**Checked again** (2026-12-23). The suggested fix above is wrong: "the more frequent sign is spending" reverses an ordinary bank file with one rent, one salary and one line of interest, which is read correctly today. In this order instead: the running balance when the file has one, then the account type, then one question about a real row ("CAFE, 12.50: did you spend this or receive it?"). BUG-99 has to ship with it, or a file imported backwards before the fix is added a second time.

**Status. Fixed** (2026-12-23), with B31. The app no longer trusts a guess about the sign. It goes in this order (`guessReading` in `P/domain/import/direction.ts`):
1. The file's own running balance, when it has one. Each way of reading the rows is tried, and the right one is the one whose amounts add up to the changes in that balance. This works whether the newest row is first or last. On a card or loan the balance can be what is owed or the credit left, and both are tried.
2. Separate columns for money out and money in, "Dr" and "Cr" next to the amounts, or words in a type column, when every value is known.
3. A question about a real row: "Rent, 25000: did you spend it or receive it?" Next stays off until it is answered.

The review shows money out and money in with an example row of each, and the balance of each account before and after. Tests: "[direction]" in `tests/import-direction.test.ts`. The oldest row of a file that only its balance settles has no balance before it, so the review points at it: "Check this row: did the money go out or come in?", with a button that reads it the other way. The same button is next to a row that the balance shows went the other way. A file of one day, whose order can't be seen from the dates, is tried in both orders.

When a file writes plain amounts for money out and money in alike, with no words, its balance says which way each row went ("One column, the balance shows it", `signByBalance`).

A file can often be read in more than one way: a minus can say that money went out, or that a purchase was taken back, and on a card the balance can be what you owe or the credit you have left. So each way is weighed by what speaks against it (`weigh`, `decide`): a row whose own word says the opposite, a card on which most rows would be money in, a bank that writes money out without a minus. One way is taken when it is clearly the best. When two come out close and a row differs between them, that row is asked about, and each answer says how the rest then goes, with a row of the other sign as an example and the number of rows that stay open. Rows the balance says nothing about are never the ones asked about, and one that is stored, or was deleted by hand, the other way round counts as that same row, so the same file again asks nothing. How the last file was read is remembered for the next one with the same columns, and used when the new file doesn't show it by itself (`chooseReading`). What the last file taught never beats the new file's own balance: when that adds up better another way, it is read that way. A word you answered about last time isn't asked about again unless the new file shows it otherwise. That includes the usual sign: when an account's "Debit" rows had no minus last time, a "Debit" with a minus was taken back.

Some banks print an overdrawn balance without a minus. Then the changes in the balance go the wrong way round for the rows below zero, and a file with "Dr" and "Cr" was read backwards by its balance. The app now tries each balance as printed and below zero (`withItsMinus`). When the account crosses zero in the file, that settles it. When every balance could be below zero, it asks about one row, once. Each account of a file with several is looked at by itself. Next to an account that is above zero, one that is always below is read that way when the file's words are plainly about the direction (Debit, Withdrawal), as those mean the same in the whole file. A balance with a minus anywhere in the file is taken at its word. A minus on an amount says nothing about the balance, so a bank file with signed amounts whose balance also fits below zero is asked about, once. When a file with only "Debit" and "Credit" was sorted again in a spreadsheet, so that its balance is out of step, the words stand.

Some files are written from the bank's side, as in a ledger: money that comes in is under "Debit". When the balance shows that for separate columns or for "Dr" and "Cr" marks, the app asks about one row and remembers the answer (`columnsTurned`). It can also be set by hand under "Read it another way": "The two columns are", and then "Money out, then money in" or "The other way round".

A card file without words can fit its balance both ways, one as what you owe and one as the credit left. In a quiet month the wrong one can look better. So it is asked about once, and your answer is used for the next files (`both` in `chooseReading`). The same goes when a file fits the balance one way and also fits it the way the last file was read (`unlike`).

Limits: a file that names accounts of both kinds (a bank and a card) isn't checked against its balance. A file with no signs, no words and no balance shows nothing, so it goes by your answer or by the last file. A few equal amounts within a few days can fit both ways, and so can a file with only money in on a card. A small file where every "Debit" has a minus because each was taken back is read as money out, unless the last file shows better. In a test with 6,000 made-up files in all these shapes, 69 had a wrong row that nothing on the review pointed at, and 51 of those were files with nothing to go by. The review shows money in and out with an example of each.

### BUG-13. Negative numbers in separate debit and credit columns flip the direction of every such row

Area: Import, transactions. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** One look at the signs of the two columns while the file is read; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**What happens.** With separate debit and credit columns, a negative debit is read as money in and a negative credit as money out (the code treats a negative as a reversal). Banks that write every debit as a negative number get all expenses imported as income. Card exports that write credits as negative numbers get refunds and payments imported as expenses. There is no setting for this in that mode.

**Steps.** Debit column with minus 25000.00 and minus 3200.50, credit column with 150000.00.

**Expected vs actual.** Expected: two expenses and one income. Actual: three incomes.

**Evidence.** `src/features/portfolio/domain/import/transactions.ts:219-229`. Probe `probe_import_txn.ts` printed `Rent:income:25000 | Groceries:income:3200.5 | Salary:income:150000 skipped: 0`. Probe `probe_import_more.ts` printed `Restaurant:expense:1200 | Refund - shoes:expense:800 | PAYMENT THANK YOU:expense:4200`.

**Suggested fix.** If every filled cell of a column has the same sign, read the column as amounts without sign. Treat a negative as a reversal only when the column mixes signs. Or add a visible switch.

**Effort and risk.** S. Risk Low.

**Stored data.** Undo and import again, or fix by hand.

**Worth fixing.** Yes, soon. Same effect as the previous item for another common file layout.

**Status. Fixed.** In debit and credit mode, a column whose every non-zero value is negative is read without the sign; a negative is a reversal only in a column that mixes signs. The audit's two files now give "expense:25000 | expense:3200.5 | income:150000" and "expense:1200 | income:800 | income:4200". Rule in `toCanonicalTxnRows` (`src/features/portfolio/domain/import/transactions.ts`); tests "[import-txn] BUG-13" and the reworked sign test in `tests/import-transactions.test.ts` (the old test pinned a file whose only debit was negative as a refund, which is the bug). A row's direction is part of its import id, so a row read from a minus sign is also matched against the same row imported earlier the other way round (before this fix, or from a file of the same month whose column read the sign differently). It is skipped like any row already imported, and the preview says how many and asks the user to check which direction is right (the stored row can be the right one, when an earlier file read its column the other way). A row this file owns under that id itself, such as a same-day reversal next to its charge, is still imported: the match counts this file's own rows first. The import screen explains the rule under "Separate debit & credit columns".

**Checked again** (2026-12-23). The fix holds, with one gap: when the only debit in a file is a reversal of -500, it is read as spending where money in is right. One row leaves nothing to compare with. The running balance check of B31 settles it.

### BUG-14. Importing the same file twice doubles everything if one column is mapped differently the second time

Area: Import, duplicates. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Low (the extra check must only warn, never drop rows). Worth fixing: Yes.

- **Performance and storage.** Matching 20,000 rows with 20,000 entries takes 200 ms, once for each file (measured in Node). An entry that was answered "the same" carries the file's row, 60 to 230 bytes in every snapshot. How a file was read is kept on this device, under 1 KB for each layout and 30 at most. Nothing was converted. v1.1.0 ignores the mark and drops it when the entry is edited there.

**What happens.** A row is recognised as "already imported" by an id built from the cells of the mapped columns. Column choices are guessed afresh on each import and are not remembered. If the owner maps one optional column differently the second time (price, reference, description), no row matches and everything is added again. Both wizards promise the opposite: "Re-importing the same file later is safe" and "re-importing the same file won't duplicate anything".

**Steps.** Import a holdings file with Price mapped. Import it again with Price left as "none". Or a transactions file with and without the description column.

**Expected vs actual.** Expected: nothing new the second time. Actual: all rows again, units and cost doubled (200 units, 292,000), ledger doubled (4 rows, 56,400 where 2 rows and 28,200 are true).

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:299-306`, `src/features/portfolio/domain/import/transactions.ts:372-384` and `:656-669`. Texts at `src/features/portfolio/ui/ImportHoldings.tsx:496` and `:585`, `src/features/portfolio/ui/ImportTransactions.tsx:753`. Probe `probe_import_holdings.ts` printed `2nd plan totals: {"newHoldings":0,"existingHoldings":1,"newEvents":2,"duplicates":0,"replacedOpenings":0}` and `after 2nd import (same file): {"events":4,"units":200,"invested":292000}`. Probe `probe_import_txn.ts` printed `2nd plan: imported 2 duplicates 0` and `ledger: {"n":4,"expense":56400,"income":0} (true: 2 rows, 28200)`.

**Suggested fix.** Remember the column mapping per set of headers and reuse it (backlog B08 plans this). Add a second, looser check before writing: a new row with the same date, direction and amount as an already imported row in the same holding or account is listed as "looks already imported" and needs a confirmation.

**Effort and risk.** M. Risk Low if the loose check only warns.

**Stored data.** Doubled data needs undo, or a "find duplicate imported rows" tool.

**Worth fixing.** Yes. The screen tells people it is safe.

**Status. Fixed** (2026-12-23), with B35.

Bank import: a row's id still depends on what was read, so ids of rows already imported don't change. What is new is a second look by account, date, amount and direction (`sameEntries` in `P/domain/import/matches.ts`): with the description column left out, every row of the same file is shown next to the entry it looks like, and one question asks if they are the same. Once answered "the same", the entry remembers the row (`importedAs`), so the next import of the file, read either way, asks nothing. Tests: "[same]" in `tests/import-matches.test.ts`.

Investments import: a new row with the same day, action and units (or amount within 0.01) as an entry of the holding is no longer added in silence, when the file has no other row for that entry (`alikePairs` and `AlikeQuestion` in `P/domain/import/holdings.ts`). The holding's card asks "Are these rows entries you already have?", lists each row beside the entry it looks like, and shows the units and cost for both answers. "Likely" is said only when nothing in the pairs differs. In the case above, "the same" leaves 100 units and 146,000, and "others" gives 200 and 292,000. "The same" adds nothing: the row's id is kept on the stored entry (`HoldingEvent.importedAs`), so the next import of either file knows it. A typed dividend that the file has too is asked about in the same way; typed trades are still "replace or add" (BUG-02), which comes first. Tests: "[same trade?]" in `tests/import-holdings.test.ts`. Limits: a row with another day, or with both other units and another amount, isn't recognised. Entries that an earlier import doubled are listed in Settings, under "Look for doubles", when they have the same day, kind and figures.

### BUG-15. An account created by an import is not remembered, so the next import can land in another person's account of the same name and add every row again

Area: Import, transactions. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The names are saved in the same write as the rows, in a shape that was there already: a few dozen bytes a name, on this device only. No work besides, and nothing in a snapshot. Read in the code, not measured.

**What happens.** The "already imported" id includes the account. When an import creates an account under the file's own name, no link from the file's label to that account is saved. On the next import the wizard prefills the first account with that exact name. If another person already has an account of that name, all rows go into that account and none is seen as a duplicate. The same happens when the created account is renamed later: the wizard then proposes to create another one.

**Steps.** An account "HDFC" exists for person A. Import a file with bank "HDFC" for person B and choose "Create this account". Import the same file again and accept what the wizard proposes.

**Expected vs actual.** Expected: 2 rows, 28,200, all in B's account. Actual: 4 rows, 56,400, half of them in A's account.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:263-298` and `:600-618`, `src/features/portfolio/domain/import/transactions.ts:347-352` and `:559-577`. Probe `probe_import_txn.ts` printed `2nd import prefill for 'HDFC' -> A-ravi (... not the one the first import created)` (made-up names), `2nd plan: imported 2 duplicates 0`, `ledger: {"n":4,"expense":56400,"income":0}`. Probe `probe_import_more2.ts` printed `renamed to "Salary a/c": prefill -> CREATE a new account; would import 2, duplicates 0`.

**Suggested fix.** After writing, save the link from each file label to the account actually used, including created ones. When several accounts share the exact name and no link exists, leave the choice empty and make the owner pick.

**Effort and risk.** S. Risk Low.

**Stored data.** Duplicates in the wrong account need undo or manual clean-up.

**Worth fixing.** Yes. It mixes two people's money and doubles the rows.

**Status. Fixed** (2026-12-23), with B35. Where each name of the file was filed is remembered in the same write as the rows, for accounts the import created too, by the account's id. So a renamed account is found again. When two accounts have exactly the file's name and nothing is remembered, the choice is left empty and has to be made. Tests: "[made]" in `tests/import-matches.test.ts` and "[review] where the file's names were filed" in `tests/import-direction.test.ts`. Limit: the remembered names stay on the device that did the import, so a second device asks once itself.

### BUG-16. A repeat import creates a second copy of a holding that was archived, renamed, or first imported under another account choice

Area: Import, holdings. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (a new optional field on holdings that syncs). Worth fixing: Yes.

- **Performance and storage.** The name that files use takes about 25 bytes on a holding that was imported into, here and in every snapshot. Matching is part of the review: 10,000 trades take 15 to 40 ms (measured), only at an import. Nothing was converted, and v1.1.0 keeps the field.

**What happens.** Imported entries are tied to their holding, and the holding is found only by ticker or name among the active holdings of the account chosen on step 1. If that search fails, the file's whole history is written again under a new holding. This happens when the holding was set to "Stop tracking", when it was renamed and given its proper ticker (which the review note itself suggests), and when the account chosen on step 1 differs from the first import. The account choice is not remembered.

**Expected vs actual.** Expected: the rows are recognised as already imported. Actual: a second holding with the same history, so the position counts twice. The review shows it as a "new" holding.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:373`, `:409-411`, `:307-317`. Probe `probe_import_holdings.ts` printed `re-import plan totals: {"newHoldings":1,"existingHoldings":0,"newEvents":2,"duplicates":0,"replacedOpenings":0}` and `holdings now: INFY archived=true | INFY archived=false  events: 4`. `probe_import_misc.ts` shows the renamed and the other-account cases.

**Suggested fix.** Store the file's own symbol on the holding it was imported into and match on that first. Include archived holdings in the match and say so. Flag a "new" holding whose rows equal imported rows of another holding.

**Effort and risk.** M. Risk Medium.

**Stored data.** Duplicate holdings must be deleted by hand.

**Worth fixing.** Yes. Monthly re-imports are the normal use, and renaming a holding is normal too.

**Status. Fixed** (2026-12-23), with B35. A holding keeps the names files use for it (`Holding.importSymbols`), written by an import that adds something to it or after the person was asked. The next file is matched by that name first, then by ticker, then by name, in the chosen account. A holding that is archived (a settled deposit, or a wallet holding no longer tracked) is found too when no other one matches, and its card says that it doesn't count in the totals. When nothing in the chosen account matches but another holding has the same rows, in any account, the review asks "Is ABC in the file a holding you already have?" with the holding's account, units, cost and how many of the rows it has. The same is asked when more than half of the rows match, or when the name does and there are no units to compare. A holding in another account keeps the name together with the account of the file, so that account's next file finds it without a question. Answers: it is that one, it is a separate one, or leave it out. Import stays off until it is answered, also when several holdings match. Before, such rows were left out unless someone chose. Tests: "[which holding]" in `tests/import-holdings.test.ts`. Limits: a holding imported before this version and since renamed with another ticker has no kept name, so it is found by its rows and asked about. Holdings made twice by an earlier version must be deleted by hand.

### BUG-17. Importing both a bank and a card statement counts card payments twice in reports and invents income

Area: Import, transactions, reports. Severity: High. Confidence: Confirmed by probe (a known design limit: the wizard does not mention it). Effort: S for a warning, M to L for pairing. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The pairs are found in the matching that BUG-14 describes: 200 ms for 20,000 rows, once for each file (measured). A card payment is then one entry and not two, with the ids of both rows on it (60 to 230 bytes). Nothing was converted. v1.1.0 shows the transfer as any other.

**What happens.** The import only creates income and expense rows, never transfers. A card bill paid from the bank is an expense in the bank file and income in the card file, on top of the card purchases themselves. Balances stay right. Spending and income in reports do not. The code comment and backlog B08 (open question) know that transfers are left out. The wizard says nothing.

**Steps.** Bank row "card bill payment 20000". Card rows "restaurant 20000" and "payment received 20000".

**Expected vs actual.** Expected reports: expense 20,000, income 0. Actual: expense 40,000, income 20,000.

**Evidence.** `src/features/portfolio/domain/import/transactions.ts:42-46`. Probe `probe_import_txn.ts` printed `reports: {"n":3,"expense":40000,"income":20000} (true spending: 20000 expense, 0 income)` and `balances: [["BANK",80000],["CARD",0]]`.

**Suggested fix.** First a plain sentence on the review step. Then detect likely pairs (same amount, opposite direction, a few days apart, two own accounts) and offer "skip" or "record as a transfer".

**Effort and risk.** S for the text, M to L for pairing. Risk Low if it only advises.

**Stored data.** No automatic repair.

**Worth fixing.** Yes. Importing both statements is what most people do, and yearly spending is then overstated by the whole card bill.

**Status. Fixed** (2026-12-23), with B37. A new row with an entry for the same amount the other way in another of your accounts, at most 4 days apart, is shown as a pair, and the review asks if they are one transfer (`transferPairs` in `P/domain/import/matches.ts`). The other side can be an entry already stored or a row of the same file. Each pair can be ticked off. "One transfer" keeps one entry that moves both balances and stays out of reports, and it remembers both files' rows, so either file imported again adds nothing. In the case above: bank 80,000, card 0, spending 20,000, income 0, in either order. When only the card's file is imported, its payment rows are asked about too: a transfer from an account you choose, or money in. Tests: "[transfers]" and "[payments]" in `tests/import-matches.test.ts`. Limits: both accounts must have the same currency, and a side that is for reporting only can't be joined with one that counts. Payments imported before this fix aren't joined afterwards. In "Look for doubles" a transfer can't be deleted in favour of one of its two sides, as that would leave the other account wrong: the line says to delete the side instead (`cantGo` in `P/domain/import/doubles.ts`).

### BUG-18. Importing part of a holding's history deletes the owner's cost estimate and collapses the cost basis

Area: Import, holdings. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (keeping an estimate can count money twice, so the choice must be visible). Worth fixing: Yes.

- **Performance and storage.** Part of the review of BUG-02: 15 to 20 ms for 10,000 trades (measured). No new field.

**What happens.** An opening estimate without units is replaced whenever the earliest imported buy is dated on or before the estimate. A hand-added estimate is dated today by default, so any import "starts earlier", including a 12-month broker export that covers a small part of the history. The cost then falls to the imported buys only, and gain and return are overstated.

**Steps.** Opening estimate of 500,000 dated 2024-06-01. Import one buy of 56,000 dated 2023-06-12.

**Expected vs actual.** Expected: the estimate is kept, or a question is asked. Actual: the estimate is deleted, invested goes from 500,000 to 56,000, no warning. The review does show the cost change and "(est. replaced)", and undo restores the estimate exactly.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:516-526`. Probe `probe_import_holdings.ts` printed `replaced openings: [ 'o1' ] invested 500000 -> 56000 warnings: []`.

**Suggested fix.** Make replacement a choice per holding that shows both totals. Default to "keep" when the imported buys add up to far less than the estimate.

**Effort and risk.** M. Risk Medium.

**Stored data.** Cannot be detected from the data afterwards.

**Worth fixing.** Yes. Broker exports are usually limited to recent years, so this is the common case, not the rare one.

**Status. Fixed** (2026-12-23), with B32. An estimate is no longer replaced by itself: it is part of the question under BUG-02. In the case above the card shows 56,000 for Replace and 556,000 for Add, and says that the file comes to 56,000 of the 500,000 typed, so it may hold only part of the history and neither answer is exact. That line shows when the cost after Replace is under 80% of the typed cost. It also says when typed entries are dated before the file's first trade or after its last one. Tests: "[replace or add] BUG-18" in `tests/import-holdings.test.ts`.

### BUG-19. Restoring a damaged plain backup can wipe most of the local database while the screen still shows the old data

Area: Storage, restore. Severity: High. Confidence: Confirmed by reading (the browser database was not run; rests on standard IndexedDB behaviour). Effort: S to M. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** A write that fails is taken back as a whole, by the database itself. No more work when all goes well, and nothing stored differently. Read in the code, not measured.

**What happens.** A restore first queues "clear" on every data store and then writes the rows one collection after another, inside one database transaction. If a row has no usable id, or a collection is not a list, the write call throws in ordinary code. Nothing catches it and nothing aborts the transaction, so the browser commits the clears and whatever was written before the bad row. Everything after it is gone. The settings row is not written and the screen is not refreshed, so the old data stays on screen with an error and the device still looks synced. After a reload the data is missing, and the next edit uploads the reduced data as the newest version.

**Who it affects and when.** Someone restoring a backup without a password that was edited by hand or damaged in a way that still parses. Such files are readable JSON, which invites editing. Encrypted backups cannot be altered without failing their check, and the app never writes a row without an id, so normal backups are safe.

**Evidence.**
- `src/lib/storage/indexeddb-adapter.ts:191-220` (`importAll`: no try, catch or `tx.abort()`), `:171-181` (`batch` has the same shape). `src/lib/storage/types.ts:115-119` states that `importAll` is atomic.
- `src/features/portfolio/ui/Settings.tsx:183-217` and `:507-528`: no validation before applying. `src/lib/crypto/codec.ts:151-155`: a plain file's data is returned unchecked.
- The tests cannot see it: the in-memory database rolls back on any error and accepts a row without an id. Probe `probe_sync_bad_backup.ts` shows three such files passing the preview: `3. one collection is null -> threw at apply: records is not iterable`, `5. a transaction has lost its id -> APPLIED`, `6. a row is a bare string -> APPLIED`.

**Suggested fix.** Wrap the write loops in `importAll` and `batch` in try and catch, call `tx.abort()`, and rethrow. Validate the file before the dialog (see the item "Restore applies any JSON that parses"). Make the in-memory database refuse records without a text id, and add a fake IndexedDB to the tests so the real adapter is exercised.

**Effort and risk.** S to M. Risk Low. Worth confirming once in a real browser.

**Stored data.** No repair possible after the fact.

**Worth fixing.** Yes, soon. It is the one path found that can destroy local data, and the fix is a few lines.

**Status. Fixed** (2026-12-23). A write that fails half way is aborted, so the database stays as it was, and the person is told that nothing was changed. The tests' database now refuses a record without a usable id, as a browser does. Stored data is unchanged. Tests: `tests/backup.test.ts`.

### BUG-20. A price or wallet refresh has no visible effect when a value with a later date exists, and still says "Updated"

Area: Investments, refresh. Severity: High. Confidence: Confirmed by probe (wallet refresh), confirmed by reading (ticker price refresh). Effort: S to M. Fix risk: Medium (the rule "never overwrite a value entered by hand" must stay intact). Worth fixing: Yes.

- **Performance and storage.** A refresh with nothing changed took 435 to 642 ms for 300 holdings, against 653 to 987 ms before (measured), as it saves a value only when it changed, about 0.25 KB each. No new field. An older version reads the values as before.

**What happens.** A refresh saves the fresh value under today's date on this device. The value shown is the one with the latest date. If any value of that holding is dated after today, today's reading is saved but never shown. The banner says "Updated N" and gives no warning.

**Who it affects and when.**
- Two synced devices in different time zones. Between India and the US east coast the dates differ for about 10.5 hours of every day. Once the device that is ahead has refreshed and synced, refreshes on the other device show nothing new until its own midnight.
- One device after travelling west, or with a wrong clock.
- A value typed by hand with a mistyped future date. The form has no check for that. This case lasts until the owner finds the record.
- A buy, sell or dividend dated after today has a similar effect: the value shows blank after every refresh, with no message.

**Steps.** A holding has an automatic value of 1,000 dated tomorrow. Refresh today while the wallet is worth 500, or is empty.

**Expected vs actual.** Expected: 500 (or 0), or a line saying why not. Actual: 1,000 stays, and the banner says "Updated".

**Evidence.**
- `src/features/portfolio/domain/wallets.ts:298-329` (`value()` checks only today's date), `src/features/portfolio/domain/prices.ts:29-34` (the block rule looks at the same date only) and `:41-96` (`buildValuations`, the ticker refresh, has the same gap), `src/features/portfolio/domain/holdings.ts:32-47` (latest date wins), `src/lib/util/format.ts:106-111` (local date), `src/features/portfolio/ui/Investments.tsx:1791` and `:1838-1840` (free date field).
- Probe `probe_wallet_laterdate.ts` printed `refresh on device B (date 2026-12-09): updated=2 problems=[] skipped=[] notes=[]`, `what the app now shows: SOL=1000 (expected 500)  USDC=5000 (expected 0)` and `future-dated hand value: wallet now EMPTY, refresh updated=1, skipped=[]; app shows SOL=1000 (expected 0)`.

**Suggested fix.** In both refresh plans and in the store's check before writing, look for a value dated after today. If it is a refresh's own mark, overwrite that record with the fresh amount. If it was typed by hand, or a later-dated buy or sell hides the value, skip and add a banner line that names the date. Refuse or warn on a future date in the value form.

**Effort and risk.** S to M. Risk Medium: a hand-entered value must still never be overwritten.

**Stored data.** No repair needed. The first refresh after the fix corrects the figure.

**Worth fixing.** Yes. "Updated" next to a number that did not change is the kind of error nobody notices.

**Status. Fixed** (2026-12-22), with B11. A price or wallet refresh finds the record it writes to with `refreshTarget` (`src/features/portfolio/domain/prices.ts`), used by both plans (`buildValuations`, and `value()` in `domain/wallets.ts`) and checked again inside the write (`addValuations` and `applyWalletRefresh` in `state/store.ts`). A refresh's own value dated after today is written over, keeping its id and date, so the fresh reading is the one shown: the audit's case now shows 500 and 0. A value typed by hand dated after today is kept, and the holding is skipped with "a value entered by hand is dated D, after today, so today's wasn't saved. Correct its date if it's wrong". A buy, sale, dividend, opening or adjustment dated after today skips it with "a sale is dated D, after today, so no value can show before then and today's wasn't saved" (the latest such date). A value typed for today keeps the refresh off only while it counts, so these reasons are not hidden behind it. The banner and the holding's card show the reason. The transaction form warns when the date is after today. Tests: "[refresh] BUG-20", "[refresh] the price refresh" and "[store] the refresh's checks" in `tests/holding-values.test.ts`, "[solana] BUG-20" in `tests/solana.test.ts`. Nothing stored changes. An older copy of the app still saves under today's date there, as before.

### BUG-21. Wallet holdings keep counting at their last value, with no warning, once no account reads the wallet any more

Area: Wallets. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Low (do not archive holdings automatically, their cost records live on them). Worth fixing: Yes.

- **Performance and storage.** Working out what is in doubt takes 1.5 ms when all is well and up to 10.9 ms with 200 holdings in doubt (measured), once for each change of the data and only with a wallet. New optional fields, in every snapshot: 25 bytes on a value read from a wallet, about 90 on a stopped holding, 230 for an answer. Nothing was converted. v1.1.0 shows the same values and drops two of the fields when it edits a value.

**What happens.** The owner clears the wallet address on the account, or archives the account. The wallet's holdings stay active and stay in net worth at the last value read, for good. The app has a note for this ("N wallet holdings aren't read any more"), but it is produced only inside a refresh that still has at least one wallet to read. With no reader left the refresh returns nothing, so nothing is said. The "Refresh prices" button also disappears when there are no ticker holdings. The account form gives no warning when the address is cleared, and archive has no confirmation. The only hint is one sentence inside each holding's detail dialog.

A third case is reported correctly and is only a note here: moving the address from one account to a new one counts the wallet twice (20,000 for a 10,000 wallet) until the old holdings are stopped, and the banner does say so.

**Steps.** One crypto account with a wallet. Refresh (10,000). Clear the address, or archive the account. Empty the wallet.

**Expected vs actual.** Expected: a warning, or the holdings stop counting. Actual: 10,000 stays in net worth and nothing says it is no longer read.

**Evidence.** `src/features/portfolio/services/wallet-service.ts:57` (`if (wallets.length === 0) return null`), `src/features/portfolio/domain/wallets.ts:477-494`, `src/features/portfolio/ui/Investments.tsx:401` (button rule), `:702` and `:1277-1279`, `src/features/portfolio/ui/Accounts.tsx:398` and `:68-99`, `src/features/portfolio/domain/networth.ts:289-290` (only the holding's own archived flag is checked). Probe `probe_wallet_orphaned.ts` printed `address removed: Refresh prices button shown=false; refresh result wallets=null; anything to tell=false; still counted=10000 (wallet is empty)` and the same for `account archived`.

**Suggested fix.** Work out the unread wallet holdings outside the read and show them in the banner even when there is nothing to read. Keep the Refresh button while any active wallet holding exists. Add a "not updating" badge in the list. In the account form and on archive, warn when the account has wallet holdings with a value, and offer to stop tracking them.

**Effort and risk.** M. Risk Low.

**Stored data.** No repair. Affected people would see the new warning.

**Worth fixing.** Yes. Archiving an emptied wallet's account is the natural thing to do, and it freezes the old amount into net worth.

**Status. Fixed** (2026-12-24). A wallet holding that no account reads is found from the accounts and holdings alone (`unreadHoldings` in `src/features/portfolio/domain/wallet-watch.ts`), so it is said without a refresh and on every device. It counts as unread when its account is archived, has no address, has an address that isn't valid or is of the other kind (Solana or EVM), is gone, or when another account with the same address is the one that is read.

- **Where it is said.** Investments has a panel over the list, "Wallet holdings to check", per account with the number of holdings, their amount, why they aren't read and an Answer button. It is there with nothing to refresh too. The card has a "not read" badge and the reason. The Dashboard says that there is something to answer, with no amounts.
- **Before the change is saved.** Removing the address, changing it to one of the other kind, or archiving the account (from the row or from the delete window) lists the holdings with their values and the total, and asks: "Stop counting them" or "Keep them at this value". Nothing is picked, and Save or Archive stays off until there is an answer. The account and the answer are written in one commit (`answerWallet` in `state/store.ts`, `answerUnread` in `ui/wallet-refresh.ts`).
- **Stop counting.** The holding is archived and gets the day (`Holding.stoppedCountingOn`). It leaves net worth and the returns from then on; its buys and past values stay. It counts again by itself when an account reads the wallet and finds it, with the value found and a line in the Refresh banner, in the same record, so no second holding is made. "Count again" in the holding brings it back at its last value. A holding stopped by hand with "Stop tracking" while its wallet was read stays stopped, as before. Manage says, when an account is unarchived or its address is put back, how many holdings wait for the next Refresh prices.
- **Keep.** Its value is stored once more on the day of the answer, marked "Last value, kept by you". Nothing is said here of coins sent to another account: nothing was found missing, and what was sent before the last reading isn't in this value. The question comes back when the account is changed again for another reason, when a reading came after the answer and the wallet is unread again, or when another holding starts to count the same position (next point).
- **The same money in two holdings.** Whenever two holdings of the same position count and one of them isn't read or wasn't found, the owner is asked, in every order of changes, unless they were shown exactly these two and kept both. The panel, the card, the window and the account form name the other holding with its account and amount, and say what "Stop" and "Keep" leave in net worth.
  - The answer carries what it was about: `HoldingEvent.keptWith` holds the ids of the holdings that were shown beside it. Only the last answer after the last reading counts. An answer about two holdings is over when one of them stops and counts again, by hand or by a refresh, when it is deleted and found again, or when it was called gone and is found.
  - SOL is in every wallet, so the same kind of position in two holdings can be two sums of money. Each value says from which wallet it was read (`HoldingEvent.readFrom`, a short mark worked out from the address, not the address). Same wallet: "counts the same money". Two wallets: not asked. Not known (a value from before this version, or read by v1.1.0): "it may be the same money", once per pair. A Jupiter loan is one position in whatever wallet it is.
  - "Count again" and "Track again" say it before anything is saved: "This position counts already", with both amounts and the new total, and "Count both" or "Leave it out".
  - Two accounts that are both read are two wallets, so they aren't asked about, except while the value of one is still from the wallet its account had before, or may be, or a loan was found in another wallet since. The screens call these "to check", not "not read any more". The next refresh that reads the wallet settles them without an answer.
  - The reason that is given is one the app knows. It says "the last value is from another wallet than the one Phantom has now" when the value says so itself, and "it isn't known which wallet the last value is from, maybe an earlier one of Phantom" when it doesn't. A new name or another edit of the account is no reason, and neither is a value that names the wallet the account has now.
  - A reading that was corrected by hand is still a reading (`isWalletReading` in `domain/marks.ts`, by its id): it doesn't take the mark of an earlier value, and it ends an earlier answer. A value typed new, or one from a live price, isn't taken for a reading.
  - The mark of a value stays with that value in a merge, whichever copy is kept, so a merge that keeps the value of the earlier wallet next to the new address is asked about.
  - When another account has the address now and is the one that is read, the window says "Ledger has the wallet address now that Phantom had. Once it counts there, stop counting it here, or it counts twice." It doesn't say when that will be: the app would have to know what the next refresh finds. It doesn't tell the owner to unarchive the first account, as that wouldn't have it read.
  - "To have it read again" is one sentence for every reason: the account must not be archived, and must be the only one with the wallet address the value is from. That is all a read needs, whatever was changed since.
  - With one address on two accounts, the banner and the account form say to remove it from the account that isn't read. Taken off the other one, this account would read that wallet, and a value it has from its own earlier wallet would be written over.
- **One wallet, two accounts.** The account whose holdings count is the one that is read, then one whose stopped holdings can come back, then the smallest id. Holdings of the other account are asked about.

Example of the same money twice: SOL worth $10,000 in Phantom, whose address is removed with "Keep". The address goes on a new account Ledger and is read: net worth has $20,000. The app asks about Phantom's $10,000 and says "Ledger counts the same money: $10,000". "Stop counting it" leaves $10,000; "Keep it" leaves $20,000 and isn't asked again until one of the two stops and counts again.

Example: four holdings, $44,500. The address is removed and "Stop counting" picked: net worth goes down by $44,500 and nothing is deleted. The address is put back and prices are refreshed: the same four holdings count again.

Tests: `tests/wallet-notes.test.ts` (sections "BUG-21: ...", "The same money in two holdings: ...", "Backup and restore keep the answers", "The three together"), `tests/two-devices.test.ts` (section on BUG-21 and BUG-34). Limits: holdings worth less than $1 aren't asked about and keep their value. The app has no chart of net worth over time, so no past figure on a screen changes. After an address moves to another account, the buys stay with the old account's holding. About money in two holdings:

- v1.1.0 doesn't note from which wallet it reads. A device that is still on it and hasn't heard of a changed address reads the earlier wallet once more, and after the merge that money can count twice. No service has to fail for that. The app asks ("it may be the same money") when this version has read the account with its earlier wallet before. It can't know, and doesn't ask, when the address was moved before the first refresh with this version, or when v1.1.0 changed the address, read the other wallet, and the address was then put back. The same goes when all of it happens on one day: v1.1.0 writes over the only value that named its wallet, so nothing shows that the two are one. Until the next refresh here the money counts twice and nothing is said; that refresh settles it in each case.
- The other way round, it can ask without need: an address moved between two accounts, v1.1.0 knows it and refreshes, and the amount in one of the two was the same as before, so v1.1.0 didn't write that one again. The next refresh here ends the question.
- When the owner keeps two holdings on one device, and the other device stops one of them before it has heard of that and counts it again later, the answer stands after the merge: they were shown the two.
- When an address change replaces a value with that of the new wallet, that is said in the account form before it is saved, and not again after the refresh. Another device that only gets the change with a sync isn't told.
- A pair that was answered as "may be the same money" isn't asked about again when it later turns out to be the same wallet.
- A deposit's own token kept in one account while the deposit is counted in another account isn't recognised as the same money: they are two positions.

### BUG-22. A buy or sell dated in the past leaves the saved value at the old quantity

Area: Investments, valuation. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Units times price is worked out on reading, in the pass that is made anyway. Opening Investments took 177 and 188 ms with 300 holdings, against 184 and 187 ms before (measured). Nothing stored.

**What happens.** A holding's value is its newest saved value, unless a buy or sell with a later date exists. The test uses the date typed on the entry, not when it was recorded. So a sale recorded today but dated last week does not touch a value saved yesterday, even though that value was calculated with the old quantity.

**Who it affects and when.** Anyone who records trades a few days late, which is the usual case. For live-priced holdings the app tries a quiet price refresh after the edit, which repairs the value when it succeeds. When the refresh fails (offline, price source down, Google sign-in expired) its error is discarded and the wrong value stays, shown as complete. Hand-valued holdings are not repaired at all.

**Steps.** Buy 100 units at 10. A price refresh on 8 December saves 100 x 15 = 1,500. On 9 December record a sell of 50 units dated 1 December, with no network.

**Expected vs actual.** Expected: 750 (50 units x 15), or "needs value". Actual: value 1,500, data quality "complete", gain 1,250 (expected 500).

**Evidence.**
- `src/features/portfolio/domain/holdings.ts:78-82`: `invalidatesValuation` compares dates first, and creation time only for the same date.
- Probe `probe_holdings.ts` case 4 printed: `units now: 50  expected value 50 x 15 = 750`, `actual value: 1500 quality: complete pnl: { invested: 1000, value: 1500, income: 750, absoluteGain: 1250 }`.

**Suggested fix.** Automatic valuations store their price. When the units held today differ from the units the saved value was built from, recompute `units x price` at read time, or mark the value as stale. For hand-typed values, mark the value stale when a units event was recorded after it, whatever its date.

**Effort and risk.** S. Risk Low. More holdings may briefly show "needs value" after a late trade, which is honest.

**Stored data.** No repair. The next successful refresh overwrites the value.

**Worth fixing.** Yes. Half-sold positions can show at full value with no sign that anything is off.

**Status. Fixed** (2026-12-22), with B11. A refresh's value keeps its price, and is read as units held now times that price when every buy, sale and opening has units (`currentHoldingValue` in `src/features/portfolio/domain/holdings.ts`, with `isPricedMark` in `domain/marks.ts`): the audit's case now shows 750 and a gain of 500, with no refresh needed. On a holding tracked in units, a value typed by hand is dropped ("needs value") when a buy or sale, with or without units, was recorded after it was saved, whatever date it carries (`lateTrade`). An opening isn't a trade but what was held all along: correcting its cost, "Since" date or quantity saves it anew, and leaves the typed value, unless both carry the same day (the date rule, as before). A refresh's value is dropped when the units held now can't price it (sold below zero, or part with no units) and a buy, sale or opening was recorded after it. The card and the detail then say which value no longer counts and why (`overtakenBy`, `overtakenText`), as they do for a value with a record saved after it the same day. Only a trade recorded after the value does this: editing an older buy or sale leaves the value counting, as the date rule did before. Tests: the "[values] BUG-22" sections in `tests/holding-values.test.ts`. Nothing stored changes. An older copy of the app still shows the saved amount; values it saves are read the same way here.

### BUG-23. A sale can leave a holding with negative units: property or gold entered by value cannot be sold, and overselling is accepted

Area: Investments, sell. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The value and gain of 200 holdings with 20,000 records take 1.2 ms, against 1.1 to 1.3 ms before (measured, more below). The value of the rest after a part sale is one more record of about 230 bytes, here and in every snapshot. No new field and nothing converted. v1.1.0 shows the same figures; edit such a sale only here.

**What happens.** The Sell form always asks for units and a price. A holding entered by value (property, gold, "other") has no units. Selling it as "1 unit at 160,000" leaves it at minus 1 units. It is never treated as closed: it stays in the active list as "needs value", and its realised gain is left out of the portfolio return. The same happens when more units are sold than are held (a typing slip): the form accepts it.

**Who it affects and when.** Anyone who sells an asset that was tracked by value, and anyone who mistypes a sell quantity.

**Steps.** Property with opening cost 100,000 and a value of 150,000. Add transaction, Sell, units 1, price 160,000.

**Expected vs actual.** Expected: a closed position with a realised gain of 60,000 that counts in returns. Actual: units minus 1, not closed, value blank, quality "needs-valuation", gain blank, 0 of 1 holdings counted in the return. Oversell case: buy 10, sell 15 gives units minus 5 with the same result.

**Evidence.**
- `src/features/portfolio/ui/Investments.tsx:1797-1803` and `:1818-1820`: buy and sell always save units and price, and the only check is units above zero.
- `src/features/portfolio/domain/holdings.ts:88-113`: `isClosed` needs net units of exactly zero.
- Probe `probe_holdings.ts` case 3 printed: `netUnits: -1 isClosed: false value: null quality: needs-valuation`, `counted in portfolio return? 0 of 1 (expected: 1, with a realised gain of 60000)`. Case 7 printed `netUnits: -5 closed: false`.

**Suggested fix.** For holdings without units, let a sell take an amount, with a "sold everything" tick that closes the holding. For holdings with units, refuse a sell larger than the units held on that date.

**Effort and risk.** M. Risk Low. Imports that bring sells before their buys must still be accepted (order of entry is not order of date).

**Stored data.** No migration. Holdings already at negative units stay visible as "needs value" and can be corrected by editing the sell.

**Worth fixing.** Yes. Selling a house is exactly the moment someone checks their figures, and the gain is silently dropped.

**Status. Fixed** (2026-12-24). The Sell form follows the holding.

- **A holding without a quantity** (property, gold, anything entered by value) is sold as an amount: "What the sale brought in", before the fee. The form then asks "Was everything sold?" and saves only once that is answered. "Everything" closes the holding, and its gain counts in the returns: 100,000 put in, sold for 160,000 with a fee of 1,000, is a gain of 59,000, shown in the form before Save. "A part" asks what the rest is worth today. Left empty, the form says that the holding will show "needs value" and count for nothing in net worth until a value is added. The sale and the value of the rest are saved in one write.
- **The value of the rest belongs to its sale** for good, also when it was typed later, on a sale that was already there, or corrected since. Deleting the sale takes it out in the same write. In the history, "remove" on such a sale asks first and names what goes, with the amounts as they are now; everything else there still goes with one tap. Undoing the import that brought the sale, or importing a file that shows it as cancelled, takes the value out too and says so. The question before an undo names only values that really go: a sale that a later import has too stays, with its value. Replacing your own trades with a file's keeps it.
- **A stored sale that is changed:** another amount or an earlier date keeps the value of the rest, and the form says so. Moved to a later date than that value, it no longer counts, and the form asks for a new one. Made "Everything", the value stays in the history and counts for nothing while the holding is closed. Changed to another type, the value goes in the same write. Each is said before Save.
- If the sale alone is gone (deleted in v1.1.0, or kept apart in a merge), the card and the holding say that the value was typed for what was left after a sale that isn't here any more. A deposit that goes on growing from such a value says it too.
- **An imported sale deleted by hand** stays out of the next import and is listed there as deleted, also when a value for the rest went with it. The two are one deletion in the list that each device keeps. Before, two deletions with one time read as an undone import, and the sale came back with the next file. The rows of an import that was undone can still come in again.
- **A holding with units** can't be sold below what was held on that date: "10 were held on Dec 24, 2026" under the field, and Save is off. Units sold later count too, so a sale typed for an earlier day can't take what a later sale used. "Sell all of them" fills in the number. This is a rule of the form only: imports and stored data are taken as before, in any order.
- **A holding with both** (part of it without a quantity), and a wallet's holding, offers both ways of entering a sale.
- **A deposit**: Sell is for taking out a part. For all of it the form points to Settle FD, which asks where the money went. Settling is unchanged.
- **Already below 0**: the card says "More was sold than was held. Open it to put the sale right." The holding then says which sale it is, with buttons: "Put the sale right" (one unit on a holding without a quantity: opens it as the same money, as an amount) or "Correct the sale", "Add a buy" and "Set quantity held". Nothing is changed by the app itself. Such a sale can be saved again as it is, for example to correct its note or price, but not with more units than before.
- The money of a sale goes to the linked account as before, and the form says how much. Editing the sale changes the balance once, deleting it takes the money back.
- Lowering a buy below what was sold since is warned about, not refused.

Where: `src/features/portfolio/domain/sale.ts` (the rules), `ui/use-sale-form.tsx`, `ui/BelowZeroNotice.tsx`, `ui/Investments.tsx`.

Tests: `tests/sale.test.ts` (124 checks, by hand), the BUG-23 sections of `tests/import-undo.test.ts` (undo, cancelled rows, a sale deleted by hand and the next import, two devices), and the last section of `tests/deletions.test.ts` (the list, also when it is full). In a browser at 320, 390 and 1280 px: a flat sold in full, corrected to a part, a sale of 12 of 10 units refused, both kinds of holding below 0 put right, a part of a deposit and its deletion, a stored sale changed in each of the ways above, and removing one from the history.

Limits: after a part sale the rest is worth what the owner types; the app can't work it out. A holding with units and a part without a quantity still closes at 0 units, as before, and now says so before the sale is saved. A gain is shown for a holding sold in full, not for a part (that is a separate item in the backlog).

Two devices: when both make the same two equal sales into one, the value of the rest is there once. When one does that while the other corrects that value, the merge keeps both, the corrected one counts, and the holding says that its sale isn't here any more. Adding a new value settles it. A device that still runs v1.1.0 doesn't know that a sale and its rest are one deletion: an import there adds the sale again.

For the five fixes of that day together (BUG-23, 24, 26, 27, 33):

- Performance: Neutral. Value and gain of 200 holdings with 20,000 records take 1.2 ms (1.1 to 1.3 ms before), and the check for holdings below 0 units 0.1 ms. Whether a value has lost its sale takes 0.2 ms for the same data. The app's script is 1,237 kB instead of 1,222 kB, 395 kB instead of 390 kB when compressed. The broker import's change of the same day adds another 8 kB, 3 kB compressed.
- Storage: Negligible. A sale as an amount takes 199 bytes, against 194 for one in units. The value of the rest after a part sale is one more record of about 230 bytes, as its id holds the id of the sale too. Nothing else is stored.

### BUG-24. A fixed deposit shows no value for the rest of the evening after an entry dated today, for people west of UTC

Area: Investments, fixed deposits, time zones. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The value is worked out on reading, as before; the figure under BUG-23 holds this change too. Nothing stored.

**What happens.** The app-made value of a deposit is stamped "today at 23:59:59 UTC" so that it counts as newer than a deposit recorded today. Real entries are stamped with the true UTC time. In the Americas the evening is already "tomorrow" in UTC, so a deposit or top-up recorded in the evening and dated today is "newer" than the app-made value. The value is then treated as out of date and the deposit shows a dash. It is also left out of net worth until local midnight.

**Who it affects and when.** People in time zones behind UTC (North and South America), from the hour when UTC passes midnight (for example after 19:00 in New York in winter), on any day they add or top up a deposit.

**Steps.** In a UTC minus 4 zone at 21:30, create a deposit of 10,000 dated today.

**Expected vs actual.** Expected: value 10,000. Actual: no value, and net worth is 10,000 lower until the next day. The same deposit saved at 11:30 shows 10,000.

**Evidence.**
- `src/features/portfolio/domain/holdings.ts:305`: `createdAt: ${asOf}T23:59:59.999Z`, where `asOf` is the local date.
- `src/features/portfolio/domain/holdings.ts:78-82` and `src/features/portfolio/state/store.ts:662`: same-day entries are ordered by their real UTC timestamp.
- Probe `probe_holdings.ts` case 5 printed: `expected value 10000; actual: null` and `same deposit saved earlier in the day: 10000`.

**Suggested fix.** Do not order the app-made deposit value against real entries by timestamp. It is computed from all deposits up to today, so it should never be made stale by a deposit dated today or earlier.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair. It heals itself the next day.

**Worth fixing.** Yes. It is short-lived, but it makes net worth drop by the whole deposit right after the owner adds money, which looks like data loss.

**Status. Fixed** (2026-12-24). A deposit's worked-out value is made from every deposit and typed value up to its day, so a record of that day can't make it out of date, whatever time it was typed. Only a later date can. Before, the value carried the time 23:59:59 UTC and was compared with the real time of each record, which west of UTC is already the next day in the evening.

Example: 100,000 from 1 January 2026 at 7% a year, compounded quarterly, and 5,000 added on 24 December. Added in the morning, the deposit was worth 112,023. Added at 19:30 in a zone 5 hours behind UTC it showed a dash until midnight, and net worth was 112,023 lower. Now it shows 112,023 at any hour.

Where: `latestValuation` and `invalidatesValuation` in `src/features/portfolio/domain/holdings.ts`. Nothing stored changes, and nothing has to be repaired.

Tests: `tests/fd-evening.test.ts` (162 checks): zones on both sides of UTC, a minute before and after local and UTC midnight, with a new deposit, a top-up, a withdrawal, a typed value, settling and renewing in the same evening. In a browser with the clock at 20:30 in New York, 22:30 in Honolulu and 00:15 in India.

Limits: a record dated after today still hides the value until that day, as it does for every holding (the form warns about it).

### BUG-25. The "As of" date of an opening balance is ignored: older transactions added later are counted on top of it

Area: Accounts, balances. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (changes balances of accounts that have rows before the date). Worth fixing: Yes.

- **Performance and storage.** Leaving the entries before that day out of the balance is one date test for each entry: 9 ms for 200,000 of them, measured by itself in Node, each time balances are worked out. Nothing would be stored, but balances of today change, and a device on an older version goes on showing the old ones. That needs the owner's OK. A warning while typing costs nothing to speak of.

**What happens.** An account's balance is its opening balance plus every transaction on it, whatever the dates. The "As of" date next to the opening balance is used only for interest and for the return calculation. If someone enters today's real balance "as of today" and later adds or imports older transactions, those are added again, although they are already inside the opening figure.

**Who it affects and when.** Anyone who starts with a current balance and later brings in older history, for example a statement file from the previous months to see spending by category. The transaction import asks whether its rows change the balance (up to v1.1.0 a "reporting only" switch that was on by default), and "reporting only" avoids this, but nothing connects it to the "As of" date: rows typed by hand, and imports with balances switched on, are added on top.

**Steps.** Bank account with opening balance 5,000 as of 2026-12-01. Add income 3,000 dated 2026-10-05 and an expense of 1,000 dated 2026-10-20.

**Expected vs actual.** Expected balance today: 5,000 (the October rows led to the 5,000). Actual: 7,000.

**Evidence.**
- `src/features/portfolio/domain/networth.ts:178`: the opening balance is seeded with no date. `:196-228`: every transaction is applied with no date test. The date is read only at `:245` (interest) and `:456` (returns).
- `src/features/portfolio/ui/Accounts.tsx:941-988`: the field is labelled "As of (optional)".
- Probe `probe_accounts.ts` case 1 printed: `expected balance today: 5000. actual: 7000`.

**Suggested fix.** Either leave transactions dated before the "As of" date out of the balance (they still count in reports), or warn when a transaction or an import lands before that date and offer "reporting only".

**Effort and risk.** M. Risk Medium. The first option changes the balance of every account that already has rows before its date, so it needs a clear message. The warning alone is low risk.

**Stored data.** No migration. A changed rule would correct affected balances by itself.

**Worth fixing.** Yes. The label promises a balance "as of" a day, and the common habit of importing older statements breaks it without any sign.

**Status. Partly fixed** (2026-12-14). The Dashboard, with Net worth or By account / broker open, warns when an account has entries or linked trades dated before its "As of" date, with how much they add up to and what to do (`before-opening` in `src/features/portfolio/domain/balance-checks.ts`; tests: `tests/exposure.test.ts`), and a buy paid from an account says so when it is dated before that day. Left: the balance still counts those entries until the owner corrects them, and typing or importing any other old entry says nothing at that moment.

### BUG-26. Editing the amount of a transfer between two currencies keeps the old amount on the receiving side

Area: Transactions, transfers. Severity: Medium. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** A sum in the form. Nothing stored differently, and transfers saved before stay as they are. Read in the code, not measured.

**What happens.** A transfer between accounts in different currencies stores the amount sent and the amount received. When such a transfer is opened for editing, the received amount is loaded as if the owner had typed it by hand, so it no longer follows the sent amount. Changing the sent amount leaves the received amount as it was. Only the "Rate" shown in the form changes.

**Who it affects and when.** Anyone correcting the amount of a saved cross-currency transfer.

**Steps.** Save a transfer of 1,000 USD to an INR account. The form suggests 83,000 INR (rate 83). Open it again, change the amount to 2,000 and save.

**Expected vs actual.** Expected: the received amount follows to 166,000 INR, or the form asks. Actual: 2,000 USD leave the first account and 83,000 INR arrive. The form shows a rate of 41.5 but no warning. About 1,000 USD of net worth disappears.

**Evidence.**
- `src/features/portfolio/ui/Expenses.tsx:540-542`: `destOverride` starts from the stored `transferToAmount`.
- `src/features/portfolio/ui/Expenses.tsx:614`: `shownDest = destOverride ?? suggested`, so the suggestion is never used again.
- `src/features/portfolio/ui/Expenses.tsx:651`: the old amount is saved back.

**Suggested fix.** On edit, load the stored rate (received divided by sent) and keep the received amount tied to the sent amount until the owner edits the received amount or the rate. At the least, show the warning that the "paid in another currency" fields already have when a rate is far from today's (`src/features/portfolio/domain/fx-entry.ts`, the `far` and `inverted` warnings). The transfer fields have no such check.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair possible by the app. Transfers already edited this way keep whatever was saved.

**Worth fixing.** Yes. A simple correction of a typo produces a silent loss between two accounts.

**Status. Fixed** (2026-12-24). On edit, the amount received follows the amount sent by the rate the transfer was saved with, until the owner types the rate or what arrived.

Example: 8,000 INR sent, 95.50 USD received. Change the amount to 16,000 and the received amount becomes 191.00. Before, it stayed at 95.50. Back at 8,000 it is 95.50 again, to the cent.

- Opened and saved without a change, both amounts stay exactly as stored. They are not worked out again.
- Another currency on either side uses today's rate. Back at the first pair of currencies, the stored rate counts again.
- A transfer without a received amount (an import can join two rows that way) keeps none. The form shows what balances use, says that none is saved, and saves one only when it is typed.

Where: `transferEntry` in `src/features/portfolio/domain/fx-entry.ts`. Tests: the [26] sections of `tests/number-entry.test.ts`, and a browser at three widths.

Limits: transfers that were edited wrongly before keep what was saved. The app can't tell them from ones where the bank's rate was poor.

### BUG-27. Number fields do not accept a decimal comma, and two places drop the typed value silently

Area: Forms. Severity: Medium. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** A test of the text in number fields at each key. The app's script grew by 15 kB (5 kB compressed) for this and four other fixes of that day (measured). Nothing stored.

**What happens.** Every number field reads its text with the plain JavaScript `Number()`. "12,50" is not a number for it. The fields ask the phone for a decimal keypad, and on phones set to a comma-decimal region (most of Europe and Latin America, which matters because EUR and CLP are offered) that keypad has a comma and no dot. In most forms the Save button then stays grey with no explanation. Two places are worse:
- "Set quantity held": a cost that does not parse is saved as "no cost", and the existing cost is deleted with the old opening entry.
- Settings, exchange rates: a rate that does not parse clears the owner's manual rate and the field jumps back to the automatic one.

**Who it affects and when.** People whose phone or habit uses a comma for decimals.

**Steps.** In "Set quantity held" type quantity 10 and total cost 1500,50. Save.

**Expected vs actual.** Expected: cost 1,500.50, or a message that the number is not understood. Actual: the opening is saved with 10 units and no cost. Invested becomes 0 and the gain becomes unknown.

**Evidence.**
- `src/features/portfolio/ui/components.tsx:525-544`: `NumberInput` is a text field with `inputMode="decimal"`. No code in `ui/` or `state/` replaces a comma (searched).
- `src/features/portfolio/ui/Investments.tsx:1921-1931`: `cost: ... Number.isFinite(costNum) && costNum > 0 ? costNum : undefined`.
- `src/features/portfolio/ui/Settings.tsx:677-684` with `src/features/portfolio/state/store.ts:1457`: a value that is not a number deletes the override.

**Suggested fix.** One shared parser for all number fields that accepts a single comma as the decimal mark, and a visible "not a number" message next to the field instead of a silent grey button or a silent drop.

**Effort and risk.** S. Risk Low. The parser must not guess at thousands separators: "1,234" is ambiguous and should be refused with a message.

**Stored data.** No repair.

**Worth fixing.** Yes. It blocks or silently damages entry for a whole group of users.

**Status. Fixed** (2026-12-24). Commas are not accepted, in any number field: "1,500" is 1500 to one person and 1.5 to another. While a field holds text that isn't a plain number, a line stands under it: "Type it without commas. Use . for decimals, like 1500.50", or "Not a number". Save is off as long as any field in the form can't be read, optional ones too, and a line beside it names the field. When a phone's number keypad has only a comma, the field switches to the full keyboard once a comma is typed.

The places that lost data:

- "Set quantity held" with a cost of "5,500" deleted the stored cost of 5,000, its fee of 12 and the mark of the import it came from, so the next import would have added the row again. Now Save is off, and a saved change keeps the fee, the note, the mark and the time of the entry. Emptying a cost that is stored gives a warning first, and takes the fee with it: alone, a fee of 12 would count as all that was paid, and nearly the whole value as gain.
- The same window with several starting positions showed the first one's units, and saving threw the others away. It now starts from what they come to together and lists them. Saved without a change, nothing is written and they stay as they are. When the quantity, the cost or the date is changed, they are made into one entry. That entry keeps their fees added up, each different note once, the marks of all the rows they came from (another import of the file adds nothing), and the time of the latest of them, so a value typed after they were entered still stands. If one has no quantity, the field stays empty and the window asks for the units of all together. If one was changed or taken out meanwhile, also in another tab, the save is refused with a message.
- **What the holding shows now and after** stands above Save whenever the two differ, worked out by the rule of the card, with the date of the value. Example: 10 units from 1 January, a value of 1,100 typed for 1 February, 90 units more from 1 March, made into one from 1 January: "Now the holding shows “needs value”. Saved like this, it shows ₹1,100, the value of Feb 1, 2026. Add a new value if that isn't what all of it is worth." When only the quantity changes and a typed value stays, the window says that it stays. A live price is worked out again for the new quantity. If it can't be, because part of the holding has no quantity, the holding needs a value, as before.
- **What the account gets.** A deposit with "Pay it into this account at maturity" on, whose day has come, counts as paid into its account at an amount worked out from its entries and terms. When "Set quantity held" or the transaction form changes that amount, or what the account paid for the starting position, it says so above Save with the account's name and both amounts. Example: 1,00,000 from 1 August 2025 at 7% a year, compounded quarterly, corrected to 2,00,000: "Now River Bank gets ₹1,07,185.90 from the payout on Aug 1, 2026. Saved like this, it gets ₹2,14,371.81." The line is worked out from the very records that the save writes, with one time for all of them (`entriesSaved`), so a part taken out on the day of maturity with 67,000 typed for the rest says 67,000. Before, both forms changed the balance without a word. A bond pays the amount that was typed, so its cost changes nothing there. Taking an entry out of the history ("remove") still says nothing about the payout.
- **Edit details** says by how much each account's balance goes up or down, whatever was changed: another account, no account any more, another rate, the payout switched off. Example: a deposit of 1,00,000 with 50,000 added later, moved from one account to another: "Saved like this, the balance of River Bank goes up by ₹1,50,000 and the balance of Lake Bank goes down by ₹1,50,000." It compares the balances by account, with everything of the holding that moves them and with the interest the account is estimated to earn. Two accounts with one name are told apart by their owner ("Savings · Ravi"). Before, a changed link moved the balances without a word.
- The history calls such an entry "Starting position", as the window does. It said "Opening (cost basis)".
- Saved without a change it now writes nothing. Before, the entry got a new time, and a stored cost of 0 was dropped.
- An exchange rate of "84,5" typed over your own 83 deleted the 83. Now the 83 stays, with the message under the field.

Found on the way and treated the same: the fee and the opening value in the holding form, the cost and fee of a holding's transaction, opening balances, interest rates, the split of money owed, the tenure of a new deposit, and every number field of the retirement calculator.

The retirement calculator saves as you type and has no Save button. A box that can't be read counts as its last readable number and says which one. The plan reads "Saved, without the number marked red", and "Save plan", the import from the portfolio and "Work it out" are off meanwhile. Its boxes ask for the number keypad, which has no minus key on an iPhone. So the rates that can be below zero (return, growth, inflation, yearly increase, target rate) show a "+/−" button under the box while it is typed in, on touch screens (2026-12-25). Not tried on a real iPhone.

BUG-57 is fixed with it, see there. Files and pasted cells are read as before.

Where: `src/lib/util/number.ts` (the one reading), `ui/number-fields.ts` and `ui/components.tsx` (message and Save), `src/components/retirement/ui.tsx`. Tests: the [27] sections of `tests/number-entry.test.ts` (one of them fails when a field reads typed text its own way) and `tests/set-quantity.test.ts` (69 checks) and the last two sections of `tests/cash-link.test.ts` (what the account gets, and each account's balance).

Limits: several starting positions made into one count from one date in the yearly return, and undoing an import no longer takes its part out of that entry (the window says both). When one device makes 10 + 5 units into one entry while another corrects the 5 to 6, the merge asks and suggests keeping the 6: the holding then shows two starting positions and 21 units. Choose "Delete it" there, or put it right in "Set quantity held", which lists both. In the calculator, text that can't be read is gone when its section is closed (the number that counts stays). The arrow keys still step a number there, the small mouse arrows are gone.

### BUG-28. Card auto-pay pays a statement a second time when it was paid by hand before the due date

Area: Accounts, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (auto-pay rows are derived on every device). Worth fixing: Later.

- **Performance and storage.** The credits to a card are looked at in the pass that works out its payments, so there is next to no more work (read in the code, not measured). No new field, but payments on record for open statements get other amounts. A device on an older version writes its own amounts back until it is updated, so all devices have to be updated together. That needs the owner's OK.

**What happens.** The auto-pay amount for a statement is the card's debt on the statement date. Payments or refunds that reach the card after the statement date but before the due date are not taken off. So if the owner records a payment by hand in that window, the app still creates its own full payment on the due date. The next statement corrects the total, but until then the paying account shows too little money and the card shows a credit.

**Who it affects and when.** Card users with auto-pay switched on who sometimes pay early, pay extra, or get a refund after the statement date.

**Also** (2026-12-26). An old statement that was paid by hand is left alone while a later payment of auto-pay is there (BUG-93). When the last of those goes, as when its purchase is deleted or returned, the old statement counts as a new one, and is paid a second time: January's 400 paid by hand, March's 250 by auto-pay, and March's purchase deleted. The bank is then 400 short and the card 400 ahead. v1.1.0 does the same. An import shows the balances first but asks nothing. And after the answer "Yes, but paid another way" for an old statement, the next one can still have that amount to pay, when the money came after it closed. The review shows that too.

**Steps.** Card with statement day 25, due day 5 of the next month. Spend 100 on 10 January. Pay 100 by hand on 3 February.

**Expected vs actual.** Expected: no auto-pay on 5 February, bank down by 100. Actual: an auto-pay of 100 on 5 February as well, bank down by 200.

**Evidence.**
- `src/features/portfolio/domain/autopay.ts:285-397`: `owed` is built from changes dated up to the close only, minus earlier auto-pays.
- Probe `probe_accounts.ts` case 4 printed: `on Feb 10: expected no auto-pay for January (already paid). actual: 100 on 2026-02-05` and `bank balance on Feb 10: expected -100 (one payment). actual: -200`. Case 3 shows the plain case is right: `100 on 2026-02-05, 80 on 2026-03-05`.

**Suggested fix.** Take credits to the card dated after the close and up to the due date off that statement's amount (a real card's auto-pay collects only what is still unpaid).

**Effort and risk.** M. Risk Medium. The rows are rebuilt on each device from the same data, so all devices must run the new rule or they will rewrite each other's rows until updated.

**Stored data.** No migration. The rows are rebuilt.

**Worth fixing.** Later. It corrects itself within one statement and only affects people who mix manual and automatic payments.

### BUG-29. Restore applies any JSON that parses: a file without a numeric version cuts the device off from sync while it says "synced"

Area: Sync, restore. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low (files that load today could be refused, so keep accepting numbers written as text). Worth fixing: Yes.

- **Performance and storage.** Every backup and snapshot is checked when it is read: about 90 ms for 200,000 entries (measured in Node), and nothing on a save. The files are as before and nothing was converted. A file of a later format is refused here; v1.1.0 loaded it and dropped what it didn't know.

**What happens.** The restored file's `version` is used without a check. If it is missing, "not a number" is stored as the device's version and as its synced mark. Every later comparison with it is false. The next upload overwrites the device's own Drive file with version "NaN", which other devices read as 0. They say "up to date" and never receive this device's new rows, while this device says "synced". Later syncs fail with a conflict message and add one more "NaN" file each time. A reload does not clear it. A later good restore would not either.

Also in this group:
- A file made by a newer app version (higher schema version, a collection this version does not know) is applied with no warning. The dialog counts rows that are then not stored. The same applies to a merge.
- Two rows with the same id are collapsed silently.
- Raw technical errors reach the owner ("Cannot convert undefined or null to object", "Unterminated string in JSON at position 1930").

**Evidence.** `src/features/portfolio/state/store.ts:1626` (`Math.max(doc.version, priorVersion)`), `:1560-1678`, `:1741-1743`. Probe `probe_sync_version_nan2.ts` printed `after restore: version NaN dirty false stored NaN/NaN`, `TABLET startup check: up-to-date | tablet rows t1`, and after the next edit `error / Sync conflict ... | folder vNaN,vNaN`. Probe `probe_sync_bad_backup.ts` cases 7, 9 and 10.

**Suggested fix.** One `validateDocument` used by restore, pull and merge: a finite numeric version, a schema version not above this app's (else "made by a newer version of the app, update first"), every known collection a list of objects with non-empty text ids and no duplicates. When reading the settings row, treat a version that is not a finite number as 0, which also repairs a device already affected.

**Effort and risk.** S to M. Risk Low.

**Stored data.** Only devices that already stored "NaN", repaired by the read-side check.

**Worth fixing.** Yes. Unlikely, but there is no way out in the app once it happens.

**Status. Fixed** (2026-12-23). `readDocument` (`model/read-document.ts`) checks every backup and snapshot before anything is shown or written. It refuses a missing version or one that isn't a number, a newer schema or format ("made by a newer version of the app, update first"), unknown collections with rows in them, collections that aren't lists, and rows whose id is missing, repeated or of a kind the app can't use. `null` and numbers too large to count from are read as version 0, because affected devices wrote them; fractions are rounded down.

A device whose stored version had to be repaired counts as having unsent changes until it syncs: it is asked to review what is in the folder, its own older snapshot included, and is offered the merge. The next settings write stores the repaired version. Until an affected device updates and syncs, the others treat its snapshots as v1.1.0 does.

A number as an id is accepted for people, accounts, categories and holdings, because v1.1.0 restored such files and a device that holds one must be able to read its own backups. It is left as it is. For transactions and holding events it is refused, because no page can show them. A card with a number for an id had its whole debt paid again by auto-pay every month; it is now paid once, and the next pass takes the extra payments out, except one the bank's own file has too.

Limits: deleting a record with a number id isn't remembered, so a merge can bring it back. An id picked in a form or an import is saved as text, so it doesn't match such a record. If an affected device saved over a snapshot another device had read, a third device's next snapshot can be taken for read; that device is then asked, and the review names the records missing from the folder: Merge keeps them. Tests: `tests/backup.test.ts`, `tests/google.test.ts`, `tests/merge.test.ts`.

### BUG-30. "Change password" says existing backups stay readable, but a backup downloaded earlier opens on a new device only with the old password

Area: Backup, password. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** Text, and one read of the stored settings when a backup is made. Nothing stored. Read in the code, not measured.

**What happens.** A backup file carries the data key wrapped with the password that was in force when the file was downloaded. That is by design and old files cannot be changed. The dialog says "All your existing backups and synced data stay readable" and that only the password that unlocks them changes. Someone who loses every device and remembers only the new password cannot open an older backup. Second part: a backup downloaded from another tab that was already open still uses the old password even after the change, because that tab keeps the old password record in memory.

**Evidence.** `src/features/portfolio/ui/Settings.tsx:1032-1036` (text), `src/features/portfolio/state/sync-controller.ts:3903-3934` (`exportBackup` reads the tab's memory), `:2367-2381`. Probe `probe_sync_backup_roundtrip.ts` printed `old backup opens with the NEW password on a fresh device: false` and `old backup opens with the OLD password on a fresh device: true`. Probe `probe_sync_backup_two_tabs.ts` printed `opens with the new password: false | opens with the old password: true`.

**Suggested fix.** Correct the text. After a password change, prompt for a fresh backup and say that earlier files need the earlier password. In `exportBackup`, read the password record from stored settings, not from the tab's memory. Mention "the password in use when it was downloaded" in the wrong-password message.

**Effort and risk.** S. Risk Low.

**Stored data.** Old files cannot be changed.

**Worth fixing.** Yes, soon. The text is wrong in exactly the case where a backup is needed: after losing the devices.

**Status. Fixed** (2026-12-31), approved by the owner. The texts about a new password (`P/ui/Settings.tsx`) now say that what is synced stays readable, and that a backup file from before opens on another device only with the password in use when it was downloaded. So does the message for a password that doesn't open a backup. After a change or a reset that went through, the app offers a new backup. When Google doesn't confirm a change, the message says to download one instead; after other errors nothing is offered. The offered file opens with the password that was just set, or there is none: when the password was changed or reset somewhere else meanwhile, or another folder was picked, the dialog says so.

`exportBackup` takes the password file on record, read in the same lock as the data (`exportForBackup` in `P/state/store.ts`), not the one in the tab's memory. A tab seals with its own key only when it opened or wrote that very file itself (`keyIsIn` in `P/state/sync-controller.ts`). Otherwise it asks for the password, says why, and seals with the key that the password opens, so a file always opens with the password it was made with. The key that the browser keeps proves nothing here: 1.1.0 could give two keys one id, and a change of password writes the password file, not the key. So a tab that was open before a change asks once for the new password at its next backup. Another device doesn't (BUG-214). The tab that made the change doesn't ask. Someone who has forgotten the new password can use "Change password" in that tab, as the question says.

Handing over a password never makes an open file. Two more cases of the same cause: a tab that hadn't heard of the first password made an open file, and is sealed now, or says that it is locked. In a tab whose password was taken off since, by another tab or by its own sync after a reset on another device, the first tap on Download backup makes no file and says why; the next one makes an open file, as the card says by then.

Once the browser has cleared the data, a tab that still has it makes the file for the newest password file it knows to be for its key. It asks only when another one reached its settings, or when it is locked. It then takes the password before the change as well, when it knows that one, and the question says so.

Not covered: when the app starts, and when a tab hears that another one set the first password or moved to another folder, it still takes the key the browser keeps for the one in the password file on record, by its id, as before (for the first password this is new: such a tab made an open file until now). Where 1.1.0 left two keys under one id, and a tab with the one the browser doesn't keep changed the password, a backup made after a reload, or in a tab that was open since before the first password, can be sealed with a key that the password doesn't open. No change to the file format or to what is stored. Cost: no further read, as the settings were read with the data already. A backup for a password that was typed or handed over takes one more key derivation, as long as an unlock. Tests: "a backup made in a tab that is behind another one" (`tests/folder-password.test.ts`), "the password was changed in another tab, and then the data is cleared" (`tests/cleared-data.test.ts`), and the journey "a password that is changed, locked, mistyped and forgotten" (`e2e/journeys/password.spec.ts`), with a second tab that is asked, with new devices that open the old and the new files, and with a folder picked in another tab while the new backup is offered.

### BUG-31. A restore cannot be completed when the folder holds a snapshot this device has not read

Area: Sync, restore. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: High (it is exactly the overwrite the upload guard exists to stop). Worth fixing: Later.

- **Performance and storage.** One upload of the whole data, only when the person chooses it, and a note on this device that the other files count as read. No new field in the data. Other devices are then asked to load or merge, also those on an older version. It replaces what others sent, so it needs the owner's OK. Read in the code, not measured.

**What happens.** After a restore, the upload is refused if the folder has unread data from another device. That guard is right. But the review then offers only "Replace" (which brings back everything the restore removed) or keeping the local data (sync stays blocked). There is no way to say "publish my restored data as the new truth".

**Evidence.** `src/features/portfolio/state/sync-controller.ts:2765-2782`, `src/features/portfolio/ui/DiffModal.tsx:301`. Probe `probe_sync_restore_flow.ts` part B printed `phone push: error / Remote has newer changes ...` and `merge would give: bad1,bad2,t-tablet,t1 | conflicts 0`.

**Suggested fix.** A deliberate, strongly warned "publish this device's data over the folder" for the restore case, which records the unread files as replaced.

**Effort and risk.** M. Risk High, needs its own confirmation and tests.

**Stored data.** No repair.

**Worth fixing.** Later, together with the two merge items above, since they share the design question of how deletions travel.

**Status. Partly fixed** (2026-12-14), with BUG-04. A restore remembers the records it removed, so Pull latest and then Merge suggests leaving them out, where it used to bring them back (tests: `tests/google.test.ts`, `tests/deletions.test.ts`). Left: there is still no "publish this device's data over the folder", and a record the restore took back to an older version is still compared with the folder's newer one.

### BUG-32. The merge dialog lists conflicts that are not real differences

Area: Sync, merge. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Fewer questions, and a merge of 20,000 entries took about 60 ms, against 69 before (measured). Nothing stored differently.

**What happens.** Two devices that refresh prices on the same day write the same value under the same id with a different creation time, and the merge asks about every such holding. An empty text against a missing field gives a conflict whose two cards look identical. This fills the list with noise and trains people to accept the defaults, which are the problem in the item about undated records.

**Evidence.** `src/lib/sync/merge.ts:110` (only `updatedAt` and `author` are ignored) and `:116-131`. Probe `probe_sync_merge_rules.ts` printed `conflict holdingEvents/auto-H1-2026-12-09: pre-selected mine | cards: createdAt: [9 Dec 2026, 12:00 pm] vs [9 Dec 2026, 9:30 pm]` and `conflict transactions/t1: ... | cards: note: [- none -] vs [- none -]`.

**Suggested fix.** Ignore `createdAt` when comparing, and treat empty text like a missing field.

**Effort and risk.** S. Risk Low.

**Stored data.** No migration.

**Worth fixing.** Yes. Fewer false conflicts make the real ones visible.

**Status. Fixed** (2026-12-23). An empty note counts as no note, in the review and in the merge (`sameEmptiness`). Merging 20,000 entries takes about 60 ms (69 before). Limit: empty text in any other field still asks, because undoing an import tells it from a missing one. Tests: `tests/folder-password.test.ts`.

### BUG-33. If a save or delete fails, the form still closes and nothing is said

Area: Forms, robustness. Severity: Medium. Confidence: Confirmed by reading. Effort: M. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The form waits for a save that was made before too, so it closes a moment later: one save takes about 0.1 s with 200,000 entries (measured in Node). Nothing stored.

**What happens.** The ledger starts the save and closes the form without waiting for the result. If the write fails (storage full, the browser's private mode, a database error), the error is not caught. The row is simply not there. The same pattern is used for delete, for people and accounts, for several holding actions, for the display currency and for manual exchange rates. There is no global notice for a failed write. When a database request fails, the error passed on can also be empty, so a message would read "null".

**Evidence.** `src/features/portfolio/ui/Expenses.tsx:473` (`void store.saveTransaction(t); setShowForm(false);`), `:479` (delete), `src/features/portfolio/ui/Settings.tsx:266` and `:682`, `src/features/portfolio/ui/Accounts.tsx:334` and `:628`, `src/features/portfolio/ui/Investments.tsx:766`, `:1470`, `:1566`, `:1579`, `:1583`. `src/features/portfolio/state/store.ts:339-343` (state is not updated on failure). `src/lib/storage/indexeddb-adapter.ts:30-36` (rejects with `tx.error`, which can still be empty at that moment).

**Suggested fix.** Wait for the save, keep the form open on failure and show the reason, as the fixed deposit settle dialog already does (`Investments.tsx:1661-1690`).

**Effort and risk.** M (many call sites). Risk Low. Add one global notice for failed writes as a net.

**Stored data.** No repair.

**Worth fixing.** Yes. Failures are rare, but when storage is full every entry is lost one by one with no message.

**Status. Partly fixed** (2026-12-14). Adding or editing a holding's transaction waits for the save, and the form stays open with "Not saved" and the reason when it fails (`EventForm` in `src/features/portfolio/ui/Investments.tsx`; no test covers it). Left: saving or deleting in the transaction list, the person and account forms, deleting a holding's entry, the display currency, manual exchange rates, and one notice for any failed write.

**Status. Fixed** (2026-12-24). Every form waits for its save. While it waits, the button is off, so a second tap can't save twice. If the save fails, the form stays open with what was typed and "Not saved: " with the reason. The reason is never empty or "null": when the browser gives none, the app says so and what to try. A save made of several records is written in one go, so nothing is half saved.

What happens on a failure, by place:

| Place | On a failure |
|---|---|
| Transaction form: save, delete | stays open, "Not saved" / "Not deleted" and the reason |
| Holding form (holding, starting cost and value in one write) | stays open, nothing stored |
| A holding's transaction: save, delete; quantity held | stays open |
| "remove" in a holding's history | the entry stays, the reason above the list |
| Delete holding, Settle FD, adding a missing sale (both windows) | stays open |
| Money lent, Correct the balance | stays open |
| Person, account, category; merging categories; archiving with a question; deleting | stays open |
| Archive and unarchive with one tap | the notice at the top |
| Imports, undoing an import, entries found twice | the reason in the same window |
| Questions about wallets and about money owed | the reason in the same place |
| Exchange rate, Google Drive fields, wallet tokens in Settings | under the field, with what was typed; leaving the field tries again. A rate that fails after its screen is gone: the notice at the top |
| Display currency | the notice at the top, the old currency stays selected |
| Saved by the app itself (prices, rates, card auto-pay) | the notice at the top, says what wasn't saved |
| Restore, merge, sync | their own messages, as before |
| Retirement calculator: plan, saved plans | "Not saved (browser storage blocked)"; the saved plan's own message |

The notice is one for the whole app: any failed write that no window dealt with shows there until it is dismissed.

The other way round, a save that worked is no longer called failed: a screen that can't draw the new data, or the tidying of old undo records after an import, doesn't turn a finished save into an error. In the calculator, "Saved" was shown for a plan that wasn't written; that is corrected.

Where: `src/lib/storage/indexeddb-adapter.ts` (the reason), `state/failed-writes.ts`, `ui/use-saving.ts`, `ui/FailedWriteNotice.tsx`. Tests: `tests/failed-saves.test.ts` (67 checks). In a browser with writes that are aborted or have no room left: every window above, with a double tap on Save where that adds something. For wallet tokens the network's answer was a made-up one.

Limits: the lists of rates and prices kept only to save requests are not reported when they can't be kept; they are fetched again.

### BUG-34. A lending service that answers "OK" with an empty or partial list sets real positions to 0, with no warning

Area: Wallets, Solana lending. Severity: Medium. Confidence: Confirmed by probe for the app's behaviour. Not known whether the services ever answer this way (no live service was contacted). Effort: S for a banner line, M for the rest. Fix risk: Low for the banner line. Medium for the rest (a closed position could keep its value if a service really drops closed rows). Worth fixing: Yes.

- **Performance and storage.** No request more. The plan of a refresh with 200 wallet holdings takes 5.6 ms, against 2.5 before (measured). A holding that wasn't found takes 65 bytes, on this device only.

**What happens.** The rule is "a source that answered and does not list a position means the position is gone". Every failure that can be detected is handled well (errors, timeouts, wrong shapes, unreadable rows). An answer that is well formed but empty is trusted:
- An HTTP 200 with an empty list from the Jupiter lending service sets every Earn and Borrow holding to 0.
- A combined answer for several wallets that leaves one wallet out sets that wallet's positions to 0.
- A complete-looking Kamino section with an empty list, or a net value of "0", does the same.
- A node that answers "null" for every account sets the token balances to 0.

The banner only says "Updated N". The reason "none left in the wallet" is stored in the record's note, which no screen shows. The code itself suggests that real answers keep listing emptied positions (with 0 shares, or 0 and 0 for a closed loan), so "not listed at all" is not the normal way a position ends.

**Expected vs actual.** Expected: values kept and a warning. Actual: `day 1 (all good): total=50000` then `day 2 (200 OK, empty lists): total=0 updated=4 created=0 problems=[] skipped=0`.

**Evidence.** `src/features/portfolio/domain/wallets.ts:110-112` and `:423-438`, `src/features/portfolio/services/solana-service.ts:151-156`, `:197`, `:240-292`, `:322-329`, `src/features/portfolio/ui/Investments.tsx:1316-1320`. Probes `probe_wallet_emptyanswer.ts` (lines above, and `"Jupiter Earn USDC · Second" now 0 (was 7000); problems=[]`) and `probe_wallet_sol_failures.ts` (`Kamino Lending SOL/USDC: 25000 -> 0`, `SOL: 600 -> 0 | USDC: 2500 -> 0 | JUP: 500 -> 0`). `probe_wallet_evm_failures.ts` shows the same for a node that answers every call with zeros (`total=31500 (day 1: 41500)`).

**Suggested fix.** Add a banner line for every holding that a refresh takes from a real value to 0 ("was $25,000, now 0"). For Jupiter Earn and Borrow, write 0 only when the row is present with zero amounts, and treat a missing row as "not listed, value left as it was". Optionally require two reads in a row before zeroing a lending position.

**Effort and risk.** S for the banner line, which has no downside. M for the rest.

**Stored data.** A false 0 stays in that day's history. The next good refresh corrects the current value. No automatic repair.

**Worth fixing.** Yes, at least the banner line. A drop to 0 should never be silent.

**Status. Fixed** (2026-12-24). A read now tells three cases apart (`WalletRead.empty` and `complete`, `planWalletRefresh` in `src/features/portfolio/domain/wallets.ts`):

- **Listed with nothing in it** (a Jupiter Earn row with no shares, a closed loan row, a Kamino row worth 0, a token account or EVM balance of 0): the value goes to 0 as before. The Refresh banner now says it ("the wallet holds none of it now, so it went from $7,000.00 to $0.00") and the card says what it was.
- **Not listed at all**, or the node has no account for it: the last value stays and nothing is written. The panel and the card say "not found in the wallet", the window also since when, and the owner answers "It's gone" (0 from the first day it wasn't found) or "Keep it at this value". When the whole wallet is missing at once, the window says that a partial answer is likelier. An answer "Keep" is about the holdings that were shown with it, as in BUG-21: when another account reads the same position later, the app asks once more ("You kept a value here before, and since then another holding counts the same position"), on every device. When the wallet's own SOL account is missing and only wrapped SOL is found, a lower value is held back in the same way.
- **Sent to another own account.** The app doesn't work out whether it counts there by now: a value there can be typed, from before the move, or put back by a merge or a backup. One sentence stands once in the window, over the answers, and is the same in every state: "If you sent it to another account here, look whether it counts there by now (Ledger, Cold wallet). If it does, pick It's gone, or it counts twice. If it doesn't yet, answer later. Keep it if it is still where it was and counts nowhere else." In brackets are the other accounts that count the same position (`UnlistedHolding.others`), whatever is known of them; with none, there are no brackets. The panel and the card only say that the last value still counts until there is an answer.
- **The value is from an earlier wallet of the account.** The new wallet can't say whether it is gone, so the question says "That value is from the wallet Phantom had before its address was changed, which only an account with that address can read." ("may be from" when the value doesn't name its wallet).
- **Below $1 before**: 0 without a question, as closing an emptied token account is normal on Solana.

An answered question doesn't come back while nothing changes. Listed again later: the holding counts with the value read, and the banner says so if it had been called gone; if it is then lost once more, the question is asked again. A token that may be the receipt of a position that wasn't listed and still counts isn't valued beside it.

A second device asks after its own refresh, and stops once it has the answer through sync. If one device keeps a holding and another later calls it gone, the app asks again and the money counts meanwhile.

Example of the same money twice: a loan position at $25,000 in Phantom, whose address is changed to another wallet. The loan isn't found and is kept. The old address goes on its own account and is read: $25,000 twice. Before: no question. Now: it is asked about, with both amounts.

Example of a move: Phantom has 10 SOL ($1,000) and Ledger 500 ($50,000). All 10 go to Ledger. After a refresh net worth has $52,000 and the wallets hold $51,000. The owner sees $51,000 in Ledger, so it counts there: "It's gone" makes it $51,000, "Keep" leaves $52,000. If Ledger wasn't read by that refresh, or an older value of it came back with a backup, the owner sees $50,000 there: not yet, so they answer later. $51,000 counts meanwhile, which is right, and "It's gone" would leave $50,000.

Example: the services answer "200 OK" with empty lists. Before: $44,500 became $0 with nothing said. Now: $44,500 stays and four holdings are asked about.

Tests: `tests/wallet-notes.test.ts` (sections "BUG-34: ..."), `tests/solana.test.ts`, `tests/evm.test.ts`, `tests/two-devices.test.ts`. Limits: an EVM node that answers every balance with 0 can't be told from an empty wallet, so the values go to 0, now with a line for each. The first day a position wasn't found is known per device. Coins sent to another own account count twice when the owner keeps them, now or before that account is read: the two values are from two wallets, so the app can't know it and doesn't ask again. The window says what to look at first. The public documentation of Jupiter and Kamino doesn't say whether a closed position stays in the list, so a position the owner really closed may be asked about once.

### BUG-35. Recording a buy dated today on a wallet holding blanks its value, and a failed re-read says nothing

Area: Wallets. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** As under BUG-21: the value carries a short mark of the wallet that it was read from, 25 bytes, here and in every snapshot. The first refresh after the update writes each wallet value once more to add it. v1.1.0 still shows no value after such a buy, and drops the mark when it edits the value.

**What happens.** The holding's own text says "Add buys here for your cost", and the form defaults to a buy dated today. Any buy, sell, dividend or quantity record dated today or later marks the latest value as out of date, so the holding shows a blank and drops out of net worth. The app then reads that wallet again, but it throws the outcome of that read away. If the wallet cannot be read (offline, service down, no price), the holding stays blank with no message until a later refresh works.

**Expected vs actual.** Expected: the value is kept, or the owner is told. Actual: `morning refresh: SOL holding = 10000`, `right after saving the buy: SOL holding = null`, `revalue with the network down: SOL holding = null`, while the same buy dated in the past leaves 10,000.

**Evidence.** `src/features/portfolio/domain/holdings.ts:56-82`, `src/features/portfolio/ui/Investments.tsx:457-461` (`revalue` drops both outcomes), `:766`, `:1566`, `:1791`, `:1283`. Probe `probe_wallet_buytoday.ts`.

**Suggested fix.** Let `revalue` pass its wallet report to the banner when it has problems or skipped lines. A larger option is to keep showing the last wallet reading, marked as out of date.

**Effort and risk.** S. Risk Low. The larger option touches the rule that other holdings rely on.

**Stored data.** No repair.

**Worth fixing.** Yes. Following the app's own advice makes 10,000 leave net worth without a word.

**Status. Partly fixed** (2026-12-22), with B11. A re-read that fails is no longer silent: the holding's card shows the reason ("Last refresh: ...") until a value is saved after it (`src/features/portfolio/ui/price-news.ts`, tests: `tests/holding-values.test.ts`). Left: the value still leaves net worth until a read succeeds.

**Status. Fixed** (2026-12-24). The value of a wallet holding is what the wallet held when it was read, so a buy, sale, dividend, adjustment or quantity recorded after the reading no longer blanks it (`currentHoldingValue`, `overtakenReading` in `src/features/portfolio/domain/holdings.ts`). The reading stays in net worth, and the card says from which day it is and that a record was added after it, until the wallet is read or a new value is typed. Until then the holding has no gain and stays out of the returns, also in the retirement planner's import: a new buy's cost would be set against a value that may not have it. The next read is written even when the amount is the same. A record dated after today doesn't stop a wallet's value from being saved. A holding sold out on record shows no value, as before.

Other holdings follow the rules of BUG-20 and BUG-22 as before. Every figure of 100,000 random holdings that aren't from a wallet, and of 69,240 wallet holdings with no later record, was the same before and after.

Example: SOL read at $10,000, a buy dated today is added and the network is down. Before: no value, and net worth $10,000 lower. Now: $10,000 still counts, with the line on the card.

Tests: `tests/wallet-notes.test.ts` (sections "BUG-35: ..."), `tests/holding-values.test.ts` (one text of the banner changed).

### BUG-36. Returns show a total loss after money moves between two positions of the same wallet

Area: Wallets, returns. Severity: Medium. Confidence: Confirmed by probe. Effort: S for a note, M to L for a "moved to" action. Fix risk: Low for the note. Worth fixing: Yes.

- **Performance and storage.** The note is worked out at a refresh, for wallet holdings that just went to 0. Nothing stored. The larger version, "moved to", would write two ordinary records of about 300 bytes each. Read in the code, not measured.

**What happens.** The owner records a cost on a token holding (10,000 of USDC) and later deposits that token into a lending position. This is a normal thing to do. The token holding now reads 0 and keeps its cost. The new lending holding has a value and no cost, so the portfolio return leaves it out. Net worth is right. The return summary shows a loss of 10,000 that never happened. Nothing tells the owner to record a sell on one holding and a buy on the other. The design ("values only, buys and sells stay the owner's own records") is stated in the code, the misleading result is not.

**Expected vs actual.** Expected: no gain and no loss. Actual: `USDC · Phantom: value=0 invested=10000 gain=-10000`, `Jupiter Earn USDC · Phantom: value=10000 invested=0 gain=null`, `portfolio return: invested=10000 value=0 gain=-10000 xirr=null included=1/2`.

**Evidence.** `src/features/portfolio/domain/holdings.ts:889` and `:947-956`, `src/features/portfolio/domain/wallets.ts:6-7`. Probe `probe_wallet_move_returns.ts`.

**Suggested fix.** When a refresh sets a wallet holding with recorded cost to 0, add a note ("if you moved it, record a sell here and a buy on the new holding"). A one-tap "moved to" action that writes both records is the larger version.

**Effort and risk.** S for the note. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes, the note. A false total loss is alarming.

### BUG-37. After a forgotten-password reset, reloading the same tab stalls sync on "Vault doesn't match" (known, from the sync review)

Area: Sync, folder password. Severity: Medium. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** A sync makes 5 requests to Drive and not 4 after the first one of a tab (counted). When the key was changed in the meantime, the data goes up once more. No new field and nothing converted.

**What happens.** After "Forgot your password? Reset it", the tab uploads a fresh start under a new key and remembers that file as "this session's file" in the tab's session storage. After a reload the tab leaves its own file out when it tests its key, so the newest file it tests is one sealed with the old key. The test fails and sync stops with "Vault doesn't match this folder: re-enter the password for it." The password card shows "Protected" with no box to type in, so the instruction cannot be followed. The same stall happens with no reload: reset, tap "Require password again", unlock with the new password.

**Who it affects and when.** A device that resets a forgotten folder password and then reloads the page (or locks and unlocks) before closing the tab. Edits stay on the device, unsynced. "Pull latest" in this state offers the tab's own last upload, and loading it would discard the unsynced edit.

**Way out today.** Close the tab and open the app in a new one.

**Evidence.**
- `src/features/portfolio/state/sync-controller.ts:1340-1375` (`resetPassword`), `:1173-1192` (`publishBaseline` sets the "proven" flags in memory only), `:503-522` (session note), `:1886-1934` (`rebuildEngine` resumes the file), `:2138` and `:2169-2178` (`tryKey` tests only the newest other file), `:2198` (the error), `:3108` (autosave only in phase "ready").
- Probe `probe_known_reset_reload.ts` printed: `RELOAD same tab, edit + sync: resolved | phase=error message="Vault doesn't match this folder: re-enter the password for it."`, the same after a second reload and after lock plus unlock, then `REOPENED tab, sync: resolved | phase=ready message="synced v7"`.

**Suggested fix.** At the end of `publishBaseline`, once its sync has succeeded, forget the session file (engine id, the stash and the session storage note). The fresh start is then an ordinary earlier file the key can be tested on.

**Effort and risk.** S. Risk Low (one extra file per reset, pruned later).

**Stored data.** No repair.

**Worth fixing.** Yes. The error text sends the owner to a password box that is not there, right after a stressful reset.

**Status. Fixed** (2026-12-23). Sync goes on when the folder's password file is for this device's key, the key is known to be that one (BUG-62), and this device has read or replaced every file in the folder. When a tab's last upload was sealed with another key than the one it holds now, its data goes up again, once. A device left open while the password is reset elsewhere is asked for the new one at its next sync. After its first sync a tab makes one more small request per sync (5 instead of 4). Limit: when this device's password files were deleted or damaged in the folder, and a reset elsewhere wrote one with a lower number but not its data, a tab left open says "synced" until it is opened again. Tests: `tests/folder-password.test.ts`.

### BUG-38. An interrupted forgotten-password reset leaves no way forward in the app after reopening (known, from the sync review)

Area: Sync, folder password. Severity: Medium. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: M. Fix risk: Medium (touches the rule for dropping a key and the check before every upload). Worth fixing: Yes.

- **Performance and storage.** A link in a form. A reset that stopped early is finished by the next sync, once. No new field. Read in the code, not measured.

**What happens.** A reset has three steps: make a new key on the device, upload the new password file, upload a fresh start. Nothing records that a reset is half done. Two shapes after the tab is closed and reopened:
- Stopped before the password file reached the folder: the device sees the folder's old password file, drops its new key and shows "No backup password set". Both buttons ask for the folder's password, which is the one that was forgotten. The "Forgot your password? Reset it." link exists only on the locked form, so nothing on screen offers the reset again.
- Password file uploaded, fresh start not: sync stops with "Vault doesn't match this folder". Change password succeeds and changes nothing.

**Who it affects and when.** A device whose connection drops, or whose tab is closed, in the middle of a reset. Data on the device stays intact.

**Way out today.** First shape: none for that folder (pick another, empty folder). Second shape: "Require password again", then the Forgot link on the locked form, and reset a second time. Nothing points to this.

**Evidence.**
- `src/features/portfolio/state/sync-controller.ts:1340-1375`, `:736-750` (`adoptKeyring`), `:1373` (upload failure swallowed), `:1807-1821` and `:1858-1863` (key dropped at start), `:2179-2199` (stop). `src/features/portfolio/ui/Settings.tsx:951-956` (the Forgot link is only on the locked form), `:964-993` (the no-password form).
- Probe `probe_known_reset_interrupted.ts` printed for the second shape: `edit + Sync now: resolved | phase=error message="Vault doesn't match this folder: re-enter the password for it."`, the same after Change password, and then `'Require password again', then 'Forgot your password? Reset it.': resolved | phase=ready message="synced v6"`. `probe_known_reset_interrupted2.ts` covers the first shape.

**Suggested fix.** Record that a fresh start is pending (the new key id in settings, written together with the password file, cleared when the fresh start is synced). Start-up and sync then finish the reset instead of dropping the key or stopping. Cheap partial fix: show the Forgot link on the no-password form when a folder is connected.

**Effort and risk.** M for the full fix, risk Medium. S and Low for the link.

**Stored data.** No repair. Devices already stuck recover once the link is offered.

**Worth fixing.** Yes. The partial fix is small and removes the dead end.

**Status. Fixed** (2026-12-23), with BUG-37 and BUG-62. The link "Forgot your password? Reset it." is also on the form without a password when a folder is connected, so a reset that stopped early can be done again. One whose fresh start didn't reach the folder is finished by the next sync. Tests: `tests/folder-password.test.ts` lets every write and every request of a reset fail in turn.

### BUG-39. A device gives up the folder's key when the newest snapshot from another device is damaged and the password file is missing (known, from the sync review)

Area: Sync, folder password. Severity: Medium. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: M. Fix risk: Medium (this check is what stops a device putting its password file into someone else's folder). Worth fixing: Yes.

- **Performance and storage.** Nothing more while the first file opens. When it doesn't, up to five snapshots are downloaded, each as large as the whole data. Nothing stored. Read in the code, not measured.

**What happens.** When the folder has snapshots but no password file, a tab that has not yet "proved" its key tests it on one file only: the newest snapshot from another device. If that file is damaged, the tab decides its key is not the folder's, deletes the key from the device and asks for "the folder's current password". Older snapshots that the key does open are never tried. Typing the correct password then fails too ("No password set yet" from one button, "already encrypted but its key isn't available" from the other).

**Who it affects and when.** Needs three things together: the password file deleted by hand in Drive, the newest snapshot from another device damaged, and a tab that never proved its key (a tab that started the folder, or a freshly opened one). Rare, but the result is a device locked out with the right password. Data on the device stays intact.

**Way out today.** Reload and sync another device that still holds the key, so it puts the password file back, then type the password here. If no device holds the key, the folder's snapshots cannot be opened.

**Evidence.**
- `src/features/portfolio/state/sync-controller.ts:1051-1126` (`ensureRemoteKeyring`), `:1109-1120` (drop on a failed proof), `:2651-2660` and `:2727` (`tryKey` looks at one file).
- Probe `probe_known_prove.ts` printed: `phone edit + sync: threw KeyNotThisFoldersError: This folder is protected with a different password from the one this device has.` then `phase=no-vault ... hasVault: false`, and `'I already have one' with the correct password: threw Error: No password set yet`. Controls with nothing damaged kept the key.

**Suggested fix.** In the proof, walk the other snapshots newest first (up to about five) and accept the first one the key opens. When the folder has no password file at all, do not delete the key on a failed proof: stop the sync with an error and upload nothing.

**Effort and risk.** S to M. Risk Medium.

**Stored data.** No repair.

**Worth fixing.** Yes. Unlikely, but it throws away the only thing that cannot be recreated: the key.

### BUG-40. "Turn on protection" can start a second key over a folder that is already encrypted

Area: Sync, folder password. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Medium (the guard decides when a device may create a key). Worth fixing: Yes.

- **Performance and storage.** A first set-up makes one more request to Drive. Nothing stored differently. A device on an older version can still make a second key.

**What happens.** Before a device creates a new key for a folder, a guard checks whether the folder already holds encrypted snapshots. It looks at the newest snapshot only. If the password file is missing (deleted by hand) and the newest snapshot is cut off so it no longer reads as a snapshot, the guard says "empty folder" and a new key and password file are created with any password. Devices that hold the folder's real key then see a password file for another key, give up their key on the next start, and are asked for a password nobody in the family set.

**Who it affects and when.** Needs two faults made by hand or by a failed upload (no password file, newest snapshot unreadable). Rare. The effect is that the folder's real key is thrown away by the other devices.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:608-613` (`folderHasV2Snapshots`), `:889-895` (`createFreshVault`), `:800-803` (the other device drops its key). Probe `probe_known_freshmint_guard.ts` printed, newest snapshot intact: `'Turn on protection' ... threw Error: This folder is already encrypted but its key isn't available yet`. Newest snapshot cut off: `resolved | phase=ready` and `password files in the folder now: file-7(v1,dek=31d63e)`, then `tablet (holds the real key) opened again, edit + sync: threw KeyNotThisFoldersError` and `tablet types the family password: threw Error: Incorrect password.`

**Suggested fix.** Refuse to create a key when the folder holds any snapshot at all that is not a readable old-format file. Look at every snapshot, not the newest.

**Effort and risk.** S. Risk Medium: a folder with one corrupt leftover file would then need a manual clean-up before protection can be turned on, so the message must say what to do.

**Stored data.** No repair possible once the real key has been dropped everywhere. Device data stays intact.

**Worth fixing.** Yes. Same family as the previous item: a rare fault must not cost the key.

**Status. Fixed** (2026-12-23). A key is made only for a folder with no files and no password file. An old folder (from before password files) is upgraded unless a file in it names a later format, or its newest file is damaged and this device doesn't hold that data. "Change password" is refused when the folder's password file can't be read and either is for another key or this device's key opens no file in the folder. Every refusal says what to do. A first set-up makes one more request. Limits: a device that still runs an older version can make a second key. When a reset elsewhere got no further than its password file, and that file is damaged, "Change password" is refused here though the old password still works. Tests: `tests/folder-password.test.ts`.

### BUG-41. Undoing an import deletes the account it created, together with the opening balance the owner added afterwards

Area: Import, undo. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The undo record holds a copy of each record that the import created, and 50 to 65 bytes for each row, on this device only. Undoing 10,000 rows takes 0.8 to 1.0 s, against 0.5 to 0.7 before (measured in Chrome). Nothing in a snapshot. v1.1.0 can't undo an import that this version made.

**What happens.** On undo, an account the import created is kept only if a remaining transaction, a holding or another card's auto-pay still uses it. An opening balance, interest setting or new name given by the owner does not count. Typical path: the import creates the bank account, the owner types its balance, and later undoes the import to run it again with other options. The confirm text does say the new account is removed, and also says "Records you created yourself are untouched".

**Expected vs actual.** Expected: the account stays because it was edited. Actual: the account and its 500,000 balance are gone, and net worth drops by 500,000.

**Evidence.** `src/features/portfolio/state/store.ts:1312-1334`, `src/features/portfolio/ui/Settings.tsx:1085-1093`. Probe `probe_import_undo.ts` printed `before undo: accounts 2 balances: Cash=0, HDFC=500000` and `after undo: accounts Cash balances: Cash=0`.

**Suggested fix.** Remember the account as it was created and keep it on undo if it changed since (opening balance, interest, auto-pay, wallet, name). Say "kept, you edited it".

**Effort and risk.** S. Risk Low (an empty account may be left behind).

**Stored data.** None possible. The balance is gone and must be typed again.

**Worth fixing.** Yes. Undo is the safety net, and here it removes something the owner typed.

**Checked again** (2026-12-23). Raised from Medium to High. It deletes something the owner typed (an opening balance of 500,000 was gone after undo), and the question before it says "Records you created yourself are untouched". BUG-101 is the same for holdings.

**Status. Fixed** (2026-12-23), with B33. An import now keeps a copy of every account, category and person it creates in its undo record (`ImportBatch.createdRecords`). Undo compares each with what is stored (`edited` in `P/domain/import/undo.ts`). One that differs stays, only the import's rows go, and Settings says "Kept “HDFC”: you changed it after the import." The time of the last save doesn't count as a change, so an account opened and saved with nothing changed still goes. Auto-pay, price refresh and wallet refresh never change an existing account, holding, category or person, so they don't count either. An owner or category that a kept record needs stays with it. An entry the import had changed, and whose kind or account you changed after that, stays as it is now and is counted in the message. In the case above the bank and its 500,000 stay. Undo reads what is stored, not what the open tab shows, so an edit made in another tab counts too. Tests: "BUG-41" in `tests/import-undo.test.ts`. An undo record made by 1.1.0 or older has no copy. There, a record with a later edit time than the import stays.

### BUG-42. "Type" column mode misreads common values and ignores the sign of the amount

Area: Import, transactions. Severity: High. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Part of finding the direction, see BUG-12: about 0.4 s for 20,000 rows (measured), once for each file. Nothing stored.

**What happens.** Any header that contains "type" (for example "Payment Type") switches the wizard to type-column mode. Unknown values default to expense, and values are matched by how they start. Defaults then include: "Credit Card" as income, "Credit Card Payment" as income, "Income Tax" as income, "Direct Deposit" as expense, "Interest Credit" as expense, "POS Refund" as expense, "Dividend" as expense. In this mode the sign of the amount is dropped, so a purchase of 4,000 and its refund of minus 4,000 are recorded as 8,000 of spending. The value list is shown on step 2 and can be corrected there.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:71-77`, `:143`, `:176`, `src/features/portfolio/domain/import/transactions.ts:240-251`. Probes `probe_import_misc.ts`, `probe_import_txn.ts` and `probe_import_guess.ts`. One printed line: `Shoes:expense:4000 | Shoes returned:expense:4000  => net spend recorded 8000, true net 0`.

**Suggested fix.** Leave unknown values without a choice and require one. Match whole words. Do not read "credit card" or "debit card" as a direction. Prefer the sign when the amounts are signed.

**Effort and risk.** S to M. Risk Low.

**Stored data.** Undo and import again.

**Worth fixing.** Yes. The defaults are wrong for very common bank wording.

**Checked again** (2026-12-23). Raised from Medium to High. Signed amounts with a Type column are a common shape, and all four made-up files of that shape came in with no income at all on the defaults.

**Status. Fixed** (2026-12-23), with B31. A type column is used only when it helps: when the running balance proves what each word means, or when every word is known. Words are matched whole, one side only ("Credit card" and "Debit card" name how it was paid, so they say nothing). A word that isn't known has to be answered, with the number of rows and an example. When the amounts have a minus as well, a plain "minus" and the words are both tried against the balance; without a balance, both are weighed the same way (BUG-12), and one row is asked about when they come out close. On a card or loan "Payment" counts as a sign of how the file reads, not as an answer. "Interest", "reversal", "return" and "adjustment" say nothing alone, so they are asked too. In a column that marks one side only ("Cr", or nothing), the empty cells are the other side. In the shoes case the refund is money in. Tests: "[direction] a type column is settled by the balance, then by whole words, else asked" in `tests/import-direction.test.ts`.

### BUG-43. A reversed buy (negative quantity and negative amount) adds cost instead of being skipped

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Part of the review of BUG-02: 15 to 20 ms for 10,000 trades (measured). Nothing stored.

**What happens.** The code comment says a buy with a negative quantity is skipped. The quantity is dropped, but the amount is made positive and the row is kept as a buy without units.

**Steps.** Buy 100 at 10 (1,000), then "Buy, quantity minus 100, amount minus 1,000" (the broker's reversal of that buy).

**Expected vs actual.** Expected: 0 units and 0 cost, or the reversal skipped with a reason. Actual: 100 units, cost 2,000, nothing skipped, no warning.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:144-158` and `:175-185`. Probe `probe_import_holdings.ts` printed the second row as `{"date":"2023-01-11","action":"buy","symbol":"ABC","amount":1000}` and `after: units 100 invested 2000`.

**Suggested fix.** Skip a buy whose quantity is negative, with a reason shown in the skipped list.

**Effort and risk.** S. Risk Low.

**Stored data.** Imported buys without units inside holdings that track units can be listed for review.

**Worth fixing.** Yes. It doubles the cost of a cancelled order.

**Checked again** (2026-12-23). The suggested fix above is incomplete: skipping the reversal alone leaves the original buy (100 units and 1,000 where 0 is right). Pair the reversal with the matching earlier buy and leave out both. With no match, skip it and say so.

**Status. Fixed** (2026-12-23), with B32. A buy with a quantity below 0, and a row whose action says cancelled or reversed, is paired with the latest earlier trade of the same security, side and quantity, with the same amount or price within 1% (`cancels` and `toCanonicalRows` in `P/domain/import/holdings.ts`). Both are left out and listed under the skipped rows, each naming the other's row. With no match the reversal is skipped alone, with that reason. A rejected order is ignored unless its figures are below 0. "Cancelled buy" and "Cancelled sale" can be picked in the matching step. If an earlier import saved the cancelled purchase, or the reversal as an extra buy, this import takes those out, the card says so, and undo puts them back. Tests: "[cancelled]" in `tests/import-holdings.test.ts`. Limits: a reversal in a later file than its purchase finds no match and is skipped; a dividend below 0 is still only skipped, and the dividend it reverses stays.

### BUG-44. European number formats are half accepted: some rows are skipped and others come in wrong by a factor of 1000

Area: Import, number parsing. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** One more look at the numbers of a file; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**What happens.** "1.250,00" and "3,50" are refused with a reason. In the same file "12.500" (twelve thousand five hundred) is read as 12.5, and "0,125" as 125. So a European file is neither refused as a whole nor read correctly. Only the holdings wizard mentions that decimals need a dot.

**Evidence.** `src/features/portfolio/domain/import/common.ts:70-84`, `src/features/portfolio/ui/ImportHoldings.tsx:372`. Probe `probe_import_txn.ts` printed `imported: Car=12.5 | Fuel 0.125 share=125` and `skipped: Couldn't read the amount "1.250,00" | Couldn't read the amount "3,50"`.

**Suggested fix.** Decide per column. If any cell of a column is refused as a comma decimal, stop and ask (or read the whole column the European way) and say so on the review.

**Effort and risk.** S to M. Risk Low.

**Stored data.** Cannot be detected afterwards.

**Worth fixing.** Yes. EUR is one of the offered currencies, and the error is silent for the rows that slip through.

**Status. Fixed** (2026-12-23), with B34. It is decided for the whole file (`hasDecimalComma` in `P/domain/import/common.ts`): one number such as "3,50" or "1.250,00" says the comma is the decimal mark, unless another number says the opposite. "12.500" is then 12,500. The columns step says which way the numbers are read, with one of the file's own numbers as the example, and it can be changed. "0,125" alone is no longer read as 125. Tests: "[file] numbers" in `tests/import-files.test.ts`. Limit: a file in which every number could be either ("12.500" only) is read with the point as the decimal mark, and the line on the columns step is what shows it.

### BUG-45. Holdings import writes amounts of another currency into a holding without converting, with only a warning line

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** One test for each row, part of the review of BUG-02: 15 to 20 ms for 10,000 trades (measured). Nothing stored.

**What happens.** A row marked USD that is merged into an INR holding is stored as if it were INR. The transaction import skips such rows. For a new holding with rows in several currencies, the default currency is used for all of them.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:427-430` and `:488-490`. Probe `probe_import_holdings.ts` printed `plan currency: INR after.invested: 4000 warnings: ["Row currency USD differs from the holding's INR."]`.

**Suggested fix.** Skip those rows with a reason, as the transaction import does.

**Effort and risk.** S. Risk Low.

**Stored data.** Affected entries cannot be told apart later.

**Worth fixing.** Yes. A warning line is not enough for an amount that is wrong by the exchange rate.

**Status. Fixed** (2026-12-23), with B32. A row in another currency than its holding is skipped, with the reason. If an earlier import had stored that row under the holding's currency, the reason says to check that entry. A new holding with rows in several currencies asks which one it is in: rows in the others, and rows that state none, are left out. The other rows keep the ids an earlier import gave them, so nothing comes in twice. Tests: "[currency] BUG-45" in `tests/import-holdings.test.ts`. Limit: entries already stored under the wrong currency aren't corrected.

### BUG-46. Share splits, bonus shares and reinvested dividends cannot be imported correctly, and the defaults drop or misfile them

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Read with the file. A split is an ordinary purchase at a price of 0, and a reinvested dividend is two entries of about 290 bytes each. v1.1.0 shows the first as "150 × 0", with the same units and cost.

**What happens.** There is no action for "units change at no cost". Rows such as "Stock Split", "Bonus", "Rights Issue" and "Transfer In" default to Ignore, so the units held, and with live prices the value, are too low. "Buyback" defaults to Buy although it is a sale. A reinvested dividend is wrong either way: as a dividend the new units are missing, as a buy the cost is too high.

**Expected vs actual.** A 100 unit holding with a split to 250: actual units after import 100. Reinvested dividend, true result 1,050 units and 10,000 paid in: mapped as dividend gives 1,000 units and income 500, mapped as buy gives 1,050 units and 10,500 invested.

**Evidence.** `src/features/portfolio/ui/ImportHoldings.tsx:62-80`, `src/features/portfolio/domain/import/holdings.ts:322-347`. Probes `probe_import_holdings.ts` (`units after import: 100 (true: 250)`) and `probe_import_misc.ts`.

**Suggested fix.** Add an action "add units at no cost" and make it the default for split and bonus rows. Test for "buyback" before "buy".

**Effort and risk.** S to M. Risk Low. Files that give a split ratio and not the added units still need manual work.

**Stored data.** No repair.

**Worth fixing.** Yes. Splits and bonus issues are routine, and the holding's value is wrong after the next price refresh.

**Status. Fixed** (2026-12-23), with B36. There is an action "Units at no cost", the default for splits, bonus shares and stock dividends. It is stored as a buy at a price of 0, which every screen reads as units that cost nothing: 100 units at 10 and a split that adds 150 give 250 units, cost 1,000, 4 each. The holding's list and the review say "150 at no cost". A buyback is a sale, and a rights issue a buy.

A reinvested dividend in one row has its own action, "Dividend, reinvested". It is saved as two entries: the dividend, and a buy of the same amount, as brokers do that write two rows. In the case above: 1,050 units, 500 of income, cost 10,500, gain right, and a linked account pays 10,000 in all. When the file also has the dividend as a row of its own, it counts once. "Transfer In" isn't guessed: the matching step asks, and says that such shares are a Buy whose cost is the price in the file, or not known without one.

A split with only a ratio, and a split that takes units away (both of its rows), are listed under the skipped rows with what to do by hand. Tests: "[no cost]" in `tests/import-holdings.test.ts`. Limit: "Invested" counts the reinvested dividend, so it shows 10,500 and not the 10,000 paid from outside.

### BUG-47. Import fees: a fee column written as negative numbers is dropped, and a fee is added twice when the amount already includes it

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** A few tests while the file is read; 10,000 rows take about 30 ms, as before (measured). Nothing stored.

**What happens.** Fees written as minus 5 are read as "no fee". When a row gives only a total amount that already includes the fee, and the fee column is mapped too, the fee is added on top.

**Expected vs actual.** First case: invested 1,005, proceeds 1,195, gain 190 expected. Actual: invested 1,000, proceeds 1,200, gain 200. Second case: cash paid 1,005, actual invested 1,010.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:199` and `:337-344`, `src/features/portfolio/domain/holdings.ts:347-353`. Probe `probe_import_holdings.ts` printed `fees parsed: [ undefined, undefined ]` and `invested 1010 (cash actually paid: 1005)`.

**Suggested fix.** If all fee cells are zero or negative, use their size. When the cost comes from the amount column, do not add the fee, or ask once.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. Small sums per row.

**Checked again** (2026-12-23). No question is needed: when the amount equals quantity times price plus or minus the fee, the amount already holds the fee.

**Status. Fixed** (2026-12-23), with B36. When every figure in a fee column is 0 or below, its size is the fee: the first case gives 1,005, 1,195 and a gain of 190. In a column with both signs, one below 0 is money back and isn't added, as before. A fee that the amount already holds isn't added again: rows with quantity, price, amount and fee show which way the file writes it, and that goes for all its rows. A file with no such row (no price) is taken as holding the fee, as the amount is then what was paid or received: 1,005, not 1,010. The ⓘ on the review says so. Tests: "[fees] BUG-47". Limit: entries saved with the fee twice stay as they are. Undo that import, or correct them by hand.

### BUG-48. A CSV file that breaks the quoting rules can change amounts or lose rows with nothing reported

Area: Import, file reading. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Part of reading the text; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**What happens.** Three shapes, all imported with "skipped: 0":
- A quote that is never closed: of 5 data rows, 2 are imported, and the first takes another row's amount.
- A comma inside a text cell without quotes: the cells shift and the amount comes from the wrong cell (345 where 7,000 is true). Extra cells are dropped silently.
- A space after the comma before a quoted note: amount 2 where 500 is true.

**Who it affects and when.** Files made or edited by hand, and exports from programs that do not quote text.

**Evidence.** `src/lib/util/csv.ts:28-46` and `:92-96`. Probes `probe_import_txn.ts` (`file has 5 data rows; table rows: 2 imported: 2024-01-05=800 | 2024-01-09=60 skipped: 0 []`) and `probe_import_more.ts`.

**Suggested fix.** Report rows that have more cells than the header as skipped. Report a quote still open at the end of the file, and a cell that contains several line breaks.

**Effort and risk.** S. Risk Low. Files with a harmless trailing comma on every row need an exception.

**Stored data.** No repair.

**Worth fixing.** Yes. A wrong amount with a clean "0 skipped" is the worst kind of import error.

**Status. Fixed** (2026-12-23), with B34. A quote that never closes, or that runs over a line break and goes on after it, is read as a plain character, so it can't swallow the rows below (`parseCsv` in `src/lib/util/csv.ts`). Spaces before a quote are allowed. A row with more filled cells than the file has columns is skipped with that reason, unless every row has the same extra cell. The three files above give 5 of 5 rows, a skipped row in place of 345, and 500. Tests: "[file] quotes" in `tests/import-files.test.ts`.

### BUG-49. The "which currency is this file in" question is skipped when a currency column exists but does not hold currency codes

Area: Import, transactions. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** One look at each row's currency while the file is read; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**What happens.** The wizard asks for the file's currency only when no currency column is mapped. With a column that says "Rs" in every cell, the cells are ignored and an account created by the import silently takes the default account's currency. The review does list the new account with its currency.

**Expected vs actual.** A rupee file with a new account "HDFC": expected an INR account or a question. Actual: `created: [ 'HDFC USD' ] txn: [ '94000 USD' ] skipped: 0`.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:671-672`, `src/features/portfolio/domain/import/transactions.ts:551`, `:564`, `:725-729`. Probe `probe_import_more2.ts`.

**Suggested fix.** Let the plan record every created account whose currency was a default, and stop on that with a question.

**Effort and risk.** S. Risk Low.

**Stored data.** A wrong-currency account must be corrected by hand (its currency is locked once it has rows, so it means undo and import again).

**Worth fixing.** Yes. 94,000 rupees shown as 94,000 dollars.

**Status. Fixed** (2026-12-23), with B34. Each row keeps the currency it states: its currency cell, else a sign or code in the amount, else in the heading. "Rs", "₹" and "INR" are the rupee. A new account whose rows state no currency, or a sign that several share ("$"), makes the app ask which one it is, and Import stays off until then. Tests: "[bank] the currency a row states" in `tests/import-files.test.ts`.

### BUG-50. Choosing the file in the transaction import jumps past the options of step 1

Area: Import, transactions. Severity: Medium. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The order of the steps. The review works out the balances once and draws 20 rows at a time. Nothing stored.

**What happens.** The file picker sits above the options, and picking a file goes straight to column mapping. Unless the owner goes Back, the rows go to the first account in the list, with "reporting only" switched on. The owner is "Shared", but it becomes the account's owner if the account dropdown is touched, so the same file gets different owners depending on one click. The review shows the target account only as grey text on the first 10 rows.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:97-105`, `:126-186`, `:755-798`. Not run in a browser.

**Suggested fix.** Do not move on automatically, or put the file picker below the options. Show the target account, the owner and "reporting only" on the review.

**Effort and risk.** S. Risk Low.

**Stored data.** Undo and import again.

**Worth fixing.** Yes. Rows can land in the wrong account without the owner having seen the question.

**Status. Fixed** (2026-12-23), with B30. The account comes first and nothing is picked unless there is only one. The owner is the account's until another is chosen. Whether the rows change the balance is asked on the review and never picked in advance. The review starts with the account, the dates and the owner. Checked in Chrome at 320, 390 and 1280 px.

### BUG-51. A real purchase is dropped as a duplicate when an identical row arrives in another file for the same holding

Area: Import, duplicates. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** The rows that are here already come out of the matching of BUG-14: 200 ms for 20,000 rows, once for each file (measured). A row that is ticked is one ordinary entry more. No new field.

**What happens.** Two files that feed one holding (for example two folios of the same fund) and contain the same date, units and price are treated as the same row when there is no reference column. The second purchase is not imported. The review shows "1 dup" but not which row. Identical rows inside one file are kept correctly. The transaction import behaves the same per account.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:299-317` and `:478-486`. Probe `probe_import_holdings.ts` printed `second file plan totals: {"newHoldings":0,"existingHoldings":1,"newEvents":0,"duplicates":1,"replacedOpenings":0}`.

**Suggested fix.** List the rows treated as duplicates and offer "import anyway".

**Effort and risk.** M. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. It needs two files for one holding and no reference column.

**Status. Fixed** (2026-12-23), with B35. The review lists the rows that are here already, each with what stands for it, and a tick brings one in anyway, as another payment. It takes the next free number of its content, so the file adds nothing by itself after that. Tests: "[here] a second purchase just like the first" in `tests/import-matches.test.ts`. In the investments import they are on the holding's card: the rows that are already there are listed on the card, closed at first, 50 at a time, each with its line in the file, date, units and price. A tick imports one after all, under the next free number, so the next import of the file knows both. Tests: "[left out] BUG-51".

### BUG-52. A transaction dated in the future already changes today's balance and net worth

Area: Accounts, balances. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One date test for each entry each time balances are worked out: 9 ms for 200,000 of them, measured by itself in Node. Nothing would be stored, but today's balance and net worth change for anyone with entries dated ahead, and a device on an older version goes on counting them. That needs the owner's OK.

**What happens.** Balances add up every transaction with no look at the date. A row entered ahead of time (next month's rent, a post-dated payment), or a date typed with the wrong year, moves today's balance and net worth. Interest on savings does ignore future rows, so the two disagree.

**Steps.** Bank with 5,000. Add an expense of 2,000 dated next month.

**Expected vs actual.** Expected today: 5,000. Actual: 3,000.

**Evidence.** `src/features/portfolio/domain/networth.ts:196-228` (no date test). The auto-pay code knows about it: `src/features/portfolio/domain/autopay.ts:510-512` says a future-dated transfer "would wrongly reduce today's balance". Probe `probe_accounts.ts` case 2 printed `expected balance today: 5000 (the rent is not paid yet). actual: 3000`.

**Suggested fix.** Leave rows dated after today out of balances and net worth, and mark them "upcoming" in the ledger.

**Effort and risk.** S. Risk Low. Backlog item B21 (upcoming items) would build on the same rule.

**Stored data.** No repair.

**Worth fixing.** Later. Few people enter future rows today, but a mistyped year gives a wrong net worth with no hint.

### BUG-53. Yearly return (XIRR) gives a wrong or missing answer in three edge cases

Area: Returns. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** Two tests after a return is worked out. Nothing stored, but the figure shown changes in these three cases. Read in the code, not measured.

**What happens.**
1. If the money in and out on the first day cancel exactly and only a later inflow remains (for example a buy and a sell on the same day, then a dividend), no yearly rate exists. The solver returns a huge number instead of nothing: 590,558,002, shown as about 59 billion percent.
2. A holding that is now worth 0 (total loss) shows no rate. A person expects minus 100%.
3. The "close enough" test is an absolute amount (0.0000001). For flows smaller than that the first guess of 10% is accepted as the answer.

**Evidence.** `src/lib/money/xirr.ts:42` (zero amounts dropped before the solve, so a final value of 0 leaves no inflow) and `:83` (`Math.abs(f) < 1e-7` accepts a rate where the flows have merely been discounted to almost nothing). Probe `probe_returns.ts` printed: `expected null (no rate solves it); got 590558002.2`, and for the total loss in `probe_holdings.ts` case 6: `xirr (expected -100%): null`, and `tiny amounts ... expected 0.2, got 0.1`. Normal cases were exact (10% over a year, leap year, a 99.9% loss, two valid roots).

**Suggested fix.** After the solve, check that the flows on the first date do not sum to zero and that the rate is inside a sane range, else return nothing. Scale the tolerance by the size of the flows. Show minus 100% when everything was lost.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Status. Partly fixed** (2026-12-28), with BUG-176. Case 1: an investment and the blended return show a dash above 1,000% a year (`yearlyReturn` in `src/lib/money/xirr.ts`), so the huge number no longer shows there. Left: the same in "Total return" and in the return taken over into the Retirement tab, and cases 2 and 3. Case 2 is wider than written above: a steep loss in a short time has no rate either, such as 70% in 30 days or 90% in 45. The help and the Dashboard now say that a return is a dash then. Tests: "[holding] no yearly return in the first 30 days" in `tests/portfolio.test.ts`, which holds the limit.

**Worth fixing.** Later. The inputs are rare, but an absurd percentage on the screen damages trust in every other figure.

### BUG-54. A fee typed on a dividend, value or adjustment entry is saved but never used

Area: Investments, entries. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** The fee of a dividend is taken off in a pass that is made anyway. Nothing stored differently, but the gain of a holding with such a fee gets smaller, and an older version shows the old one. Read in the code, not measured.

**What happens.** The entry form shows "Fee (optional)" for every type. The fee is added to the cost of a buy and taken off the proceeds of a sell. For a dividend, a value or an adjustment it is stored and ignored. Someone who types tax withheld on a dividend into Fee sees income and return as if no tax was taken.

**Steps.** Dividend of 100 with a fee of 30.

**Expected vs actual.** Expected income 70 (or no fee field). Actual income 100.

**Evidence.** `src/features/portfolio/ui/Investments.tsx:2773` (the field is always shown). `src/features/portfolio/domain/holdings.ts:748-780` (`holdingPnl` uses the fee only for opening, buy and sell). Probe `probe_holdings.ts` case 8 printed `pnl (income expected 70 if the fee counted): { invested: 1000, value: 1000, income: 100, absoluteGain: 100 }`.

**Suggested fix.** Take the fee off a dividend, and hide the field for value and adjustment entries.

**Effort and risk.** S. Risk Low. Past dividends that carry a fee would show lower income after the fix, which is the correct figure.

**Stored data.** No repair.

**Worth fixing.** Later. Small amounts, but the field invites exactly this use.

### BUG-55. Google Finance prices are matched by row position, so two refreshes at once could swap prices

Area: Live prices, Google Sheet. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One comparison for each row that Google answers. No request more, and nothing stored. Read in the code, not measured.

**What happens.** Share prices come from a helper Google Sheet. A refresh writes the tickers into rows 1 to n, waits, and reads the rows back. The answer is matched to the tickers by row number only. The ticker written in column A is read back but never compared. If a second refresh (another tab of the same browser with a different list of holdings) writes its tickers into the same rows in between, the first refresh reads prices that belong to other tickers and saves them as values. Separately, the ticker text is written with "USER_ENTERED", so a ticker that starts with "=" is run as a formula in the owner's own sheet.

**Who it affects and when.** Only two tabs on one device, with different holdings loaded, refreshing within the same few seconds. Different devices use different sheets. Not reproduced.

**Evidence.** `src/lib/google/sheets-oracle.ts:31-43` (`parseSheetQuotes` uses `tickers[i]` with `rows[i]`), `:119-136` (always writes to `A1:C{n}`), `:148-170` (no lock around write, wait and read).

**Suggested fix.** In `parseSheetQuotes`, skip a row whose column A does not equal the ticker that was written. Write column A as plain text.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair. A wrong value would be replaced by the next refresh.

**Worth fixing.** Later. Very unlikely, but the fix is a two-line check that makes a wrong price impossible.

### BUG-56. The first deposit or cost of a holding can only be edited through "Set quantity held", which demands a quantity

Area: Investments, holding detail. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** Another form for an existing record, saved in the shape it has. Read in the code, not measured.

**What happens.** In a holding's history, tapping any entry opens it for editing, except the opening entry. That one opens "Set quantity held". The form requires a quantity above zero, even for a fixed deposit, property or gold where a quantity means nothing. Saving replaces all opening entries with one new entry. A cost left empty (or not understood, see the decimal comma item) removes the recorded cost.

**Who it affects and when.** Anyone who needs to correct the amount or date of a fixed deposit's first deposit, or the cost of an asset entered by value.

**Expected vs actual.** Expected: an editor for amount and date. Actual: the owner must invent a quantity such as 1. The holding then counts as "units tracked", which changes how a later sell behaves.

**Evidence.** `src/features/portfolio/ui/Investments.tsx:2274` (`e.type === "opening" ? setShowQuantity(true) : openEvent(e)`), `:2911-2915` (quantity required, cost optional), `src/features/portfolio/state/store.ts:1735-1769` (deletes every opening and writes one).

**Suggested fix.** Open the normal entry editor for an opening that has no units, and keep "Set quantity held" as a separate button.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. It is confusing more than harmful, but it is the only route to fix a mistyped deposit.

**Checked again** (2026-12-31, by probe and in the browser, v1.5.0 and the code of that day). It still happens. A deposit of 100,000 rupees at 7% simple interest for a year should have been 90,000, so 96,300 is right at its end.
- Quantity 1 with a cost of 90,000 gives 96,300. Quantity 90,000 with the cost left at 100,000 gives 107,000, and nothing says that nothing has changed. Quantity 90,000 without a cost gives 0, which the form says before saving.
- A deposit that pays its interest out keeps the value it was added with: it still shows 100,000 after quantity 1 and a cost of 90,000, and a gain of 10,000 that never was. The form does say that the value stays, and asks for a new one.
- A made-up quantity doesn't change how a deposit is sold later any more, as said above: the sale is typed as an amount.

### BUG-57. A manual exchange rate is applied on every keystroke while it is being typed

Area: Settings, exchange rates. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** A rate is saved once, when the field is left, where each key saved it and worked all screens out again. Nothing stored differently. Read in the code, not measured.

**What happens.** Each key pressed in a "per USD" field is saved at once as the manual rate. Typing 83.5 first sets the rate to 8, then 83, then 83.5. All totals are recalculated with each of them. If the owner stops halfway, the half-typed rate stays in force. Typing "0" (the start of 0.92) clears the manual rate and replaces the field with the automatic rate, so a rate below 1 cannot be typed from scratch.

**Evidence.** `src/features/portfolio/ui/Settings.tsx:677-684`: `onChange={(v) => void store.setFxOverride(c, v.trim() === "" ? null : Number(v))}`. `src/features/portfolio/state/store.ts:1453-1463`: zero or a non-number deletes the override.

**Suggested fix.** Keep the typed text in the form and save it on leaving the field or on a Save button. Show which rates are manual.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. A half-typed rate changes net worth by a factor of ten until someone notices.

**Status. Fixed** (2026-12-24), together with BUG-27. A rate you type counts when you leave the field or press Enter, not with every key, so 0.92 can be typed and a rate is never 8 on the way to 83.5. Emptying the field goes back to the online rate, and nothing else does. A rate that is typed and not left yet is saved when the screen changes, as a phone may not report that the field was left; one that can't be read leaves the stored rate alone. "Not saved" goes away once a later save worked.

### BUG-58. The amber message in Settings stays after the folder's password has been accepted (known, from the sync review)

Area: Settings, sync messages. Severity: Low. Confidence: Confirmed by reading (known, from the sync review; still true). Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** A message that goes away. Nothing stored. Read in the code, not measured.

**What happens.** A failed "Sync now" puts "Enter the folder's current password to sync with it" into the amber box at the top of Settings. The password form is a separate part of the screen and cannot clear that box. After the right password is typed the card says "Protected", yet the box still asks for the password until another action is run ("Sync now", "Review now", leaving Settings and coming back).

**Evidence.** `src/features/portfolio/ui/Settings.tsx:90` (`msg`), set only at `:133`, `:175`, `:360`, `:488`, cleared only at `:171`. The form `VaultSection` (`:872-1018`) is rendered with no props (`:286`), and its `act` (`:885-897`) only touches its own error. Not rendered in a browser.

**Suggested fix.** Clear an error message when the sync phase moves from locked or no-password to ready, or pass a "password accepted" callback into the form.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. One line, and it removes a message that contradicts the card below it.

**Status. Fixed** (2026-12-23). A message that asks for a password goes once one is accepted, wherever it was typed. Tests: `tests/folder-password.test.ts`.

### BUG-59. Restoring a backup with the folder's password leaves the "different password" banner up (known, from the sync review)

Area: Sync, restore. Severity: Low. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** A request that is cleared. Nothing stored. Read in the code, not measured.

**What happens.** When a device that was asked for the folder's password restores a backup with that password, it takes over the folder's key and is ready. The request for the password is not cleared, because the restore route (`adoptForRestore`) does not call `passwordGiven()`. The banner keeps saying "This folder is protected with a different password ..." until the next look at the folder, usually the autosave a few seconds later, longer if Google cannot be reached.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:3009-3025` (`adoptForRestore`), `:631-633` (`passwordGiven`, called only at `:619` and `:625`). Probe `probe_known_restore_route.ts` printed: `after the restore is confirmed: phase=ready problem="This folder is protected with a different password from the one this device has. ..."`, while through the form it printed `after the password is accepted: phase=ready problem=undefined`.

**Suggested fix.** Call `this.passwordGiven()` after the folder's password file is adopted in `adoptForRestore` (only in that branch).

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. One line.

**Status. Fixed** (2026-12-23). Restoring a backup with the folder's password clears the request for it. Tests: `tests/folder-password.test.ts`.

### BUG-60. Password messages contradict each other, and say "your data" where the folder's password is meant (known, from the sync review)

Area: Sync, wording. Severity: Low. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The words of a message. Nothing stored. Read in the code, not measured.

**What happens.**
- The locked form's grey hint says a wrong password "just means it doesn't match the one you set". When another device has reset the folder's password, the red error above it says "This shared folder already has a password, and that isn't it: enter the folder's." Both show at once.
- "this isn't the password your data was protected with" is shown when the password was changed on another device, and on a brand-new device with no data that joins an old-format folder. In both cases the folder's password is meant.

**Evidence.** `src/features/portfolio/ui/Settings.tsx:935`, `:941`, `:947-950` (hint and placeholder). `src/features/portfolio/state/sync-controller.ts:681` (folder sentence), `:716-723` (text at `:721`), `:961` and `:975` (old-format upgrade). Probe `probe_known_wording.ts` reproduces the three sentences.

**Suggested fix.** One helper that picks the sentence by whether the file being opened is the folder's, used at the three places. Reword the hint so it is true in both cases.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. A person locked out needs the message to name the right password.

**Status. Fixed** (2026-12-23). The message says whose password was tried: the folder's, this device's, or, without a connection, the last one this device knows. Tests: `tests/folder-password.test.ts`.

### BUG-61. The reset's "this device is behind" message tells the owner to use a control that does not exist

Area: Sync, wording. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The words of a message. Nothing stored. Read in the code, not measured.

**What happens.** A locked device that is behind the folder refuses a password reset and says to "disconnect this folder in Settings first". Settings has "Re-pick folder" and "Use a different Google account", and no disconnect.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:1359-1363` (the message), `src/features/portfolio/ui/Settings.tsx:350-367` and `:428-435` (the controls that exist).

**Suggested fix.** Reword to name "Re-pick folder", or add the control.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. A text change.

**Status. Fixed** (2026-12-23). The message names the button that is there, "Re-pick folder", and says that the old folder stays as it is. Tests: `tests/folder-password.test.ts`.

### BUG-62. A crash between two writes can leave the device's key and its password record out of step

Area: Sync, folder password. Severity: Low. Confidence: Suspected (by reading, the window is one step wide and was not reproduced). Effort: M. Fix risk: Medium. Worth fixing: Later.

- **Performance and storage.** The id of the key is saved in the same write as the key, and a second small record gives older keys theirs: well under 1 KB, on this device only, never in a snapshot or a backup. Nothing was converted. v1.1.0 reads the key, and leaves the id out when it saves one. Read in the code, not measured.

**What happens.** When a device takes on a new key it saves the key in the browser first and the matching password record in settings second. The saved key carries no id. If the tab dies between the two writes, the next start labels the new key with the old record's id. The device looks unlocked with a key that is not the one on record. Sync would stop at "Vault doesn't match", and a downloaded backup would carry a password record that does not open its own contents.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:736-750` (`adoptKeyring`: key at `:738`, settings at `:740`), `:1215-1222` (`takeKeyFromBrowser`), `:2982-3000` (`exportBackup`). `src/lib/crypto/keystore.ts:17-21` and `:34-43` (no key id stored).

**Suggested fix.** Store the key id next to the key and refuse a key whose id does not match the record.

**Effort and risk.** M. Risk Medium (touches how every device unlocks, needs a path for keys saved before the change).

**Stored data.** Keys saved before the fix have no id and must be accepted once.

**Worth fixing.** Later. Very narrow window. The way out is "Require password again", then unlock.

**Status. Fixed** (2026-12-23). The key and its id are saved in one write. A key kept under another id than the one on record is not used: the device is locked and asks for the password. Without this, the fix of BUG-37 would have let a device upload files that no password opens.

A key saved by v1.1.0 or older has no id. It is used, but nothing is sent with it until it opens a file in the folder. It gets its id when the password is typed, when "Change password" goes through in the folder that has its password file, or when it opens another device's newest file and the folder's password file is exactly the one on record. A person with one device can so be asked for the password once, for example after picking an empty folder. A backup with such a key asks for the password first and is sealed with the key it opens: a person with one device is asked for that once. Tests: `tests/folder-password.test.ts` (every write on the device fails in turn, or the app is closed right after it).

### BUG-63. The import undo list keeps only the last 25 imports, while the screen says "kept for 30 days"

Area: Import, undo. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Up to 100 undo records are kept in place of 25, for 30 days: 50 to 65 bytes for each row, about 0.5 MB for an import of 10,000 (measured). Nothing in a snapshot. v1.1.0 cuts them back to 25.

**What happens.** Undo records are dropped after 30 days or when more than 25 exist, whichever comes first. Someone who imports three years of monthly statements in one sitting can no longer undo the first eleven.

**Evidence.** `src/features/portfolio/state/store.ts:119-120` and `:1224`, `src/features/portfolio/ui/ImportTransactions.tsx:732`. Probe `probe_import_undo.ts` printed `batches listed: 25 first import still listed: false` and `undo of the first import returns: null transactions still in ledger: 26`.

**Suggested fix.** Say "the last 25 imports, for up to 30 days", or raise the limit.

**Stored data.** No repair. **Worth fixing.** Yes, a text change.

**Checked again** (2026-12-23). Do both: raise the limit, and write both limits on the screen.

**Status. Fixed** (2026-12-23), with B33. The last 100 imports can be undone, for 30 days each (`UNDO_IMPORTS`, `UNDO_DAYS` in `P/domain/import/undo.ts`). Both limits are written in Settings and on the last screen of both imports, from those two numbers. Settings lists the newest 10 first, with a button for all. Tests: "102 imports" in `tests/import.test.ts`, and "what the history and the question say" in `tests/import-undo.test.ts`.

### BUG-64. Import date edge cases: future dates in holdings, two-digit years, trailing characters, silent day-first guess

Area: Import, dates. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Part of reading the dates; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**What happens.**
- Holdings import has no check for dates in the future (transactions have one). `2205-05-12` and `2069-03-05` are accepted. A buy dated in the future also makes every value of that holding count as out of date.
- Two-digit years 00 to 69 become 20xx. "24/03/05" is read as 24 March 2005. Trailing characters are ignored: "2024-03-051" is read as 2024-03-05.
- When every date in a file could be day-first or month-first, day-first is used with no notice: 03/04/2024 becomes 3 April.
- By reading: the transaction wizard keeps the previous file's day or month order when a second file is ambiguous (`ImportTransactions.tsx:178-181`). The holdings wizard resets it.

**Evidence.** `src/features/portfolio/domain/import/common.ts:103`, `:113`, `:123-125`, `:140-152`. Probes `probe_import_holdings.ts`, `probe_import_txn.ts`, `probe_import_more.ts`, `probe_import_parse.ts`. 31/02 is refused correctly and never rolls over.

**Suggested fix.** Match the whole cell, add the future-date check to holdings, show "dates were ambiguous, read as day first" on the review, reset the guess for a new file.

**Stored data.** No repair. **Worth fixing.** Yes. A wrong month on a whole US-style file is silent.

**Status. Fixed** (2026-12-23), with B34. The whole cell must be a date, with or without a time behind it. A date more than a year ahead is skipped with a reason in both imports, as a mistyped year. When both orders make sense for every date, the order of the rows decides (read the wrong way they jump back and forth; a date after today decided too until BUG-126), and when that doesn't settle it, the columns step asks, with a real date as the example. A new file starts afresh. Two-digit years stay 1970 to 2069. Tests: "[file] dates" in `tests/import-files.test.ts`.

### BUG-65. Common ways of writing amounts are refused, so rows or whole files are skipped

Area: Import, number parsing. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Part of reading the amounts; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**What happens.** A lone "-" in the unused debit or credit cell makes every row unreadable. A leading plus sign drops all credits. Also refused: "500 CR", "500.00 Dr", "Rs. 500", "500-", the Unicode minus sign, the yen sign. These are safe failures (the rows are listed as skipped), but a half-imported statement is easy to miss.

**Evidence.** `src/features/portfolio/domain/import/common.ts:55-88`, `src/features/portfolio/domain/import/transactions.ts:203-212`. Probe `probe_import_txn.ts` printed `rows: 0 skipped: [ Couldn't read the credit "-", Couldn't read the amount "-" ]` and `rows: [ 'Rent:expense:25000' ] skipped: [ Couldn't read the amount "+150000.00" ]`.

**Suggested fix.** Treat a lone dash as empty and accept a leading plus. Consider "CR" and "DR" endings.

**Stored data.** No repair. **Worth fixing.** Yes. Dashes for empty cells are very common in bank files.

**Checked again** (2026-12-23). Raised from Low to Medium. Every row of a card file with "Cr" and "Dr" after the amount is refused, so that file can't be imported at all.

**Status. Fixed** (2026-12-23), with B34. Read as amounts now: a plus, a minus before or after (also the longer minus sign), "Rs. 500", "INR 500", "¥", and "500 Cr" or "500 Dr", where Cr is money in and Dr money out. A lone dash is an empty cell. When only the money coming in is marked ("200.00 Cr"), a number without a mark is money out. A month without any mark is read like the last file with the same columns. Tests: "[file] numbers" and "[bank] CR and DR next to the amounts" in `tests/import-files.test.ts`.

### BUG-66. Undo can leave an empty holding behind, or restore an old cost next to a newer one

Area: Import, undo. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** The undo record of the later import takes over the holding, on this device only. Deciding what goes takes under 10 ms of an undo (measured).

**What happens.**
- File A creates a holding, file B adds to it. Undo A, then undo B: the holding stays with no entries.
- An import replaces a cost estimate. The owner then sets a quantity by hand. Undo restores the old estimate next to the new opening, so the cost counts twice (292,000 where 146,000 is true).

**Evidence.** `src/features/portfolio/state/store.ts:1256-1267`. Probe `probe_import_undo.ts` printed `left behind: holdings [ 'INFY' ] events 0` and `events after undo: opening:100u:146000 | opening:-u:146000 invested: 292000 (true cost 146000)`.

**Suggested fix.** On undo, also remove a holding that ends with no entries if an undone import created it. Do not restore an opening when the holding has a newer one, and say so.

**Stored data.** No repair. **Worth fixing.** Later. It needs an unusual order of steps.

**Status. Fixed** (2026-12-23), with B33. A holding the first import created and the second one added to is passed on to the second one's undo record, so undoing both leaves nothing, in either order. An old starting position doesn't come back when a newer one was typed after the import: the cost stays 146,000, and the screen says why. Entries an import took out also wait while a later import's rows stand in their place, as both would count twice. They come back when that import is undone, and the screen says so. Tests: "BUG-66" in `tests/import-undo.test.ts`.

### BUG-67. A cell that equals a built-in JavaScript property name (such as "constructor") crashes the transaction import

Area: Import, robustness. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One test at each lookup while a file is read; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**What happens.** The value lists are plain objects, so a category or bank cell with the text "constructor", "toString" or "valueOf" is looked up as a built-in function and the wizard throws. The Portfolio screens have no error boundary, so the screen goes blank. Very unlikely input.

**Evidence.** `src/features/portfolio/domain/import/transactions.ts:404-415`, `src/features/portfolio/domain/import/holdings.ts:131`, `src/features/portfolio/ui/ImportTransactions.tsx:290`. Probe `probe_import_misc.ts` printed `category "constructor": THROWS TypeError: value.startsWith is not a function`.

**Suggested fix.** Use `Map` or `Object.hasOwn` for the value lists.

**Stored data.** No repair. **Worth fixing.** Later.

**Status. Fixed** (2026-12-23), with B34. Every lookup of a file's text checks that the entry was put there (`pick` in `P/domain/import/common.ts`). Tests: "[bank] a cell that is a word of the language itself" in `tests/import-files.test.ts`.

### BUG-68. The import's column guesses can pick the wrong column

Area: Import, column mapping. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Done once for each file, on its column names and first cells; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**What happens.** The first header that contains a keyword wins. Examples: with "Transaction Date, Transaction Type, Scheme Name, Unit Price, Quantity, Amount" the action is guessed as "Transaction Date" and both units and price as "Unit Price". With "Fund House, Scheme" the symbol is guessed as "Fund House", so all schemes of one fund house merge into one holding. "Value Date" is taken as the amount when it comes before "Amount". One "Debit/Credit" column is taken as both the debit and the credit column. The owner can correct the mapping, but the guesses are what most people accept.

**Evidence.** `src/features/portfolio/domain/import/common.ts:47-49`, `src/features/portfolio/ui/ImportHoldings.tsx:120-132`, `src/features/portfolio/ui/ImportTransactions.tsx:139-164`. Probe `probe_import_guess.ts`.

**Suggested fix.** Rank the keywords, and never give one header to two fields.

**Stored data.** No repair. **Worth fixing.** Yes. A bad guess feeds the more serious import items above.

**Checked again** (2026-12-23). Raised from Low to Medium. A column called "Account Balance" is taken as the account: a file of 5,000 rows then offered 5,000 new accounts on one page.

**Status. Fixed** (2026-12-23), with B34. Columns are found by whole words, the ones that are easy to confuse first, one column for one use (`guessTransactionColumns` and `guessHoldingColumns` in `P/domain/import/layout.ts`): "Account Balance" is the balance, "Value Date" is no amount, one "Debit/Credit" column is a type. The cells are looked at too: a column of numbers is no type column. Under each choice the screen shows two values of that column. Tests: "[file] which column is which" in `tests/import-files.test.ts`. Limit: headings in other languages than English aren't known and have to be picked.

### BUG-69. Smaller gaps between the import preview and what is written

Area: Import, holdings. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** Part of the review of BUG-02: 15 to 20 ms for 10,000 trades, and about 30 ms when all are here already (measured). Nothing stored.

**What happens.**
- A sell with an amount but no quantity leaves the units unchanged, with no warning.
- Two file symbols sent to one holding each show their own partial "after" figure (60 units and 40 units where the true result is 100).
- By reading: when quantity times price differs from the amount by up to a factor of 3, the price is used silently (`holdings.ts:333-342`), while the review says "Cost basis and units are exact" (`ImportHoldings.tsx:584`).

**Evidence.** Probe `probe_import_more.ts` printed `units after: 100 closed: false warnings: []` and `INFY-EQ: units null -> 60, cost -> 90000 | INFY-BE: units null -> 40, cost -> 56000 (true after: 100 units, 146000)`.

**Suggested fix.** Warn on any difference above a few percent and on amount-only rows in a holding that tracks units. Build the preview per target holding.

**Stored data.** No repair. **Worth fixing.** Later.

**Status. Fixed** (2026-12-23), with B32. There is one card per holding, however many symbols go into it: the two above show 100 units and 146,000. The card names a sale or purchase with an amount but no quantity (in a holding tracked in units), and a row whose quantity times price is more than 3% from its amount, with its fee allowed for, giving both figures and which one is used. The sentence that called cost and units exact now says how cost is worked out. A holding the file sells out shows a value of 0, not "not known". Tests: "[review]" in `tests/import-holdings.test.ts`.

### BUG-70. An imported row that the owner deleted comes back on the next import of the same file

Area: Import, duplicates. Severity: Low. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** The deletion keeps the rows that the entry stood for, 60 to 230 bytes. After a move to another folder, notes about what was deleted before go along, in places of their own: a full 3,000 make a snapshot 320 to 470 kB larger. Nothing was converted. v1.1.0 skips these notes, and drops them at its next load, merge, restore or move.

**What happens.** "Already imported" is decided by looking at the rows that exist now. A row the owner deleted on purpose (a duplicate, a wrong entry) is imported again with the next overlapping file. Rows typed by hand are never compared with file rows either (backlog B08 lists that for transactions).

**Evidence.** Probe `probe_import_more2.ts` printed `after the user DELETED that row: would import 1 (the deleted row comes back)`.

**Suggested fix.** Keep a small list of dismissed import ids, or show such rows as "previously deleted" on the review.

**Stored data.** No repair. **Worth fixing.** Later.

**Checked again** (2026-12-23). The app now has what this needs: it remembers deletions for merges (BUG-03), and the deleted row is on that list. Undo writes to the same list with one time for all its rows, so a group with one shared time is an undo and must stay importable.

**Status. Fixed** (2026-12-23), with B35. A row you deleted by hand is left out, and the review says "You deleted this entry" with a tick to bring it back. The app goes by its list of deletions (`deletedByHand` in `P/domain/import/common.ts`): an entry deleted alone was deleted by hand, while a group with one time is an import undone or an account deleted, and those can come in again. Tests: "[here] a row deleted by hand stays deleted" in `tests/import-matches.test.ts`. An entry you had matched to a row of the file, and then deleted, counts too: the deletion keeps the row (`Deletion.rows`). The investments import does the same, with the row on the holding's card: "1 row you deleted after an earlier import, left out". Tests there: "[left out] BUG-70" in `tests/import-holdings.test.ts`. Limits: the list holds the newest 3,000 deletions, and entries deleted by a version before 1.1.0 aren't on it.

**Also after a move and from a backup** (2026-12-24). The list of deletions is about one folder, so a device that connects to Drive for the first time, or moves to another folder, empties it, and a backup leaves it out. The next import of the file then added the deleted row again: a sale of 300 that was deleted by hand came back, and the linked account went from 900 to 1,200. Now the rows of files that were deleted by hand stay known in the new folder, on the devices that join it, and in a backup. Of every other deletion a move keeps only that it was one, so that the device asks before it loads the record again (below). A merge never offers to delete anything for either. A row that is brought back leaves them, on every device after a sync. An import that was undone can still come in again, and so can the rows of a holding that was deleted.

Two smaller cases, put right with it. A row that was brought back and then undone counted as deleted by hand when an entry that had stood for it was deleted earlier. A backup restore that took out one single row made it count as deleted by hand.

Two more, found in a second look:

- **A deleted row came back without a word.** A laptop deleted a bank row and moved to another folder. A phone that had never heard of it moved there too and merged. The laptop then loaded the row by itself: the bank went from 1,150 to 850. The same happened with everything else that can be deleted: a typed entry, several at once, an import undone, an account, a person, a category, a holding with its entries, a sale with the value of its rest, and what a restore took out. Now the laptop asks, whether it is opened, comes back into sight, is open in a second tab or looks at a folder that it was just connected to. The review says "1 record it adds was deleted before, or is the same entry as one that was." and marks it "deleted before". That also holds after several moves, after a move back, and when the list was too full to keep them all: then the review says that the record may have been deleted. An import that was undone can still come in again from its file. BUG-108 has the same for the folder that the record was deleted in.
- **"You deleted this entry" when nobody did.** A restore took out a typed rent that stood for a row of the bank's file, and a second row. A later file brought the second one back. The rent was then alone at its time and counted as deleted by hand, so the next file left it out: the bank showed 900 instead of 200. The same happened to an entry that went with its holding when only the holding came back.

A backup with very many rows for one entry (200,000 were tried) stopped the restore with an error text of the browser. Now it is restored, and the newest 3,000 are kept, as below.

Where: `ROW_DELETED`, `DELETED_BEFORE`, `deletedBefore`, `rowsByHand`, `byHand` and `combineDeletionsCut` in `src/lib/sync/deletions.ts`, `rowsBack` in `src/lib/sync/merge.ts`, `startupCheck` in `state/sync-controller.ts`, `ui/DiffModal.tsx`, `pointSyncAt`, `exportDocument` and `applyDocument` in `state/store.ts`. Tests: the BUG-70 sections of `tests/deletions.test.ts`, `tests/google.test.ts` and `tests/import-matches.test.ts`.

Limits: a backup made by v1.1.0 doesn't say which rows were deleted. A device that moves while it runs v1.1.0 forgets what it had deleted, as before, and so does one on which v1.1.0 is opened after the move and loads, merges or restores something. When another device brings a deleted record into the new folder, its merge keeps it, as that folder never heard of the deletion. A device that knows of the deletion doesn't load the record by itself: the review says so and marks it, but loading and merging both bring it back, and to keep it out it has to be deleted again. One edited after the deletion is asked about too (BUG-108). The newest 3,000 rows and the newest 3,000 records deleted before a move are kept. What was deleted before a move isn't in a backup, so a new device that starts from a backup doesn't ask about it.

What else a move resets, and what comes of it: which files were seen and up to where, so that all of the new folder counts as unread (it asks more, never less); the marks of entries that an import had matched and an undo took off again (another device can bring one back, which is a change to a record and so a review; no figure changes); and the way back from the last merge (it is refused, and nothing changes). In each case the data stayed as it was until the review was answered.

### BUG-71. A device with a wrong clock wins merge defaults and is labelled "edited more recently"

Area: Sync, merge. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** Two comparisons of times at each conflict of a merge, and nothing at a save. Nothing stored. Read in the code, not measured.

**What happens.** For transactions the newer edit time wins by default. A copy stamped in the future (a device with a wrong clock) keeps winning until that date passes, and the dialog says it was "edited more recently". When only one side has a stamp, this device's copy is pre-selected even if the other one is stamped.

**Evidence.** `src/lib/sync/merge.ts:98-103` and `:179-180`. Probe `probe_sync_merge_rules.ts` case 1 printed `conflict transactions/t1: pre-selected theirs (says: edited more recently) | cards: amount: [₹250] vs [₹200]` for a copy stamped a year ahead.

**Suggested fix.** Do not claim "more recently" for a stamp that lies in the future of this device's clock.

**Stored data.** No repair. **Worth fixing.** Later.

**Status. Partly fixed** (2026-12-18): the one-sided stamp. A sync review found it worse than written here: the kinds that got `editedAt` with BUG-05 carry no stamp on any record saved before then, so the first current device to edit such a record was the only one with a stamp, and the other device's merge pre-selected its own stale copy. Accepting the defaults put a corrected opening balance back and brought a settled deposit back while its payout stayed. When only one copy has a stamp, the merge now pre-selects that copy and flags it (`suggestionFromOneTimestamp` in `src/lib/sync/merge.ts`); the merge dialog says so in its summary and on the row, and asks for a check when the record was changed with an older version of the app, which records no stamp, so that edit loses this default (also on a device updated since). Tests: "an edit time on only ONE copy" and "the four ways a default is chosen" in `tests/merge.test.ts`, and "data saved before edit times existed" in `tests/two-devices.test.ts`.

**Status. Fixed** (2026-12-19): the stamp in the future. When both copies carry different edit times and either is more than a day past this device's clock (the same limit as the "later than this device's clock" label), the times no longer decide: this device's copy is pre-selected only because one has to be, nothing says either copy was "edited more recently", and the conflict is flagged `clockAhead` (`suggestFor` in `src/lib/sync/merge.ts`, which takes the merge's own time). The merge dialog gives those conflicts their own clause in its summary and a row note asking the person to check this device's date and time and compare both copies. The load review marks such a record "can't tell which is newer", says loading may put an older copy back, and offers Merge (`clockUnclear`). A stamp on only one copy still pre-selects that copy however far ahead it is: that copy was saved after edit times existed and the other wasn't, so its value doesn't matter (the row already warns about the clock). Once the real date reaches the stamp, less a day, the time counts again. Tests: "an edit time far past this device's clock doesn't decide the default" in `tests/merge.test.ts`. Nothing stored changes. An older copy of the app still lets the far stamp win, as before. Since 2026-12-23 a copy that only the app wrote is not suggested over one that a person edited, whatever its time. Imports made by v1.1.0 still count as edits.

**Limits.** The rule compares stamps with the clock of the device that merges, so it acts there and not on the device whose clock is wrong: a device whose clock is still ahead sees its own stamps as current, and its copy still wins there and is called "edited more recently". A merging device whose own clock is more than a day slow sees the other device's real recent edits as "ahead": they are flagged and the default is this device's older copy (before, the newer stamp won, which was right in that case and wrong in the mirrored one; the two can't be told apart from the stamps). Each flagged conflict defaults to the copy of the device that merges, so two devices that each merge keep their own until someone picks, as for records with no edit time. The unattended merge behind a version collision (`sync-controller.ts`, `applyChoices(planMerge(...), {})`) takes the defaults with no dialog, as before; there the flag is not shown.

### BUG-72. The review before a replace or restore lists at most 50 rows of each kind, and applies all of them

Area: Sync, review dialog. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** Drawing more rows, only when "show all" is tapped; thousands of rows would take a phone a moment, so they should come in steps. Nothing stored. Read in the code, not measured.

**What happens.** The counts are complete and a "+N more not shown" note appears, so nothing is hidden outright. But the rows beyond 50 cannot be looked at before a replace that removes them.

**Evidence.** `src/config.ts:39` (`DIFF_ROW_CAP: 50`), `src/features/portfolio/ui/DiffModal.tsx:35` and `:131-176`.

**Suggested fix.** A "show all" switch.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-73. A damaged encrypted backup is reported as a wrong password

Area: Backup, wording. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Another message after a failed try. Nothing stored. Read in the code, not measured.

**What happens.** When the password is right (the key opens) but the file's contents are damaged, the owner is told that the password does not open the file, and will keep trying passwords.

**Evidence.** `src/features/portfolio/ui/sync-readings.ts:30-48`. Probe `probe_sync_backup_roundtrip.ts` printed `[threw] one flipped ciphertext character: The operation failed for an operation-specific reason`, which that code maps to the password sentence.

**Suggested fix.** In `previewBackup`, catch a failure of the contents after the key opened, and say the file is damaged.

**Stored data.** No repair. **Worth fixing.** Yes, a small change that saves a locked-out person from guessing.

**Status. Fixed** (2026-12-23). Once the password opens the key, a failure is reported as a damaged file. If the key itself doesn't open, or the backup is in the oldest format, the two can't be told apart and the message names both. Nothing stored changes. Tests: `tests/backup.test.ts`.

### BUG-74. A restore does not check whether the data changed while its review dialog was open

Area: Sync, restore. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One comparison of two numbers before a restore writes. Nothing stored. Read in the code, not measured.

**What happens.** Pull and merge pass a fingerprint of the data they showed, and are refused if the data changed meanwhile. Restore does not. Edits made in a second tab while the restore dialog is open are replaced without ever appearing in the list of changes.

**Evidence.** `src/features/portfolio/ui/Settings.tsx:210-214` (no `expect`), compared with `src/features/portfolio/state/sync-controller.ts:2835-2881` and `:2917-2926`.

**Suggested fix.** Take the fingerprint with the preview and pass it on apply.

**Stored data.** No repair. **Worth fixing.** Later.

**Status. Fixed.** Both places that restore a backup now go through `reviewRestore` (`src/features/portfolio/ui/restore-review.ts`), which reads the data the list is made from together with the data counter (`dataSeq`), and passes that counter to `applyDocument` as `expectDataSeq`. The write is refused inside the write lock, with nothing written and the backup's vault not switched to, when any data was written after the list was read: an edit, an import or a sync that loaded something, in this tab or another. The message says to pick the file again. Only the counter is compared, not the whole fingerprint a pull uses: a push finishing meanwhile moves only the sync watermark, which a restore doesn't rely on, so it doesn't refuse for that, nor for a settings change or a rate refresh. Test "[store] BUG-74" in `tests/store.test.ts`. Nothing stored changes, so an older copy of the app is unaffected; its own restore still has no check.

### BUG-75. Picking sides per conflict can produce a category three levels deep, which the two-level screens cannot show

Area: Sync, merge. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One look at the categories at each merge: 0.01 ms for 40 of them (measured in Node). A category that is lifted is saved in its usual shape.

**What happens.** If both devices restructured categories and the owner picks a mix of sides, a category can end up under a parent that itself has a parent. The pickers and lists handle two levels only.

**Evidence.** Probe `probe_sync_merge_rules.ts` case 5 printed `["Living<-top","Food<-living","Dining<-food"]`. Display effect by reading `src/features/portfolio/ui/helpers.ts:326` and `:342`, `src/features/portfolio/ui/Accounts.tsx:420`.

**Suggested fix.** After applying the choices, lift any category whose parent has a parent.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-76. Saving the key in the browser would never finish if its database transaction were aborted

Area: Storage, key store. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One more handler on a write that is rare. Nothing stored. Read in the code, not measured.

**What happens.** The key store listens for a transaction error but not for an abort (for example when storage is full). An aborted save would leave the unlock or password change waiting forever.

**Evidence.** `src/lib/crypto/keystore.ts:57` and `:84`.

**Suggested fix.** Also handle `onabort`, as the main database adapter already does (`src/lib/storage/indexeddb-adapter.ts:38-60`).

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-77. Two listed lending positions that map to the same key: the second is dropped without a word

Area: Wallets, Kamino. Severity: Low. Confidence: Confirmed by probe for the app's behaviour. Not known whether the service ever lists two entries with one key. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One addition for each position that a wallet answers with, at a refresh. Nothing stored differently. Read in the code, not measured.

**What happens.** Kamino entries are keyed by the first of several identifiers. Two entries with the same key give one holding at the first value, and the second amount is missed.

**Evidence.** `src/features/portfolio/domain/wallets.ts:509-511`, `src/features/portfolio/services/solana-service.ts:280`. Probe `probe_wallet_misc.ts` printed `parseKamino gives 2 positions worth 300 + 700` and `holdings: Kamino Staking KMNO · Phantom=300; report={"problems":[],"notes":[],"skipped":[]}`.

**Suggested fix.** Add up entries with the same key, or mark the section as not complete and report it.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-78. Address checks: a mistyped EVM address is accepted, and a 32-byte secret has the same shape as a Solana address

Area: Wallets, address entry. Severity: Low. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One checksum when an address is typed. Nothing stored. Read in the code, not measured.

**What happens.**
- A mistyped EVM address is accepted even when its mixed-case checksum is wrong. The app then reads a stranger's (usually empty) address and shows nothing.
- A 32-byte secret written in base58 looks exactly like a Solana address. If pasted, it would be stored, synced and sent to the public services. This shape of key export is rare. The usual 64-byte key, a byte-list key, EVM private keys, seed phrases, short addresses and ENS names are all refused correctly.
- Reads of a wallet also run after editing a wallet holding's records, and after Stop tracking, Track again or Delete. They go to the same services with the same data. (A token added in Settings is only looked up by its own address; no wallet is read.) The README only spoke of Refresh prices, and names these too now.

**Evidence.** `src/lib/solana/address.ts:48-55`, `src/lib/evm/abi.ts:20-22`, `src/features/portfolio/ui/Accounts.tsx:770-789`, `src/features/portfolio/ui/Settings.tsx:1255-1260`. Probe `probe_wallet_misc.ts` printed `ACCEPTED as evm: EVM address with one wrong character (checksum not checked)` and `ACCEPTED as solana: 32-byte secret seed in base58 (same shape as an address)`.

**Suggested fix.** Check the EIP-55 checksum when the address is in mixed case.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-79. Smaller wallet robustness points

Area: Wallets, robustness. Severity: Low. Confidence: Confirmed by probe or by reading, as marked. Effort: S each. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** Two comparisons at a refresh. No request more, and nothing stored. Read in the code, not measured.

**What happens.**
- Wallet address changed while a read is running (by probe): the old wallet's amounts are written under the new address, because the check before writing does not compare the address. The window is a few seconds and the next refresh corrects it. `src/features/portfolio/state/store.ts:1641-1683`. Probe `probe_wallet_inflight.ts` printed `address changed to another wallet mid-refresh: account now has wallet=NEW (1 SOL = $100); holdings created=1; counted=5000; told={"problems":[],"notes":[],"skipped":[]}`.
- Price age and quality are not checked (by reading): the price services' own timestamp and confidence fields are ignored, so an old or low-confidence price is used as fresh. This matters mostly for thinly traded tokens the owner added. `src/features/portfolio/services/evm-service.ts:96-107`, `src/features/portfolio/services/solana-service.ts:136-148`.
- Wallet problems can be lost from the banner (by reading) if tracking is changed while a full refresh is running. `src/features/portfolio/ui/Investments.tsx:515-520` and `:537-544`.
- Adding a token again after its holding was stopped does nothing, with no message (by reading). `src/features/portfolio/domain/wallets.ts:531`.

**Suggested fix.** Carry the wallet address in the refresh plan and drop the plan if it no longer matches. Treat a price older than a few hours, or with low confidence, as "no price". Say why a re-added token is not tracked.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-80. A card payment that fell due while the app was closed turns a simple catch-up into a review

Area: Sync, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Card payments wait for the first look at the folder, 30 seconds at most, so a due one can show that much later. No request more, and nothing stored. Read in the code, not measured.

**What happens.** On opening, the app records any card auto-payment that fell due while it was closed as soon as the data is loaded, before its first look at the sync folder. The payment counts as a change of this device's own, and the look loads another device's new records by itself only onto a device with no changes of its own. So on the day after a due date, records that would have loaded by themselves are shown for review instead, and often for a merge.

**Steps.** Phone and tablet in one folder, a card with auto-pay due on the 5th. The tablet adds an expense and syncs. The phone opens after the 5th. Expected: the tablet's expense loads by itself, then the payment is recorded. Actual: the payment is recorded first and the phone is sent to review.

**Status. Fixed** (2026-12-18). Auto-pay waits for the first look at the folder (`SyncController.afterFirstLook`, used by `AutopayReconciler` in `PortfolioProvider.tsx`), 30 seconds at most. A look that could load nothing although files may be waiting doesn't end the wait: locked with files waiting, or stopped because Google signed the app out. Then the look after unlocking or Reconnect does. The pull review holds auto-pay from before it takes its starting point until its dialogs close (`openPullReview` in `Settings.tsx`), so a review the look asked for isn't refused at its first Load or Merge by the payment being written under it. Until 2026-12-19 the review recorded the payment first instead; BUG-81's fix replaced that with the hold. Tests: "[two devices] a card payment falls due while the app is closed", "...the look asks for a review while a card payment is due", "...Google signs the app out meanwhile" in `tests/two-devices.test.ts`, and "[startup] auto-pay's catch-up waits" in `tests/merge.test.ts`. Limits: while the wait lasts, balances don't show the due payment yet; the ordinary look is under the start-up overlay (8 seconds at most), but a locked or signed-out start can show them so for up to 30 seconds. If the password or Reconnect takes longer than that, the payment is recorded first, as before. Nothing stored changes; an older copy of the app keeps the old order, and the payment's fixed id means both orders end with one payment. Since BUG-81's fix a due payment is recorded after the review, from the settings the device then holds.

### BUG-81. A card payment is recorded with this device's old card settings when another device changed them before the due date

Area: Sync, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (when auto-pay runs is shared by every review path). Worth fixing: Later.

- **Performance and storage.** Card payments wait while a review is open. A merge records those that are due in its own write, and not in one of its own. Nothing stored differently. Read in the code, not measured.

**What happens.** A device records a due card payment from its own copy of the card's settings. When another device turned the card's auto-pay off, or changed the paying account, before the due date, and this device opens after the due date without having synced in between, it records the payment anyway, from the old paying account. The other device's change then arrives in the review, but the payment is already history (recorded payments are kept by design, BUG-11) and syncs to every device.

**Steps.** Phone and tablet in one folder; a card with auto-pay from BANK, May's statement of 1,500 due on 5 June. On 2 June the tablet turns the card's auto-pay off and syncs. The phone, with one unsent expense of 70, opens on 1 July. Expected: bank 9,930 (10,000 less 70) and no payment. Actual: bank 8,430 and one payment, on both devices once they sync. With the paying account moved to BANK2 instead, the payment still comes from BANK.

**Evidence.** Probe `probe-i1b.ts` cases S3 and S3b (sync review, 2026-12-18). `src/features/portfolio/domain/autopay.ts` keeps a recorded payment as history; the payment is recorded before the review (`openPullReview`), and was recorded before the look at the folder before BUG-80's fix, so this is older than that fix and not changed by it.

**Suggested fix.** Hold auto-pay while a review the look asked for is open, and record the payment after Load or Merge (or after the review is dismissed), from the settings the device then holds. The hold must start before the review takes its starting point and must not end on a timer while the review is open, or BUG-80's refused first tap comes back.

**Status. Fixed** (2026-12-19). A look at the folder that asks for a review holds card auto-pay (`SyncController.holdAutopay`). `AutopayReconciler` in `PortfolioProvider.tsx` records nothing while it is held, and checks again when its short wait is over. The review takes the hold over before it reads its starting point (`openPullReview` in `Settings.tsx`, which no longer records the payment first), and first lets any write already on its way land. Each attempt to open the review holds by itself, and the open review lets go only where it ends: after Load, after Merge, on Cancel or Not now, and when the screen goes (`ReviewHold` in `ui/review-hold.ts`). A first version let go when the screen's shared busy label cleared, which happened while a review asked for by Reconnect in Settings was still loading; the review found that. An attempt that opens nothing (the folder couldn't be read, or no snapshot was found) hands a hold it took over from a look back to the look, with a fresh minute, so a failed first tap doesn't let auto-pay record from the old settings before the next try (`AutopayHold.handBack`). A Merge records a due payment in its own write (`withDuePayments` in `domain/autopay.ts`, called by `commitMerge`), from the card settings and charges it writes, so the merge can still be undone. Its success message counts those payments and says it recorded them, since the merge dialog's counts don't include them. After Load, auto-pay records it from the loaded settings. An Undo merge holds auto-pay the same way, since it sends the person back to Pull latest. A look's hold that no review takes over runs out after a minute. Tests: "[two devices] the tablet turns a card's auto-pay off, or moves it to another account, before the payment falls due" (both cases from the steps above, plus Load, a merge before the due day, and Not now) and "...the look asks for a review while a card payment is due" in `tests/two-devices.test.ts`; "[startup] a look that asks for a review holds card auto-pay", "[merge] I-1, BUG-81" and "[merge] BUG-81: the review's hold on auto-pay is let go exactly when the review is over" in `tests/merge.test.ts`; "[autopay] withDuePayments" in `tests/portfolio.test.ts`. Limits: dismissed with Not now, or with the review not opened within a minute (after a look or an Undo merge), auto-pay records from this device's settings as before. Only the tab with the review open is held: another tab of the app, or an older copy, can still record the payment from its own settings first. When two attempts to open the review overlap and the first fails, the hold it handed back can outlast the review the second opened by up to a minute: auto-pay then records a little later, from the right settings. The Merge only adds and updates payments: one the merged data no longer owes (a refund that arrived with the other device's records, say) is removed by auto-pay's next pass, in a write of its own, which ends the offer to undo the merge, as before this fix. Nothing stored changes. An older copy of the app records the payment before the review, as before; the payment's fixed id means there is still one payment per statement.

**Stored data.** A payment recorded before this fix stays; it can be deleted by hand once auto-pay for that card is off. **Worth fixing.** Later.

### BUG-82. A merge asks which amount to keep for a card payment that auto-pay works out again anyway

Area: Sync, merge, card auto-pay. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Two fields less to compare for such a payment, and one question less. Nothing stored. v1.1.0 has this fix too. Read in the code, not measured.

**What happens.** Each device records a card's statement payment by itself, under the same fixed id. When the two devices knew different charges on that card (one had a charge the other hadn't received yet), their payments differ in amount, and the merge lists the payment as a conflict: pick 1,800 or 1,500. The answer doesn't matter. Auto-pay brings a recorded payment's amount up to date from the card's charges on its next pass, a moment after the merge is written, so whichever amount is picked, the right one is written straight after. The question looks important and isn't, and a wrong-looking pick worries the person for nothing. The pull review's "newer on this device" warning (BUG-05) counted the same payment as an edit here to keep.

**Steps.** Phone and tablet in one folder; a card with auto-pay, May's statement of 1,500 due on 5 June. The phone adds a 300 charge from 7 May and doesn't sync. Both open in July and record the payment: 1,800 on the phone, 1,500 on the tablet. The tablet syncs; the phone merges. Expected: no question about the payment, and a payment of 1,800. Actual: the merge asks which amount to keep; either way the payment ends at 1,800.

**Status. Fixed** (2026-12-19). The merge takes a rule from the app (`MergeContext.recomputed`, given as `recomputedFields` in `store.ts`): for a payment auto-pay manages on both sides (`isWorkedOutPayment` in `domain/autopay.ts`), the amount and the currency are not compared. A payment that differs only in those counts as the same, the newer copy is kept, and the merge dialog says how many such payments there were and why it doesn't ask. Its day and paying account are history (BUG-11), so a payment that differs in those is still a choice, with the amount left out of the list. The pull review's warning uses the same rule. Tests: "[merge] an automatic card payment that differs only in its amount is not a choice" in `tests/merge.test.ts`, and "[two devices] both record the same card payment, for different amounts" in `tests/two-devices.test.ts`. Nothing stored changes. An older copy of the app still asks, as before; whichever amount it keeps, its own auto-pay writes the amount again in the same way.


### BUG-83. A tab keeps showing data another tab has since changed, such as a merge that tab undid

Area: Sync, two tabs. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** One small record is read when a tab comes back into view. All data is read again only when another tab changed something, as at a start. Nothing stored. Read in the code, not measured.

**What happens.** Tabs of the app share one database but each holds its own copy in memory, loaded when the tab opened. When one tab writes (an edit, a merge, an Undo merge, a sync), the other tab goes on showing what it loaded. After an Undo merge in a second tab, the first tab still shows the merged rows and still offers Undo merge, which then refuses. Nothing is lost: every write already works from what is stored, and a merge or restore from the stale tab is refused (BUG-05's check). But the figures on screen are wrong until the tab is reloaded by hand.

**Steps.** Merge on the phone, open a second tab and tap Undo merge there, go back to the first tab. Expected: the first tab shows the data from before the merge. Actual: it shows the merged rows until the page is reloaded.

**Status. Fixed** (2026-12-19). When a tab is shown again or gets focus, it reads the one stored settings row (`reloadIfChangedElsewhere` in `store.ts`, called from `PortfolioProvider.tsx`):

- If the stored write counter (`dataSeq`) differs from the one of the data this tab holds, it reloads everything from the database, as at start, and checks again whether a merge can be undone. The tab keeps that counter in memory only (`heldDataSeq`): the copy in its settings can't be used, because every settings write of its own (the hourly exchange-rate refresh, a settings change, an upload) copies the stored counters into memory without loading the data they count.
- If only the sync marks moved (another tab's upload or version catch-up), it takes them from the row without loading anything.
- Otherwise it changes nothing.

Five things around it, found by the reviews of this fix:

- A reload can make a tab count another tab's change as unsent. The upload now checks the stored marks: when another tab of this device has already sent every stored version, it uploads nothing and catches up instead (`syncNow` in `sync-controller.ts`). A folder emptied by hand is still filled again, as before.
- Two tabs could still upload the same change at the same moment, and the second to finish took the first's file for another device's: a false "Sync conflict", after which that tab stopped sending. Only one tab of the app now syncs at a time (a Web Lock, `runSyncAlone`); a tab that finds another syncing doesn't wait, it tries again after the autosave delay and then finds the change sent.
- Older, and not caused by this fix: a tab whose memory was behind what it uploaded stayed "unsent" after the upload and sent the same data again on every autosave. `markSynced` now works out what is unsent from the stored version.
- With the lock, a tab that finds another syncing looks at nothing. The check before leaving a folder for another account (`readyToLeave`) then says another tab is saving and to try again in a moment, instead of answering from its last look at the folder. An error or a Reconnect on show in that tab stays on show.
- A tab that reloads another tab's merge went on counting the snapshot that merge took in as waiting, and Review now opened an empty review. After a reload, the tab now recounts its last look at the folder against the stored sync record (`recount` in `sync-controller.ts`), with no request to Google. The recount changes only the number: what the last look said stays (a folder under another password, or a folder it couldn't reach), and it counts nothing when another tab has moved the device to another folder, since its last look was of the old one.

Tests: "[store] another tab's write is picked up when this tab is looked at again" in `tests/store.test.ts`, and "[two devices] a second tab undoes the merge", "...a change another tab has already sent isn't sent a second time", "...two tabs that both hold the same unsent change send it once", "...a tab whose memory is behind sends what is stored once" and "...while another tab of the app is syncing, a tab doesn't say it is ready to leave", "...a second tab merges what the first tab counted as waiting" and the two "...a recount..." sections in `tests/two-devices.test.ts`. Nothing stored changes. An older copy of the app has no reload: its tab shows stale data, as before, and its writes are still safe, since every write works from what is stored.

**Limits.** A tab that is in view and focused the whole time (two windows side by side) only catches up when it gets focus again. The reload reads every collection, as at start: about a third of a second for 200,000 transactions in the tests' in-memory storage, longer in a real browser, and the tab's own writes wait for it. A tab of an older copy of the app doesn't take the sync lock, so a new tab and an old tab of one device can still upload together and show the false conflict; Pull latest then offers a review of the device's own data, which loses nothing. A browser without Web Locks runs as before. A password change or reset made in one tab while another tab is syncing is sent by that tab's retry, after the autosave delay, not at once; it is stored as unsent until then, so nothing is lost if the tab closes first.

### BUG-84. With a large history, opening Net worth, Holdings, a return or a breakdown on the Dashboard blanks the whole app

Area: Returns, Dashboard. Severity: High. Confidence: Confirmed in the browser (Chrome); the Safari threshold is from WebKit's limit, not tried. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** The screens that failed now open at 200,000 entries: Net worth in about 0.85 s and Total return in about 0.75 s (measured in Chrome). Nothing stored.

**What happens.** The money-weighted return (`xirr` in `src/lib/money/xirr.ts:55` and `:60`) finds the first and last date with `Math.min(...times)` and `Math.max(...times)`, which pass every cash flow to the function as a separate argument. A browser allows only so many: in Chrome the call fails from about 125,000, and WebKit (Safari, every browser on an iPhone) caps a call at 65,536 arguments. Total return gives `xirr` one flow for nearly every transaction (about 92% of them on the test data), and the Dashboard works Total return out whenever any of Net worth, Portfolio return, Total return, Allocation, By account / broker or Holdings is open (`needHeavy` and `computeHeavy` in `P/ui/Dashboard.tsx`). Monthly income vs expense and Spending & income by category don't use it and open normally. The error is not caught, so React removes the whole app and the page goes blank until it is reloaded. A reload starts with every section closed, so the app is usable again, but those sections can't be opened. Nothing stored is touched.

`flows.push(...accFlows)` in `totalReturn` (`P/domain/networth.ts:556`) spreads one account's flows the same way, so a single account past the limit would fail there too.

The retirement calculator's Portfolio import gathers an account's flows the same way and passes them to `xirr` (`src/utils/portfolioImport.ts:362` and `:440`). Not tried.

**Steps.** Made-up data over 10 years: 15 accounts (8 earning interest), 300 holdings with 3,000 trades, and 200,000 transactions. Open the Dashboard and tap the eye on Net worth. Expected: the figures. Actual: a blank page and `RangeError: Maximum call stack size exceeded` at `xirr` (`xirr.ts:55`), from `totalReturn`, from `computeHeavy`. The same at the commit before B22. With 100,000 transactions it opens in about 0.4 s.

**Where it starts.** In Chrome, from about 135,000 transactions in the flows Total return can convert; on Safari, likely from about 70,000. A household that enters 10,000 a year reaches the Safari figure in about 7 years.

**Suggested fix.** Find the first and last date with one loop instead of spreading the list, in `xirr`, and append with a loop in `totalReturn`. A test with 200,000 flows, which fails today in Node too (its limit is lower than 200,000), pins it. No stored data changes.

**Status. Fixed** (2026-12-20). `xirr` finds the first and last date in one loop (`src/lib/money/xirr.ts`). The three places that add one account's or one holding's flows to a longer list add them one at a time: `totalReturn` (`P/domain/networth.ts`), `holdingReturnFlows` (`P/domain/holdings.ts`, the same spread, found while fixing; Total return and Portfolio return both use it) and the retirement calculator's Portfolio import (`src/utils/portfolioImport.ts`). The other calls that spread a list into arguments are over lists that stay short whatever the history, for example a deposit's rate bands, one page of a Drive listing (at most 1,000) and the card auto-payments a merge adds. Tests: "[xirr] 200,000 flows, more than a browser lets one call take (BUG-84)" in `tests/lib.test.ts`, "[totalReturn / portfolioReturn] 200,000 entries in one account or one holding (BUG-84)" in `tests/portfolio.test.ts` and "[P1] Portfolio import: a holding with 200,000 trades (BUG-84)" in `tests/retirement-extras.test.ts`. Each fails with the same `RangeError` in Node when its fix is taken out. In Chrome, with the made-up data from the steps above, each of the six sections now opens, at 390 px and 1280 px: Net worth in about 0.85 s (it works the heavy figures out first), Total return in about 0.75 s (opening it builds every account's flows again for the past-rate lookup and works the heavy figures out again; about 0.4 to 0.5 s at 100,000 on the builds before and after the fix), the other four in about 0.1 s or less. The build before the fix still blanks on each of them. Nothing stored changes.

### BUG-85. Holdings import stores a rupee trade book in dollars unless the person notices

Area: Import, holdings. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, in B30.

- **Performance and storage.** The currency is asked for or taken from the rows, in the review. Nothing stored differently. Read in the code, not measured.

**Steps.** New install, three INR accounts. Investments, Import CSV, choose a trade book, Preview, Import.

**Expected vs actual.** Expected: ABC 146,000 in INR, or a question. Actual: "$0.00 to $146,000", saved with no account.

**Evidence.** `P/ui/ImportHoldings.tsx:97` starts on the display currency, which is USD on a new install (`P/state/store.ts:306`), and the account starts on "none". The currency box is on step 1, but nothing asks. The transaction import does ask in this case.

**Suggested fix.** Start with no currency and stop with the question the transaction import uses. Preselect the account when there is only one brokerage account.

**Stored data.** None. Holdings already stored need an undo.

**Status. Fixed** (2026-12-23), with B30. No currency is assumed for a new holding. It takes the one its rows state, else the chosen account's, else the review asks and Import stays off. The account is picked in advance only when there is exactly one brokerage account; otherwise it has to be chosen, "No account" included. New holdings start with the account's owner. The store refuses a plan without a currency. Tests: "[currency] BUG-85" in `tests/import-holdings.test.ts`. Limit: holdings already saved in the wrong currency aren't corrected.

### BUG-86. The same file on two devices, or in two tabs, doubles what it creates

Area: Import, duplicates, sync. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: M. Fix risk: Medium. Worth fixing: Yes, in B35.

- **Performance and storage.** An id made from the file's text is shorter than a random one: an entry of such a holding takes 258 bytes, not 292 (measured). Records from before keep their ids. The list of doubles takes 75 ms for 40,000 entries, only when asked for. v1.1.0 reads the ids as any other, still makes random ones, and its merge asks about the time of each entry.

**Steps.** Import a file that creates an account on two devices, then sync both.

**Expected vs actual.** Expected: 2 accounts, spending 25,500. Actual: 3 accounts, spending 51,000, "0 conflicts". Trade book: two ABC holdings of 100 units. A new category: two of the same name and one conflict. Two tabs: 4 holdings and 6 entries, expected 2 and 3.

**Evidence.** Random ids at `P/domain/import/holdings.ts:452` and `P/domain/import/transactions.ts:557, 601, 770`. A row's id contains its account's id, so rows differ too. `applyImport` (`P/state/store.ts:1163`) compares with this tab's memory. The transaction import compares with storage and passed the two-tab test.

**Suggested fix.** Make the id of a created record from its content (account: owner, name, currency. Holding: account, symbol). If that id exists, use that record, even if renamed. Add a number when the person picks "create" on purpose. Make `applyImport` read storage.

**Stored data.** New ids are ordinary text to an older version. Existing records keep theirs.

**Status. Fixed** (2026-12-23), with B35. An account, person, category or holding that an import creates gets an id made from what the file says (`madeId` in `P/domain/import/common.ts`), so two devices, or two tabs, make the same record, and a merge has one of each. The id stays when the record is renamed. Creating one on purpose next to it adds a number. When the two devices answered a question differently (one imported the row, the other took it for an entry it had), a merge has both. The Dashboard then says which account or holding has something twice, and Settings, "Doubles from imports", lists the pairs, to delete one or to say that both are right (`sureDoubles` in `P/domain/balance-checks.ts`). Nothing is deleted by itself. When one of two copies of an entry has the mark that it stands for a row, both get it and nothing is asked (`alignMarks`), as long as they say the same money. It goes when the row's own entry says it is another payment. Each import notes the rows it gave to entries in the list of deletions, and an undo takes back only the notes its device knows of (`ROW_MARK` in `src/lib/sync/deletions.ts`): undoing an import on one device leaves the marks of the other device's import of the same file. Rows that became entries of their own are still suggested for deletion then, as in 1.1.0; importing the file again brings them back. Deleting an entry on a device that didn't know that a file has it too, or hadn't heard of the other device's import, no longer loses the row: the merge suggests keeping it and says why (`in-file` in `findDeletions`). Of two copies that say the same, both keep the earlier `createdAt`, so a value typed after the first import still shows (`withFirstTime`). Records made earlier keep their ids. Tests: "[made] the same file on two devices" in `tests/import-matches.test.ts`. Limit: two devices that both merge after importing still ask about fields that differ, such as a name changed on one of them.

Investments import: the id of a holding that an import creates is made from its account, owner, currency and symbol (`madeId` in `P/domain/import/common.ts`). The same file on two devices gives the same 2 holdings and 3 entries, and the merge finds nothing to choose: the time an entry was recorded no longer counts as a difference (`BOOKKEEPING` in `src/lib/sync/diff.ts`). If the holding was renamed or moved since, it is found by that id. A separate holding chosen on purpose gets a number after it. `applyImport` now reads holdings, entries, accounts and people from storage inside the lock, so a second tab with the same review open writes nothing twice. Tests: "[same rows]" and "[write]" in `tests/import-holdings.test.ts`. Limit: holdings created by an earlier version have random ids, so the same first import done on two devices before the update stays double.

### BUG-87. A row typed by hand that is also in the file counts twice

Area: Import, duplicates. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Low. Worth fixing: Yes, in B35.

- **Performance and storage.** As BUG-14: 200 ms for 20,000 rows next to 20,000 entries, once for each file (measured), and 60 to 230 bytes on an entry that was answered "the same", in every snapshot. v1.1.0 ignores the mark and drops it when the entry is edited there.

**Steps.** Opening balance 100,000. Type rent of 25,000 on 10 January. Import a statement with that rent and a shop at 500, balances on.

**Expected vs actual.** Expected: 74,500, or a question. Actual: 49,500 and no hint.

**Evidence.** Only ids are compared.

**Suggested fix.** List rows with the same account, date, direction and amount as an entry that isn't from this file. Ask once for the group. Never drop them quietly. B08 planned this as the "looks like an existing row" flag.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B35. The review shows each row that looks like an entry you have, side by side: the file's date, text and amount, and the entry's date, note, category and who entered it. An entry typed by hand matches when the amount and direction are the same to the cent and it is at most 4 days away, as banks book later than you pay. An entry from another file must have the same day. One question covers the group ("the same" or "other payments"), and single rows can be ticked off. "The same" keeps your entry as you typed it and leaves the file's row out. In the case above the balance is 74,500. Tests: "[same]" in `tests/import-matches.test.ts`.

### BUG-88. Undoing one import takes out rows a later import also contained

Area: Import, undo. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Low. Worth fixing: Yes, in B33.

- **Performance and storage.** The undo record also names the rows that were here already, 50 to 65 bytes each, on this device only. Undoing 10,000 rows takes 0.8 to 1.0 s, against 0.5 to 0.7 before (measured).

**Steps.** Import 1 to 20 January, then 20 January to 5 February. Both hold a shop at 500. Undo the first.

**Expected vs actual.** Expected: 98,600 (100,000 - 500 - 900). Actual: 99,100. The 500 is gone.

**Evidence.** The second import skipped the shop as a duplicate and kept no note of it. `undoTransactionBatch` (`P/state/store.ts:1638`).

**Suggested fix.** Keep in each undo record the ids it skipped as duplicates. Undo keeps a row that another live record lists.

**Stored data.** The undo record only, on this device.

**Status. Fixed** (2026-12-23), with B33. An import notes the rows of its file that were there already (`ImportBatch.alreadyThere`). When an undone import's row is also in a later import, it stays and passes to that import's undo record, so undoing that one takes it out. The case above gives 98,600, then 100,000. Rows turned round, matched or changed by a later import work the same way. Tests: "BUG-88" and "entries an import changed or took out" in `tests/import-undo.test.ts`. Limits: a file whose rows were all there already makes no undo record, so it holds no rows. Imports made by 1.1.0 or older noted nothing.

### BUG-89. A statement imported into an account with a balance correction counts the money twice

Area: Import, balances. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B37.

- **Performance and storage.** The figures after each answer take under 100 ms with 20,000 rows and 20,000 entries, and about 60 ms more on a card with auto-pay (measured), only at an import. The correction that is taken out stays in the undo record on this device. No new field.

**Steps.** Opening 100,000. A correction of -25,500 on 31 January. Import January's statement, which explains those 25,500, with balances on.

**Expected vs actual.** Expected: 74,500, what the bank said. Actual: 49,000. The Dashboard's checks say nothing.

**Evidence.** Rows before the opening date have the same effect (74,500 where 100,000 is right), but there the Dashboard does warn afterwards. That case is BUG-25.

**Suggested fix.** On the review: "This account was corrected on 31 January. These rows are from before that." Offer reporting only, or removing the correction.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B37. When the new rows start on or before the day of a balance correction, the question about the balance has a third answer: "Yes, and take out the balance correction", naming it. The figures after each answer are shown: 49,000 with both, 74,500 with the rows in place of the correction, 74,500 for reporting only. Undo puts the correction back. Tests: "[correction]" in `tests/import-matches.test.ts`.

### BUG-90. Rows imported as "Reporting only" can't be switched by importing again

Area: Import, duplicates. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Yes, in B35.

- **Performance and storage.** One tick on the list of rows that are here already, which comes with the matching of BUG-14. It changes an existing field of these entries, and v1.1.0 reads it the same.

**Steps.** Opening balance 100,000. Import rent of 25,000 and a shop at 500 with "Reporting only" ticked. Import the same file again with it unticked.

**Expected vs actual.** Expected: balance 74,500. Actual: both rows are "already imported", the balance stays 100,000 and nothing explains why.

**Suggested fix.** Say "These 2 rows are already here as reporting only" and offer to make them count.

**Stored data.** Changes an existing field.

**Status. Fixed** (2026-12-23), with B35. The list of rows already here says which are for reporting only, and one tick makes them count in the balance. One that is made to count can then be joined to the other side of a transfer. Undo makes them reporting only again. Tests: "[here] rows here for reporting only can be made to count" in `tests/import-matches.test.ts`.

### BUG-91. The advice about trade rows gives wrong reports

Area: Import, transactions. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B30.

- **Performance and storage.** The rows are compared with the trades in the matching of BUG-14: 200 ms for 20,000 rows, once for each file (measured). Nothing stored.

**Steps.** A bank statement with a shop at 500 and a trade of 10,000 that a linked holding already took from the bank. Follow the advice on the review.

**Expected vs actual.** Expected: balance 89,500 and spending 500. Actual: balance 90,000 and spending 10,500.

**Evidence.** The text at `P/ui/ImportTransactions.tsx:1119` says to go back and tick "Reporting only". That applies to the whole file, so the ordinary shop row stops counting too, and the trade counts as spending.

**Suggested fix.** Let the person leave out just those rows on the review. Change the text to match.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B30. The review names the rows that look like trades a linked holding already took from the account, and each row has its own tick, so only those are left out. The advice to go back and tick "Reporting only" is gone. In the case above: balance 89,500 and spending 500. Tests: "[review] the balance shown is the balance after the import" in `tests/import-direction.test.ts`.

### BUG-92. A holdings import can move a bank balance or stop a deposit's payout, and the review doesn't say so

Area: Import, holdings, linked accounts. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Yes, in B32.

- **Performance and storage.** The balances as they would be take about 10 ms with 20,000 entries (measured), only on the review. Nothing stored.

**Expected vs actual.** Expected: The review names the account and the change. Actual: A buy of 10,000 into a holding linked to the bank took the bank from 100,000 to 90,000. That is right, but unannounced. For a deposit that pays out by itself, one imported row of 1,000 dated after maturity took the bank from 103,509.92 to 49,000, because it stops the payout.

**Evidence.** The plan's warnings are empty in both.

**Suggested fix.** Work out balances before and after with `cashMovements` and show any that change.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B32. The review has a "Balances and net worth" panel: each account the trades move, by name, before and after, and the change in net worth, worked out from the data as the import would leave it (`afterHoldingsImport` in `P/ui/holdings-review.ts`, `importEffect` in `P/ui/import-figures.ts`). It also says when the import stops an automatic payout at maturity, with the amount, the account and the reason, including a payout still to come (`payoutsStopped`). In the second case above it shows the bank going from 103,510 to 49,000 and why. Tests: "[balances]" in `tests/import-holdings.test.ts`, which compare the panel with the balance after the import and after the undo.

### BUG-93. Card auto-pay plus an imported statement pays the card twice

Area: Import, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium. Worth fixing: Yes, in B37.

- **Performance and storage.** Working out what auto-pay will add takes about 60 ms with 20,000 card and bank entries, after each answer (measured). A matched payment carries the bank's row, 60 to 230 bytes in every snapshot. Nothing was converted. v1.1.0 can write the amount of such a payment again until every device is updated.

**Steps.** A card with auto-pay. Import the card's statement (a meal of 20,000 and its payment) and the bank's (the payment).

**Expected vs actual.** Expected: Bank 80,000, card 0. Actual: Bank 60,000, card +20,000.

**Evidence.** Auto-pay adds its own transfer next to the two imported rows.

**Suggested fix.** For a card with auto-pay, list payment rows on the review and suggest leaving them out. Same family as BUG-28.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B37. For a card with auto-pay, the payment rows of the card's file are asked about first ("Leave them out": auto-pay records them). When the bank's file came first, the app works out which payments auto-pay will now add and asks about the bank's entry for the same money (`coveredByAutopay` in `P/domain/import/review.ts`): take it out, or keep both. The case above gives bank 80,000 and card 0 in either order. Two card statements imported newest first gave one payment for both months, which the bank's two rows couldn't be matched with. So an older statement that owes something now gets its own payment on its own due date, when the payments before and after it were made from the same account and on the same days as auto-pay has now. By itself that changes no total: every payment made since still has something to pay, all of them together pay the same, and no entry looks like that payment already (one of the same amount, or transfers that come to it, until the first statement closed on or after the due date). A refund of something else says nothing (`doubtOf` in `P/domain/autopay.ts`, 2026-12-25). An import that brings the statement's purchases, or has its payment, makes the payment as the bank did, also when that lowers or ends a later one. The review shows the balances first. When an entry looks like that payment, it asks: auto-pay's payment takes the entry's place, the entry was the payment, or it is other money (`OlderQuestion`). Without these checks, opening the app added a second payment of January's 400, paid in February by hand, and took out March's recorded 250: the bank was 150 short and the card 150 ahead, without a word. Otherwise the next recorded payment takes it, as before (BUG-11). A payment that is also in a file of the account that pays is what was really paid: it keeps its amount and stays, whatever is added to or removed from the card (`inPayersFile` in `P/domain/autopay.ts`), and its amount is a choice in a merge. That also goes for a bank row that you had taken out because auto-pay records it: the payment then stands for that row, so the next file finds it. A payment that only the card's own file has still follows its statement, as that file doesn't say which account paid.

Undo knows about auto-pay too. An import notes which payment each entry was taken out for (`paidBy`). It also notes the older payments that came with it and the ones it ended (`addedPayments`, `endedPayments`), so an undo doesn't keep the first or lose the second. Undoing it brings the entry back, unless another import still makes auto-pay record that payment for the same amount. For another amount, a typed entry waits only for an import made after it went out, and a row of the bank's file comes back. An entry that another import took out comes back when an undo ends its payment (`planUndo` in `P/domain/import/undo.ts`). Undoing a card's file no longer takes out the payment that the bank's file has. The card then shows money ahead until its file is imported again. When two files overlap, a row stays as long as one import that has it is there, in whatever order they are undone (`rowsWritten`, `nextOwner`). That also goes for a row that one import took out and a later file brought again. Once the import in between is undone, the later file no longer takes the row out, also when the first import's own record is gone (over 30 days old, or made on another device). A row that is out stays in an undo record until the last import that has it is undone. In rare orders, when the record of the import that first brought the row is gone, undoing the later ones can still take the row out.

An undo never takes an entry out again. You may have changed it since, or said that both are right. When an undo makes auto-pay record a payment, or change one, and there is an entry for the same money, the message names that entry with its amount and date. It says to delete the entry if it is the same payment and you keep the card's imports, and to wait if you will undo those too, as auto-pay's payment goes with them (`alsoPaid`). The review of an import also says when the file ends or lowers a payment that an entry is out for, as when it has other money for the card. It names the payment and the entry (`lessPaid` in `P/domain/import/review.ts`). Neither changes anything by itself.

Known limits. When only a part of a statement is in the app, auto-pay's payment is for another amount than the bill. After an undo both can then be there, and the message doesn't name them. The same goes for an entry on another account than the one that pays now. An undo record is kept for 30 days and the last 100 imports: an entry that still waits in it goes with it. An entry you delete because the message says so isn't brought back by a later undo. The number of entries "set back" can be one off. A tab that still runs v1.1.0 can't undo an import of this version: it says that it couldn't, and changes nothing.

Payments are gone through once, the oldest first. Each can have two entries, the bank's row and the card's, and both are named (`entriesFor`). An entry that is found no longer counts in later statements. When a card's auto-pay is changed while the review is open, so that nothing would pay the card any more, the import stops, writes nothing and says to start again.

An undo takes out a card payment that nothing owes any more in the same step, and notes it in the synced list of deletions with the rows it stood for. Before that, another device that had the bank's file brought the payment back, and the bank was 1,000 short. The note is only used for a payment that keeps a file's amount and whose rows are all undone (`deletionsFor` in `P/state/store.ts`). A payment that a file on the other device has stays. Every device needs this version for that.

 Tests: "[auto-pay]" in `tests/import-matches.test.ts`, "a card payment in each file" in `tests/import-undo.test.ts` (with 60 made-up cards, their files in any order, each compared with what the bank paid and undone step by step), and the BUG-11 section of `tests/portfolio.test.ts` (older statements by hand, and 1,500 made-up histories in which no total moves). The new question is under "[auto-pay] an older statement's file" in `tests/import-matches.test.ts`, each answer with figures worked out by hand. Limit: a payment that you typed later than that, for a statement that auto-pay should have paid, is not taken for it. The balances stay the same, but auto-pay then shows a payment of its own on the due date and a lower one after it. The other limits are BUG-121 to BUG-125, two of them about undoing an import. BUG-28 (a payment typed by hand before the due date) is still open.

### BUG-94. Common file shapes can't be imported, and the screen doesn't say why

Area: Import, file reading. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: M. Fix risk: Low. Worth fixing: Yes, in B34.

- **Performance and storage.** Part of reading the file; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**Expected vs actual.** Expected: The file is read, or a sentence says what it is and what to do. Actual: Lines above the header, a semicolon file, a file with no header, and an Excel file each stop at "Match columns" with odd choices such as `Datum;Text;Betrag` or `PK`. A tab file gets through and every row is refused. "DR" and "CR" as column names aren't recognised. With no header row, the first transaction becomes the header.

**Evidence.** `src/lib/util/csv.ts` splits on commas and takes the first filled row as the header.

**Suggested fix.** Try comma, semicolon and tab. Take as header the first row that looks like column names, and show it. Offer "my file has no header row". Recognise Excel files and say how to save as CSV.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B34. Commas, semicolons and tabs are told apart by the lines themselves. The line with the column names is the first with a word for a date and another word a statement has, and no dates or numbers; the screen shows it and it can be changed, also to "there are no column names". Cells copied from a spreadsheet can be pasted. An Excel file, a PDF and a web page saved as .xls are each named, with what to do. Tests: "[file] where the rows start" in `tests/import-files.test.ts`.

### BUG-95. A currency sign that disagrees with the account is ignored

Area: Import, currency. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B34.

- **Performance and storage.** One test for each row; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**Expected vs actual.** Expected: A question. Actual: -$1200.00 into a rupee account is stored as 1,200 rupees.

**Evidence.** `P/domain/import/common.ts:64` removes the sign. A heading such as "Amount (GBP)" is ignored too.

**Suggested fix.** Collect the signs and codes seen in the amount cells and its heading. If they disagree with the account, ask, as for "Currency of this file".

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B34. A row that states another currency than its account is skipped, with both named, and never stored as the account's currency. "$" fits any dollar account. Tests: "[bank] the currency a row states" in `tests/import-files.test.ts`.

### BUG-96. An account column overrides the account the person chose

Area: Import, transactions. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B34.

- **Performance and storage.** One look at the account column. The name is remembered as under BUG-15, on this device only. Read in the code, not measured.

**Steps.** Choose "Main bank" on step 1. The file has "Account Number" with one value, XX1234.

**Expected vs actual.** Expected: Main bank. Actual: The import offers to create an account called XX1234. The same happens with "Card No." and with the cardholder's name.

**Suggested fix.** When the column has one unknown value, map it to the chosen account and remember it.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B34. When the account column has one value and nothing in the app has that name, it goes to the account chosen on the first step, and the name is remembered for the next file. Checked in Chrome with a card file that has a "Card No." column (`prefill` in `P/ui/ImportTransactions.tsx`).

### BUG-97. Rejected orders and pending card rows are imported

Area: Import, file reading. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B34.

- **Performance and storage.** One look at the status column; 20,000 rows are read in about 30 ms (measured). Nothing stored.

**Expected vs actual.** Expected: 10 units, spending of 10. Actual: 20 units with a rejected order counted. Spending of 310 with a pending hotel hold of 300.

**Evidence.** No code looks at a status column.

**Suggested fix.** Find a status column. Skip rejected, cancelled, reverted and pending rows with a reason, and let the person include them.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B34. A status column is found by its name and its words. Rows marked rejected, cancelled, failed, declined, pending, reversed, on hold and the like are left out, and the columns step lists each status with its number of rows and a tick, so any can be included. Tests: "[bank] rows that aren't final are left out" and "[broker] status" in `tests/import-files.test.ts`.

### BUG-98. Several brokers' words, and files without an action column, don't import

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S to M. Fix risk: Low. Worth fixing: Yes, in B36.

- **Performance and storage.** Part of reading the file; 10,000 rows take about 30 ms, as before (measured). Nothing stored.

**What happens.** "Bought", "Sold", "YOU BOUGHT", "YOU SOLD" and "REINVESTMENT" are guessed as Ignore. The US broker file gave "Nothing to import". The message does say to check the Type mapping. A file that shows a sale as a negative quantity, with no action column, can't be imported at all.

**Evidence.** `guessAction` at `P/ui/ImportHoldings.tsx:62`.

**Suggested fix.** Match whole words including these. Without an action column, let the sign of the quantity decide. Leave unknown words unchosen and ask.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B36. Whole words are matched, with "Bought", "Sold", "YOU BOUGHT", "YOU SOLD", "REINVESTMENT", "B" and "S" among them, and the first one decides, not the security's name after it (`guessAction`). A word that says nothing ("Journal", "Conversion") is no longer ignored in silence: it stands first in the matching step, unchosen, and Next stays off until it is chosen. One button ignores all of them. Without a type column the sign of the quantity decides, and the screen says how many rows that makes a buy and how many a sale. Tests: "[words]".

### BUG-99. Correcting the direction and importing again adds the file a second time

Area: Import, duplicates. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B31.

- **Performance and storage.** The check is made for each way that the file can be read, part of the 0.4 s of BUG-12 (measured). Turning an entry changes its type and adds no field.

**Expected vs actual.** Expected: 79,000 (100,000 - 25,000 + 4,000), or a notice. Actual: 100,000: the wrong rows and the right rows cancel out, and reports hold both.

**Evidence.** The check for "imported earlier the other way round" (`P/domain/import/transactions.ts:704`) only covers files with two amount columns.

**Suggested fix.** Run that check in every mode, and offer to turn the stored rows round. It must ship together with BUG-12 and BUG-42.

**Stored data.** Changes the type of rows the person agrees to turn.

**Status. Fixed** (2026-12-23), with B31. The check runs in every way of reading a file. Rows here the other way round are asked about: turn the stored ones, leave them, or add the file's rows as other payments. "Turn" changes only the direction, so categories and notes stay. In the case above the balance is 79,000. Undo turns them back. Tests: "[turned]" in `tests/import-direction.test.ts`.

### BUG-100. Undoing a big import makes the device forget what else was deleted

Area: Import, undo, sync. Severity: Medium. Confidence: The list confirmed by probe, the effect on a merge by reading. Effort: S to M. Fix risk: Medium. Worth fixing: Yes, in B33.

- **Performance and storage.** An import that is undone before anything was sent adds nothing to the list of deletions. Before, 4,000 such rows put 427 KB in every snapshot (measured). A row that was undone alone adds a mark of 14 bytes, and one number is kept on this device. v1.1.0 ignores the mark, and drops it when it rewrites the list.

**Steps.** Delete one entry by hand. Import 4,000 rows. Undo.

**Expected vs actual.** Expected: The hand deletion is still remembered. Actual: It isn't. The list is full with 3,000 import rows, and the list adds 427 KB to every snapshot, before any compression.

**Evidence.** The cap in `src/lib/sync/deletions.ts:35`.

**Suggested fix.** Don't list rows that were never in a published snapshot. For the rest, let hand deletions win over undone rows when the list is cut.

**Stored data.** The synced list. Its shape doesn't change, so older versions read it as before.

**Status. Fixed** (2026-12-23), with B33. Two changes:
- The device remembers the newest version of its data that went into a snapshot, a backup file or a merge (`AppSettings.sharedVersion`, written before the data leaves). An import undone before that happened leaves nothing on the deletion list. In the case above only the hand deletion is on it.
- When the list is over 3,000, rows of an undone import only fill the room the other deletions leave (`combineDeletionsCut` in `src/lib/sync/deletions.ts`). `deletionsForgottenBefore` still is the newest time among what was cut.

When the device can't be sure, it lists the rows: for records of older versions, for rows that were on the list before (the same file imported, undone and imported again), and once the list has ever been cut. A single row deleted by an undo is marked (`Deletion.undone`), because one entry alone otherwise reads as deleted by hand. Tests: "BUG-100" and "one row undone" in `tests/import-undo.test.ts`. Limit: a holding deleted by hand together with its imported trades looks like an undo in the list, so those trades give way as well. The holding itself stays listed. If the browser has no room to note that an import is about to be shared, the upload stops and the message says so: without the note, undoing it would tell no other device. A backup is still made then.

### BUG-101. Undo deletes a holding the person has set up since

Area: Import, undo. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B33.

- **Performance and storage.** The undo record holds a copy of each holding that the import created, on this device only. Deciding what goes takes under 10 ms of an undo (measured).

**Steps.** Import a file that creates a holding. Give it a name, a ticker, a note and a linked account. Undo the import.

**Expected vs actual.** Expected: the holding stays, its imported rows go, and the screen says so. Actual: undo removes it, with everything typed on it.

**Evidence.** `P/state/store.ts:1572` only looks at entries, not at the holding.

**Suggested fix.** Compare with the record as it was created. Keep it if it changed. Fix it with BUG-41.

**Stored data.** The undo record only.

**Status. Fixed** (2026-12-23), with B33, the same way as BUG-41. A holding that was renamed, or given a ticker, a note or a linked account, stays without its imported rows, and the screen names it. Prices the app fetched for a position that is gone go too. Tests: "BUG-101" in `tests/import-undo.test.ts`. An import made by 1.1.0 has no copy of what it created: there, a holding with a later edit time than the import stays.

### BUG-102. A row the bank put in another category is imported again

Area: Import, duplicates. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B35.

- **Performance and storage.** The matching of BUG-87: 200 ms for 20,000 rows, once for each file (measured), and the same mark on an entry that was answered "the same".

**Expected vs actual.** Expected: 0 new rows. Actual: 1.

**Evidence.** The file's category is part of the row's id (`P/domain/import/transactions.ts:401`).

**Suggested fix.** The check from BUG-87 catches it. Don't change the id: every row imported so far would look new. Small once BUG-87 is built.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B35, by the check of BUG-87: a row of the same day, amount and direction is asked about whatever its category or text says. Tests: "[same]" in `tests/import-matches.test.ts`.

### BUG-103. Older Windows text files store broken letters

Area: Import, file reading. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, in B34.

- **Performance and storage.** The text is read a second time only when it isn't UTF-8. Nothing stored differently. Read in the code, not measured.

**What happens.** "Café" is stored as "Caf" and a replacement mark, and an amount with a pound sign is skipped.

**Suggested fix.** If the text isn't valid UTF-8, read it as Windows-1252.

**Stored data.** Notes already stored stay as they are.

**Status. Fixed** (2026-12-23), with B34. A file that isn't valid UTF-8 is read as Windows-1252, and one that starts with the mark of UTF-16 as that (`decodeText` in `src/lib/util/csv.ts`). Tests: "[file] what it is written in" in `tests/import-files.test.ts`.

### BUG-104. Only one fee column can be chosen

Area: Import, holdings. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B36.

- **Performance and storage.** One addition for each row; 10,000 rows take about 30 ms, as before (measured). Nothing stored differently.

**Expected vs actual.** Expected: 1,012 with commission 5 and fees 7. Actual: 1,005.

**Suggested fix.** Allow a second fee column and add them.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B36. A second fee column can be chosen, and the two are added: 1,012 in the case above. Both are guessed from their names. A column named as a total is taken alone. Tests: "[fees] BUG-104". Limit: two columns, not three.

### BUG-105. Undo doesn't forget the choices that were wrong

Area: Import, undo. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B33.

- **Performance and storage.** The undo record holds each remembered name before and after, a few dozen bytes a name, on this device only. Read in the code, not measured.

**What happens.** A bank name mapped to the wrong account is offered again after undo.

**Suggested fix.** Keep the previous choices in the undo record and restore them.

**Stored data.** On this device only.

**Status. Fixed** (2026-12-23), with B33. The undo record holds each remembered name before and after the import (`ImportBatch.previousAliases`). Undo puts back the one before, or forgets it when there was none. A name changed since is left. A name a later import filed too stays until that one is undone. Tests: "BUG-105" in `tests/import-undo.test.ts`.

### BUG-106. An empty account or category stays after undoing two imports

Area: Import, undo. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, in B33.

- **Performance and storage.** The record passes to the later import's undo record with its copy, on this device only. Read in the code, not measured.

**What happens.** The first import created the account, the second used it. After undoing both, first one first, the empty account stays.

**Suggested fix.** When an undo keeps a created record because another import uses it, hand it to that import's undo record.

**Stored data.** On this device only.

**Status. Fixed** (2026-12-23), with B33. An account, category, person or holding that stays because a later import uses it passes to that import's undo record, with its copy. Undoing both leaves nothing empty, in either order. Tests: "BUG-106" in `tests/import-undo.test.ts`.

### BUG-107. The result of an import can be lost or look like a failure

Area: Import, robustness. Severity: Low. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, in B30.

- **Performance and storage.** The names go in the same write as the rows, one write less. Nothing stored differently. Read in the code, not measured.

**What happens.** A tap outside while the button says "Importing" closes the wizard. 20,000 rows were stored and nothing said so. If saving the remembered choices fails after the rows were written, the person sees only an error, though the import worked.

**Suggested fix.** Don't close while busy. Save the choices in the same write.

**Stored data.** None.

**Status. Fixed** (2026-12-23), with B30. Neither import can be closed while it writes. The names the file's banks, people and categories were filed under are saved in the same write as the rows, so a full disk can't leave one without the other. When a write fails, the screen says that nothing was imported and why. Tests: "[review] where the file's names were filed is saved with the rows, in one write" in `tests/import-direction.test.ts`. How the columns were read is remembered on the device after that, and a full disk only means it is asked again.

### BUG-108. A record deleted on one device and kept on another comes back on the first without a question

Area: Sync, merge. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Fixed.

- **Performance and storage.** The look before a load takes about 30 ms, against 15, with all lists full and 30,000 records added (measured). No new field and nothing converted. A device on an older version still loads such a record without a question.

**What happens.** The laptop deletes a rent of 300, so its bank shows 1,150. The phone still has the rent and merges. There the owner picks "Keep it", or that is preselected because the phone has just joined the folder. When the laptop is opened next, it loads the rent by itself: the bank shows 850, and the only word is "Loaded the latest changes". The same happened when the rent was edited on the phone after it was deleted, when a backup restored there brought it back, and when the phone, not having heard of the deletion, imported the file after it: a row of a bank's file, or a holding with its trades.

**Why.** A merge that keeps a record writes it as edited just now, so that the merge on the deleting device doesn't suggest to delete it again. An import writes the present time too. The look before a load took every record written after its deletion for news.

**Status. Fixed** (2026-12-24). A device asks before it loads any record that it knows as deleted. It doesn't matter how it was deleted (by hand, a holding with its trades, an import undone, a restore, before a change of folder), nor what brought it back or when. An entry that stands for a deleted row of a file is asked about too. The device asks when it is opened, comes back into sight or is open in a second tab. The review marks the record "deleted before" and says: "Another device still has it, or added it again". "Load this snapshot" brings it back, "Not now" leaves everything as it is.

- **It is asked once.** After "Load this snapshot" or a merge the record is off the list, here and in the snapshot that this device sends. Another device that knows of the deletion asks for itself. If the record is deleted again, the other devices are told to delete it.
- **What the app makes again by itself loads without a question:** a card's automatic payment, and the day's value that a price or wallet refresh wrote after that day's value was deleted. A payout at maturity is worked out on reading, so it is no record.
- **"Delete it" in a merge holds.** Chosen for a record that was kept or edited since, it left the first deletion's time on the list. The other device then suggested to keep the record once more, and it went back and forth. It now counts as a deletion made at that moment. So does a day's value deleted there after a refresh had fetched it again: a device that knows of it asks before it loads that value from a third one. A row of an undone import that is deleted this way doesn't count as deleted by hand, also when the lists of both devices are full, so the next import of the file brings it in.
- What a merge suggests and what "Keep it" writes are as before. No new field.

Where: `rowsBack` and `carriedOut` in `src/lib/sync/merge.ts`, `everDeleted` in `src/lib/sync/deletions.ts`, `madeAgain` in `P/state/store.ts`, `checkRemote` and `startupCheck` in `P/state/sync-controller.ts`, `rowsBackText` in `P/ui/merge-labels.ts`. Tests: the BUG-108 sections of `tests/deletions.test.ts` and `tests/google.test.ts`.

Limits:

- A question more than needed, once on each other device that knows of the deletion: a file that was imported, undone and imported again, a row that was ticked again on purpose, a "Replace" that was undone after the device had loaded it, a wallet's holding that was deleted and that the next refresh found again.
- An import that was undone before it ever left the device isn't on the list (BUG-100), so what another device imported from the same file loads without a question.
- When the list is full and has let go of a deletion, a record that another device kept since then loads without a question, as its edit time is later than what the list forgot.
- "Delete it" in a merge, on an entry that was typed and stands for a row of a file: the row counts as deleted by hand from then on, also when its import had been undone. The next import leaves it out, says so, and brings it in when it is ticked.
- v1.1.0 loads such a record by itself, as before. Beside it, or with the clocks of two devices more than a day apart, two reviews can go on suggesting opposite answers for one record, also as before. To end it, pick the answer that isn't suggested on one of the two, then update, or set the clock right.

### BUG-109. The first unlock of a folder from 2026-07 or earlier can bring back a deleted entry

Area: Sync, upgrade. Severity: Low. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (it is the only way in for such a folder). Worth fixing: Later.

- **Performance and storage.** One more read of the newest file with the old key, once for a folder of that age. No new field. Read in the code, not measured.

**What happens.** Folders from 2026-07 and earlier have no password file. The first device that unlocks such a folder converts it, and for that it first takes over the newest file in it. There is no review:

- The laptop has entries of 10, 20 and 30. In the phone's newer file the first is gone and the second is 99. After the unlock the laptop has 99 and 30.
- A second file with the same version number is joined, so that nothing in it is lost. If it holds an entry that was deleted on this device, the entry is back.

A device with changes that it hasn't sent refuses to convert the folder and says so. Nothing is lost there.

**How likely.** It can't happen to a folder that any device has unlocked since: it has a password file, and every look at it goes through the review. What is left is a folder that nobody has opened with a version of the app from after 2026-07.

**Where.** `migrateFromV1` in `P/state/sync-controller.ts`: the load of the newest file, and the files at the same version after it.

**Suggested fix.** Convert the folder without taking its data over, and let the normal look with its review follow. That needs the old key for one more read, after the password file is written.

**Stored data.** None to repair. A deleted entry that came back this way can be deleted again.

### BUG-110. A backup with a damaged field in an entry is accepted, and one without a date blanks the Transactions tab

Area: Backup, restore. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low (a check that is too strict would refuse a good backup). Worth fixing: Later.

- **Performance and storage.** Checking the fields costs 14 ms for each file that is read with 200,000 entries, on top of 90 ms for the check that is there (measured in Node). Nothing stored.

**What happens.** A restore checks the shape of the file and the ids of its records, not their fields. A backup in which one transaction has no date is offered for restore as usual. After "Replace with this backup" the Transactions tab is blank, on every opening. The other tabs work, no other record is touched, and restoring a good backup puts it right.

An amount that is text ("12O0") is accepted too: the tab opens and the month's income shows a dash. A backup whose `importedAs` is text or a number is refused, but with a raw error ("... is not a function").

**How likely.** Only with a file that was edited by hand or damaged in a way that still reads as JSON. The app doesn't write such records. v1.1.0 goes blank on the same record.

**Where.** `readDocument` in `P/model/read-document.ts` looks at the shape only. The Transactions tab calls `slice` on the date of every entry.

**Suggested fix.** Check the fields the app can't do without (date, type, amount, account) before the restore, and name the record. Let the tab skip or mark an entry it can't read, so that one record never blanks it. A snapshot from the folder goes through the same check: it must not refuse data that opens today.

**Stored data.** None.

### BUG-111. A merge can forget a deletion without noting that it did, when the list of deletions is full

Area: Sync, merge. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** A list may be longer for the time of one merge, or one time more is passed on. The stored list keeps its limit. Read in the code, not measured.

**What happens.** A device remembers up to 3,000 deletions, and from when on it no longer knows older ones. When a merge adds a deletion to a list that is full already, the oldest one drops out and that time isn't moved. A third device that still has the deleted record can then bring it back without a question. v1.1.0 did note it here.

**Steps.** Three devices. A deletes an entry, which is the oldest on A's full list. B deletes another entry that A edits afterwards. B merges and picks "Delete it". C, away since before all this, merges and syncs. B then loads the first entry without a question.

**How likely.** It needs about 3,000 single deletions. By reading, a large undo or a restore doesn't lead to it, as those share one time.

**Where.** `learnDeletions: combineDeletions([...])` in `commitMerge`, `P/state/sync-controller.ts`: it applies the limit and drops `cutAt`.

**Suggested fix.** Don't apply the limit there, or pass `cutAt` on to what the device notes as forgotten.

**Stored data.** None to repair. An entry that came back this way can be deleted again.

### BUG-112. After a password reset that was cut short, the device says all is well while no other device can open the folder

Area: Sync, password. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Medium (password and key code). Worth fixing: Later.

- **Performance and storage.** One small write on this device at a password reset. The upload at the next start is one that is missing today. Read in the code, not measured.

**What happens.** The app is closed during "Reset it", after the new password file has reached Drive and before the device has noted that it must send its data again. That is a gap of about one request. When it is opened again it shows ready and up to date. The folder's only snapshot is still locked with the old key, so another device with the new password is told that the password doesn't open the file.

**Way out.** Any edit, or "Sync now", on the device that did the reset. No data is lost. In v1.1.0 "Sync now" doesn't help.

**Where.** `resetPassword` and `publishBaseline` in `P/state/sync-controller.ts`. The status of BUG-38 says that the next sync finishes a reset, which is right, but no sync starts by itself. `tests/folder-password.test.ts` always taps Sync, so it doesn't show this.

**Suggested fix.** Note that the data must be sent before the password file is written, so that the next opening sends it.

**Stored data.** None.

### BUG-113. A deposit with a part taken out pays the last typed value at maturity, without the interest since

Area: Investments, fixed deposits. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Medium (changes what counts as paid out). Worth fixing: Later.

- **Performance and storage.** Worked out on reading, so there is no more work and nothing stored (read in the code, not measured). But the payout of such a deposit changes or waits for an answer, also one that counts already, and an older version goes on showing the old one. That needs the owner's OK.

**What happens.** A deposit with "Pay it into this account at maturity" on, of which a part was sold and the rest typed as a value, counts that typed value as paid out at maturity.

**Steps.** 100,000 at 8% a year from 2024-12-01 to 2026-12-01. On 2025-12-01 sell 40,000 and type 68,000 for the rest.

**Expected vs actual.** Expected by hand: 68,000 x 1.08 = 73,440 into the bank. Actual: 68,000. With the value of the rest left empty nothing is paid and the holding says why. Without the sale the payout is right (116,640).

**What the app says.** The help at the field for the rest says that such a deposit is no longer worked out from its interest. Before maturity the holding says that it is paid "at its value that day", which reads as if the interest were in it. v1.1.0 gives the same figure, but selling a part as an amount is easier now.

**Where.** `autoPayoutState` in `P/domain/cash-link.ts` takes `fdValueOn`, which falls back to the typed value when the deposit has a sale (`P/domain/holdings.ts`).

**Suggested fix.** Pay nothing and ask for the amount, as when the value is left empty. Or grow the typed value from its date at the deposit's rate, if the bank keeps the rate for the rest.

**Stored data.** None. The payout is worked out on reading.

### BUG-114. Two investment forms go through all records on every key

Area: Investments, performance. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** The fix takes work away: 9 ms at each key with 20,000 entries in the first form, and 37 ms with 200,000 transactions in the second (measured). Nothing stored.

**What happens.** The form for a holding's transaction looks at the entries of all holdings on every key: 9 ms with 20,000 entries, against 0.2 ms with that holding's own. The form for a holding, once its account link or terms differ from what is stored, adds up the whole ledger twice on every key, also while the name is typed: 37 ms with 200,000 transactions. Measured on a computer. A phone is several times slower, so typing can lag there.

**Where.** `savedEffect` and `balanceEffect` in `P/ui/Investments.tsx`.

**Suggested fix.** Hand over only the holding's own entries, and work the second one out when typing stops (`useSettled`, as the card question does).

**Stored data.** None.

### BUG-115. Some badly written amounts in an import file are read instead of refused

Area: Import, file reading. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One test for each amount and at most one question, only at an import. Nothing stored. Read in the code, not measured.

**What happens.** The grouping isn't checked when an amount also has a decimal point, and a space is dropped: "12 34" is read as 1,234, "1,2.5" as 12.5 and "12,34.50" as 1,234.50. v1.1.0 does the same.

The limit under BUG-44 belongs here too: in a file where every amount looks like "15.000", each is read as 15, and only the line on the columns step shows it. Dates that could be read two ways stop the import until they are answered; amounts don't.

**Where.** `parseImportNumber` and `hasDecimalComma` in `P/domain/import/common.ts`.

**Suggested fix.** Refuse a grouping that is neither thousands nor lakhs. Ask which way the amounts are read when the file can't settle it, as for dates.

**Stored data.** None. Rows that were imported wrongly can be undone.

### BUG-116. A row can be left out when two files each hold a part of the same day

Area: Import, duplicates. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (a looser rule adds rows twice). Worth fixing: Later.

- **Performance and storage.** One look at the first and the last day of a file, only at an import. An answer may add a mark as under BUG-14. Read in the code, not measured.

**What happens.** Rows with the same day, amount, direction and text are told apart by their count within the file. When one file ends in the middle of a day and the next begins in it, and that day has such rows in both, a new row is taken for one that is here already.

**Steps.** The first file has "Tea, 10" twice on 2 March, the last two rows of its day. The second file starts with two more on that day. All four are real. Two are imported.

**What the app says.** The rows are listed on the review as left out.

**How likely.** It happened in 220 of 2,992 made-up pairs of files that cut a day in two. In 3,008 pairs that overlap by whole days it never did, and statements usually hold whole days.

**Where.** The count at the end of an import id (`imptxn:...#0`).

**Suggested fix.** When a file starts or ends on a day that has such rows from another file, ask about them on the review.

**Stored data.** None. A row that is missing can be typed.

### BUG-117. The forms for a transaction and for a holding's entry drop fields they don't know

Area: Forms, older copies. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Before the next new field on an entry.

- **Performance and storage.** A copy of the record when a form saves. Nothing stored now. Later on it keeps a field that a newer version added, which only helps on devices that have this fix. Read in the code, not measured.

**What happens.** Both forms build the record from a fixed list of fields when an entry is edited. Nothing is lost today. When a later version adds a field to an entry, a device that still has this version drops it on edit. That is why v1.2.0 is on the list of versions never to roll back past. The forms for a person, an account and a holding keep unknown fields. The form for a category drops them too: the same thing, entered as BUG-149. v1.1.0 drops more.

**Where.** `typed()` in `P/ui/Investments.tsx`, and the save in `P/ui/Expenses.tsx`.

**Suggested fix.** Start from the stored record, take out the fields the form has emptied, and set the ones it knows.

**Stored data.** None.

### BUG-118. A buy that was stored with only an amount can't be saved again

Area: Investments, forms. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** Saved in the shape such a purchase has already. Read in the code, not measured.

**What happens.** The form for a buy asks for units and a price. A stored buy that has only an amount opens with both empty, and Save stays off until they are typed, even to change a note or a date. The figures are right as long as it isn't edited. Same in v1.1.0.

**Where.** `canSave` in the transaction form of `P/ui/Investments.tsx`.

**Suggested fix.** Let such a buy be saved as an amount, as a sale of a holding without a quantity can be now.

**Stored data.** None.

### BUG-119. Three guards on saving have no test

Area: Tests. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: None. Worth fixing: Later.

- **Performance and storage.** Tests only; nothing in the app changes.

**What happens.** All three work. When they are taken out, the suites stay green, so a later change could break them unseen:

- A reviewed bank import that is applied a second time, from another tab, doesn't write its rows again (`here !== undefined` in `applyTransactionImport`, `P/state/store.ts`).
- An entry isn't made into a transfer to an account that was deleted while the review was open (`cannot(record)`, same function).
- A second tap on Save doesn't save twice, a failed save says so, and Save works again after it (`P/ui/use-saving.ts`).

**Suggested fix.** A test for each, seen to fail with the guard taken out.

**Stored data.** None.

### BUG-120. The import review shows a wrong figure for the "No" answer while "Yes" is chosen

Area: Import, review. Severity: Low. Confidence: Confirmed in the app. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One more pass of auto-pay for each answer, about 60 ms with 20,000 card and bank entries (the measured time of one pass), only for a card with auto-pay. Nothing stored.

**What happens.** A card's file is reviewed, and the bank's entry for the same payment is to be taken out for auto-pay's. With "Yes, count them in the balance" chosen, the line under "No, only in income and spending" says that the bank ends up higher by that payment, for example 74,500 now and 76,000 after. Choosing "No" corrects the line, and the import then leaves the entry and the balance alone, as it should. So only the preview of the answer that isn't chosen is wrong.

**Where.** `each` in `P/ui/ImportTransactionsReview.tsx`: the plan for "No" is made with the entries that are covered under the answer chosen now.

**Suggested fix.** Work out the covered entries for each answer. That is one more pass of auto-pay per answer, in the same pause as the other figures.

**Stored data.** None.

### BUG-121. An old statement's payment can move money between two paying accounts

Area: Accounts, card auto-pay. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** One sum for each paying account in place of one for all, in a pass that is made anyway. Nothing stored differently, but fewer payments are made by themselves. Read in the code, not measured.

**What happens.** By itself, auto-pay adds an old statement's payment only when that changes no total. It compares the total of all payments, not what each paying account paid. When the later payments were made from another account, the total stays and the accounts change.

**Steps.** The card was paid from the first bank, then from the second, then from the first again. January's 400 were bought and 500 were returned on 10 February. March's 200 were paid from the first bank and April's 800 from the second. Delete March's purchase of 300.

**Expected vs actual.** With both banks at 10,000 to start with, v1.1.0 gives 10,000 and 9,300. Now it is 9,600 and 9,700. The card and the sum of the two are right.

**How likely.** It needs all of these together. The random histories of the tests never hit it.

**Where.** `rest` and `doubtOf` in `P/domain/autopay.ts`.

**Suggested fix.** Compare the totals by paying account, or make no payment by itself when a later one came from another account.

**Stored data.** None to repair. A payment typed by hand from the right account, dated on or before the statement's closing date, takes its place.

### BUG-122. A card file that has only the payment of an old statement can't be imported with "auto-pay records it"

Area: Import, card auto-pay. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** A count on the review. The payment that is then written is an ordinary one. Read in the code, not measured.

**What happens.** The purchases of an old statement are here, and auto-pay left its payment open because it would change what was paid in all. A file whose only new row is that payment is answered with "Leave it out: auto-pay records it". Then there is nothing to write, so Import stays off, and auto-pay doesn't record the payment either, although the answer says so. With one more new row in the file it works.

**Way out.** Import a file that has the payment and one more new row, for example a longer period of the same card. A transfer from the bank in its place can make auto-pay pay that statement as well (BUG-28).

**Where.** `toWrite` in `P/ui/ImportTransactions.tsx`, and the condition for older payments in `applyTransactionImport`, `P/state/store.ts`.

**Suggested fix.** Count the older payments that the import adds as something to write.

**Stored data.** None.

### BUG-123. The first opening of v1.2.0 can change a bank's estimated interest, without a message

Area: Accounts, card auto-pay, estimated interest. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** A line of text, and a note on this device that it was shown. Read in the code, not measured.

**What happens.** A card charge that was entered late for an old statement moves out of the next payment into one of its own, on its own due date. All payments together stay the same. But the bank paid a part of it earlier, so a bank account with estimated interest shows a little more or less. The app doesn't say so. `docs/MIGRATION_HISTORY.md` does.

**Steps.** A bank with 500,000 at 4%, and a charge of 15,000 of January that was entered after March's payment. With a dated opening balance 483,940.90 becomes 483,841.11. Without a date 478,583.10 becomes 481,808.56.

**Where.** `desiredAutopayTransfers` in `P/domain/autopay.ts`.

**Suggested fix.** Say it once, in the place where the app tells what a new version changed, or leave such a payment to imports and edits.

**Stored data.** None.

### BUG-124. Undoing an import after a card's auto-pay was changed brings a payment back from the wrong account, or not at all

Area: Import undo, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: High (three attempts each broke a rarer case). Worth fixing: Later.

- **Performance and storage.** The ended payments would be kept whole in the undo record, about 350 bytes each and not only their ids, on this device only. The work is done at an undo. Read in the code, not measured.

**What happens.** An import whose rows leave a statement with nothing to pay, as a refund does, ends auto-pay's payment of that statement. When the import is undone, the payment is made again under the settings that auto-pay has now, not as it was. v1.1.0 does the same.

**Steps.** Both banks have 10,000. March's 250 are paid from the first bank on 5 April. Set the card's auto-pay to the second bank, import a file with a refund of 250, and undo that import.

**Expected vs actual.** Expected: 9,750 in the first bank and 10,000 in the second, as before the import. Actual: 10,000 and 9,750. With auto-pay turned off before the import the payment doesn't come back at all: 10,000 in the first bank, and the card owes 250. With another due day it is back on the new day. The balances together are right, except with auto-pay off.

**Way out.** Pay that statement by hand from the right account, dated on or before its closing date. Auto-pay's payment then owes nothing and goes.

**Where.** `endedPayments` in `applyTransactionImport`, `P/state/store.ts`, holds ids only, and `planUndo` in `P/domain/import/undo.ts` works the payments out again.

**Suggested fix.** Keep the ended payments whole and bring them back as they were. This was tried on 2026-12-26 and taken out again, as the reviews found that it can count a payment twice. A next attempt has to handle these: with auto-pay off, or on for later statements only, the payment may have been typed by hand since, on any day or as two transfers. A payment that existed only because of an import that was undone since must not come back as it was. An undo of an import that has nothing to do with the card must change nothing on it. An undo that brings a payment back where auto-pay wouldn't make it has to say so.

**Stored data.** None.

### BUG-125. Undoing a card file can drop or move the payment for entries typed into that old statement since

Area: Import undo, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: High (five attempts each broke a rarer case). Worth fixing: Later.

- **Performance and storage.** The payments would be worked out again at an undo only, about 60 ms for a card with 20,000 entries (the measured time of one pass). What it would have to store on this device depends on the way chosen, which isn't settled.

**What happens.** A card's file brings a statement from before the last payment that auto-pay recorded, and auto-pay pays it. Purchases or refunds are then typed into that same statement. When the import is undone, that payment is worked out again as if it were new, and auto-pay can leave it open or carry it to a later statement. The bank and the card then show a wrong balance, and nothing says so. It came with the change of 2026-12-25 under BUG-93.

**Steps, one file.** A bank with 10,000, statement day 20, due day 5. Type 100 on 25 February. Import a card file with 500 on 6 February and 400 on 26 February. Type a refund of 350 on 6 March and a purchase of 300 on 10 February. Undo the import. Expected: 9,700 in the bank and 250 ahead on the card. Actual: 9,950 and 0.

**Steps, auto-pay turned off.** Type 50 on 5 January. Import April's file (300) and March's (400), and type 150 on 11 March. Turn auto-pay off and undo both imports. Expected: 9,800 and 0. Actual: 9,950, and the card owes 150. With auto-pay on, these balances are right.

**Undone in another order.** Two imports undone oldest first can also leave a payment on a later statement than before, when the first had ended it and the second had it made again, or when both files have the same purchase. The balances of today are the same, those in between are not.

**How likely.** 6 of about 17,000 undos in made-up histories with typed entries ended with a wrong balance. It needs a card with auto-pay, a file for an old statement, an entry typed into that statement afterwards, and the undo.

**Way out.** Delete the imported rows by hand instead of undoing the import. Both cases above then end right.

**Where.** `asIfNew` in `P/domain/import/undo.ts`, with `addedPayments` from `applyTransactionImport`, `P/state/store.ts`.

**Suggested fix.** Work out again only the payments that the import itself wrote for a statement that auto-pay had left open before it, and leave every other one recorded. Tried on 2026-12-26 in several forms, all taken out again. What broke them: ids of payments noted on another import's record that later counted as recorded; a payment taken out by the undo of a file that had nothing to do with it, because a later import, an edit or auto-pay had made it; a statement that only owes what an open one before it carries, and was paid by force.

**Stored data.** The entries themselves are right. Only auto-pay's payment is missing or on another statement.

### BUG-126. A bank or broker file with one date after today is read month first, without a question

Area: Import, dates. Severity: Critical. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Nothing measurable, and nothing stored.

**What happens.** When both orders make a date of every cell, the import looks at the order of the rows to tell them apart. It also took a reading with a date after today for the wrong one. A statement can have such a date, as a payment booked ahead or a trade that settles in two days. Read day first, that file then "lies in the future", so it was read month first, and nothing was asked. It came with the fix of BUG-64, after v1.1.0.

**Steps.** On 5 December 2026, import a statement written day first with the dates 01/12/2026, 03/12/2026, 04/12/2026 and 07/12/2026.

**Expected vs actual.** Expected: the columns step asks which way the dates are written. Actual: the rows were stored for 12 January, 12 March, 12 April and 12 July. Next month's file has the same rows and a 13th in it, is read day first, and brings them in a second time.

**Where.** `dateOrder` in `P/domain/import/common.ts`.

**Stored data.** No repair: no released version did this.

**Status. Fixed** (2026-12-26). A date after today no longer rules an order out. A number above 12 and the order of the rows still decide. But when the order of the rows only fits with a date after today, that isn't sure either. Whenever it isn't sure, the import asks, or goes by what was said for the last file like this one. A date more than a year ahead is still skipped with a reason. Left, as before: a short file in no order of days, such as trades listed by symbol, can look sorted when it is read the wrong way, and is then read so without a question. The columns step shows how a real date of the file is read, and it can be changed there. Tests: "[file] dates" in `tests/import-files.test.ts`.

### BUG-127. A value typed before a file came to that device counts for the units in the file after a sync

Area: Investments, import, sync. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Medium (a rule that asks too often breaks BUG-86). Worth fixing: Yes.

- **Performance and storage.** The values are put in lists by holding once for each merge or load. Each trade that both devices have with two times then looks at the values of its own holding. No new field, nothing stored besides. v1.1.0 keeps the later of the two times.

**What happens.** Two devices import the same broker file. On the second one a value was typed before that. It is the value of the holding without the file's units, so that device shows no value and asks for a new one. After the sync both copies of the file's trade got the earlier of their two times (BUG-86). The typed value then looked newer than the trade, and it counted on both devices for all units.

**Steps.** Both devices have 10 units. The phone imports a file with 5 more. The laptop hasn't heard of them, and 1,100 is typed there for its 10 units. The laptop then imports the same file, and both sync.

**Expected vs actual.** Expected: the holding still asks for a value of the 15 units. Actual: it showed 1,100 on both devices, and net worth counted it.

**Where.** `withFirstTime` in `P/state/store.ts`, for a merge and for a load.

**Stored data.** No new field. `docs/MIGRATION_HISTORY.md` says which of the two times is kept.

**Status. Fixed** (2026-12-26). Both copies now get the later time when the holding's latest value is on the device that got the trade later, and was saved there before the trade came. The value is then from before the trade, and the holding asks for a new one. Not when the other device saved that value again later: it had the trade by then. The same goes for a price that a refresh wrote, when the trade has no units, as no refresh can write a new one then. A trade with units is priced with the others at once.

**Measured.** 500 made-up histories, in which devices import parts of one file, type values, refresh and sync, each checked against what every value knew when it was typed. "Wrong" is a typed value that counts though it was typed without one of the trades.

| | v1.1.0 | Before the fix | After it |
|---|---|---|---|
| Two devices: wrong | 88 | 111 | 89 |
| Two devices: right values that show | 230 | 276 | 276 |
| Three devices: wrong | 116 | 159 | 127 |
| Three devices: right values that show | 181 | 226 | 225 |

**Left.**
- Most of the wrong ones that remain have one time only: a trade that one device entered or imported, and a value typed on another one that hadn't heard of it. That value counts after the sync, as in v1.1.0.
- With three devices a value can also reach the merge from a device that isn't part of it. Nothing stored says which device knew of what.
- While one device still runs v1.1.0: that version keeps the later time of a trade that both imported. A value typed on the updated device after its import then has to be typed once more. Before the fix it stayed, and v1.1.0 asks for it as well.

Tests: "[marks] a value typed before the file came" in `tests/import-undo.test.ts`, "[doubles] a sync keeps a holding's names in files" in `tests/import-matches.test.ts`.

### BUG-128. "A different payment" about one row adds the row that is the typed entry, without a question

Area: Import, duplicates. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** One more pass over the file's rows, and only when a row looks like an entry that is here already. Nothing stored besides the mark of BUG-14 on the entry that is chosen.

**What happens.** The review pairs each entry that was typed by hand with one row of the file, the one with the nearest day. When that row is another payment of the same amount, the right answer is "A different payment". The row that is the typed entry was not named anywhere, and came in as a second entry. v1.1.0 asks about no row at all, and adds both.

**Steps.** Type a dinner of 500 for 14 November. Import a file with a metro ticket of 500 on the 14th and the dinner of 500 on the 16th. Answer "A different payment" about the metro.

**Expected vs actual.** Expected: 1,000 spent. Actual: 1,500, as the dinner is there twice.

**Where.** `sameEntries` in `P/domain/import/matches.ts`, `SameQuestion` in `P/ui/ImportMatches.tsx`.

**Stored data.** Nothing changes by itself. For a double that is there already, "Doubles from imports" in Settings doesn't help much: it lists each entry once, with the nearest one, and that is the metro here. Delete the second dinner in Transactions.

**Status. Fixed** (2026-12-26). The question now names the other rows of the file that could be the entry, and says that they are added otherwise. "It is this one" takes that row for the entry. The app remembers that, as for any other match, and the row that was asked about first comes in as the new entry it is. It holds whichever answer the other rows of the question get, before or after it: under "Different payments" that row is unticked, as it isn't added again. Rows with such a choice come first in the question. Left: a row that the transfer or payment question is about isn't offered here. And when the row that was asked about is unticked in the list of rows, the question goes with it. Tests: "[same] a row of the same amount that isn't the entry" in `tests/import-matches.test.ts`.

### BUG-129. A transfer matched to the bank's row and the card's own row are never listed as a double

Area: Import, duplicates, transfers. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The same number of comparisons, only when the person looks for doubles. Nothing stored.

**What happens.** A card bill is typed as a transfer, and an import of the bank's file finds it: the transfer stands for the bank's row from then on. The card's own file is imported on another device that doesn't have the transfer yet. After the sync the card got the money twice. Settings, "Doubles from imports", didn't list the two. It took the transfer for an entry from a file on both of its sides, and two entries from files have to say the same on the same day.

**Steps.** Type a transfer of 2,000 from the bank to the card, and match it to the bank's file. On another device, import the card's file with "Payment received", 2,000. Sync, and look for doubles in Settings.

**Expected vs actual.** Expected: the pair is listed, and the card's row can be deleted. Actual: "None found", with 4,000 paid into the card.

**Where.** `doubledTransactions` and `maybeOne` in `P/domain/import/doubles.ts`.

**Stored data.** Nothing changes until the person deletes one of the two. The transfer then stands for the card's row as well.

**Status. Fixed** (2026-12-26). Each side of a transfer is now looked at by itself: a side that no row of that account's file stands for is like an entry typed by hand, a few days apart at most, whatever the text says. The list can now also name a transfer next to a refund of the same amount in the same few days: "Both are right" takes it off the list. The list is there when the person looks for doubles. The Home screen names only the ones that are sure. Tests: "[doubles] entries a past import put in twice" in `tests/import-matches.test.ts`.

### BUG-130. The same deposit payout, renewal or balance correction recorded on two devices counts twice after a merge

Area: Sync, fixed deposits, balance corrections. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: M. Fix risk: Medium (record ids, which merges go by). Worth fixing: Yes, soon.

- **Performance and storage.** Only new records are different, and nothing is converted. The ids are made from the deposit: a payout takes 22 bytes more in the data than before, and a renewal into one deposit 39 bytes less, as its ids are shorter than random ones (measured). They don't grow when a renewed deposit is renewed again. The note in the merge is worked out once before the dialog opens: 50 to 200 ms the first time it runs, with 200,000 entries on each device, next to 1.2 to 4.5 s for the merge itself (measured in Node, on a busy machine). After that each tap looks only at the records that could be there twice, which takes well under 1 ms. Recording a payout looks for its two ids among the entries: 2 to 6 ms with 200,000 of them, on 0.6 to 1.4 s for the whole step (measured on a busy machine). No request more. v1.2.0 and older read the new ids like any other, but go on making random ones.

**What happens.** A deposit matures, and two devices that haven't synced yet both record it. Each writes its own closing sale and its own bank entry with random ids. The merge sees two different records and keeps both, without a question. The bank account then got the payout twice. A renewal gives two new deposits, and the same balance correction made on two devices moves the balance twice.

**Steps.** A deposit of 120,000 has paid out 121,223, and City Bank holds 770. Two devices without a connection both record the payout into City Bank. Connect both and merge.

**Expected vs actual.** Expected: City Bank has 121,993. Actual: 243,216.

**How likely.** Two people of one household who both see "matured" on the Dashboard, or one person with a phone and a laptop of which one was offline. The Dashboard reminder shows on every device.

**Where.** `planSettle` in `P/domain/fd-settle.ts:298`, `313`, `347`, `361` and `366`, and `planRepairSale` at `568` (`tools.newId()`); `P/ui/CorrectBalance.tsx:30`. `planMerge` in `src/lib/sync/merge.ts:522` goes by id alone.

**Suggested fix.** Work the ids out from the deposit: one for its closing sale, one for its bank entry, one for each new deposit of a renewal. Two devices then write one record in two versions, as an opening does since BUG-03. A correction has nothing to work an id out from: two people can both have a reason for one. There the merge should name two corrections of the same account and day and ask.

**Effort and risk.** M. Risk Medium. Not covered by it: a deposit paid out on one device and renewed on the other, and a renewal into a different number of deposits. Both should be asked about in the merge too.

**Stored data.** No repair by itself. A double that is there already is removed by deleting one of the two bank entries and one of the two closing sales.

**Status. Fixed** (2026-12-26). The closing sale, the bank entry and the new deposits of a renewal now have ids made from the deposit, so the same payout or renewal recorded on two devices is one record. With the same amount and day the merge has nothing to ask. With another amount, day or account it asks which copy to keep, as for any record that differs. On one device, undo, delete and recording it again work as before. Between devices a payout is now one record like any other: deleted on one device, the merge on the other suggests to delete it there too, and recorded again after that, it is kept. A payout that was recorded by mistake and put right as a renewal, or the other way round, is right on the other device after its merge, with everything as ticked. When the id is taken, or was deleted at a time that this device's clock hasn't reached, the record gets a random one, so nothing is written over and the deletion list doesn't take it. A second tab that still shows the deposit as running is refused when it settles it again.

What ids can't settle is said in the merge: "Each device has its own version of this, and merging keeps both", with what would be there twice from each device. That is for two balance corrections of one account and day, and for a deposit whose money would be in two places: a payout from here next to a new deposit from there, a renewal into one deposit next to a part of a renewal into two, the deposit itself still running (its end was taken back here) next to the new deposit from there, or a second sale and entry from a device on v1.2.0 or older. It goes by the choices made in the dialog. When what the merge leaves of a deposit is what one of the two devices has, it says nothing, and the note goes as soon as a tap makes it so. It is a note and not a question: for a deposit the person takes the right device's version, or deletes the wrong record afterwards.

Left:

- Both devices recorded the same payout, and one of them deleted its own before it had heard of the other's (or went back to a backup from before it). The other one's was never deleted, but it has the same id, so the merge suggests to delete it as well. It asks, and the row says: "But the other device may have recorded it too and deleted only its own: if this one is right, keep it." Six or more records deleted at one moment, as after a restore, are one card with their rows behind "Show them": there the card itself says it. With "Keep it" the payout is there once. With "Delete it" it is on neither device. "Undo merge" brings it back until the next change on that device. After that, a deposit that still runs is settled again as usual. One that reads as settled is listed under "Review" on Investments, which writes only the sale: the bank entry has to be typed. Before, with random ids, the other one's stayed by itself. What is stored doesn't say whose copy was deleted, and guessing wrong would double the money on the way that people take more often: a payout put right after a sync. **For the owner to choose:** the exact fix is to store when the deleted record was made. Each deletion of such a record would say it (about 35 bytes in the deletion list, for these ids only), and a record that a merge made out of two would have to keep both times (about 40 bytes). The merge could then tell a deletion of this very recording from one of the other's. Not built, as it stores something new.
- Three more ways into the same case. Both devices have a payout of 1,010; it is taken back on one, which records the right one, 1,070, and later the other device, which hasn't heard of that yet, takes the old one back as well. Its deletion is the later one, so the merge suggests to delete the 1,070. Before, with random ids, it stayed. The deposit was paid out here and that was taken back, and the other device renewed it with a rest of 300: the merge suggests to delete the 300 and the sale, as they have the same ids, and the new deposit stays. And a wrong payout was deleted first, and the right one was then recorded on a device that hadn't heard of it and whose clock is 10 minutes behind: it reads as older than the deletion. With the right time the merge keeps it.
- What the note doesn't see: an entry or a deposit that was typed by hand on one device, next to the other device's renewal or payout, as nothing ties it to the deposit. And the new deposits of a renewal made on v1.2.0 or older have random ids, so the note then names only the two sales.
- With a device on v1.2.0 or older a double stays possible until it is updated, and its own merge says nothing.
- A payout linked to an entry that is already there, or to an imported row, keeps that entry's id, so the note says it when the other device recorded its own.
- No repair of doubles that are there already: delete one of the two bank entries and one of the two closing sales.

Tests: "[two devices] both record the end of the same deposit before they sync" in `tests/two-devices.test.ts` (with a payout put right as a renewal and the other way round, synced in between), "[fd-settle] the ids of what settling writes" and "[recorded twice]" in `tests/fd-settle.test.ts`, "[store] settling a deposit" in `tests/store.test.ts`, the words of a deleted record's row in `tests/deletions.test.ts`, and the journey "a tablet that was away for months, and one payout recorded on two devices" in `e2e/journeys/sync.spec.ts`.

### BUG-131. Recording a dividend, rent or interest takes a value typed by hand out of net worth

Area: Investments, net worth. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low to Medium (net worth figures change). Worth fixing: Yes, soon.

- **Performance and storage.** No more work, whatever the last record is: for 300 holdings with 201 records each 1.4 ms before and after with a typed value last, 1.8 and 1.8 with a live price last, 4.6 before and 4.2 after with a payment last, 2.4 and 2.3 with one typed value and 199 rents after it (the middle of 300 runs in Node, old and new in turn). Nothing converted. Net worth goes up at the update for anyone affected, and a device on an older version goes on showing the holding without a value. The owner agreed.

**What happens.** A holding valued by hand (a flat, gold, a private loan) shows the last value typed. Any later entry makes that value old, so that a purchase or a sale is never ignored. A dividend, a rent or an interest payment counts as such an entry too, although it changes nothing about what is held. The holding then says "needs value" and net worth leaves it out as a whole.

**Steps.** A flat with a cost and a value of 60,000. Two days later record a rent of 250 on it ("Dividend received").

**Expected vs actual.** Expected: the flat is still worth 60,000. Actual: it has no value, and net worth falls by 60,000 because 250 came in.

**How likely.** Every month for anyone who records rent on a property. The Dashboard does say that a holding needs a value.

**Where.** `overtaking` and `invalidatesValuation` in `P/domain/holdings.ts:108` and `204`, which look at the date and not at the kind of entry; `currentHoldingValue` at `92`; `P/domain/networth.ts:347` skips a holding without a value.

**Suggested fix.** A payment received doesn't make a value old. A purchase, a sale, an opening and an adjustment go on doing so. To decide first: whether a refresh may replace a value that was typed on the same day as such a payment.

**Effort and risk.** S. BUG-22 and BUG-35 are about the same rule for purchases, and their tests have to stay as they are.

**Stored data.** None. The value is still stored and counts again at once.

**Status. Fixed** (2026-12-26). A dividend, rent or interest recorded after a value leaves the value counting: in the list, in net worth, in the gain and in the retirement import. That goes for a value typed by hand and for a price from a refresh. For a fund that pays out, the last price and the payout both count in the gain until the next refresh, and its price will have dropped by the payout. A buy, a sale, a change of units or a starting position recorded after a value still asks for a new one. A price refresh doesn't replace a value typed the same day, also when a payment came in between, and a payment dated later no longer stops a refresh from saving. A holding read from a wallet is as before: its value counted already, and its return waits for the next reading after any record, as the money may have left the wallet. No account changes: a deposit with a payment recorded after its value isn't paid out by itself at maturity, as before, and says "Settle it". Left: such a deposit counts with its value after it has matured too, until it is settled. Somebody who already corrected the account's balance for the matured deposit has the money twice in net worth, until the correction is deleted and the deposit is settled ($3.8K in the example that was tried, where 1.2.0 shows the right $2.5K). A payment dated after today counts in the gain at once, which the form now says. Tests: "[values] BUG-131" in `tests/holding-values.test.ts`, "a dividend after the latest valuation" in `tests/portfolio.test.ts`, "automatic payout at maturity: a fixed deposit" in `tests/cash-link.test.ts`, the dividend in "BUG-35" in `tests/wallet-notes.test.ts`, and the flat in `e2e/journeys/investments.spec.ts`.

### BUG-132. Moving an entry to an account in another currency keeps the number

Area: Transactions, currencies. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S to M. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** One look-up of a rate and one sum in the form when a stored entry is on an account in another currency: under 0.001 ms for the sum (measured in Node), plus the day's rate table, which a transfer between two currencies already looked up. Nothing stored differently: a moved purchase uses the fields that a purchase in another currency always had. Entries that were moved before stay as they are, on every version.

**What happens.** When the account of an entry is changed to one in another currency, the amount stays the same number and is saved in the new currency. Nothing is said, apart from the currency next to the field.

**Steps.** Open an expense of 1,200 on a rupee account. Choose a dollar account. Save.

**Expected vs actual.** Expected: 1,200 rupees paid from the dollar account, about 15 dollars, or a question. Actual: 1,200 dollars.

**How likely.** Only people with accounts in two currencies, but then an ordinary correction: the wrong account was picked while typing.

**Where.** `selectAccount` in `P/ui/Expenses.tsx:839`. It clears a typed rate and charge when the currency differs, but leaves the amount.

**Suggested fix.** Take the old amount as what was paid: keep 1,200 in rupees and work out the charge at the rate of that day, as the form does for a purchase in another currency. Without a rate, empty the amount and ask for it. A new entry of which only the number was typed keeps its number.

**Effort and risk.** S to M. Risk Low, in one form.

**Stored data.** No repair possible: a moved entry looks like any other.

**Status. Fixed** (2026-12-26). An income or expense that is moved to an account in another currency keeps its amount in the old one: 1,200 rupees moved to a dollar account show as "Paid in INR", with 15 dollars charged. A transfer has no "Paid in", so its amount is worked out in the new currency, with the old one under the field ("Was ₹5,000. Type the exact amount if you know it."), and what arrived in the other account stays as it was. Each device keeps its own lists of rates by day, and the last list it had by the entry's own day counts, or its oldest one for an entry from before that. When that list doesn't have the currency, the newest one counts. The form names the day of the list, "From the app's rate of Dec 15, 2026", and says "the live rate" only of a list from today. The same goes for a new purchase or transfer, which still goes by the newest list: that one can be 12 days old when the phone was offline. A rate that was typed in Settings is called that. Either way the rate can be changed in the form. Without a rate the field is empty and Save is off, also when the type is then changed to Transfer, or "Paid in" to the account's currency: both took over the old number in the same way.

1,200 rupees that are moved to a dollar account and back are 1,200 rupees again, in the same form and also later. What the bank charged for a purchase in another currency (80 euro, 101.37 dollars) is there again in the same form, and since BUG-144 another price goes by the rate it was saved with. Once it was saved on an account in a third currency, that charge is gone, and back on the first account it is worked out from the rate. A transfer that was saved in another currency has its amount sent worked out from what arrived, or from the rate.

An entry can also be in another currency than its account without being moved: one device changes the currency of an account that has no entries yet, another one adds an entry at the same time, and the two are combined. The form took such an entry's number for the account's currency, both when it was saved as it was and when it was moved on (1,200 rupees became 96,000). It now opens as what it is, "Paid in INR" with 15 dollars charged, and is saved as that. A new entry of which only the number was typed keeps its number.

Left: entries that were moved before can't be told from others. An entry in another currency than its account counts with its bare number in the balance (1,200 dollars for 1,200 rupees) until it is opened and saved. Since BUG-154 the merge that leaves one like that names it, and the Dashboard names the ones there are. Tests: three steps in "forms don't save something else than what was typed" and the journeys "an entry of before, moved to an account in another currency, goes by the rate of its own day" and "an entry whose account got another currency on another device" (`e2e/journeys/everyday.spec.ts`), and `tests/number-entry.test.ts`, section [132]. The check that was there asked that the amount isn't 1200 any more. That was wrong, as 1,200 stays and its currency is what counts, so it now looks at the amount, the currency and the charge.

### BUG-133. A date that can't be read is saved as today

Area: Forms, dates. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** One more test of the text in the date field at each key: under 0.001 ms (measured in Node). No form and no list is worked out one more time than before. Nothing stored differently. Entries saved with a wrong date stay as they are.

**What happens.** A date field takes only a real day in the form 31/12/2026. Anything else is dropped when the field is left: it goes back to the date it had, which is today on a new entry. No message is shown and Save stays on. That goes for a year in two digits and for a day that doesn't exist.

**Steps.** Add an expense, type 01/11/26 or 31/11/2026 as its date, and tap Save.

**Expected vs actual.** Expected: 1 November 2026 for the first, and a line under the field and no Save for the second. Actual: both are stored with today's date.

**How likely.** A year in two digits is how many people write a date. The entry then lands in the wrong month, in reports, card statements and interest.

**Where.** `DateInput` in `P/ui/components.tsx:546` (`handle`) and `556` (`commit`), which puts the last good date back.

**Suggested fix.** Read a year in two digits as 20 and the two digits. Leave any other text in the field, say under it that it isn't a date, and keep Save off, as number fields do since BUG-27.

**Effort and risk.** S. Risk Low. Every form with a date uses this field, so each needs a look at its Save.

**Stored data.** No repair: a wrong date can't be told from a right one.

**Status. Fixed** (2026-12-26). A date that can't be read stays in the field as it was typed, the field turns red, and Save is off. The line beside Save names the field: "“Date” needs a date like 31/12/2026." It comes when the field is left, with Enter, or at once when all ten characters are there.

A year in two digits from 21 to 49 counts at its last digit: 01/11/26 is 1 November 2026, the form shows what goes with that day, and one tap on Save saves it. The field shows the year in full once it is left. Any other year has to be typed in full: 19 and 20 can be half of one (01/11/20 on the way to 01/11/2026), 02 and 99 come up on the way when a day or month is typed without its zero, and 98 is more likely 1998 than 2098. In the two dates of the filter above the list of transactions there is no Save that could be off. There such a year is read as 2000 and the two digits once the field is left, and text that isn't a date goes back to the date in use.

Leaving a date moves nothing in a form, neither when the line comes nor when it goes. Else a second tap on the same spot can hit something else than the first: a box that takes a buy out of its account, one that makes a balance a debt, or "For reporting only". So there are no words under a date, and the line stands beside the buttons, in the row that stays at the bottom of the nine forms with a date. That row is as high as its buttons, with or without the line, and covers nothing. It brings Delete into view at once in a low window too, so some buttons there stay off for the first second, or until something is typed: Delete and Save in the forms of an entry and of a trade, Save in the form of an account, and "Add sale" for a settled deposit without one. The second press of a double one that opened the form could land on them. In v1.2.0 it could too, but in fewer window sizes. Other buttons, that did this as much as in v1.2.0, wait a second since BUG-156. For the same reason a year in two digits counts while it is typed, and not when the field is left. A field reached with the keyboard, and the reason why a save failed, are scrolled clear of the row. There is little room beside the buttons, so of several numbers that can't be read the line names only the first; each says what is wrong at its own field as before. Left: on a screen narrower than about 372 px there is no room for the line beside the buttons of "Correct the balance", so they take two rows there all the time, 52 px more; at 320 px the same goes for a form with three buttons. With larger text, from about 110 % on, the line can be cut off when several dates are wrong at once, and at a few widths for "Maturity date (optional)" alone; the fields themselves are red all the same. Tests: "forms don't save something else than what was typed" and "leaving a date moves nothing in a form", which compares the place of everything in eight of the forms before and after, in "Correct the balance" also at 360 px, and taps the same spots twice (`e2e/journeys/everyday.spec.ts`), "a date typed again as it was leaves the rest of the form alone" (`e2e/journeys/investments.spec.ts`), "a month of entries", "a fund and a coin" and again "a date typed again" for the second press, `tests/number-entry.test.ts` for the line, and `tests/portfolio.test.ts` next to the other dates, also for what comes up on the way to a date.

### BUG-134. "1.500" in a currency without decimals is saved as 1.5

Area: Forms, amounts. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** One more test of the text in amount fields at each key: under 0.001 ms (measured in Node). A dialog remembers the texts with a point that were in its fields, and whether they were typed, until it is closed. Nothing stored differently, and amounts that were saved wrong stay.

**What happens.** In Chile a point separates thousands: 1.500 is one thousand five hundred pesos. The app reads every point as the decimal mark, also in a currency that has no decimals, and stores 1.5 pesos.

**Steps.** An account in CLP. Add an expense and type 1.500.

**Expected vs actual.** Expected: a line under the field, as for a comma, and Save off. Actual: 1.5 is stored.

**How likely.** Anyone with an account in Chilean pesos, the one currency without decimals on the app's list, who writes points for thousands. The amount is then 1,000 times too small.

**Where.** `PLAIN` in `src/lib/util/number.ts:9`. The reader doesn't know the currency.

**Suggested fix.** In a currency without decimals, refuse an amount with a point and say how to type it: "Type it without points, like 1500". Not read it as thousands: 1.5 can also be a slip of the finger. BUG-27 made the same choice for commas, and BUG-115 is the same question for import files.

**Effort and risk.** S. Risk Low. An amount that is stored with a fraction already must still open and save.

**Stored data.** No repair. An amount below 1,000 with a fraction in such a currency is worth a look.

**Status. Fixed** (2026-12-26). In a currency without decimals (the ones ISO 4217 lists, such as CLP and JPY) an amount typed with a point is refused: "Type it without points or commas, like 1500" stands under the field and Save is off. It goes for every field that holds an amount of money: entries, transfers, opening balances, corrections, money lent, interest bands, investments and deposits. A rate, a price for one unit and a number of units can have decimals in every currency and are read as before. An amount that is stored with a fraction, or that the app worked out from a rate (10 dollars at 950.54 are 9,505.4 pesos), still opens and saves, also when a digit of it was deleted and typed again. Left: import files, which are BUG-115. Tests: a step in "forms don't save something else than what was typed", and the journey "a point in an amount of pesos is refused in every form", which types one into every number field of fifteen forms and names those that may take it (`e2e/journeys/everyday.spec.ts`), and `tests/number-entry.test.ts`, section [134].

### BUG-135. The currency of an account can be changed while an investment uses it only as its cash account

Area: Accounts, currencies. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** One more test for each holding when the account form is open: 1.61 ms, against 1.54 ms before, with 200,000 entries and 2,000 holdings (measured in Node). Nothing stored and nothing converted. A device on an older version can still change the currency.

**What happens.** An account's currency is locked once it has history. The form looks at its entries and at the holdings kept in it, but not at holdings that only pay from it or into it ("Cash"). Their purchases and sales are part of its balance. So the currency can still be changed, and every number keeps its size in the new one.

**Steps.** City Bank with 100,000 rupees and no entries of its own. A fund that takes its money from City Bank. Open the account and change the currency to USD.

**Expected vs actual.** Expected: the currency is locked, with the note that says why. Actual: it can be changed, and 100,000 rupees are then 100,000 dollars.

**How likely.** It takes an account that is used for nothing but investments, and somebody who changes its currency. The help next to the field warns of nothing.

**Where.** `hasHistory` in `P/ui/Accounts.tsx:785` tests `accountId` of a holding and not `cashAccountId`.

**Suggested fix.** Test both.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair. Changing the currency back gives the old figures again.

**Status. Fixed** (2026-12-26). The currency of an account is locked too when a holding's money moves through it, archived ones included, and the note next to it says so. An account whose currency was changed by this mistake can be changed back: while the two currencies differ the holding moves no money in it, so it doesn't lock it. Left: an account that is only the one a card is paid from can still change its currency. No amount changes by that, but the card is then not paid from it. Tests: "a fund and a coin: bought, sold and priced" (`e2e/journeys/investments.spec.ts`), and `tests/cash-link.test.ts`, section [135].

### BUG-136. Exchange rates freeze after the device's date was once ahead

Area: Exchange rates, prices. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** Leaving out rates dated after today takes 0.08 to 0.12 ms more with ten years of daily rates (measured in Node on a busy machine), once when the app opens. Each fetch first reads the stored rows from today on: 0.3 ms in a browser. Only on a device with a row of a later day, or whose date is behind, all rates are read once more when the date has changed with the app open: 43 ms with a year of them, 450 ms with ten. One request for new rates goes out at once when the last fetch lies ahead, then as before. Nothing is converted. Rates are on this device only, so other devices and versions see nothing of it.

**What happens.** Rates are stored by day, and the app uses those of the newest day. When the device's date was ahead once, by a wrong clock or a date changed for a game, a row for that later day is stored. From then on it is the newest one. The app takes it for fresh and asks for no new rates. "Refresh rates" does get today's rates and stores them, but the app goes on using the later row, and says nothing. That lasts until the real date reaches that day.

**Steps.** Set the date a year ahead, open the app, set the date back. Tap "Refresh rates" some weeks later.

**Expected vs actual.** Expected: the rates of today. Actual: the rates of the day the clock was wrong, for a year.

**How likely.** Rare, but nothing on the screen explains it: after "Refresh rates", Settings even says that the rates were updated today. Every total in another currency drifts away, and the entries typed meanwhile keep the wrong rate for good.

**Where.** `computeFx` in `P/state/store.ts:698` takes the newest date, also one after today. `fxIsStale` in `P/state/PortfolioProvider.tsx:32`: an age below 0 is never old. `makeFxAt` in `P/ui/helpers.ts:136` has the same order. `old` in `P/ui/price-news.ts:119` does the same to the automatic price refresh. BUG-71 fixed the same thing for edit times in a merge.

**Suggested fix.** Leave rates dated after today out wherever the newest one is looked for, and take a time that lies ahead as old, for prices too.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair: the later row is skipped until its day comes. An entry in another currency that was saved meanwhile keeps its rate and has to be corrected by hand.

**Status. Fixed** (2026-12-27). Rates dated after today no longer count, here and in the retirement import, and a "last fetched" time that lies ahead asks for new rates at once. Such a time can also mean that the date is behind now, and then the app must not touch the rates of past days. The service says when it made its rates: when that is later than the device's own time, the date is behind. Rates that nobody asked for are then used at once, but not stored over the row of the day the device believes, and not added before a row of a later day. A tap on Refresh rates stores them, as before. With the right date all is stored as before (but see the last point below), also over a row that a wrong date left for that day. When the date is put right with the app open, the rates are read from storage again as soon as the person comes back to the app, or at the next hourly fetch. Tomorrow's rates count while there are none of today: after flying west past midnight they are from this morning. When every row lies ahead (first opened with a wrong date, or a date far back), the newest counts, as before. "Found unchanged" on a holding ignores a day after today too. Tests: the two "[store] BUG-136" in `tests/store.test.ts`, the time of the rates in `tests/services.test.ts`, "[auto refresh] due" in `tests/holding-values.test.ts`, the dollars in `tests/retirement-extras.test.ts`, and "a wrong date" in `e2e/journeys/trouble.spec.ts`.

What is left:

- With the date behind, the new rates count only until the app is opened again. Then those of the wrong day count until the next fetch, two hours later at the latest.
- With the date behind on a day without a row, and no row of a later day, one is added, as in 1.2.0. Without that a device whose date is always behind would never store any. It counts for the days until the next row.
- A row from while the date was ahead stays stored. When its day comes it counts, until the app gets rates on that day. If the app isn't opened then, it stays, and counts until the next row.
- A clock that is only some hours behind isn't always noticed. The rates are then ones that were already out at the time the device believes.
- Should the service leave out its time, the app can only guess from what is stored: a row of today stays when there is a row of a later day too. Then a date that is behind still writes over the row of the last day the app was used, and still adds a row on a day without one, as in 1.2.0. And a day that has a row from a wrong date keeps it while there are later ones.
- A device whose date is behind and that has no connection uses the rates of the date it believes.
- After a date that was ahead, the automatic price refresh waits until 30 days after that day, or until Refresh prices is tapped, as before, because on the device this looks the same as a date that is behind, when it would write over the newest prices everywhere.
- A clock that is slow by seconds or minutes reads as a date that is behind when the app asks in that short time after the service made its rates (midnight in London). They count at once, and are stored at the next fetch, one or two hours later. If the app isn't opened again that day, the day keeps the rates it had.

### BUG-137. An open form saves its old copy over a newer change

Area: Forms, sync, several tabs. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: M. Fix risk: Medium (every form that saves goes through it). Worth fixing: Yes, soon.

- **Performance and storage.** One more read of one record in a save from a form, inside the write: 0.2 ms in Chromium with 200,000 entries stored, and 0.5 ms for the whole check in Node on a busy machine, in a save of about 750 ms there. No lists are read. A tab that is behind another one also reads the records it is about to write or delete, usually one or a few. When they are more than 5,000, or more than 200 and more than a tenth of the list, it reads that list once instead. What is left of that cost, for merging a category in such a tab with nothing of it changed (Chromium, busy machine, one to three runs each):

  | Entries in the category, of all | Tab that is behind | Tab that is up to date |
  |---|---|---|
  | 2,000 of 2,000 | 0.4 s | 0.4 s |
  | 10,000 of 10,000 | 2.2 s | 1.1 s |
  | 50,000 of 50,000 | 6.9 to 10.8 s | 7.0 to 8.0 s |
  | 4,000 of 160,000 | 2.2 s | 1.1 to 2.1 s |
  | 15,900 of 160,000 | 3.3 to 5.9 s | 2.3 to 3.5 s |

  Deleting many records is quicker than before, as they are looked up in one pass and no longer one by one: an investment with 10,000 of 200,000 trades in 0.4 s instead of 9 to 10 s, in a tab that is behind in 0.8 s instead of 9 to 10 s (measured in Node).

  A refresh of prices reads the settings row once more. A tab that is behind loads all data once (11 s for 200,000 entries in Chromium on that machine, as when the app starts) in three cases: one of the records it writes was changed, deleted or added by another tab, a refresh of prices starts there, or the app has something to write that nobody asked for. A save in the tab in front waits for such a load in another tab: with 160,000 entries 1.6 to 2.9 s once, 0.5 s before this fix, and otherwise 0.1 s. Nothing stored and nothing converted. A device on an older version goes on overwriting.

**What happens.** A form takes a copy of the record when it opens, and saves the whole record when Save is tapped. If the record was changed meanwhile, in another tab or by a sync that loaded, the form puts all its old fields back, also those that nobody touched in it. A record that was deleted meanwhile comes back.

**Steps.** Open an expense of 1,200 in one tab. In another tab change its amount to 2,200. Back in the first tab change only the note and save.

**Expected vs actual.** Expected: the amount is 2,200, or the form says that the entry was changed elsewhere. Actual: the amount is 1,200 again, without a word.

**How likely.** A form left open on a phone while the laptop is used, or two tabs. The older copy then also has the later edit time, so it wins on the other devices too.

**Where.** `saveTransaction` in `P/state/store.ts:1002` and the other saves beside it write the whole record they are given. About ten kinds of save are concerned. BUG-01 mentions it for the account form.

**Suggested fix.** Remember what the record was when the form opened, and compare it with the stored one in the same write. If they differ, don't save: say what was changed elsewhere, and offer to open the new version or to save this one anyway. Edit times and the marks that the app writes by itself have to be left out of the comparison, or an import that only recognised an entry would stop the form. A field by field join would ask less, but can put together an amount and a currency that never belonged to each other.

**Effort and risk.** M. Risk Medium.

**Stored data.** None. What was overwritten is gone here, but may still be in an earlier snapshot in the folder.

**Status. Fixed** (2026-12-26). A save made from an open form now carries the record as it was when the form opened. Inside the same write that copy is compared with what is stored (`overNewer` in `P/state/store.ts`, the rules in `P/state/changed-meanwhile.ts`). When saving would put an older value back, nothing is written. The form stays open with everything typed, and says which fields were changed and what they are now. "Keep the newer one" closes it. "Save mine" saves what the form then holds, but for the marks of an import: an entry, a trade or a holding that was matched with a row of a file meanwhile stays matched, or the next import of that file would add the row again. That choice is for the form it was tapped in, never for a later one. While the form's Save is off, "Save mine" says so, until Save is on again. Neither answer can be given in the first second: in a tall window the question comes up where Save was, and the second press of a double one would answer it unread. A record deleted meanwhile is said too: "Leave it deleted" or "Save mine". For a trade whose investment was deleted as well it only says that it can't be saved. If the record changes once more after the question, the question is asked again. This goes for entries, accounts, wallets, people, categories, holdings, trades, deposits and values. Archive and Unarchive change only that one thing, on the record as it is stored now, so they never ask. The form doesn't ask about what the app wrote by itself (a price or wallet refresh, a sync that brought the same content, an import that recognised the entry), nor when both changes are the same. A tab that is behind another one also writes records with no form open for them. For what a person starts there (two categories merged, a deposit settled) it first reads what is stored under each id it is about to write or delete. When one was changed, deleted or added meanwhile, it loads what is stored and works the write out again. What is gone already isn't deleted once more, in such a tab or from a form that was still open: it keeps the time at which it was deleted, nothing is written, and there is nothing new to send. With a newer time it took back a deposit's payout that another device had recorded again since (BUG-130). A category that was merged into the same one in another tab, or was empty and deleted there, gives no error either. What the app starts by itself (a card's automatic payment, a price refresh, old balance corrections converted) always loads first when it has something to write. So a tab that was left open doesn't pay a card whose auto-pay was switched off or moved to another account in another tab, and stores no price for an investment that was deleted there. A refresh of prices or wallets, also one that was tapped, first loads what another tab changed: it asks for the ticker and the wallet address as they are by now, and reads no wallet whose address was removed. When such a load took over another tab's merge, the sync status and Undo merge follow when the tab is looked at again, also after a deposit was settled or a backup was restored there. Left: merging a category in a tab that is behind can leave an entry that another tab added meanwhile pointing at the deleted category, as before. Deleting an investment in such a tab can leave a trade that another tab added meanwhile, belonging to nothing, as before. An account, a person or a category that another tab has just used can still be deleted in such a tab, as before. A ticker or a wallet address that is changed while a refresh is already reading can still get that one answer for the old one, as before. Deleting a record that was changed meanwhile doesn't ask, nor when it was deleted and recorded again meanwhile. A new entry can still be saved on an account that another tab has just deleted, as before. The quantity window goes on refusing with "Close it and open it again". The copy of a device on v1.2.0 or older goes on overwriting. Tests: `tests/changed-meanwhile.test.ts`, "forms don't save something else than what was typed" in `e2e/journeys/everyday.spec.ts`, the last step of `e2e/journeys/cards.spec.ts`, and the last steps of "a fund and a coin" and "the entry that is the payout" in `e2e/journeys/investments.spec.ts` and of "a bank's files" in `e2e/journeys/import.spec.ts`.

### BUG-138. The question before an account is deleted says "Nothing uses it" though it holds money

Area: Accounts, deleting. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** Worked out while the question is open: 0.7 ms for an account with 20 years of monthly interest, less for others (measured in Node), next to the 1.7 ms of the look for uses that is there with 200,000 entries. Nothing stored.

**What happens.** An account without entries can be deleted. The question then says that nothing uses it, "so this is safe". It doesn't look at the opening balance, so an account with 4,321 in it reads as safe to delete, and net worth falls by that. Nor does it say that a card is paid from this account: deleting it takes the card's auto-pay setting away.

**Steps.** An account with an opening balance of 4,321 and no entries. Manage, Delete.

**Expected vs actual.** Expected: the question names the 4,321 and the card. Actual: "Nothing uses it, so this is safe".

**How likely.** Someone who tidies up and trusts the sentence. Savings that never move often have no entries.

**Where.** `referenceSummary` in `P/ui/helpers.ts:358`, the text in `P/ui/Accounts.tsx:491`, and `deleteAccount` in `P/state/store.ts:903`, which clears the auto-pay of such cards.

**Suggested fix.** Name the balance and the cards in the question, and take "so this is safe" away when there is either. Offer Archive next to it.

**Effort and risk.** S. Risk Low.

**Stored data.** None. The account can be typed again.

**Status. Fixed** (2026-12-26). The question names the balance, with the interest the app counts, and what it does to net worth: "Its balance of $4,321 goes with it, so your net worth goes down by that." It says so when net worth leaves the account out (money lent that is kept as a record only, or a currency without a rate). It names the cards that are paid from the account and says that their auto-pay is switched off. "So this is safe" is there only when there is none of this. Archive stands next to Delete then, unless the account is archived already. For a card with an auto-pay of its own the question says that archiving stops it until the card is unarchived, also when the card can't be deleted because of its entries. Tests: the last step of "forms don't save something else than what was typed" (`e2e/journeys/everyday.spec.ts`), and `tests/delete-question.test.ts`, section [138].

### BUG-139. A full Google Drive only says "Couldn't sync just now"

Area: Sync, messages. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** No request more: the reason is in the answer that comes anyway. While Drive is full the app tries after 30 seconds, then after 1, 2 and 4 minutes, then every 5 minutes. That is 15 tries in the first hour and not 120, and each one sends the whole file (94 MB with 200,000 made-up entries). Nothing stored.

**What happens.** When the person's Google storage is full, Drive refuses every upload. The app shows the message for a passing problem and tries again every 30 seconds for good. Nothing tells the person what to do, and the other devices never get the changes. The data on this device is safe.

**Steps.** Let Drive answer 403 with `storageQuotaExceeded`. Add an entry.

**Expected vs actual.** Expected: "Your Google Drive is full", and that the changes are safe on this device. Actual: "Sync error", "Couldn't sync just now".

**How likely.** The free 15 GB are shared with mail and photos, and the app itself keeps up to 1,000 full copies in the folder.

**Where.** `create` and `update` in `src/lib/google/drive-provider.ts:304` and `316` keep only the status. The reader for Google's reason exists: `refusalReason` in `src/lib/google/drive-identity.ts:46`. The retry is `scheduleRetry` in `P/state/sync-controller.ts:2866`.

**Suggested fix.** Read the reason. When Drive is full, say so and what helps, and wait longer from one try to the next, up to some minutes. Try at once when the person taps Sync.

**Effort and risk.** S. Risk Low.

**Stored data.** None.

**Status. Fixed** (2026-12-26). The app reads Drive's reason. When it is `storageQuotaExceeded`, the banner and the message under Sync now say: "Your Google Drive is full, so nothing can be sent there. Your changes are saved on this device. Free some space in your Google account (mail and photos count too), then tap Sync now in Settings." This goes for a new file, a changed one and the password's file, and for "Use a different Google account", which said that the folder couldn't be reached. Each wait is twice the one before, up to 5 minutes. A tap on Sync now tries at once. Any other failure is said and tried again as before, a 403 for too many requests too. Left: the price sheet is made through another Google service with errors of its own, and still says "Couldn't create the price sheet". The app doesn't delete old snapshots to make room. The reason was tried with a pretend Drive only, not with a real full one. Tests: the two "[google/full]" sections in `tests/google.test.ts` and "Drive is full" in `e2e/journeys/trouble.spec.ts`.

### BUG-140. When the browser clears the app's data while the app is open, nothing in the app can save what is on the screen

Area: Storage, messages, backup. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: M. Fix risk: Medium (a backup from another source). Worth fixing: Yes, soon.

- **Performance and storage.** Nothing while all is well: one handler that waits, and one small read (the settings row) more when a backup is made. When the connection ends, the database is opened up to three times to see what became of it: within a second, or ten when the browser gives no answer. A backup from memory is work only when it is tapped, and less than any other backup: 1.0 s against 2.7 s with 200,000 entries (measured in Node on a busy machine). No request. Nothing stored differently: the file has the same format, so older versions read it.

**What happens.** The browser can remove the data of a site: the person clears it, or the phone runs out of space. If the app is open then, all screens still show everything, as the data is also in memory. But every save fails, and "Download backup" gives no file. The message blames another tab and says to reload the page. A reload throws the last copy away: the app starts empty, as if new, and doesn't mention Drive or a backup.

**Steps.** Open the app with some data. Clear the site's data in the browser's settings. Add an entry, then tap "Download backup" in Settings.

**Expected vs actual.** Expected: a message that the browser removed the data and that this page still has it, and a backup that holds it. Actual: "This page lost its connection to the app's data, usually because the app was updated in another tab. Copy anything you typed, then reload the page." There is no file, and after the reload no data.

**How likely.** Rare. But for someone without Drive and without a recent backup it is everything they have, and the app's own advice destroys it. With Drive, what was synced is still in the folder.

**Where.** The message: `errorWords` in `P/state/failed-writes.ts:26`. `src/lib/storage/indexeddb-adapter.ts:282` listens for a newer version of the database (`onversionchange`) but not for the end of the connection (`onclose`). The backup reads the stored data and not the copy in memory: `exportBackup` in `P/state/sync-controller.ts:3858`, `exportDocument` in `P/state/store.ts:2218`. An upload to Drive reads it there too.

**Suggested fix.** Listen for `onclose`, which the browser sends when the data is cleared. Then show a message that stays: "Your browser removed the app's data. It is still in this page. Don't reload; download a backup first." Make that backup from the copy in memory, sealed with the password as usual when there is one. As a second step, offer to put the data back on this device: a new database can be opened at once, as a probe showed. The undo records of imports aren't in memory and are lost. When another tab updated the app, reloading is still the right advice, so the two have to be told apart. An app that starts empty should also offer "Connect Google Drive" and "Open a backup" first.

**Effort and risk.** M. Risk Medium: the backup must never leave out a part without saying so. BUG-33 is where the message comes from.

**Stored data.** None changes. What was cleared can't be brought back after the reload.

**Status. Fixed** (2026-12-26). The app now hears when the browser ends the connection to its data (`onclose` in `src/lib/storage/indexeddb-adapter.ts`), and also finds out from the first save or backup that fails for it. It then looks whether the data is still there, without making a new database. If it is (the app was updated in another tab), the advice stays to reload. If it is gone, or another tab has started afresh, a notice stays in the header of every screen: "Your browser removed the app's data. This page still has it. Download a backup first, then reload the page." When the browser gives no answer within about ten seconds, or an error, it says instead that the app can't reach its data on this device right now, with the same advice: that can also be a device that is only slow, whose data is there again after the reload. The notice has the button for it. That backup, and the one in Settings, is then made from what the page holds, in the same format, sealed with the password when there is one. A locked device asks for the password for it, as it can't be unlocked any more. Until there is a backup, the browser asks before the page is left (an iPhone doesn't). After it, the notice says to reload, and to open the file only if the data isn't there then. Reload stays off for a second when it comes up, as it can stand where the first button was: a double press would throw away the last copy before anyone has seen the file. The notice asks for a backup from the app's other tabs too, as they can hold newer changes. A save in a form that fails for this says the same, and to copy what was typed. Nothing is sent to Drive from such a page. An app that starts empty now says that Settings brings data back from Google Drive or a backup file. Left: putting the data back on the device from the page itself, without the file. Someone who is locked out and has forgotten the password gets no backup, as it is never made without the password unasked. The undo of earlier imports and this device's settings are gone, as they are in no backup; the notice's info button says so, and so does Import history in Settings. Tests: `tests/cleared-data.test.ts`, and the last two steps of `e2e/journeys/trouble.spec.ts`.

### BUG-141. The header says "Synced" before anything was sent

Area: Sync, messages. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** The label looks at what the app knows already. No request more, nothing stored and nothing to measure.

**What happens.** After an edit the app waits 4 seconds before it sends. In that time the header goes on saying "Synced" with the time of the last look. The same goes for the first moments after Drive was connected, before the first upload.

**Steps.** With Drive connected, add an entry and look at the header at once.

**Expected vs actual.** Expected: something like "Not sent yet". Actual: "Synced" and a time.

**How likely.** At every edit. It does harm when the person closes the app in these seconds because it says "Synced": the change is then sent only when this device is opened again.

**Where.** `P/ui/sync-readings.ts:411` to `416` goes by the time of the last look and not by `dirty`, which says that something is waiting.

**Suggested fix.** While something is waiting, say so ("Saving…" or "Not sent yet"), and "Synced" once it has arrived.

**Effort and risk.** S. Risk Low.

**Stored data.** None.

**Status. Fixed** (2026-12-26). While something here hasn't been sent, the header and the badge in Settings say "Not sent yet". "Synced" and a time come back once it has arrived. That is also so right after Drive was connected, for an entry added while the one before it was on its way, and in a second tab. Every other label is as before and comes first: Behind, Syncing, Offline, Not checked yet, Not connected, Check failed, Sync error, Locked. The help text explains the new one. Tests: "[google/unsent]" in `tests/google.test.ts`, "the pill only claims 'synced'" in `tests/merge.test.ts` and "while the tablet is away" in `e2e/journeys/sync.spec.ts`.

### BUG-142. A failed answer during an app update replaces the offline copy of the app

Area: App update, offline use. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S to M. Fix risk: Medium (a mistake here reaches every device and is hard to take back). Worth fixing: Yes.

- **Performance and storage.** The same requests for a release as before, on a fast and on a slow line, and the same size (2.58 MB after one release, never cleared; counted in a browser with the old worker and the new one). This fix by itself made no opening slower: over 124 pairs of openings, old and new in turn, the page came 0.6 to 4.5 ms earlier and the first thing on the screen 0 to 4 ms later, and the old worker differs from a copy of itself by as much. BUG-153 has since added a few milliseconds, see there. This concerns the browser's copy of the app on this device, not the person's data.

**What happens.** The app keeps a copy of itself for use without a connection, and renews it at each opening. It keeps any answer, also an error. When the website has trouble while a release goes out, the good copy is replaced. Seen in a browser, with v1.1.0 updating: (1) the website answers 503 for the page, and offline the app then shows that error page; (2) the page arrives but its scripts are "not found" for a moment, and the app then opens empty offline, and once more after the website is fine again. That opening fetches the good files, and the next one works. The person's data isn't touched in either case.

**Steps.** Open the app. Let the website answer 503, or 404 for the scripts of a new release, and open it again. Disconnect and open it.

**Expected vs actual.** Expected: the old release opens. Actual: an error page, or an empty one.

**How likely.** It takes an opening during the minutes of a release, or a website that is down. An empty page looks like lost data.

**Where.** `public/sw.js`: line 23 stores the page before its scripts are there and without a look at the status; lines 61 to 63 do the same for the page at each opening, and 74 to 77 for every file.

**Suggested fix.** Keep an answer only when it is a good one (`res.ok`). Fetch the page and all its scripts first and store the page last. Give the old copy when the website answers with a server error. Clear the files of releases before the last one, if the owner agrees.

**Effort and risk.** S to M. Risk Medium: the file has to work for devices that come from any older release.

**Stored data.** None.

**Status. Fixed** (2026-12-26). The app keeps a page for offline use only when each script and style it names is there whole, and puts the page in last. A failed answer or one that broke off is never kept, and a file that an older version kept as "not found" is fetched again. When the website answers with an error (404 as well as 503, as a release that goes wrong here can answer 404 for everything), the release before opens from the offline copy, also with a connection. Another page in place of the app's, such as the login page of a hotel, is shown and not kept, unless it names scripts or styles in a folder called assets and all of them load. A page that is the same isn't written again: before, a browser that was killed at that moment could lose it. A new page whose scripts don't arrive still opened empty at that moment, and for ten minutes after: that was BUG-153, fixed since. With it the copy is renewed before the page is given, and no longer once the app has started. Left: a device still on 1.1.0 or 1.2.0 can spoil its copy one last time, as its own worker is in charge until this one arrives; it then opens as soon as the website is well. A mistyped address below the app's own opens the app and not a "not found" page. Files of older releases are not cleared, which is a separate question. Tests: the three "(BUG-142)" sections in `tests/release.test.ts`, and `e2e/journeys/update.spec.ts` with the website down, without its scripts, and with scripts that break off.

### BUG-143. A Drive folder in the bin still says "Synced"

Area: Sync, Google Drive. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S to M. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** A normal sync stays at 5 requests to Drive (counted). Drive is asked about the folder only when it lists no snapshot though this device has synced there: one small request. With the folder in the bin a sync is 2 requests and no upload, and before it was 5 with a whole upload (counted). Nothing stored, and other versions are not affected.

**What happens.** Someone tidies up their Drive and puts the app's folder in the bin. The app lists only files that aren't in the bin, finds none, and takes the folder for an empty one. It uploads a new file into the folder in the bin and says "Synced". The next device does the same and doesn't see the first one's file. All devices say "Synced" and none gets anything from the others. Seen with a pretend Drive; what the real one does with an upload into a folder in the bin was not tried.

**Steps.** Two devices on one folder. Put the folder in Drive's bin. Add an entry on one device and look at both.

**Expected vs actual.** Expected: "The folder is in Google Drive's bin. Take it out to go on syncing." Actual: "Synced" on both, and the entry is on one of them only.

**How likely.** Rare, but it goes unnoticed. Google deletes what is in the bin after 30 days, and with it every snapshot. The data on the devices stays.

**Where.** `src/lib/google/drive-provider.ts:125` (`folderHasSyncData`) and `162` (`queryFiles`) ask for `trashed = false`. Nothing asks about the folder itself.

**Suggested fix.** When the listing is empty and this device has synced to that folder before, ask Drive about the folder itself (`trashed`). If it is in the bin, stop, upload nothing and say so. The look when the app opens needs the same question.

**Effort and risk.** S to M. Risk Low.

**Stored data.** None. Taking the folder out of the bin brings everything back; devices that worked apart then merge.

**Status. Fixed** (2026-12-26). When the folder lists no snapshot and this device has sent to it or loaded from it, the app asks Drive whether the folder is in the bin. If it is, nothing is sent, and the app says: "The folder is in Google Drive's bin. Take it out to go on syncing. Your changes are saved on this device." It says so when it opens, too, on devices with nothing to send. A file that was on its way when the folder went into the bin doesn't count as sent. While the folder is there no password is made, changed or reset for it: "The folder is in Google Drive's bin, so the password wasn't saved. Take the folder out, then set the password again." Before, that wrote a password file into the bin which no other device saw. After the folder is taken out, the next sync goes through, and devices that worked apart merge. When Drive doesn't answer the question, nothing is sent, and the app tries again. Left: a device that has never synced with the folder isn't told, as an empty folder is normal there. Nor is anyone when Drive says that it knows no such folder (deleted for good, or put in the bin by an owner with another account): the upload is then refused, and the app says "Couldn't sync just now", as before. Tried with a pretend Drive only. Tests: the three "[google/bin]" sections in `tests/google.test.ts` and "the folder is in Drive's bin" in `e2e/journeys/trouble.spec.ts`.

### BUG-144. Correcting the price of a purchase made in another currency leaves the charge as it was

Area: Transactions, currencies. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** One sum in the form. Nothing stored differently, and entries that were saved this way stay as they are. Read in the code, not measured.

**What happens.** A purchase in another currency has two amounts: what it cost there, and what the account was charged. When the first is corrected, the second stays, as the form takes the stored charge for one that was typed. The balance goes by the charge, so the correction does nothing to it.

**Steps.** A hotel for 80 euro, charged as 100 dollars. Correct the price to 96 euro and save.

**Expected vs actual.** Expected: a charge of 120 dollars, by the same rate. Actual: 96 euro and still 100 dollars, so the bank account shows 20 too much.

**How likely.** Whoever travels and corrects a price. Both amounts are on the form, so a careful look finds it.

**Where.** `P/ui/Expenses.tsx:827`: the stored charge is put in as `chargedOverride`, and `fxEntry` in `P/domain/fx-entry.ts:61` keeps such a one. BUG-26 was the same thing for transfers.

**Suggested fix.** As in BUG-26: keep the rate the entry was saved with, and let the charge follow the price until the person types a rate or a charge. Opened and saved without a change, both stay exactly as stored.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair: a charge of its own can be right, as banks add fees.

**Confirmed how.** In a browser with the built app: after the correction the stored entry had 96 and 100, and the balance stayed at 24,900 where 24,880 is right.

**Status. Fixed** (2026-12-31). The charge follows the price by the rate the entry was saved with, until the person types a rate or a charge: a hotel for 80 euro, charged as 102.40 dollars, costs 122.88 when the price is corrected to 96. What was typed stays, whatever happens to the price after it. Opened and saved without a change of the price, both amounts stay exactly as stored, also when the date, the note or the account within one currency is changed. The line under the charge says which rate it goes by. Another currency on either side uses the app's rate, and back at the first two the entry's own counts again, now also with another price. The same goes for income, such as a refund. Left: a fixed fee in the charge grows with the price like the rest of it, so the exact charge has to be typed then. Entries that were saved with the old charge stay as they are. Tests: "the price of a purchase in another currency, corrected" and "a charge typed by hand is there again after a look at another account" (`e2e/journeys/everyday.spec.ts`), and the sections [144] in `tests/number-entry.test.ts`. The second one expected 112.50 dollars for 90 euro after a look at another account, by the app's rate. It is 114.04 now, by the rate of the entry: 90 x 101.37 / 80.

### BUG-145. An expense marked "reporting only" starts to move money when it is made a transfer

Area: Transactions, transfers. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** One test in the form. The mark is an existing field that a transfer can carry already. v1.1.0 still drops it when such a transfer is edited there. Read in the code, not measured.

**What happens.** An entry for reporting only doesn't change a balance. When its type is changed to a transfer, the form drops that mark without a word, as it doesn't show the tick for transfers. Both balances then move.

**Steps.** An old rent of 700 marked "reporting only". Change its type to Transfer, into another account, and save.

**Expected vs actual.** Expected: no balance changes, or the form asks. Actual: the bank goes from 24,900 to 24,200 and the savings from 100 to 800.

**How likely.** Someone who imported old rows for reporting only and later sorts out what was a transfer.

**Where.** `P/ui/Expenses.tsx:1009`: the mark is kept only for an entry that is not a transfer, or was one before.

**Suggested fix.** Keep the mark, and show the tick on a transfer that has it. An import can already make such a transfer (B37). BUG-90 is about the same mark in an import.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair: the mark is gone from such an entry.

**Confirmed how.** In a browser with the built app: the stored entry had lost the mark, and both balances had moved as above.

**Status. Fixed** (2026-12-31). The entry keeps its mark when it is made a transfer, and the form shows the tick on a transfer that has it, with a line about what it does there. That includes the ones an import made. Unticked, the money moves in both accounts, and the tick stays in sight until the form is closed. A transfer without the mark isn't asked about it, as before. A new expense that is ticked and then made a transfer before it is saved keeps the tick as well. Test: "a "reporting only" expense made a transfer" in `e2e/journeys/everyday.spec.ts`.

### BUG-146. The bank entry of a settled deposit can be changed or deleted without a hint

Area: Transactions, fixed deposits. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** One look for a sale that names the entry, when its form or the question before deleting opens: 0.03 ms with 3,000 holding entries and 0.24 ms with 30,000 (measured in Node). Nothing stored.

**What happens.** Settling a deposit writes a sale on the deposit and an entry in the bank. The entry looks like any other. If its amount is changed, or it is deleted, the bank changes and the deposit stays settled with the old payout. Total return then counts a sale with no money that arrived. `docs/MIGRATION_HISTORY.md` lists this as a known limit; the screens don't say it.

**Steps.** A deposit paid out 107,000 into a bank that held 1,000. Open the bank entry and change it to 50,000, or delete it.

**Expected vs actual.** Expected: the form says that this is the payout of the deposit, and where to change it. Actual: nothing is said. The bank has 51,000, or 1,000 after deleting, and the deposit still says that it paid 107,000.

**How likely.** Someone who corrects the payout to what the bank really paid does it in the bank's list, as that is where they see it.

**Where.** `P/ui/Expenses.tsx:1009` to `1016` keeps the mark that the entry has, but nothing looks for the sale that names it (`HoldingEvent.txnId`).

**Suggested fix.** When a sale names the entry, say so in the form and in the question before deleting, and point to the deposit. A larger version would change both together.

**Effort and risk.** S for the hint. Risk Low.

**Stored data.** None.

**Confirmed how.** In a browser with the built app: the form said nothing about the deposit, and after the change and after deleting, the stored sale still had 107,000 and named the entry.

**Status. Fixed** (2026-12-31), as the small version: a hint, not a guide. The form of such an entry names the deposit, says what payout the deposit has on record and of which day, that a change here or deleting the entry doesn't touch that, and that Total return can then be wrong. After a renewal the entry is only what was left over, and it says that. For a payout in the deposit's own currency it also says where else to change the amount: in the "Sell" of that day in the deposit's history. "Delete" asks first there, and says the same about the record. Every other entry is still deleted at once. It goes by the sale that names the entry, so it is there for an entry of the bank that was picked when the deposit was settled too. Left, and the form gives no advice on it:

- A payout in another currency can't be corrected easily. The sale also has what arrived (`received`), no form changes that, and Total return is off once the entry says something else. Removing the sale and adding it again under "Review" can put it right, but has limits of its own: "Review" only finds an entry that belongs to the deposit's own person and is still called "FD settled" with the deposit's name, and the date it suggests is the due date, not the day of the settlement, when the money arrived after that.
- After a renewal, what was left over goes with what the new deposit took. The starting amount of that deposit is corrected in a form that asks for a quantity, and one that pays its interest out has a typed value beside it. In another currency the rest has the limit above, and "Review" doesn't find an entry of a renewal.
- A deposit whose sale was edited in an old version that drops the link has lost it, and its entry shows nothing.
- Undoing the import that brought a picked entry isn't covered.
- When a part was sold on the day of the payout, the hint fits two sales of that day. The amount in it says which one is meant.
- The type of the entry can still be changed to an expense or a transfer, and the hint says nothing about that in particular. The bank then loses the money, as before.

Tests in `e2e/journeys/investments.spec.ts`: "what a settled deposit paid is put right afterwards, as its entry says", and in the journey of the deposit that pays out "the payout's entry in the bank says that it belongs to the deposit", "the payout's entry is deleted after all" and "what is left over from a renewed deposit isn't called its payout".

### BUG-147. The exchange rate service is believed whatever it answers

Area: Exchange rates. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Measured in Node with 166 rates a day, for none, one and five currencies that the service dropped. With a year of days: 0.3 to 0.4 ms per answer (0.05 ms before), and 0.1 to 0.2 ms when the app opens or reads what another tab stored. With ten years: 1 to 2 ms each, and up to 5 ms the first time. Under 0.1 MB more memory for the rates of now. While a rate is kept, the Dashboard also looks through the entries to see whether a figure uses it, about 1 ms for 10,000. Going through 200,000 entries with ten years of rates, as the monthly chart does, takes about 0.1 s with US dollars as the display currency, as before, also with one currency missing for good, on one day of each month, or five on every other day. In another display currency it took far longer before (B07). While a screen is open that takes under 1 MB more memory, and some 4 KB for each day that lacks a currency which the days before it have (B07). No request more, also not for past rates. The stored rates keep their shape, about 3 KB a day on this device only. The row of a day leaves out a currency that got no usable rate on that day, as it did before when the service left one out.

**What happens.** Any answer that says "success" is stored and used, whatever numbers are in it. A currency that is missing from it is gone: the app then has no rate for it, counts its accounts as 0 and says so on the Dashboard. A rate that can't be right is used for all totals.

**Steps.** Let the service answer without the euro and with 0.0103 rupees for a dollar.

**Expected vs actual.** Expected: the last good rates stay in use, with a line that says so. Actual: rupee accounts are worth about 10,000 times as much, and euro accounts 0.

**How likely.** Not seen in real use. It is a free service with one address, and a mistake there reaches every device within an hour or so.

**Where.** `parseErApi` in `src/lib/fx/fx-service.ts:21` looks at `result` and takes `rates` as they are; `cacheFxRates` in `P/state/store.ts:2450` stores the table as a whole.

**Suggested fix.** Refuse a rate that isn't a number above 0. Keep the last known rate of a currency that is missing. When a rate is more than about three times off the last one, keep the old one and say so in Settings, with a way to accept the new one: a currency can really be reset.

**Effort and risk.** S. Risk Low.

**Stored data.** None. The next good answer puts things right.

**Status. Fixed** (2026-12-31). As suggested. A value that isn't a finite number above 0 is no rate. A currency that is missing from an answer, or more than 3 times off its last rate, keeps the last one (`P/domain/known-rates.ts`). This is for the currencies that Settings has a field for, and those of accounts and investments. Settings lists the kept ones with the day the rate is from, and a rate that was refused can be taken with "Use". The Dashboard shows a note when a figure on it uses a kept rate. An answer without any rate, or one that isn't for one US dollar, is refused as a whole, and the rates stay as they were. Nothing new is stored: the row of a day has only the rates of that day, so the rows say from when a kept one is.

A kept rate counts for now. A past day whose row lacks a currency goes by the last rate before it, when that is at most 6 days old, as a day without a row does. With an older one it has none, so that an old rate never passes for that day's. Portfolio return and Total return then leave the holding or account out, and say which and why. The totals of income and expenses say in which currencies they left entries and interest out. A live price can come in a currency that Settings doesn't list. Such a rate is never kept: the price is left out with a reason, as before, and also when the rate is more than 3 times off the row before. Once an account or investment is in that currency, its answers are checked like the others.

Left:
- The refused figure is only in memory. After the app is opened again within the hour, the button is back with the next answer or with Refresh rates. When the kept rate is from the same day, the line about it is back only then too.
- The first rate ever for a currency has nothing to be compared with. When that one was the mistake, the right one has to be taken by hand. An error of less than 3 times isn't noticed.
- A currency that wasn't looked at for so long that it really moved more than 3 times has to be taken by hand.
- For a currency that Settings doesn't list, a wrong rate is believed when it comes on two days in a row, or right after a day that had none for it. A price in that currency is converted with it until a good one comes.
- When the first account or investment in a currency is added right after its rate jumped, the newest rate counts as it is, as before, and nothing is said. The next answer is compared with that one.
- After a real reset, the days until "Use" was tapped go by the old rate, for up to 6 days, and have none after that.
- When the display currency itself has no rate on a past day, nor in the 6 days before it, a return goes by today's rates for that day, as before, and says that it is approximate. While the currency is still missing today, that day has no rate, and the returns name what they leave out. The totals of income and expenses always leave that day's entries in other currencies out, and say so (B07). Net worth over time has a gap at such a month end (B05).
- A gap on a past day is only filled for the currencies that Settings lists and those of accounts and investments. An entry in another one is left out on such a day, as before, and the totals now name its currency.
- A version before this one shows no rate for a currency that the newest row leaves out, as it always did, until its next good answer.

Tests: "a wrong date, wrong rates and a browser whose data is cleared" and "days whose rates had no rupee, and what they do to the returns" (`e2e/journeys/trouble.spec.ts`), "BUG-147" in `tests/store.test.ts`, and "[fx] parse" in `tests/services.test.ts`. Each rule was broken on purpose, and a check failed.

### BUG-148. A merge can suggest an older name over a newer one, for a record that was deleted and kept

Area: Sync, merge. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low to Medium (what a merge suggests). Worth fixing: Yes.

- **Performance and storage.** One more field in a merge, only on a record that is kept against a deletion: about 65 bytes, here and in every snapshot. The field (`author`) and its form exist already, so nothing is converted. v1.1.0 doesn't read it: its own merges go on suggesting the older name. Worked out and tried in a copy; no difference in time to expect.

**What happens.** A merge asks when two devices have different versions of a record, and picks the one edited last in advance. In one case it picks the older one: a category was deleted on one device and used on another, so the merge keeps it, and stamps it with the time of the merge. That stamp is later than a real rename made on the other device in the meantime, so the next merge suggests the old name over the new one. The code is the same for people, accounts and investments, where it could suggest an old opening balance (read, not tried).

**Steps.** Two devices with an empty category "Groceries". Phone, without a connection: delete it. Laptop: add an entry in it and sync, then rename it to "Food" without a connection. Phone: connect and merge; it keeps "Groceries", as the entry is in it. Laptop: connect and merge.

**Expected vs actual.** Expected: "Food" is picked. Actual: "Groceries" is, with nothing that tells the person why.

**How likely.** 2 of 360 random histories of three devices over some months, in which every suggestion was accepted. The person does see both names in the merge.

**Where.** `keptCopy` and `revived` in `src/lib/sync/merge.ts:1051` and `1072`. The new time is there so that the other device doesn't suggest to delete the record again (BUG-108).

**Suggested fix.** Mark the stamp as written by the app and note the last real edit with it, as is done for entries that an import writes (`writtenByApp`, `editTime`). Tried in a copy: the case above ends with the newer name, 60 random histories had none such, and the tests for merges, deletions and two devices passed.

**Effort and risk.** S. The rules for deletions have been changed often, so run the long random test as well (`npx tsx tests/crash/random.test.ts 300`).

**Stored data.** None to repair. A name can be typed again.

**Status. Fixed** (2026-12-31). What a merge keeps against a deletion gets its later time as written by the app, with the last edit of a person noted beside it (`keptCopy` in `src/lib/sync/merge.ts`). So a change that a person made on another device meanwhile is picked. It is the same for one that comes back when a snapshot is loaded (`revivedOver` in `P/state/store.ts`). A restore from a backup is a decision about what the record says, so that is still an edit, with the exceptions of before (see BUG-155). This goes for names, accounts, investments, recurring rules, typed values and rows of imported files.

- The figures of an investment go by a person's last edit too. A typed value that a merge kept, that the undo of an import put back, or that the app wrote again, no longer counts as typed at that time (`typedTime`). When a purchase or sale was entered between the two, the investment shows a dash where it showed the old value for all units (as in BUG-22 and BUG-155).
- A save by a person takes the app's note off the record (`stampEdits`). The random test found a case where the two were saved in the same millisecond, and the edit counted as the app's.
- Left: an entry of a person's own that a merge keeps only because no other entry is there for a row of a file (reason "in-file") still counts as edited at the merge, so an amount that a person corrected on another device meanwhile isn't picked. Picking it by hand counts on that device only, and the next one suggests the kept entry again, as in 1.5.0. Versions 1.2.0 to 1.5.0 know such an entry only by that text (`forRows`, `keptForRows`). With the last edit noted instead, a device on 1.5.0 kept it beside the row itself, and the purchase counted twice. It can change once no device is on those versions.
- Left, as in 1.5.0: an expense, income, transfer or trade that a person typed, and a payment of a recurring rule (`keptAsEdit` in `P/state/store.ts`). When a merge or a loaded snapshot keeps one against its deletion, it counts as edited then, so an amount that was corrected on another device meanwhile isn't picked. The merge asks and shows both. The same fix doesn't fit these. Such an entry can stand for a row of a bank file, and another copy of it can have been kept for that row (the point above), which counts as edited then. With its own last edit the kept copy loses to that one, that one to a second deletion, and the deletion to the kept copy: when it was tried, three devices asked in turns for ever, or lost the entry, where 1.5.0 settles. Nothing tells the device that keeps it whether there is such a copy. For a payment of a rule, the time of an edit is also all that tells that a person wants it.
- Older versions: 1.2.0 to 1.5.0 read the note, so their merges pick the newer name as well once this version did the keeping. When they do the keeping themselves, the old name still wins, until they are updated. 1.1.0 doesn't read it.

Cost: about 65 bytes on a record that is kept against a deletion, as said above (66 in fact), and 78 on one that had no edit time, as it gets that as well. The random test no longer passes over these cases: what is there at the end has to be what a person saved last. For a record that is there again after its deletion, it can also be what a person saved after the copy that came back.

**Test.** The journeys "a tablet that was away for months, and one payout recorded on two devices" and "one device still has the release before this one" in `e2e/journeys/sync.spec.ts`, "[deletions] what a merge keeps against a deletion wins over no edit that a person made meanwhile" in `tests/deletions.test.ts`, "stampEdits" in `tests/store.test.ts`, and `tests/crash/random.test.ts`.

### BUG-149. The form for a category drops fields it doesn't know

Area: Forms, older copies. Severity: Low. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Before the next new field on a category.

- **Performance and storage.** A copy of the record when the form saves. Nothing stored now. Later on it keeps a field that a newer version added, which only helps on devices that have this fix. Read in the code, not measured.

**What happens.** The form builds the category from a fixed list: name, parent and archived. Nothing is lost today, as a category has no other field. When a later version adds one, a device that still has this version drops it when the category is renamed there. This is the same thing as BUG-117, in another form. The forms for a person, an account and a holding keep such fields.

**Steps.** Restore a backup in which a category has one more field. Rename the category.

**Expected vs actual.** Expected: the field is still there. Actual: it is gone.

**Where.** `CategoryForm` in `P/ui/Accounts.tsx:1183`, the save at `1203`. v1.1.0 does the same.

**Suggested fix.** Start from the stored record and set the fields that the form knows. A parent that was taken away has to go all the same. Fix it together with BUG-117.

**Effort and risk.** S. Risk Low.

**Stored data.** None.

**Confirmed how.** In a browser with the built app: an unknown field stayed on a person and on an account after an edit, and was gone from a category.

**Test.** `e2e/journeys/backup.spec.ts` checks it in a browser (`untilFixed("BUG-149", ...)`): it notes the bug while it is there, and fails once it is fixed, so that the check becomes a plain one.

### BUG-150. After the browser was killed in the middle of a write, it can lose the whole database at a later start

Area: Storage, backup. Severity: High. Confidence: Confirmed by probe, without the app. Effort: S to L (see the options). Fix risk: Medium. Worth fixing: Partly fixed. The rest: Later.

- **Performance and storage.** Step 1, approved: a note of 34 characters outside the database, on this device only, written once at the start, when there is data for the first time, and when a folder is connected: 0.01 to 0.03 ms each time (measured in a browser). With every change the app looks at whether any of six lists has a record. No request. Step 3 needs OK. A second copy of the data: as much storage as a snapshot (94 MB with 200,000 made-up entries), and the time to write it. Not measured.

**What happens.** This is a fault of the browser, not of the app. Its process ends in the middle of a write: a crash, the system closing it, a battery that runs out. The next start is fine: the last write is there as a whole or not at all, and everything before it is there. But at a later start, after something else was written, the browser finds its files damaged, deletes all of the site's databases, and starts new ones without a word. The app then opens as if it was never used. The key for the folder password is gone too.

**Steps.** A page that is not this app stores one record, then writes 400 more, and the browser is killed at a random moment within 40 ms. Start it, read, write one record, close it normally. Start it again and read.

**Expected vs actual.** Expected: the first record is there. Actual: 7 of 124 times it was there at the first start and gone at the second. With one small record after another in place of the large write: 4 of 122 times. Asking the browser for its strict way of writing (`durability: "strict"`) didn't prevent it: 1 of 42.

**How likely.** Rare: the browser has to die at the very moment of a write, and the app writes seldom and briefly. But everything on the device is lost. Someone with Drive gets it back by connecting the folder again. Someone without Drive and without a backup file has lost it.

**Where.** In Chromium 158 on Linux, in the files under IndexedDB. The likely cause (from the files' own log, not proven): after the kill the browser goes on writing behind a half-written piece, and takes that piece for damage at the next start. Safari and Firefox store IndexedDB in another way and weren't tried, and neither was Chrome on a phone.

**Suggested fix.** The app can't repair the files, and a second database doesn't help, as all databases of a site are in the same files. What it can do, the smallest first:
1. Say it. Keep a small note outside the database (`localStorage`: this browser had data, when it was last open, whether a Drive folder was connected). An app that starts empty where the note is says: "This browser lost the app's data. Bring it back from Google Drive or from a backup file.", with both buttons. The same screen helps after the data was cleared (BUG-140).
2. Remind people who have neither Drive nor a recent backup file.
3. Keep a second copy of the last snapshot in another storage of the browser (its file system for sites or its cache), and offer that first. This protects everybody, and costs the storage and the time.

**Effort and risk.** S for 1, S for 2, L for 3. Risk Medium: the note must not appear to somebody who deleted everything on purpose.

**Stored data.** None changes with 1 and 2. With 3 there is a second copy that has to follow the password and be removed with the data.

**Status. Partly fixed** (2026-12-27): step 1. The app keeps a note in `localStorage` (`pf-had-data-v1`, `P/state/had-data.ts`): that there is data, and whether a Drive folder is connected. Nothing else is in it, so no date of the last start either. When the app makes a new database and finds the note, it marks it as lost, before the first row goes in, so that a second tab says the same. In place of Dashboard, Transactions, Investments and Manage there is then "This browser lost the app's data", with "Connect Google Drive" and "Restore from file", the first of them on top if a folder was connected, a hint that another tab or device may still have the data, and "Start new". It stays, also after the app was closed, until the data is back or "Start new" is tapped. Settings works as usual, as both ways lead there. A line on top of it says the same for as long, "Download backup" isn't the blue button, as there is nothing to back up, and the Drive part doesn't call itself optional. All of it can be used with the keyboard: "Restore from file" couldn't be reached with it before, also not in Settings, and the focus goes on to the Drive part of Settings, to "Restore from file" there when the question about the file is closed, or to the top of the page after "Start new".

Who doesn't see it: somebody new, somebody who deleted everything in the app (the note goes with the last record), somebody who cleared the browser's data (the note is gone too, and the empty dashboard names the same two ways back), an app that was updated (it gets the note at its first start), and a page from before the loss that still shows the data (BUG-140). A database that is slow, blocked or can't be opened is not a new one: "Loading" or the error stays as before. Without `localStorage`, or when it was full before the first note, there is no note, and the app starts empty as it did. An app that was empty but for its settings loses those without a word.

Nothing is sent to Drive from the empty app. The guards for that were there; now they are checked for this case: connected without a password, with a new password first, to another folder first, and after "Start new" with an entry, when the app asks what to do with both. That goes also for a tab that the browser opens again after a crash and that still remembers which file in the folder was its own.

Left: steps 2 and 3. Somebody with neither Drive nor a backup file has still lost everything, and what wasn't sent to Drive yet is lost with Drive too. The client ID and the API key have to be typed again. Tests: the parts with [150] in `tests/cleared-data.test.ts`, and in `e2e/journeys/trouble.spec.ts` "the browser loses its databases: said on every screen until the data is back, or the person starts new" and "the laptop's browser loses its databases: the app shows the way back from Drive, and sends nothing before". Both delete the files of the site's databases while the browser is closed: the fault itself shows in one of twenty tries, which is no test. The first journey of that file kills each phone once and looks at its first start, which must always be right.

### BUG-151. "Review now" tapped twice opens the question a second time, after it was answered

Area: Sync. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None. One download less.

**What happens.** Each tap on "Review now" looks in Drive again. On a slow line the first look opens the question, the person merges, and then the second look comes in and opens "Load the newest snapshot?" over the finished merge, with what it compared before. The same happens with one tap at the moment the app opens the question by itself after a start.

**Steps.** Two devices with a change each. On the second device: "Not now", then two taps on "Review now", with the first answer of Drive after 1 second and the second one after 5. Merge, and wait.

**Expected vs actual.** Expected: one question. Actual: a second one, with "Replace with snapshot" in it. No data is lost: an answer to it is refused with "Your data changed while this list was open, so nothing was loaded" (3 of 3 tries). In v1.1.0 too.

**Where.** `src/features/portfolio/ui/Settings.tsx`, `openPullReview`: nothing keeps a second look from starting, or from opening its question, while the first one is under way or answered.

**Suggested fix.** Only the newest look may open a question, and not after the data changed since that look began. "Review now" and "Pull latest" do nothing while a look is under way.

**Effort and risk.** S. Low.

**Stored data.** None.

**Test.** None yet. The steps above can be a journey: the pretend Drive has to answer the second download late.

### BUG-152. A new file that the browser sent twice reads as another device's, and sending stops

Area: Sync, messages. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** None in normal use. In this rare case one request more, to delete the second file.

**What happens.** When a connection breaks that was used before, the browser may send the request again by itself, and the app never hears of it. When that was the upload of a new file (the first upload after the app was opened), Drive has two equal files of the same version. The app then finds one that it doesn't know as its own, and takes it for another device's.

**Steps.** With Drive connected, close the app and open it again. Add an entry. Drive takes the file, the connection breaks before the answer, and the browser asks again.

**Expected vs actual.** Expected: "Synced", as everything is in Drive. Actual: "Sync conflict: another device synced at the same time. Tap Pull latest to combine the two." The app then sends nothing more. In the probe it stayed so for 15 minutes and one more entry, with two files `v4`. It ends when the app is loaded again, or with "Pull latest" and "Load it", where the app says that the data is identical. Nothing is lost.

**How likely.** Rare: only the first upload after a start, and only when the connection breaks in the moment between the file and the answer. A phone that changes from Wi-Fi to mobile data may well do that. When the app itself sees the failure it recovers alone.

**Where.** `P/state/sync-controller.ts:2800` to `2828`: the check after an upload leaves out the file that the answer named, and no other of this device.

**Suggested fix.** A file with this device's id, this version and this very `savedAt` is the same upload: leave it out of the check, and let the clean-up of this device's old files take it away.

**Effort and risk.** S. Low: the time of saving is set by this device for each upload, so no other file has it.

**Stored data.** None.

**Status. Fixed** (2026-12-31). The check after an upload leaves out a file with this device's id, this version, this time of saving and this name, and deletes it with one request. The clean-up of old files wouldn't have taken it: that starts at 1,000 files. Checked in Chromium: a POST on a connection that was used before, broken before the answer, reaches the server twice, and the app hears of the second only. Asking Drive for the id of a new file first would keep the second one from being made, for one request more at the first upload after each start. A file that differs in one of the four is still a conflict, and is never deleted.

Left: when the second file can't be deleted either, it stays in the folder. This device goes on as usual. Another device that opens the app before this one has sent its next change is asked to review a file that says the same as it has.

**Test.** "[google/sync] the browser sent a new file twice" in `tests/google.test.ts`, and the journey "a Drive that fails, stalls, loses answers, is full and is put in the bin" in `e2e/journeys/trouble.spec.ts`.

### BUG-153. A new release whose page arrives without its scripts opens empty, also offline for ten minutes

Area: App update, offline use. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Medium (a mistake here reaches every device and is hard to take back). Worth fixing: Yes.

- **Performance and storage.** The owner agreed to 3 to 6 ms at each opening and 0.2 s at the first one after a release. Measured in a browser on a busy machine, old and new worker in turn: the page comes 6 to 7 ms later, and 13 ms when the machine was busiest, where the old worker takes twice as long too. The version the owner agreed to took 1 ms less than this one, measured next to it. The first thing on the screen comes at the same time, as near as can be measured. The first opening after a release at 1 MB/s and 150 ms takes 0.06 to 0.1 s longer (1.95 s in place of 1.89). At 50 KB/s the release before opens after 5.3 s, where the screen stayed empty for more than 20, and the new one is there at the second or third opening. No request more, each file is asked for once, and nothing more is stored. Only while a website sends the wrong type, each such file is asked for twice at an opening. An icon opened in a tab of its own is asked for twice as well.

**What happens.** The rest of BUG-142. While a release goes out, the new page can arrive and its scripts not: "not found", an error, broken off, or no connection any more. The app then opens empty, though the release before is on the device, whole. For ten minutes it does so without a connection too: the website lets the browser hold on to a page for that long, and the browser gives it to the app's worker as if it came from the website. After that the release before opens offline. The new worker can cause the same without an opening, as it asks for the page when it installs. The person's data isn't touched.

**Steps.** Open the app. Let the website have the page of a new release and answer 404 for its scripts, and open the app again. Close it, disconnect, and open it within ten minutes.

**Expected vs actual.** Expected: the release before opens, both times. Actual: an empty page, both times.

**How likely.** It takes an opening during the minutes of a release that goes wrong halfway, or a connection that goes between the page and its scripts. An empty page looks like lost data. In 1.1.0 and 1.2.0 it is worse, as they also lose the offline copy (BUG-142).

**Where.** `public/sw.js`, the answer to a navigation: a good page is handed on at once, without a look whether its files are there.

**Suggested fix.** Give the new page only once each of its files is kept, and the offline copy when one of them doesn't arrive. When the files arrive but can't be stored (a full disk), give the new page all the same, or the device would stay on the release before. This was written and tested, with the whole table of cases, and left out because of its cost. Asking the website for the page every time, past what the browser holds on to, would only help offline, and costs one small request at each opening.

**Effort and risk.** S. Risk Medium, as for BUG-142.

**Stored data.** None.

**Status. Fixed** (2026-12-27). An opening gets the new page only once each script and style it names is kept, and the offline copy when one of them doesn't arrive: not found, an error, broken off, no connection any more, or something else with a status that says all is well: the website's error page, a script that doesn't come as one or a style that comes as something else (a browser refuses both), or the page itself as plain text, which then shows the text it is written in. Such an answer is asked for once more, past what the browser holds on to: Chrome keeps it for ten minutes, and its type also after that, as the website only says that the file hasn't changed. Without that the device stayed on the release before, or empty, after the website was well. A page kept with a wrong type is written again. Any other file only mustn't be a page, so that a kind of file nobody thought of isn't missing offline, and an icon or the manifest opened in a tab still shows. That goes for the ten minutes after as well, also offline. The files are read to their end first and stored after that, the page last. When all of them arrive but there is no room to keep them, the new release opens all the same. No opening waits without an end: after 5 seconds without the page or one of its files the offline copy opens, also when the page itself never comes, which had no end before. What comes later is kept, and the next opening has it. The app no longer renews its copy in a step of its own after it has started.

Left:

- While the files of a new release are missing, Reload in the notice brings the release before once more, and the notice stays.
- After a file that never came, Chrome lets the next request for it wait for about 20 seconds. The release before opens meanwhile, each time after 5 seconds. Tried: the new release was there 20 and 24 seconds after the website was well.
- Without an offline copy (the browser's data was cleared in part) there is nothing to give, and the new page is given as before. When a file hangs then, that costs 5 seconds first.
- When there is no room to keep the new release, it opens and writes its data, and without a connection the release before then opens on that data. Nothing on the device keeps an older copy of the app from newer data.
- Two releases that both arrive late, and in the wrong order, put the older copy back. It is whole, and the next opening with a connection brings the newer one. Tried in a browser.
- A website that sends `Vary: *` keeps every new release out, as a browser doesn't store such an answer, and so does one that never sends the type of scripts. That matters only for a change of host.
- When the browser stops the app's worker in the middle of an opening, the 5 seconds don't count any more. Tried by force, with the developer tools: no answer after 60 seconds, and the next opening worked. A browser doesn't do that by itself while the worker has something to finish, up to its own limit of some minutes.
- A device still on 1.1.0 or 1.2.0 can spoil its copy one last time, as its own worker is in charge until this one arrives (BUG-142). It opens as soon as the website is well.
- A page in place of the app that names no script, such as a notice of the website, is shown as it is and not kept.

Tests: the three sections with "(BUG-142" in `tests/release.test.ts`, and `e2e/journeys/update.spec.ts` with the website down, without its scripts, with scripts that break off, that never come or that don't say they are scripts, and with the page as plain text. In the journeys "without a connection" now cuts off the app's own website too: after a restart the browser was offline for the page and not for the app's worker, so a journey could open the app from the website and call it offline.

### BUG-154. An entry in another currency than its account counts with its bare number

Area: Accounts, balances, merge. Severity: Medium. Confidence: Confirmed in the browser. Effort: S to M. Fix risk: Low (nothing is converted). Worth fixing: Yes.

- **Performance and storage.** With 200,000 entries about 2 ms more in a merge and 3 ms in the balance check (measured in Node). Only when an account differs in its currency, 0.1 s more after each choice in the dialog, to find the entries to name. Nothing stored, and no balance changes.

**What happens.** An account's balance adds up the amounts of its entries and takes each one to be in the account's currency. An entry can be in another one, though. The balance then counts 1,200 rupees as 1,200 dollars, and nothing says so.

**Steps.** Two devices have an account in rupees that has no entries yet. Both are offline. On one, add an expense of 1,200 rupees to it. On the other, change the account's currency to dollars, which is allowed while it is empty. Connect both and merge.

**Expected vs actual.** Expected: the account is down by 15 dollars (at 80 rupees a dollar), or the merge asks. Actual: it is down by 1,200 dollars.

**How likely.** Rare: only when an account that has just been made gets another currency on one device while the other one already uses it.

**Where.** `accountTxnDelta` in `P/domain/networth.ts:76` and `accountBalancesByPerson` at `145` use `t.amount` as it is. Only what a transfer brings to its second account is converted (`transferCredit` at `40`).

**Suggested fix.** Convert such an amount at the rate of its day, as for a transfer between two currencies, and name the entry in the balance check. Or let the merge ask about it, as it does when both devices changed one record.

**Effort and risk.** S to M. Every balance goes through this code, so the figures of everybody else must stay the same to the cent.

**Stored data.** None. Since the fix of BUG-132 the entry's form shows it as what it is, and opened and saved it counts by the rate.

**Status. Partly fixed** (2026-12-27): such an entry is named, not converted. Its number and its currency stay what they are, so every balance is the one that v1.2.0 shows.

- The merge dialog names each one before Merge is pressed: which entry, on which account, how its number counts ("Shoes on Dec 15, 2026, Spare: ₹1,200 counts as $1,200."), and what to do. It follows the choices. A line beside the count of the differences, which is always in sight, says how many there are, and the message after the merge names them again. What arrived on a transfer is named here only, as nothing else tells which currency it is in.
- The Dashboard names them under Net worth, with the same words, and Correct balance says it for its account.
- What to do begins with the balance: if it is what the bank shows, there is nothing to do. It can be right with such an entry. A person may have used Correct balance in an earlier version, or the numbers are the ones of the bank's file. Opened and saved, 80,000 rupees that a correction had made up for would then change the balance from 1,000 to -78,000. Only if the balance isn't what the bank shows, open the entry, set its amount in the account's currency to what the bank shows, and save it. That one figure decides the balance. The form works it out by the rate, 64,000 for a row of 800 from the bank's file, so it is wrong there until it is typed over. For what arrived on a transfer the field to change is "Amount received".
- A balance correction is to be left as it is, as it was made for the numbers as they count. A card's automatic payment can't be opened. For both the way is Correct balance.
- When two devices imported the same file of a bank while they had its account in two currencies, each row is there twice, as 800 rupees and as 800 dollars. v1.2.0 asks about every row, with the one that was imported later chosen. Now nothing is asked, and the row is in the currency that the account has after the merge. The number is the same on both, so no balance depends on it. When a person changed one of the two, the merge asks as before.

**Tried and given up: the merge converts the entry once and saves that.** 1,200 rupees became 15 dollars, which is right when a person typed rupees. But a device that had a rupee account in dollars has numbers of the bank in it that are rupees already. A balance that a person had set to the bank's 10,000 came out as 800,000 when one device had imported the bank's file, and as 866,360 when both had. With a rule that leaves the rows of a file alone it was right until one cash entry was typed beside them, and then it was -29,500. The cause can't be fixed by another rule: the merge can't know whether 40 in an account that showed dollars were dollars or the bank's rupees, as no record says so.

Left:
- The balance goes on counting the bare number. Whether that is right only the person can tell, by what the bank shows. If it isn't, it stays wrong until they have put it right.
- Later, needs the owner's OK: the merge could ask once for each account ("Were these amounts in dollars?") and convert by the answer. That stores nothing new.
- The Dashboard goes on naming such an entry when the balance is right, and says that there is nothing to do then. Nothing in the records tells that it is right.
- What arrived on a transfer into an account that got another currency before this version can't be told from a right amount, so it isn't named. Open such a transfer and type what arrived.
- An account's opening balance keeps its number when the account's currency changes on another device, and so does the money of an investment that uses it as its cash account. Neither is named.
- A folder in the oldest encryption format is combined without a dialog when it is upgraded. The Dashboard names the entries afterwards. The same goes for a merge on a device with an older version.

Tests: the journeys "an entry whose account got another currency on another device", "a bank's file on two devices that have its account in two currencies, and the balance set to what the bank shows" and "an entry that the release before left in another currency than its account" (`e2e/journeys/everyday.spec.ts`), "a card's automatic payment that the release before left in another currency than the account" (`e2e/journeys/cards.spec.ts`), and `tests/other-currency.test.ts`, sections [154].

### BUG-155. After an older backup is restored, the other device's merge deletes a deposit's payout but keeps the deposit ended, so its money is nowhere

Area: Sync, restore. Severity: High. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Medium. Worth fixing: Yes.

- **Performance and storage.** At a restore, one comparison of the backup with what is there: with 200,000 entries about 0.6 s more when nothing differs and 1.1 s when all of them do, where the whole restore took 2.2 s (the middle of six runs each in Node, on a busy machine). With 50,000 values typed by hand among them, all changed, about the same. Nothing when the app opens, at a change or at a sync, and no request more. A record that the restore changes back gets a new edit time in a field that is there already: up to 38 bytes if it had none, else nothing. A value of an investment that a restore changes back or brings back gets a note of 70 bytes as well, or 45 when it had no edit time in the backup, as a fetched price. Those are kept, one a day: an investment with three years of them that was deleted, and comes back with a restore, gets about 1,100 notes, some 49 kB before packing. With 200,000 entries that all had one the snapshot was as large as before, to the byte. The owner agreed.

**What happens.** A restore remembers every record that it removes as deleted (BUG-04), so the other device's merge suggests to delete it there too. A record that it only changes back keeps the edit time from the backup. The other device's copy is newer then, and the merge starts on that one. A paid out deposit is both: the bank entry and the sale go, and the deposit itself stays "ended".

**Steps.** Two devices with 1,000 in the bank and a deposit of 120,000. Download a backup on the phone. Record the payout of 121,223 on the phone and let both devices sync. Restore the backup on the phone and let it sync. Merge on the laptop with everything as ticked.

**Expected vs actual.** Expected: the deposit runs again on both, as in the backup. Actual: the bank has 1,000 and the deposit is ended with no sale, so 121,223 is missing from net worth. The phone is then offered this by the laptop's snapshot, and after loading it has the same. It is so with a renewal too (the new deposit goes, the old one stays ended), and also when the laptop has no change of its own.

**More of the same.** Every record that was changed after the backup is concerned. An account whose opening balance was corrected from 1,000 to 9,999 after the backup is back at 9,999 on both devices after the merge, though the phone's restore had put it at 1,000.

**How likely.** It takes two devices, a restore of a backup that is older than the payout, and a merge with the choices as they are. The dialog lists the deposit under "Differences", and its figures show that net worth goes down. A restore is what people do when something went wrong, and then they expect it to hold. The deposit is listed under "Review" on Investments afterwards, which adds only the sale: the bank entry has to be typed.

**Where.** `P/state/store.ts:2706` (`recordRemoved` in `applyDocument`) goes through the records that the restore removes, and not through those that it changes. `revivedOver` (`2805`, called at `2679`) gives a new edit time only to a record that this device had deleted. `src/lib/sync/merge.ts:301` then takes the later edit.

**Suggested fix.** In a restore, give each record that is there now with other content, and whose edit time isn't earlier than the backup's, the time of the restore (`revived` does that already, for a record brought back over a deletion). A restore is a decision made now, so the merge elsewhere then starts on the restored copy and still asks. Tried in a copy of the code: the payout, the renewal and the account are as in the backup on both devices, and the tests of the store, Google, backups, merges and deletions pass.

**Effort and risk.** S to M. Medium: what the app writes by itself (prices, rows from a file, see `writtenByApp`) must not read as an edit, or a restored old price wins over a newer one of the other device. The trial didn't leave these out. An edit that the other device made before the restore and hadn't sent is no longer the suggested copy, but the merge still asks about it.

**Stored data.** No new field and nothing to convert. Deposits that ended this way stay so: record the sale with "Review" and type the bank entry, or restore again after the fix.

**Not from BUG-130.** Seen on the code before that fix, with random ids, and it is the same after it.

**Status. Fixed** (2026-12-27). A restore gives a record that it changes back the time of the restore, when the copy that was there would otherwise count as the newer one. The merge on the other device then starts on the backup's copy, still asks, and "Undo merge" there brings back what it had. A device with nothing unsent is shown what would change and can load it, like any other change. An edit made on that device after the restore wins as before. The same backup restored twice holds as after the first time. What the app writes by itself doesn't read as a person's edit:

- A fetched price and a wallet's value keep the time from the backup, and so does a card's automatic payment, which each device works out again. A restored price doesn't win over one that the other device fetched. When a person typed over the price since, it is a record like any other: the trades of that investment go back too, and the price has to go with them.
- A record that only the app changed since the backup (a balance correction in its new form, an entry that an undone import put back) is marked as written by the app at the time of the restore. It is the newer one of the two, and a person's later edit on another device still counts for more. A typed value that gets the note described below is the exception: it reads as a person's edit. One that an undone import put back reads as an edit made just after that undo.
- Rows of a file that nobody changed are the same on both, so nothing is written. One that was corrected by hand after the backup is a record like any other.
- A value typed by hand counts only until a purchase or sale is entered after it, whatever the date of that. The figures go by the time at which the value was saved, and with the time of the restore it would seem to know of a purchase that it doesn't know. So the time from the backup is noted next to the new one, and the figures go by that. Every value that the restore gives a new time gets the note, also where the backup has no such purchase: it can be on the other device, and come with the merge. So does one that was deleted after the backup, which showed up as a value of all units before. Once the value is saved again, the note no longer counts.
- Exchange rates, settings and the list of imports are each device's own and in no merge.

Left:

- A price typed over by hand on the device that restores, which the other device never got, while that one fetched the price of the same day again: the merge asks, and starts on the restored price of that day.
- A device on version 1.1.0 or 1.2.0 doesn't read that note. Its merge starts on the restored value too, but it shows the value where this version shows a dash: for 10 units with a value of 1,000 and 5 more that were entered later, it says that the 15 are worth 1,000. Typing a value there or updating the app puts it right.
- A merge in which a person keeps a typed value that the other device deleted gave it the time of the merge, without a note, so there it counted for a purchase entered after it. Since the fix of BUG-148 it no longer does.
- A backup of another device that has a record in a later state than this one: it keeps its own time and not that of the restore. A record that isn't here at all does too. A deletion or an edit on a third device that came after that time then wins, and the merge asks. Otherwise a new device that starts from an old backup would win over everything that was changed since. Since the fix of BUG-174 such a record gets the time of the restore when the copy here was written later. That is for deletions only: beside an edit it counts for what it did. A typed value is the exception, as its note makes the time of the restore count as an edit. So there the restored value wins over an edit made on another device before the restore, where 1.5.0 suggested that edit when the app had written the value here again. The merge asks.
- With a clock that is more than a day wrong the merge can't compare the times, and starts on the copy of the device it runs on, as for any edit. With one that is wrong by less, for example by 5 or 20 hours, it takes the times as they are, so it can start on the wrong copy when both devices changed a record within that time. It asks each time.
- The merge calls the time of the restore "Edited", and a value typed for what a sale left can read "(edited since)" in the question before that sale is deleted.
- An import that version 1.1.0 made, undone after a restore that changed back an account, category, person or investment which that import had created: it stays, and the app says that you changed it. That version kept no copy of what an import created, so the undo goes by the edit time. It can be deleted by hand.
- Two rows of a file that were both changed back in one restore have one time, so "entries that may be there twice" takes them for rows of one import and doesn't list them.
- Deposits that ended this way before the fix stay so, see "Stored data".

Tests: "[two devices] a restored backup holds on the other device too" in `tests/two-devices.test.ts` (payout, renewal, opening balance, an entry that both changed, a fetched price, one that was deleted and restored twice, one typed over by hand in both directions, a typed value with a later purchase in four forms and with one that only the other device has in three, one that the restore doesn't change, "Undo merge"), three sections with BUG-155 in `tests/deletions.test.ts` (which time a record gets, wrong clocks, what a holding shows after a restore, and what the app writes by itself), backups made and restored at random in `tests/crash/random.test.ts`, and the journeys "a tablet that was away for months, and one payout recorded on two devices" and "two devices that were offline are combined" in `e2e/journeys/sync.spec.ts` and "backups taken, refused and restored" in `e2e/journeys/backup.spec.ts`.

### BUG-156. The second press of a double one confirms or deletes what comes up under it

Area: Restore, investments, Manage. Severity: High. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

- **Performance and storage.** Approved, as everybody sees it: a button is off for the first second. One timer and one more render for each window that opens, in a form one listener too, and the same for each change of an investment's list of trades, for each visit to Manage and for each window that opens or closes there. With a backup of 200,000 entries the question of a restore comes up after 1.2 s, as before, and can be answered 1.02 s later (measured in a browser). Nothing stored and no request.

**What happens.** A press opens or closes a window, or takes a line out of a list, and a button that changes data comes up in the same place. The second press of a double one hits it, before anybody has read what it says. The worst first:
1. "Decrypt & restore", then "Replace with this backup": everything added since that backup is gone. The question that names what goes was on the screen for a moment only.
2. "remove" on a trade in an investment: another line takes its place, and the second press removes that trade too. Save in the form of a trade does the same: the form closes over the list, and the second press can hit "remove" there.
3. "Record maturity" on the dashboard, then "Settle": the deposit is settled with the figures and the account that the form suggests.
4. "Review" of a settled deposit whose last sale isn't marked as its settlement, then "Mark as settlement".
5. "delete" in Manage, then Delete: a category or a person that nothing uses is gone.

Less harm: Save of an account or a person can hit "archive" on the page behind it, at 667x375, in both versions. So can "Cancel" of the question that "delete" or "merge" asks there, at 360x640, and its × at 667x375. So can "Not now" or an answer to "Do you owe this?" in Manage, at 390x844 and 412x915. "unarchive" takes it back, but not a payment that a card's auto-pay would have recorded meanwhile.

**Steps.** Press twice in the same spot, up to a second apart.
1. On a phone: 50,000 in the bank and a backup with a password. "Require password again", and add three entries. "Restore from file", type the password, tap "Decrypt & restore" twice.
2. On a phone: a fund with 10 units bought at 100, 5 bought at 130 and 4 sold at 150. Open it and tap "remove" on the second buy twice.

**Expected vs actual.** Expected: the second press does nothing. Actual:
1. No entry is left, and the balance is 50,000 again.
2. The buy and the sale are both gone: 10 units instead of 6.

**In which windows.** Tried 150 and 500 ms apart in v1.2.0 and in the version after it, at 21 sizes: phones upright (360x740 to 412x915, and 390x664) and sideways (667x375 to 915x412), tablets (768x1024 to 1024x1366), and a mouse in windows from 1280x480 to 2560x1300. Both versions do the same, but for a trade or a deposit more or less that it takes under 2 and 3.
1. On all phones held upright. Nowhere else, as the question comes up higher than the button there.
2. "remove": at every size, with a list that fills the window: tried from 390x844 to 2560x1300, with 48 to 62 trades. On phones and in windows up to 720 high a short list is enough. In taller ones a short list moves by half a line, and the second press opens another trade, which does no harm. Save in the form of a trade: at every size, as soon as the list is long enough for a "remove" to lie under Save: from 1 trade on a phone held sideways and at 1280x480, 2 or 3 in larger windows and on tablets, and 4 to 10 on a phone held upright. Those numbers are from the places on the screen at 15 of the sizes. Pressed for real, it removed another trade at 390x664, 844x390 and 1280x720 in both versions.
3. On a phone held sideways from the first or second deposit that is due. On a computer from the third at 1280x480, the fifth at 1280x585, the seventh at 1280x720 and the ninth to thirteenth in larger windows, and on a tablet from the tenth. The strip where it happens is 14 to 62 px wide. Never on a phone held upright.
4. On phones held upright, for the lowest of three such deposits. Tried at 360x640, 390x844 and 412x915, 150 ms apart.
5. On phones held upright, on a strip about 15 px high, for the lines that can be scrolled down to there. For an account with a balance Archive comes up in that place, which can be taken back.

**How likely.** The first needs a double tap at a moment when people are nervous and wait for the app. A double tap on "remove" is an ordinary slip. Neither is seen: only a line is missing. The fourth needs a deposit that an older version of the app edited.

**What brings it back.** There is no Undo for any of them ("Undo merge" is for a merge only). A backup from just before does. So does another device that hasn't taken the change in yet: download a backup there first, and restore it here. With Drive the change is sent after about 4 seconds, but the other device asks before it loses a record.
1. Without either, the entries are lost. Rows from a file can be imported again.
2. A trade can be typed again by somebody who knows what it was, or imported again if it came from a file.
3. A deposit that was settled too early can't be opened again by hand: without its sale it still says "Settled" and counts for nothing, so it has to be deleted and entered again. Wrong figures can be put right: with the sale removed, "Review" in Investments records it again with another date and amount, and the entry in the bank can be corrected.
4. The same way: remove the sale, and "Review" records the right one.
5. The name can be typed again.

**Where.**
1. `P/ui/DiffModal.tsx:566`, opened by the button in `P/ui/Settings.tsx:829`.
2. `P/ui/Investments.tsx:2309`, and `removeEvent` at `2120`.
3. `P/ui/SettleFd.tsx:583`, opened in `P/ui/Dashboard.tsx:384`.
4. `P/ui/SettleFd.tsx:765`, opened at `639`.
5. `P/ui/Accounts.tsx:517`, opened at `249` and `270`.

The same happened in v1.2.0 with an entry in Transactions (Delete), a trade in an investment (Delete and Save) and "Review" of a settled deposit without a sale ("Add sale"). The row of buttons that came with BUG-133 would have brought these to more window sizes, so they were fixed together with it.

**Suggested fix.** What those three use: `useTooSoon` (`P/ui/use-too-soon.ts`) keeps a button off for the first second, in a form only until something is typed. Two or three lines each for 1, 3, 4 and 5. For 2 the hook also has to start again when the list of trades changes: five lines in the hook and two at "remove". About 16 lines in all. Somebody who is quick on purpose has to press again: a press in the first second does nothing, and trades can be removed one a second. Tried in a copy of the code: none of the five happens any more, and all journeys pass.

**Effort and risk.** S. Low: no figure and no record changes, only when a button can be pressed.

**Stored data.** None. What was lost this way before stays lost.

**Status. Fixed** (2026-12-27). All five, and "archive" behind a window in Manage: the button stays off for the first second. For 1 that is the window that shows what changes, so "Load this snapshot" from Drive waits as well. In the list of trades the second starts again when a trade comes or goes, and when a form over the list opens or closes; in Manage when any window does, the question "Do you owe this?" included (`since` in `P/ui/use-too-soon.ts`). That holds for one that is there for less than a second too, such as a form opened by mistake and closed at once with a double press on ×. A change in another tab that doesn't touch these trades keeps nothing waiting. On a slow phone the wait of the step before could end just as a new step came up, and turned its buttons on after 0.02 s (seen in an import, before a release had it): each wait now starts before the browser does anything else. Somebody who removes several trades on purpose sees every "remove" turn lighter for a second after each: three in a row took 3.0 s. More places of the same kind are in BUG-163, BUG-166 to BUG-169, BUG-172 and BUG-173. Tests: the step with "Replace with this backup" in "a wrong date, wrong rates and a browser whose data is cleared" (`e2e/journeys/trouble.spec.ts`), 'a double press on "remove", or on Save or the × over it, takes one trade out at the most', 'a double press on "Record maturity" opens it, and doesn't settle it' and "a sale typed by hand, and a double press on its review" (`e2e/journeys/investments.spec.ts`), "nor does one in Manage delete what nothing uses, or archive what comes up behind a window" (`e2e/journeys/everyday.spec.ts`), and for the slow phone "a bank's file with everything at once" (`e2e/journeys/import.spec.ts`).

### BUG-157. Undoing an import that two devices made says "you changed them" about records nobody changed, and leaves them there

Area: Import, undo, sync. Severity: Low. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None: one field less is compared, at an undo only. An undo of 10,000 rows and 5,000 people takes 21 ms, and 23 ms before. Nothing stored, and other versions are not affected.

**What happens.** Two offline devices import the same file and are combined. Every record is there once, as it should be. An undo on the device whose copies the merge didn't keep takes out the rows, but not the investments, accounts, people and categories that the import created. It says that they were changed after the import. On the other device the same undo takes everything out.

**Steps.** Two devices, both offline. On both import the same broker file with four new investments: Gamma Tech, Beta Fund, Green Bond 2031 and Delta Gold. Type a value for Gamma Tech on the phone and one for Green Bond on the laptop. Combine on the laptop, load on the phone, and undo the import on the phone.

**Expected vs actual.** Expected: Delta Gold and Beta Fund go, and the two with a typed value stay, because something else still uses them. Actual: all four stay, with "Kept “Gamma Tech”, “Beta Fund”, “Green Bond 2031” and “Delta Gold”: you changed them after the import." With a bank file that brings a bank, a person and four categories, all six stay in the same way. In v1.2.0 too.

**Can a total be wrong?** Not by this alone. A new account has no opening balance, so without its rows it is at 0, and a person or a category has no money of its own. An investment loses its trades and the prices the app fetched for it, so it has no value. It is wrong together with BUG-160: when a second, longer file was imported after the first and both are undone, the older one first, the last live price stays and counts, although nobody edited anything. With 1,250 dollars in the bank: both devices import the same file with 2 coins of 40 dollars and combine, the phone gets their price, imports a longer file with a third coin, refreshes, and undoes the older file and then the longer one. Net worth is $1,330 instead of $1,250.

**How likely.** Rare. It takes the same file on two devices before they sync, and then an undo.

**Where.** `P/domain/import/undo.ts:98`, `NOT_AN_EDIT`, used by `edited` at `109`. It compares a record with the copy that this device's import kept. Their `author` ("app" and a time, from `writtenByApp` in `src/lib/sync/merge.ts:243`) is another one when the merge kept the other device's copy, and that counts as an edit.

**Suggested fix.** Leave `author` out of that comparison too. Tried in a copy of the code: everything goes on both devices, and the unit tests of imports, their undo and the store pass.

**Effort and risk.** S. Low: a change by a person changes another field as well.

**Stored data.** None. What was left behind can be deleted by hand.

**Status. Fixed** (2026-12-27). `author` is left out of the comparison. An undo on either device now takes out what the import created, also when a merge kept the other device's copy of it. What a person changed on one of the two devices stays, as before, also when it was saved at the very time that the merge wrote: a change differs in what was changed, not only in its time. Together with BUG-160 the steps above end at $1,250, and the coin is gone. Each of the two fixes alone gives that figure, but only this one takes the coin away. Left: what an import of v1.1.0 created goes by the times only, as v1.1.0 kept no copy of it, so after such a merge it can still stay. A device on v1.1.0 or v1.2.0 goes on leaving these records there when the undo is done on it. Tests: "[undo] BUG-157" in `tests/import-undo.test.ts` (an investment, an account, a person and categories, on both devices, and a change on each of them) and "a broker's file read on two devices that were offline, and undone on one of them" in `e2e/journeys/broker.spec.ts`, which ends with the steps above.

### BUG-158. A bank file whose date column has an unusual name loses its Dr/Cr column when the app guesses the columns

Area: Import. Severity: Low. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low to Medium (which columns are guessed). Worth fixing: Yes.

- **Performance and storage.** Nothing anybody notices: the columns are looked through once more for each file, and only when no heading is known as the date. With 10,000 rows it takes 4 to 5 ms, 1.5 ms more than before. Nothing stored.

**What happens.** When no heading has a word for a date and there is one amount column, the app guesses from the cells alone. That finds the date, the amount and the text, and drops what it had recognised by name: the Dr/Cr column, the currency and the balance.

**Steps.** Import this into an account in dollars: the headings `Posted;Details;Amount;Dr/Cr`, and the rows `11/13/2026;PAYROLL;2,500.00;Cr`, `11/30/2026;BOOKS, ONLINE;40.25;Dr` and `12/02/2026;COFFEE;4.50;Dr`.

**Expected vs actual.** Expected: 2,500 in and 44.75 out. Actual: "Not used: Dr/Cr", and "Nothing in the file says for sure which way its rows went, so one answer sets it for all of them." Either answer is wrong for some of the rows. In v1.2.0 too.

**How likely.** Uncommon: it takes such a heading and a single amount column. The review shows the totals before anything is saved, and with the column chosen by hand the import is right.

**Where.** `P/domain/import/layout.ts:154`, `guessTransactionColumns`: it returns `guessByCells(file.table)` when neither a date nor a debit column was found by name. The single amount column is only looked for after that.

**Suggested fix.** When the file has headings, keep what was found by name and take from the cells only what is missing. Tried in a copy of the code: the review shows 2,500 in and 44.75 out for the steps above without asking which way the rows went, and the unit tests of imports pass.

**Effort and risk.** S. Low to Medium: the guess changes for files where the app knows some of the headings and not the one of the date.

**Stored data.** None.

**Status. Fixed** (2026-12-27). When a file has headings and none of them is known as the date or as money out, the date still comes from the cells. The names of the other columns count only when it is certain which one is the amount. Else the app does what v1.2.0 does: it goes by the cells alone and asks. It is certain in two cases. Every column with digits in most of its cells is looked at, except dates and a column that is called nothing but a balance:

1. There is only one such column.
2. The others are called a number or a reference of something ("Cheque No", "Reference"), and this one is called nothing but the amount: "Amount", "Amt" or "Transaction amount", also with a currency or with "Dr/Cr".

Then the type (Dr/Cr), the balance, the currency, the status, the account, the category and the person keep their columns, and the note is the longest text that is none of these. The file above comes in as 2,500 in and 44.75 out without a question, also with a running balance or the bank's own number before the amount.

**Compared with v1.2.0.** In runs over 148,000 random files, with headings like "Amount in local currency", "Total incl. tax" or "Amount due", no file that has an amount goes on with a wrong one that was right or asked about, and none asks that went on right. Of 829 files in the unit tests and the journeys only the five written for this bug get another guess. With the date renamed to "Posted" in 816 of them, 179 do, each with the same amount as before.

**Left.** With a fee, points or a second amount beside the amount the app asks, as before, and the amount it shows then can be the wrong one: the column has to be picked. A file without any amount, whose only column with digits is another figure (`Posted,Text,Points,Dr/Cr`, or "Units" or "Branch code" in its place), goes on with that column and asks nothing. v1.2.0 takes the same column, but asks first which way the rows went. `Fecha,Saldo,Merchant,Af Bij,Bedrag` with "9032.25 Cr" in the cells of Saldo takes that balance as the amount and asks nothing, as v1.2.0 does. A column "Credit" without one for money out isn't used as a pair. Tests: "[file] which column is which" in `tests/import-files.test.ts` and "files as banks and cards write them, and files that can't be used" in `e2e/journeys/import.spec.ts`.

### BUG-159. The first refresh of a wallet doesn't say that Kamino answered with an error

Area: Wallets. Severity: Low. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None. Read in the code, not measured.

**What happens.** A service can say that it failed in an answer that looks like a good one. The app takes such an answer of Kamino for a wallet with nothing there. When the app has no Kamino holding for this wallet yet, the refresh says nothing, and the total is too low.

**Steps.** A Solana wallet with 10 SOL at $100, and $700 at Kamino after its loan. Kamino answers `{"error": "Internal server error"}` with status 200. Refresh for the first time.

**Expected vs actual.** Expected: "Kamino unavailable", as after an answer with status 503. Actual: "Updated 1", with SOL as the only new holding: $1,000, and not a word about the $700. The next good refresh adds it. A Kamino holding that is there already keeps its value, and the app says that it couldn't be read. In v1.2.0 too.

**The same with Jupiter's prices.** Jupiter answers the question about prices with an error and status 200. Expected: "token prices unavailable", as after status 503. Actual: every coin of the wallet has "no price", as if Jupiter knew none, and nothing says that the service had a problem. No value is wrong: each stays as it was.

**How likely.** Not known: nobody has seen the real service answer this way.

**Where.** `P/services/solana-service.ts:259`, `parseKamino`: an answer without `sections` is read as one with no sections in it. For the prices `readPrices` at `136`: any object is a list of prices, and one without prices in it knows none.

**Suggested fix.** Refuse an answer without `sections`, as one that isn't an object is refused two lines above. The refresh then says "Kamino unavailable" (`370`). Look first at what the real service answers for a wallet that has nothing there: if that has no `sections` either, everybody without Kamino would get the message. Tried in a copy of the code: the message is there, and the unit tests of wallets pass. For the prices: refuse an answer in which nothing has the form of a price, but first look at what the real service answers for coins that it doesn't know, as that can be an empty object. Not tried.

**Effort and risk.** S. Low after that look.

**Stored data.** None.

**Test.** `untilFixed("BUG-159", ...)`, twice, in `e2e/journeys/wallets.spec.ts`, "the services fail in several ways, and two devices read the same wallets on one day".

### BUG-160. An investment whose last trade is taken out keeps its last live price and goes on counting

Area: Investments, live prices, import undo. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low (only figures that are wrong today change). Worth fixing: Yes.

- **Performance and storage.** Not measurable: the value of 2,000 investments with 200,000 entries takes 7 ms, before and after. The entries of an investment are looked through once more only when its last value is a live price. Nothing stored. The net worth of those affected goes down at the update, and a device on an older version goes on showing the old one.

**What happens.** A value from a live price is worked out as the units held now times that price. With the last buy taken out there are no units to work it out from, and the app then shows the amount that was saved with the price. So an investment that holds nothing is worth what it was when a price was last saved, for all the units held then. The next refresh skips it ("units not tracked") and changes nothing.

**Steps.** 100,000 rupees in the bank. Add 2 Bitcoin with a price from CoinGecko, at 40 dollars each and 80 rupees a dollar: worth 6,400. Open it and tap "remove" on its only entry.

**Expected vs actual.** Expected: no value, and a net worth of $1,250. Actual: 6,400 and $1,330, also after a reload. In v1.2.0 too. When the money for it went through an account it is back there, so it counts twice: with one more coin bought today for 3,000 through the bank, net worth is $1,333. Without the older entry the investment is worth 3,200, and without the newer one it is 9,600 again, and net worth $1,370 instead of $1,250.

**The same after an undo.**
- An investment that was there before the file, without entries of its own: import trades for it, refresh, undo.
- An investment that a file created and a person changed since, for example to say where its price comes from: import a longer file too, refresh, and undo the older file and then the newer one. The other way round is right.

An undo takes the price along only when the import that is undone created the investment. With BUG-157 it happens without any change by a person, after the same file was imported on two devices.

**How likely.** Not often: most people delete the investment and not its last trade. The window shows "Invested ₹0.00" next to the value, and nothing says that it is wrong.

**Where.** `P/domain/holdings.ts:104`, the end of `currentHoldingValue`. For the undo also `P/domain/import/undo.ts:631`.

**Suggested fix.** In `currentHoldingValue`: a value with a live price in it (`isPricedMark`), on an investment with no buy, sale, opening or adjustment, is no value. One line, which also puts right what is stored already. Tried in a copy of the code: the undo cases and a buy removed by hand are right, and the unit tests of holdings, prices, wallets, accounts, the store and the undo of imports pass.

**Effort and risk.** S. Low. Values typed by hand and those of wallets are to stay as they are.

**Stored data.** No new field and nothing to convert. Until it is fixed: remove the value in the investment's history, or delete the investment.

**Status. Fixed** (2026-12-27). A live price counts only while there is a buy, a sale, an opening or an adjustment that it can be for. Without one the investment has no value, and its card and its window say: "The price of Dec 15, 2026 doesn't count, as no buy or starting position is left. Add what you hold, or a new value." Net worth, returns, the question before a deletion, the figures of a merge and what the retirement calculator takes over all go by the same value. The price stays in the history, and a new buy makes it count again. What was stored this way before is right at the update. The same price no longer earns interest when the investment was made a fixed deposit since. Old and new code gave the same for 900,000 random histories and 2,250 households, but for investments with a price and none of these entries: there net worth differs by exactly that price. A value typed by hand, a value read from a wallet and one that was kept stay as they are. Left, as before: with only a sale or only an adjustment left the saved amount still counts (after a sale the card says that more was sold than held), and so does a buy without a quantity. A value typed before the price doesn't come back by itself: see BUG-164. Tests: "[values] BUG-160" in `tests/holding-values.test.ts`, "a fund and a coin: bought, sold and priced" in `e2e/journeys/investments.spec.ts`, and both journeys in `e2e/journeys/broker.spec.ts`.

### BUG-161. The app goes on asking about coins of a wallet that it has just found, when they have no price

Area: Wallets, messages. Severity: Medium. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None. Read in the code, not measured.

**What happens.** When a wallet is read and a coin isn't in the answer, the app asks whether it is gone. The question goes away once the coin is read again. When the next refresh finds the coin but nobody has a price for it, the coin counts as not read, so the question stays. The page then says two things about one coin: "no price for 10 SOL" and "not found in the wallet".

**Steps.** A Solana wallet with 10 SOL at $100 and 40 USDC: $1,040. Refresh. Refresh again while the Solana service answers that the wallet has nothing: the app asks about 2 holdings, $1,040. Refresh again while the Solana service is right and Jupiter's prices are down.

**Expected vs actual.** Expected: both coins were found, so nothing is asked about them, and the page says only that there is no price. Actual: "SOL · Sol Wallet: no price for 10 SOL", and below it "Sol Wallet 2 holdings, $1,040, not found in the wallet." Whoever answers "All gone" has a net worth of $0. In v1.2.0 too.

**Can a total be wrong?** Only after that answer. The next refresh that has a price puts it back and says so: "is in the wallet again, so it counts as $1,000.00 again". Until then the money is missing. For a coin that nobody has a price for any more that is until somebody types a value.

**How likely.** Rare. It takes two different failures one after the other, and an answer that isn't true. The question itself says that a service can answer only in part, and to look at the wallet when unsure.

**Where.** `P/ui/price-news.ts:151`, `afterRun`: it forgets what is missing only for the holdings in `run.checked`. `runOutcome` in `P/ui/price-refresh.ts:55` puts a coin that was found without a price into `failed`, next to those that couldn't be read at all.

**Suggested fix.** Let the plan say which skipped holdings were in the answer (`P/domain/wallets.ts:527`, where "no price for" is written), hand their ids through `runOutcome`, and drop them from `missing` in `afterRun`. The reason "no price" stays on them. A holding whose service couldn't be read has to go on being asked about, as today. Not tried.

**Effort and risk.** S. Low.

**Stored data.** None. The list of what is missing is kept on each device only.

**Test.** `untilFixed("BUG-161", ...)` in `e2e/journeys/wallets.spec.ts`, "the services fail in several ways, and two devices read the same wallets on one day".

### BUG-162. Two devices take turns in changing a card's automatic payment, without end

Area: Accounts, card auto-pay, sync. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S to M. Fix risk: Medium (a recorded payment can change once). Worth fixing: Yes.

- **Performance and storage.** About 4 ms more with 200,000 entries each time the card payments are looked at, which is at every opening and after every change (measured in Node). One field of about 25 bytes on each transfer that lacked it, once. Fewer uploads: two devices sent a file each at every opening.

**What happens.** A transfer from an account in another currency into a card stores what arrived since that field exists. An older one has only the amount sent, and each device works out what arrived from its own exchange rates. The card's automatic payment is worked out from that too, and saved. So each device corrects the payment of the other one, and sends it.

**Steps.** A dollar card, paid automatically from a dollar account. A flight for 2,000 dollars, and a transfer of 100,000 rupees into the card from before what arrived was stored. One device has 80 rupees a dollar, the other one 84. Open the app on one, then on the other, and so on.

**Expected vs actual.** Expected: one payment of 750 dollars. Actual: 750, 809.52, 750, 809.52, a file sent each time, for as long as the two are used. The balance of the paying account changes with it. The same in v1.0.0, v1.1.0 and v1.2.0.

**How likely.** Rare: a card with automatic payments, paid in part from an account in another currency, with data from an early version, and two devices.

**Where.** `desiredAutopayTransfers` in `P/domain/autopay.ts` and `reconcileAutopay` in `P/state/store.ts`.

**Stored data.** The received amount is added to those transfers, see `docs/MIGRATION_HISTORY.md`.

**Status. Fixed** (2026-12-27). When the app works out a card's payments, it first saves what arrived on each such transfer, in the same write as the payment (`withArrived`). A merge does the same in its own write. The rate is that of the transfer's day, the one that the card's balance shows it with, so what the transfer brings to the card stays the same to the cent. The payment used today's rate until now, so where the two differ, a recorded payment changes once more, to what the card really owed. It counts as written by the app, so an amount that a person typed on another device wins. When both devices write it before they meet, the later one counts on both, with the payment that goes with it, and nobody is asked. Beside v1.1.0 and v1.2.0 it settles too: they use the saved amount.

Without a rate nothing is saved on the transfer, and the payments that are recorded for that card stay as they are until a device with a rate has saved it. The same goes for a transfer that is itself in another currency than its account (BUG-154): the payments follow again once it was opened and saved.

Left:
- A payment that falls due on a device without a rate is recorded as before, as if nothing had arrived. A device with a rate puts it right.
- Two devices that are both on an older version go on taking turns.
- What the app writes counts as newer than an older deletion. When a person deleted such a transfer on one device and hasn't sent that, and another one saves what arrived on it after that moment, the merge asks, and keeping it is chosen in advance. Nothing in the record tells this from an undone import, which means to bring the entry back. The dialog says that the app saved it and nobody edited it since.
- With one device on this version and two on v1.2.0, that can go round without end: one edited the transfer, one deleted it after that, and this version saved what arrived after the deletion. Picking the other answer once ends it. Three devices on this version settle by themselves. BUG-174 was the same through an import.

Tests: the journey "an old transfer from another currency into a card, on two devices with rates of their own" (`e2e/journeys/cards.spec.ts`), and `tests/other-currency.test.ts`, sections [162].

### BUG-163. A double press on "Check" also answers "Do you owe this?", and one on "Both are right" answers for the next pair too

Area: Cards and loans, import. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Approved, as everybody sees it: the same pause as in BUG-156, for both answers and for "Both are right". One timer and one more render each time the question opens, and each time the list of pairs changes. Nothing stored and no request.

**What happens.** The same as in BUG-156, in places that it doesn't cover:
1. "Check" beside a card or loan in Manage opens the question "Do you owe this?", and "Yes, I owe it" comes up in the same place. The second press answers it before anybody has read it: an opening amount of 500 becomes -500, and net worth goes down by 1,000. Or it hits "No, it's in my favour": no figure changes, and the app never asks about that card again.
2. "Both are right" in "Doubles from imports": the pair goes, the next one moves up, and the second press says that this one is right too. It isn't listed any more, so a real double stays and nobody is asked again.
3. "Import 4 transactions" on a phone: "Done" comes up in the same place, and the second press closes what the import says it did.

**Steps.** On a phone, 390x844, without a password for backups. Press twice in the same spot, up to a second apart.
1. A backup from an older version with a card saved with 500. In Manage, scroll until "Check" is where "Yes, I owe it" comes up, and tap it twice.
2. Import four rows from a bank's file and type the same four entries by hand. In Settings, tap "Look for doubles" and then "Both are right" twice.

**Expected vs actual.** Expected: the second press does nothing. Actual:
1. No question is left, the opening amount is -500, and a line says "Red Card now counts as money you owe. To change that, open the account in Manage."
2. Two of the four pairs are left, not three.

The same in v1.2.0.

**In which windows.** In the version before the fix, on phones held upright, on 36 to 44 of the 44 px that "Check" is high. "Yes, I owe it": in Manage at 360x640 and 390x844 with one such card, and at 412x915 from the third one on; on the Dashboard at 360x640 from the second one on, and at 390x844 for the fifth. "No, it's in my favour", with five cards: in Manage at 360x640 and 390x844, and on the Dashboard at 360x640. With a password for backups the bar above the page is gone and the list lies higher: in Manage at 390x844 "Yes" then took five cards. Never at 667x375, 844x390, 768x1024 or 1280x720. 2 and 3 were tried at 390x844 only.

**How likely.** Rare. The first needs a card or loan that an older version saved with a plain amount, and it is asked once for each. The second needs more than one pair, and is an ordinary slip there.

**What brings it back.**
1. The form of the account in Manage. For most people the answer was the right one anyway.
2. The double can be deleted in Transactions by somebody who sees it. Another device still lists the pair, unless both stand for the same row of a file.
3. Nothing is lost. "Import history" in Settings has the import and its undo.

**Where.** `OwedDialog` in `P/ui/OwedQuestion.tsx`, `ImportDoublesCard` in `P/ui/ImportDoubles.tsx`, and the last screen of `P/ui/ImportTransactions.tsx`.

**Suggested fix.** `useTooSoon` for "Yes, I owe it" and "No, it's in my favour", and for "Both are right" with the pairs that are shown as `since`. Two or three lines each. "Done" can stay as it is.

**Effort and risk.** S. Low: only when a button can be pressed changes.

**Stored data.** None. An answer that was given this way stays until somebody changes it.

**Status. Fixed** (2026-12-27). Both answers are off for the first second of the question, and "Both are right" for a second each time another set of pairs is shown, so also after "Look for doubles" and "Show 10 more". "Not now" and × work at once. Somebody who goes through many pairs answers one a second. 3 went with BUG-166. More places of the same kind are in BUG-166 to BUG-169, BUG-172 and BUG-173. Tests: "cards that an old version saved with a plain amount are asked about, and a double press answers nothing" (`e2e/journeys/backup.spec.ts`) and 'both are typed by hand as well: a double press on "Both are right" answers for one pair only' (`e2e/journeys/import.spec.ts`).

### BUG-164. A value typed before an import doesn't count again after that import is undone, when a live price was saved since

Area: Import undo, live prices. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: High without a note in the import's record, Medium with one. Worth fixing: Won't fix.

- **Performance and storage.** Nothing is built. The fourth way below would store about 40 bytes in the record of an import, for each investment that had a value and no trades when the import came. That record is on the device only. Counted from the code, not measured.

**What happens.** An investment has a value typed by hand and no entries. An import brings trades for it, and a refresh saves a live price. The undo takes the trades out. The price stays, as the import didn't bring it, and it is newer than the typed value. Since BUG-160 it doesn't count any more, but the typed value behind it isn't looked at either. So the investment has no value.

**Steps.** 80,000 rupees in the bank. Add Bitcoin with a price from CoinGecko and no quantity, and type a value of 5,000: net worth is $1,063. Import a broker's file with 2 Bitcoin for it, and refresh the next day, at 40 dollars each and 80 rupees a dollar: 6,400 and $1,080. Undo the import.

**Expected vs actual.** Before the import: 5,000 and $1,063. After the undo: "needs value", with the reason under it, and $1,000. Without the refresh it is 5,000 again. In v1.2.0 it was 6,400 and $1,080, which is BUG-160.

**How likely.** Rare: it takes a typed value, an import for the same investment, a refresh and an undo. The app says that a value is needed, and why. The typed one is still in the investment's history, to type again.

**Where.** `P/domain/holdings.ts:102`, `currentHoldingValue`: it stops at the last value when that is the price of nothing (`priceOfNothing`). `P/domain/import/undo.ts`, `planUndo`: it takes prices along only when the import created the investment.

**What was tried.** A typed value doesn't say what it was for. It can be for units that are gone since, and then it is as wrong as the price was. Four ways, in a copy of the code:

1. When no trade is left, take the last value that isn't a live price. Wrong when the value was typed for units that were bought by hand or imported before it, and those are taken out: $1,063 where $1,000 is right.
2. The undo takes out the prices saved since the import, when the value was typed before it. Wrong with two imports: a value typed for the units of the first counts after both are undone.
3. The same, only for investments that had a value and no trades when the import came, which the import notes. Wrong when such a value is itself left from units taken out earlier, and on two devices that import the same file with a value typed in between.
4. The same, but the note is the id of the value that counted when the import came. Right, or asking for a value, in all 12 cases that were tried, on one device and on two.

**Not part of this.** Without a refresh in between, a value typed for units that are taken out later goes on counting, in v1.2.0 too. The app takes it for the value of something without units, which is ordinary use.

**Stored data.** None. To count the value again, type it again.

**Status. Won't fix.** The simple ways counted money that isn't there. The one that is right stores about 40 bytes for each investment. The owner decided on 2026-12-27: after the undo the app asks for the value and shows no figure. The last step of the first journey in `e2e/journeys/broker.spec.ts` checks that, and "[values] BUG-160" in `tests/holding-values.test.ts` asks for no value for these records too. The journey goes red with 1 and with 2.

### BUG-165. Nothing on the screen says that a backup is being restored, or that it is done

Area: Restore, messages. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None. Read in the code, not measured.

**What happens.** After "Restore this backup" the question closes at once and the work starts. Nothing says that it is running, and nothing says that it is done. The buttons for sync are off meanwhile, and that is all there is to see. With much data the screen doesn't answer at all for some seconds.

**Steps.** Settings, "Restore from file", a backup with 200,000 entries, "Replace with this backup".

**Expected vs actual.** Expected: a line that says that the backup is being restored, and then that it was. Actual: the question closes and Settings looks as it did before. The longest time without an answer was 5.4 s, and 6.0 s with the fix of BUG-155, on a busy machine. A phone is slower. With a small backup it takes no time that one would notice, and still nothing says that it worked. In v1.2.0 too.

**How likely.** At every restore. The harm is small: somebody may think that it failed and restore again, or close the app in the middle. Closing it loses nothing, as the restore is one write that is done or not done.

**Where.** `P/ui/Settings.tsx:613`, `onConfirm`: it closes the question and then runs `p.apply()` under the label "apply", which nothing on the page shows.

**Suggested fix.** Keep the question open while it runs, with its buttons off and "Restoring..." on the one that was pressed, as the merge dialog does with its own. After it a message on the page, for example "Backup restored." The question must be on the screen before the work starts, as the page can't change during it.

**Effort and risk.** S. Low.

**Stored data.** None.

**Test.** None yet. It fits into `e2e/journeys/backup.spec.ts`, "backups taken, refused and restored".

### BUG-166. A double press on "Next" in an import leaves a row out, or answers a question, and one on "Import" can undo it at once

Area: Import. Severity: Medium. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Approved (the owner agreed, 2026-12-27), as everybody sees it: everything in an import's window but × is off for the first second of each step, and of the screen that says what it did. One timer and one more render for each step. Nothing stored and no request.

**What happens.** The same as in BUG-156, in the two imports. Each step opens at its top, so what comes up under "Next" is in the middle of the next one:
1. In the review of a bank or card file the second press unticks a row, or taps "Untick all", or answers "Should these rows change your balance?" with "No" or "Yes".
2. In the review of a broker's file it unticks a holding, or opens one of its lists.
3. After "Import" of a broker's file "Undo this import" comes up, and it asks nothing: the import is taken out again. After a bank's file it is "Done", which closes what the import says it did. On a tablet or a computer the window gets smaller, and the second press lands on the dark area around it, which closes it too. "Undo this import" goes with it, but Settings has it as well.

**Steps.** On a phone, 390x844: a file of City Bank with five rows, 121,999 in and 18,970.50 out. Press "Next" on "Columns" twice in the same spot, up to a second apart.

**Expected vs actual.** Expected: five rows, and money in 121,999 from 2 rows. Actual: "4 of 5 rows to import", money in 1,999 from 1 row. The salary of 120,000 is left out. The line that says so is above the list, and the list itself is further down.

**In which windows.** Real double presses, 300 to 900 ms apart; v1.2.0 does the same.
1. A row went out with 5 rows at 390x844, and with 28 at 390x844, 393x852, 412x915 and 430x932. "No, only in income and spending" was picked with 3 rows at 360x640. Only measured, and not tried: with 3 rows, a row lies there at 412x915, 768x1024 and 1280x720 too, "Yes, count them in the balance" at 667x375 and 844x390, and "Untick all" at 360x640 for a card.
2. Only measured: the tick of a holding at 390x844, 768x1024 and 1280x720, with 3 and 12 holdings.
3. On the left part of "Import": 1 holding was undone at 360x640, and 12 at 390x844.

**How likely.** An ordinary slip, on a button that every import has two or three times. The review shows it to somebody who reads the first lines: how many rows, and the balance before and after.

**What brings it back.** Importing the same file again offers the row that was left out. With "No" the rows are there, but the balance doesn't move with them: the balance is wrong until somebody notices, and the import can be undone in Settings and done again. An import that was undone can be done again.

**Where.** `P/ui/ImportTransactions.tsx` (the buttons "Next", and "Import"), `P/ui/ImportTransactionsReview.tsx`, `P/ui/ImportHoldings.tsx`, and `P/ui/use-step-top.ts`, which both imports use at each step.

**Suggested fix.** `useStepTop` knows when a step comes up, so it can say so for the first second (`useTooSoon`). The window (`Modal`) gets that as `waits`, and turns off all that is in it, with a `fieldset`. So no tick, no answer and no button has to be named, also not one that is added later. About 12 lines. Not for the first step, and × works at once.

**Effort and risk.** S. Low: only when something can be pressed changes. Somebody who is quick waits up to a second at each step, 2 to 4 s for an import.

**Stored data.** None. Rows that were left out this way before are offered again by the same file.

**Status. Fixed** (2026-12-27). As suggested: each step but the first is off for its first second, in both imports, and so is the screen that says what an import did, "Done" there too. A tap on the dark area around the window closes nothing in that second. × and Escape work at once, and Tab stays in the window. Tests: "a bank's file with everything at once" and, for Tab, "files that can't be used: each says why, and nothing changes" (`e2e/journeys/import.spec.ts`), and "the file: what its review says is what is stored" (`e2e/journeys/broker.spec.ts`).

### BUG-167. A double press on "Merge" also agrees to "Combine both devices", before anybody has read its choices

Area: Sync, merge. Severity: Medium. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Approved (the owner agreed, 2026-12-27), as everybody sees it: the window is off for its first second, but ×. One timer and one more render. Nothing stored, and no request.

**What happens.** "Load the newest snapshot?" offers "Merge" when both devices changed something. It opens "Combine both devices", which asks which version to keep of what both changed, and whether to delete what one of them deleted. Its own "Merge" comes up in the same place. The second press agrees to what the app suggests, before anybody has read it, and the result is sent to the other devices about 4 seconds later.

**Steps.** Two devices, both offline. On one: change an entry, and delete another one. On the other: change the same entry. The first one sends. Open the app on the second at 360x640, scroll until "Merge" is at the lower edge, and press its right half twice, up to a second apart.

**Expected vs actual.** Expected: "Combine both devices" waits for an answer. Actual: it is gone, the merge is done, and Settings offers "Undo merge".

**In which windows.** Real presses at 360x640, where the first window is longer than the screen: on all of the button's height. Where it fits, the two buttons share only the lowest 4 of the 44 px: so measured at 57 of 64 sizes from 320x568 to 430x915. Not at 667x375, 844x390, 768x1024 or 1280x720.

**How likely.** Rare: it takes changes on both devices, and a double tap on the right half of the button, for a window that asks something.

**What brings it back.** "Undo merge" in Settings puts this device back as it was. It is offered until anything here changes. The suggestions are the newer version of an entry, and the deletion, so for most people they are what they would have chosen.

**Where.** `MergeModal` in `P/ui/MergeModal.tsx`, opened by `P/ui/DiffModal.tsx`.

**Suggested fix.** `waits={useTooSoon()}` for the window (see BUG-166). Three lines. It covers the choices too, which can come up there with other data.

**Effort and risk.** S. Low.

**Stored data.** None.

**Status. Fixed** (2026-12-27). As suggested. Test: "the phone sends, and the laptop combines" (`e2e/journeys/sync.spec.ts`).

### BUG-168. A double press on "Track again" or "Count again" counts a wallet's holding twice

Area: Wallets, net worth. Severity: Medium. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Neutral (the owner agreed, 2026-12-27). Nothing stored and no request.

**What happens.** A wallet holding that was let go, because another account reads the same wallet, has "Track again" or "Count again". The first press asks, as the money would then be in net worth twice: "This position counts already", with "Count both" and "Leave it out". The button that asked stays where it is, and a second press on it means "Count both" (`changeTracking`).

**Steps.** Two accounts with the same wallet, one of them let go. Investments, All, open its SOL, and press "Track again" twice. Or press Enter twice on it.

**Expected vs actual.** Expected: the question, and net worth stays at $1.2K. Actual: no question is left, the holding counts, and net worth says $2.2K.

**In which windows.** With a finger or a mouse on phones held upright, 6 of 6, 200 and 800 ms apart. With Enter at all sizes from 360x640 to 1280x720.

**How likely.** Rare: it takes the same wallet in two accounts. Then a double tap is an ordinary slip.

**What brings it back.** "Stop tracking" or "Stop counting" in the same window, by somebody who sees that the wallet counts twice.

**Where.** `changeTracking` in `P/ui/Investments.tsx`, and the button that calls it.

**Suggested fix.** That button is off while the question is there: `disabled={confirmBoth && twins.length > 0}`. One line. Tried: 28 of 28 were left out with it.

**Effort and risk.** S. Low.

**Stored data.** None. A holding that counts twice since then goes on doing so until somebody answers.

**Status. Fixed** (2026-12-27). As suggested: "Count both" and "Leave it out" are the answers. Test: '"Count again" pressed twice on the one that was let go only asks' (`e2e/journeys/wallets.spec.ts`).

### BUG-169. A review that takes the place of another one can be agreed to at once

Area: Sync, restore. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Neutral (the owner agreed, 2026-12-27): no timer more, only another start of the one from BUG-156.

**What happens.** "Pull latest" on a slow line, and while it looks a backup file is opened: "Restore this backup?" comes up. Then Drive answers, and "Load the newest snapshot?" takes its place in the same window. The button in the same spot goes from "Replace with this backup" to "Replace with snapshot", and it is on: the pause of BUG-156 was over with the first review.

**Steps.** As above, with changes on both devices, and a press on "Replace with this backup" at the moment when the other review comes.

**Expected vs actual.** Expected: the button is off for a second, as for any review that comes up. Actual: it is on, and a press replaces what is on this device with the other device's data.

**How likely.** Very rare: a slow answer, a backup opened meanwhile, and a press in that very moment.

**What brings it back.** What was only on this device is gone, unless there is a backup of it.

**Where.** `DiffModal` in `P/ui/DiffModal.tsx`, which `P/ui/Settings.tsx` fills again (`setPending`).

**Suggested fix.** `useTooSoon(false, diff)`: another list of changes starts the second again. One line.

**Effort and risk.** S. Low.

**Stored data.** None.

**Status. Fixed** (2026-12-27). As suggested. Test: "puts the question off, keeps its own copy, and combines once more" (`e2e/journeys/sync.spec.ts`).

### BUG-170. Small points on screens

Area: Import, investments, Manage, keyboard. Severity: Low. Confidence: Seen in the browser. Effort: S each. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Neutral.

Found while other fixes were checked. None of them changes a figure or loses anything.
1. In the bank import "Your file's columns, going by their names" also stands there when the app went by what is in the columns, as their names said nothing.
2. A very large return a year (XIRR) runs out of its box on the Dashboard and in Investments, and at 360x640 the page can then be scrolled sideways by 6 px.
3. "archive", "delete" and "merge" in Manage and "remove" on a trade are only 16 px high. A finger needs about 44.
4. After "Settle", "Both are right" and "remove" with the keyboard, and after the window that asks for a backup's password is closed, the focus is on the page and not where it was. Whoever uses Tab or a screen reader has to find the place again. The same after "It's gone", "Keep it at this value", "Leave it out" and "Keep at this value" in an investment's window: Escape doesn't close it then.

**Suggested fix.** Each for itself, when the screen is worked on anyway. For 3 the lines get higher, or the tap area does.

### BUG-171. A bank file with a column for what is still to be paid can come in with that in place of the amounts

Area: Import. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low to Medium (which columns are guessed). Worth fixing: Yes, small.

- **Performance and storage.** None: one more look at the headings when a file is opened, and only for a file with such a name at up to 200 cells of each column. Counted from the code, not measured. Nothing is stored.

**What happens.** The app takes the first column with "amount" in its name for the amount. "Amount due" and "Amount outstanding" are such names too. With a column that says Dr or Cr nothing is asked, so every row comes in with the wrong amount.

**Steps.** Import this file into a rupee account:

```
Date,Text,Value,Amount due,Dr/Cr
13/12/2026,SHOP,500.00,700.00,DR
14/12/2026,PAY,900.00,300.00,CR
```

**Expected vs actual.** Expected: a question, or 500 out and 900 in. Actual: 700 out and 300 in, without a question. The balance after it is 800 too low. The same goes for `Date,Text,Sum,Amount outstanding,Dr/Cr`, and for `Date,Text,Amount due,Amount,Dr/Cr`, where the right column is called "Amount" but stands second. With "Amount" first it is right. In v1.2.0 too.

**How likely.** Rare. It takes a list with what is still to be paid in each row, as for bills or a loan. Most statements have that once, above the rows. The step "Columns" shows "Amount: Amount due" with two of its values, and the review shows the totals. Not seen in real use.

**Where.** `P/domain/import/layout.ts:149`, `SINGLE_AMOUNT`: its first words are found anywhere in a name. `guessTransactionColumns` uses it at `185`. BUG-158's rule is only for files whose date has no known name.

**Suggested fix.** When the column found says due, outstanding, owed, owing, overdue, unpaid, payable, pending, to pay, to be paid, left, remaining, available or limit, and another column could be the amount too, leave the amount open. The app then says "To go on, choose the column for the amount", and the Dr/Cr column stays known. Which columns could be it is asked as for BUG-158: those with digits, without a balance or a cheque's number. About five lines. Tried in a copy of the code.

To take the other column without asking isn't certain. In a list of bills "Amount due" can be the right one, and the other one points or an amount in dollars. Nor can a name that is nothing but the amount go first for every file: beside "Billing Amount" on a card, "Transaction Amount" is often the one in foreign money.

**What would ask anew.** Lists where "Amount due", "Amount payable" or the like is right and another such column stands beside it. Of 4,730 made up ones that go on right today, many with several such columns, 2,799 would ask for the column. Nothing else that was tried: 829 files of the unit tests and the journeys get the same guess, and in 29,728 random files none goes wrong or asks that was right.

**Left with this fix.** Other names that aren't the amount. A "Cashback amount" that stands first, or "Total points" beside an amount with an unknown name ("Betrag"), is still taken for it, as in v1.2.0.

**Stored data.** None. Rows that came in with the wrong amounts stay until that import is undone. A device that has imported such a file goes on using the columns of the last time, until they are changed on the step "Columns".

**Status. Fixed** (2026-12-27), as suggested, and the owner agreed to the question. The file above asks for the column of the amount, and with "Value" picked it comes in as 500 out and 900 in. Tests: "[file] which column is which" in `tests/import-files.test.ts` and "files as banks and cards write them, and files that can't be used" in `e2e/journeys/import.spec.ts`.

### BUG-172. A double press on a line of the list also answers for that holding in its window, and one on "delete" in Manage archives

Area: Investments, wallets, Manage. Severity: Medium. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Approved (the owner agreed, 2026-12-27), as everybody sees it: the buttons below are off for the first second of their window, and for a second after a form over it closes. No timer more: both windows have one since BUG-156.

**What happens.** The same as in BUG-156, for buttons that change something with one press and ask nothing:
1. A wallet holding that wasn't found in the wallet: its window has "It's gone" and "Keep it at this value", and "It's gone" comes up under the line that opened it. The second press answers: the holding counts as 0 from that day.
2. "Stop tracking", "Stop counting", "Track again", "Count again" and "Keep at this value" lie in the same window, further down. They come up there for lines low on the screen, and behind Save, Cancel or × of "Edit details" and "Add transaction".
3. "delete" in Manage for something that is used or has money: "Archive" comes up. A card's auto-pay stops with it.

**Steps.** On a phone, 390x844: a wallet with $40 in dollars that it doesn't list any more. Refresh prices, open Investments and press the line of that holding twice in the place where "It's gone" comes up.

**Expected vs actual.** Expected: the window opens, and nothing is answered. Actual: "Wallet holdings to check" lists one holding less, and net worth is $40 lower.

**In which windows.** 1 was tried with real presses at 390x844, with 3 and with 27 holdings in the list, 900 ms apart. The places were measured at 360x640, 390x844, 412x915, 667x375, 844x390, 768x1024 and 1280x720: "It's gone" can come up at 390x844, 412x915, 768x1024 and 1280x720, "Keep it at this value" at the first two, "Stop tracking" at 390x844 and 412x915, "Track again" at the three upright phones, and "Archive" at the same three.

**How likely.** A double tap on a line of a list is an ordinary slip. 1 needs a holding that waits for an answer.

**What brings it back.** 1: type the value again ("Add transaction", "Update current value"). The next refresh brings it back only if the wallet lists it again. 2: the button that comes in its place. 3: "unarchive", but a payment that auto-pay would have recorded meanwhile isn't there.

**Where.** `HoldingDetail` in `P/ui/Investments.tsx` (`changeTracking`, `answerMissing`, `answerUnread`), and `DeleteDialog` in `P/ui/Accounts.tsx`.

**Suggested fix.** `disabled={tooSoon}` on those seven buttons. Both components have it since BUG-156. In the first one it starts again when the question of BUG-168 comes up, and when the holding is stopped or followed again.

**Effort and risk.** S. Low.

**Stored data.** None. An answer that was given this way stays.

**Status. Fixed** (2026-12-27). As suggested, and "Count both" waits as well. The second starts again after an answer, too. After "Stop tracking" and "Track again" the keyboard stays in the window, so Escape closes it. "Keep at this value" has no test of its own. Tests: "of the two that weren't found one is gone, and the other is somewhere else" (`e2e/journeys/wallets.spec.ts`), and "the question before an account with money in it is deleted" (`e2e/journeys/everyday.spec.ts`).

### BUG-173. A double press on the bin of a row in the retirement calculator removes the next row too

Area: Retirement calculator. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Needs OK, as everybody sees it: the bins would be off for a second after a row went. One timer and one more render each time. Nothing stored.

**What happens.** The investments, savings, goals and accounts that the calculator goes by each have a bin. It asks nothing, the next row moves up, and the second press removes that one too. "Delete" beside a saved plan asks nothing either. In three tries the second press fell between two plans there, as the page moved. "Save plan" pressed twice saves two plans: nothing is lost, and "Delete" takes the second away.

**Steps.** Open the retirement calculator at 390x844 and press the bin of the first investment twice, 300 ms apart.

**Expected vs actual.** Expected: one row less. Actual: "Short Term" and "Medium Term" are both gone, and the result is worked out without them. The last row can't be removed.

**What brings it back.** "Add" and the figures typed again, or a saved plan. Nothing else in the app goes by these figures.

**Where.** `RemoveButton` in `src/components/retirement/ui.tsx`, and `remove` in `src/components/retirement/ScenarioPanel.tsx`.

**Suggested fix.** `useTooSoon` with the ids of the rows or plans as `since`, as for the trades in BUG-156. About 10 lines. No journey opens the calculator yet, so the test needs a short one.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-174. A merge asks about one entry again and again, on three devices, after a correction, a deletion and the same file again

Area: Sync, merge, import. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Medium (which copy a merge suggests). Worth fixing: Yes, after BUG-148.

- **Performance and storage.** Needs OK. Up to about 65 bytes on such a record, in the field `author` that is there already, here and in every snapshot. A merge then changes a time that it leaves alone today. Nothing when the app opens or at a change.

**What happens.** Three devices each have another state of one entry, and each state wins against one of the others and loses against the third. A row that a person corrected wins against the row of a file. Its deletion, made after the correction, wins against the corrected row. The same row, imported again after the deletion, wins against the deletion. Every merge goes by these rules and suggests its answer. With every suggestion accepted, each device changes the entry back, sends it, and the next one is asked again.

**Steps.** Import a bank file on the phone, correct the amount of one row from 69 to 122, and sync all three devices. Laptop, without a connection: add something. Tablet: delete the corrected row and sync. Phone: sync, import the same file again, and sync. Then open the three in turn and accept what each merge suggests.

**Expected vs actual.** Expected: after a few turns all three have the same, and nothing is asked. Actual: the merge still asks after 24 turns, and the phone has 69, the laptop 122 and the tablet no entry. The same in v1.2.0. v1.1.0 alone settles after 5 turns, as it goes by the later write. Beside a newer version it doesn't settle: the others go by the person's edit. The same with v1.1.0 beside v1.2.0.

**What brings it back.** Picking the other answer once, on any of the three: then it is settled after a few turns, and all three have the same. No entry is lost without a question.

**How likely.** 11 of 3,396 random histories of three devices ended like this, in the case of BUG-162 (see "Left" there) or with v1.1.0 beside a newer version, 3 of 1,000 with this version on all three. In all of them every suggestion was accepted.

**Where.** `findDeletions` and `suggestFor` in `src/lib/sync/merge.ts`.

**Suggested fix.** When a merge keeps the copy that was written earlier, it gets a time just after the other copy's, or the time of the merge if that is later, marked as written by the app with the person's last edit noted (`writtenByApp`), as in the fix of BUG-148. Not a plain edit time: tried in a copy, that made an old opening balance win over a corrected one. With the mark, tried in a copy, the case above is settled at turn 3 and the tests for merges, deletions and two devices pass, but for the ones pinned to this bug.

**Effort and risk.** S to M. Medium.

**Stored data.** Up to about 65 bytes on such a record, in the field `author` that is there already. Edit times change.

**Status. Fixed** (2026-12-31). When a merge keeps the copy that was written earlier, that copy gets a time just after the other one's, as written by the app, with the person's last edit noted (`keptOver` in `src/lib/sync/merge.ts`). It then counts for more than a deletion that the other copy counts for more than, so nothing goes round. It is the same when a person picks that copy by hand, and when both say the same. A time that is more than a day ahead of this device's clock isn't taken over, and a copy without a time gets none.

Two copies don't pass their time on or take one over. A payment that the app added for a recurring rule and that nobody touched (`MergeContext.untouched`) counts for nothing against a deletion, whenever it was written. With its time taken over, a payment that was corrected and then deleted came back. And an entry that was kept for a row of a file (`forRows`, see BUG-148) has one time for the edit and the write. With a later one it would win over a correction made in between. A copy that a person picks over it by hand doesn't get its time either: it would stay beside the row on a device that has the row as an entry, and the purchase would count twice. So with such an entry a merge can still ask again, as before, for example when it is deleted once more and the app then writes an old copy again on a third device.

A model tried every order of up to four steps (edit, delete, import, undo it, restore a backup, a write of the app, keep, pick the other copy, sync) of one typed entry on three devices, from six states, five of them with such an entry. In none does this version go round where 1.5.0 settles, and it settles in many where 1.5.0 goes round. Of five steps, without the undo and the restore, there are 8 where it goes round and 1.5.0 doesn't: somebody picks an older copy over such an entry by hand and deletes it later, and somebody on another device then picks that older copy by hand too. Picking the other answer once ends it.

Left: a trade that the form made a value of ("Update current value"). `keptAsEdit` doesn't have typed values. So when another device kept its copy of that trade for a row of a file, and both the trade and that copy were deleted, a value that a person then keeps by hand can make three devices ask in turns, as above, or end with the trade, with the trade beside the row itself, so that it counts twice, or with nothing in its place. 1.5.0 settles there, with the value. Each device asks before it changes anything, and picking the other answer once ends it.

A kept copy counts for no more than before beside another one, but for what is left below and when it had no edit time, like a row of a file that nobody edited (`keptAt`, `newerTimes`). That one counts from when it was kept, as it did, and the merge says "Saved by the app" of it. What the app makes of an entry, as the undo of an import does, has the time of the same edit, and between two of one edit the later write wins. A merge that kept an imported transfer would win over the undo of that import with its later time, and savings would be too high on all devices. So the note also says when the copy had been written before it was kept, and between two of one edit that counts. Left, as in 1.5.0: an entry that a person had typed, that a file then made a transfer, and that was kept against a deletion. That counts as an edit (see BUG-148), so it wins over an undo of that import on another device. Left too: two devices worked out different amounts for what arrived on an imported transfer (BUG-162), and a merge kept the copy whose amount was worked out earlier. The next merge writes the other amount on it (`alignMoney`), with a time after both, and that wins over an undo of the import that a third device had made before. When the copy was kept against a deletion it was so in 1.5.0. When it was kept over a later copy it is new. The merge asks.

- That is in one or six digits more in the time of the edit, which 1.2.0 to 1.5.0 read as the same time. They don't know what the digits say, so for them the time is a millisecond early on what a person had saved: an undo wins there too.
- Left, only with two devices on 1.5.0: one undoes the import of an entry that this version had kept, so its copy has that earlier time. The other one still has the imported entry as it was, takes that for the newer one, and suggests it. This version suggests the undone one, so they can ask in turns. Picking the undone one there ends it, and so does the update.
- Left, only beside a device on 1.5.0: a name, an account, an investment, a recurring rule, a typed value or a row of a file that somebody chose to keep can be suggested for deletion again. When that device still has the copy from before, it takes its own, which is a millisecond newer for it, and the later time is gone. Each device asks before it deletes it, but a person who takes the suggestions loses it. With 1.5.0 on all devices it stayed.
- A restore of a backup goes the same way. When the backup has a newer copy than the one that was kept here, that copy is written with a time after the kept one's (`restoredOver`). With its own time the next merge took it for deleted. It is the time of the restore, as that is a decision made now, so a deletion made elsewhere before it doesn't hold either.
- 1.5.0 still has the fault with the undone import where it does the keeping, until it is updated.
- An entry that was corrected on one device, deleted on another, and then written again by the app on a third stays, as the app's write is newer than the deletion. When the device that deleted it had read the same purchase from a file as an entry of its own, both are there then. 1.5.0 ends the same when nobody had corrected it. With the correction it went round there, or ended with the row alone.

It is not the time of the merge, as suggested above. A deletion that was made after both copies were written still counts then, and two devices that keep the same copy write the same record, so there is nothing to ask about.

- Other ways that were looked at. Judging a deletion by a person's last edit too ends the round, but then a row that a file brings back after its deletion goes again. Judging two copies by the last write ends it as well, as in 1.1.0, but then a bank file wins over a person's correction. Marking a copy only when a deletion of it is known isn't enough: the device that has the row back from the file no longer remembers that deletion.
- In the case above the last question comes at turn 3, and all three have the 122. When the deletion is the last of the three, all three end without the entry.
- 5,400 random histories of three devices (import, correct, delete, sync, categories): all settled and all three agreed. Of 1,600 with 1.5.0 on all three, 5 never settled.
- Beside an older version it can still go round: with 1.5.0 on one of the three it did in 2 of 1,800 histories, as before. It can also be where 1.5.0 on all three settles: a person keeps a name, an account, an investment, a recurring rule, a typed value or a row of a file against its deletion, and the device on 1.5.0 has an own edit of it from before that deletion. It ends once all are updated, or when somebody picks the other answer once.
- Cost: about 65 bytes on such a copy (66 when a person had saved it), here and in every snapshot, until a person saves it again. An example: 500 rows that were corrected here, and whose file another device read later, take 26 to 33 kB. The note of a restored value (BUG-155) gets about 20 bytes longer, as both times stay in it. A merge of 200,000 entries takes as long as before (0.33 s). When the app had written all 200,000 again on the other device it takes about 0.7 s longer, so 4 ms for 1,000 of them.
- The merge says "kept by the app with the time" of such a copy, as what the record says stays the same. When both copies are of the same edit, and the one that it suggests shows the earlier time, it says that the app set the later one, not an edit. That can be the time of the merge, the load or the restore that kept it, or a time just after the copy or the deletion it was kept over. Beside a deletion it says that the app saved the entry after it was deleted, for example as it was imported again or kept in a merge.

Test: "[three devices] a corrected row, its deletion and the same file again" in `tests/two-devices.test.ts`, "[deletions] of two copies a merge keeps the one that was written earlier", "[deletions] an entry that stands for a row of a file" and "[deletions] what a restore changes back has the time of the restore" in `tests/deletions.test.ts`, and the journey "a tablet that was away for months, and one payout recorded on two devices" in `e2e/journeys/sync.spec.ts`.

### BUG-175. Help that nobody asked for opens when an ⓘ comes up under a resting mouse, and can cover the × of the window

Area: Every screen with an ⓘ. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** None. One comparison when the mouse moves on an ⓘ, and one listener more from then until it has left.

**What happens.** An ⓘ opens its help when the mouse comes on it. A browser also says that the mouse came on something when that thing appears under a mouse that didn't move. So the help opened by itself in a window that opened with an ⓘ in the place that was just clicked. The help of "Figures" is 288 px wide and over 500 px high, so on a narrow screen it can lie over the window's ×.

**Steps.** With a mouse, a window of 390x844: click an investment in the list low enough that the page scrolls to it, or where "Figures" comes up in its window.

**Expected vs actual.** Expected: the window opens, and nothing is over it. Actual: the help of "Figures" is open. With the fonts of GitHub's machines it covered the ×, and a click there did nothing.

**How likely.** Only with a mouse. On a phone there is none that rests.

**What brings it back.** Moving the mouse away from the ⓘ and the help. In Chrome, Escape didn't help when the help lay over its own ⓘ: it opened again at once.

**Where.** `InfoTip` in `src/components/retirement/ui.tsx` (`onMouseEnter`).

**Suggested fix.** Open on the first movement of the mouse on the ⓘ, not when it appears there.

**Effort and risk.** S. Low.

**Stored data.** None.

**Status. Fixed** (2026-12-28). As suggested, once until the mouse leaves, so help that opened under the mouse and was sent away with Escape stays away. A tap, a click and the keyboard open it as before. Left: a mouse that rests on the ⓘ and then moves on it opens the help, also on its way to the ×. In a window up to about 410 px wide the help can then cover the × until the mouse is off both. The charts that show figures under the mouse are left as they are: they cover nothing. Test: "help opens when the mouse moves on it, not when it comes up under the mouse" (`e2e/journeys/investments.spec.ts`).

### BUG-176. The yearly return of an investment is far too high once rent, a dividend or interest came in after its last value

Area: Returns, investments, Dashboard. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Low to Medium (returns of holdings with an old value change). Worth fixing: Yes, before v1.3.0.

- **Performance and storage.** None: the same calculation with another date at its end. Nothing stored. The return shown changes at the update for a holding whose last value is old. The owner was told so and wants it fixed (2026-12-28).

**What happens.** The return of one holding is worked out as if it was sold for its last value on the day of that value. Payments that came in later are counted too, but not the time in which they came. Up to v1.2.0 a payment after the value took the value away, so a dash was shown. Since BUG-131 the value goes on counting, and the wrong return shows.

**Steps.** A flat bought for 60,000 on 15/11/2026, with a value of 60,000 typed on 15/12/2026. Record a rent of 250 every 30 days, six times ("Dividend received"). Look at it on 13/06/2027.

**Expected vs actual.** Expected: about 4.4% a year (1,500 on 60,000 is 2.5%, in 210 days). Actual: 32.0% in the list, in its window and in the table on the Dashboard. "Blended XIRR" over the same list says 4.4%. With 12 rents and a value typed two weeks after the purchase it is 132.0% where 5.0% is right. With a value typed on the day of the purchase it can be a dash or a huge number. The other way round: bought for 60,000, valued at 55,000 and six rents gives a loss that is several times too large.

**The same without a payment, also in v1.2.0.** Bought for 60,000 on 01/01/2026 and valued at 61,000 on 15/01/2026: on 28/12/2026 the return is still 53.9%. Up to that day it is 1.7%, which is what the blended figure goes by.

**How likely.** Every month for anyone who values something by hand and records its rent or interest. They see it at the update, without doing anything.

**What is right.** The value, the gain, balances, net worth, the blended return, the portfolio's return and the import into the retirement calculator. A holding read from a wallet has no return until the next reading (`overtakenReading`).

**Where.** `holdingCashflows` in `P/domain/holdings.ts:694` ends the flows on the day of the last valuation when no `asOf` is given. `holdingXirr` is called without one in `P/ui/Investments.tsx:339` (the list and its sorting by return), `P/ui/Investments.tsx:2173` (the holding's window) and `P/ui/Dashboard.tsx:112`. `portfolioReturn` and `src/utils/portfolioImport.ts` pass it.

**Suggested fix.** Pass today in those three places, as the blended return does. Better, make `asOf` something that `holdingXirr` can't be called without, so that the next caller can't forget it. The explanations of the return say up to which day it goes.

**To look at.** A position that was sold out or settled ends with its sale and must keep its return. A value or a payment dated after today. The return is worked out again when the day changes with the app open.

**Tests.** With figures from a formula: bought for 60,000, a value of 60,000 typed 30 days later, one payment of 1,500 on day 365, looked at on that day: exactly 2.5%. Without a payment and with a value of 61,000 typed after 14 days, looked at on day 365: 1,000 / 60,000, so 1.67%. The flat in `e2e/journeys/investments.spec.ts` can check that the list, the window and the Dashboard say the same as the blended figure.

**Effort and risk.** S. Low to Medium.

**Stored data.** None.

**Status. Fixed** (2026-12-28). As suggested: the list, the holding's window and the Dashboard pass today, and neither `holdingXirr` nor `holdingCashflows` can be called without a day any more. A position that was sold out or settled ends with its last payment as before. An ⓘ beside the return says up to which day it goes and what makes it less exact: at "Blended XIRR" over the list, in the window, and in the table on the Dashboard. A value or a payment dated after today is treated as in the blended return, and with the app open over midnight the return is for the new day once the screen is drawn again, like the value of a deposit. With only that, a holding valued on the day it was bought would have gone from a dash to an absurd figure, as when "Since" is left empty: cost 50,000 and value 51,000 gave 137640.8% a day later, and twice the cost gave a figure too long for its box on a phone. So the owner agreed to a rule for each investment and for the blended return (`yearlyReturn` in `src/lib/money/xirr.ts`): a dash with fewer than 30 days between the purchase and today (or the last payment, once it is sold), and above 1,000% a year. The help says so. A return of nothing shows as 0.0%, and no longer as -0.0% in red. It holds for every kind, so a deposit in its first 30 days and something sold within 30 days have a dash too, where 1.2.0 shows a figure. Left: "Total return" and the return taken over into the Retirement tab don't have this rule. A purchase and a value that are both dated after today give a wrong return instead of a dash (-9.5% for 10,000 that became 11,000, dated 347 days ahead). Tests: "their yearly return goes up to today" in `e2e/journeys/investments.spec.ts`, which showed 27.3% and 53.9% before the fix where 2.5% and 1.7% are right, and "[holding] the yearly return goes up to the day it is for" and "[holding] no yearly return in the first 30 days" in `tests/portfolio.test.ts`.

### BUG-177. Help can stay open after the page was scrolled with the mouse wheel

Area: Every screen with an ⓘ. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** While help is open, a scroll puts it in its new place (`show`). A scroll that takes the ⓘ away from under the mouse closes the help first, and the scroll event that follows opens it again, before its listener is gone. The mouse is nowhere near it then, so nothing closes it. Several can be open at once.

**Steps.** With a mouse: hover an ⓘ until its help opens, then turn the wheel. With one step of 400 px it stayed open 14 times out of 14, with eight steps of 50 px 4 times out of 14. The same in v1.2.0, at 390 and 1280 px.

**Expected vs actual.** Expected: the help closes when the mouse is no longer on it. Actual: it stays on the screen.

**What brings it back.** Escape, or a click elsewhere.

**Where.** `InfoTip` in `src/components/retirement/ui.tsx:80`.

**Suggested fix.** A scroll only moves help that is still open: it does nothing once the mouse has left. A variant like that gave 0 out of 14 in both cases. Help opened by a tap or the keyboard goes on moving with the page.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-178. The journey for a broker's file fails when the browser has a wider font

Area: Tests. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** With Verdana as the font of the whole app, "a broker's file: read, imported again, corrected by hand and undone" (`e2e/journeys/broker.spec.ts:104`) fails each time: the click on "Alpha Works" in the list of investments hits the card or the bar at the bottom instead, until it gives up after 10 seconds. With this Mac's font, with Courier New and on GitHub it passes. A font that changes there could turn it red, and a red journey stops a release.

**Why.** Not found yet. The list is scrolled to its end when it happens. Measured right after the click gave up, the name is in the middle of the screen with nothing over it, so a person can press it.

**Where.** `openHolding` in `e2e/support/screens.ts:388`, or what the page does while it is scrolled there.

**Suggested fix.** Find the cause first: something moves while the click is made. If it is the page, that is what to fix. No longer wait and no retry.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-179. A device that never synced isn't told that the folder it picks is in Drive's bin

Area: Sync, Google Drive. Severity: Low. Confidence: By reading only. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** Needs OK: one small request more when a device that never synced finds an empty folder.

**What happens.** Since BUG-143 the app asks whether an empty folder is in the bin, but only on a device that has synced there before. A new device that is pointed at a folder in the bin finds it empty, sends its data there and says "Synced". No other device would see it.

**How likely.** Not known: whether Google's window for picking a folder offers one that is in the bin wasn't tried.

**What brings it back.** The data is on the device. Taking the folder out of the bin brings back what was sent.

**Where.** `DriveSyncProvider.list` in `src/lib/google/drive-provider.ts:212`.

**Suggested fix.** Ask once when a folder is connected, too.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-180. A deposit can be left unarchived beside its closing sale, after a restore on one of three devices

Area: Sync, restore, deposits. Severity: Low. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Medium (what a merge suggests). Worth fixing: Later.

- **Performance and storage.** None.

**What happens.** A deposit's payout is synced and then deleted on another device. The first device records it again. A third one restores a backup from between the two. With every suggestion accepted, the merges keep the deposit from the backup, which isn't archived, and the newer sale and bank entry beside it. Each is asked about. Devices with v1.2.0 alone end like this too.

**What is right.** By reading: the money. A deposit with a closing sale counts as closed, archived or not, and "Settle it" isn't offered.

**Where.** `restoredOver` and `suggestFor` in `src/lib/sync/merge.ts`, and `keptTwice` in `P/domain/recorded-twice.ts`.

**Suggested fix.** None tried. The merge could take the archived deposit when it keeps its closing sale.

**Effort and risk.** S to M. Medium.

**Stored data.** None.

### BUG-181. Two payments of one amount on nearly the same day: the import can ask about the rows the wrong way round

Area: Import. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Medium (which entry a row is asked about). Worth fixing: Yes.

- **Performance and storage.** Performance: at an import only. Comparing 3,000 rows with 200,000 entries takes 0.50 s instead of 0.43 s, and 1.4 s instead of 0.4 s when all of them have one amount. With the first question answered "different", a tap in the review takes 14 ms instead of 7 ms with 305 rows that look like an entry, and 0.24 s instead of 0.01 s with 3,000 of them. An import with "a different payment" about a recurring payment looks for the open questions of that rule first, in about 40 ms for each such rule with 200,000 entries. Storage: None.

**What happens.** Rent, 25,000, is a recurring payment due on Mar 1. On the same day the person types 25,000 to their parents, from the same account. The bank's file has "NEFT PARENTS 7" on Mar 1 and "NEFT SHARMA 88", the rent, on Mar 2. The review asks whether NEFT PARENTS 7 is the rent, and whether NEFT SHARMA 88 is the one to the parents. "The same" for both is right for the money. A truthful "a different payment" for the first brings that row in a second time, and 25,000 counts twice.
- When the person had said before, under Transactions, that the two are different payments, the review says nothing more. "Doubles from imports" in Settings lists the pair.
- In 252 made-up months with such a pair, 61 ended with one too many, 0 when the bank's row has the name of the recurring payment.
- 1.3.0 does the same with two entries typed by hand: 32 of 252.

**What is right.** Both rows and both entries are in view in the review, with their days and notes.

**Where.** `sameEntries` in `P/domain/import/matches.ts`: of two entries as near, the first in the list takes the row, whatever its words are.

**Suggested fix.** An entry typed by hand goes first to a row that has its words, up to 4 days off, and of two entries as near, the typed one goes before the recurring one. Tried by the review: 61 became 0, and seven test files that it ran stayed green. The same should then hold for two typed entries without a recurring payment.

**Effort and risk.** S. Medium: it changes which question is asked, so files without any recurring payment need to be compared before and after.

**Stored data.** None.

**Status. Fixed** (2026-12-31), and not by the suggested order alone. The cause: the review compared each row with one entry only. When the two rows were asked about crosswise, a truthful "no" to both left each row beside the entry that it is, and nothing asked about that. The order helps only when the bank's row has words that the app can recognise.
- **A second question.** After "different payments", or "It is this one", the review looks at the rows that come in as new by that answer and at the entries that no row is. Where two of them have one account, amount and direction within the same days as before, it asks "Is this row another entry you already have?", never about two that were shown together before (`alikeAgain` in `P/domain/import/review.ts`, `stillAlike` in `matches.ts`). The import waits for the answer. After "the same" nothing more is asked.
- **The order.** A row goes first to the recurring payment whose name it has, up to 10 days off, as before. Then to an entry whose words it has, or that has its words, up to 4 days off, and the rest by the days alone. So "NEFT PARENTS 7" is asked about with "Parents" at once, and the second question is rare.
- "Of two entries as near, the typed one first", as suggested, isn't in. It made questions wrong that were right, and with the second question it gains nothing.
- Measured with 252 made-up months, each with a rent and another entry of the same amount, every question answered truthfully. Each has up to 5 days until the bank takes it. With a recurring rent 142 ended with one too many or more, and 42 now, whatever the words are. With two entries typed by hand it was 156 to 161, and 77 now. All 42 and 77 have a typed entry whose row is 5 days off, which is further than such an entry is looked for.
- Measured with 48,000 random files, with and without recurring payments and words. With 40 different amounts, 171 to 253 rows in about 17,000 came in twice after truthful answers, and 0 to 2 now. With only 3 different amounts it was 1,996 to 2,743, and 4 to 288 now. Without a word in common the first question is the same as before in every file. The second question comes in 21 to 188 of 4,000 files with 40 amounts.
- Measured with 25,000 small files that have one amount only, within some days. Answered truthfully, with "It is this one" where it helps, 9,475 ended wrong before and 840 now. By a person who only says "the same" or "different" it was 12,067, and 4,422 now.
- **Worse than before in a few.** In 38 and 161 of those 25,000 files one more counts twice now. There a new row has the words of an entry that is another payment: "UPI NETFLIX 1", a second one, is asked about with "Netflix" first, and the row that is that entry only after it, or as "another row of the file". Without the order by words no file was worse than before, but more ended wrong: 1,093 and 6,075.
- Measured with 14,100 made-up stories of a month or two, with this and BUG-187 together: one or two recurring payments of one amount, by the month or the week, entries typed before and after them, changes, files, and in 300 of them two devices. All questions were answered truthfully. In 2,613 less counts twice at the end than before, and in 8 more. In those 8 a "no" about one entry closed the question about another one, which had been asked about first before.
- **A question that is still open under Transactions.** "A different payment" about a row was noted as "no other entry is this payment", and that closed the open question about an entry that was typed. While the app asks such a question, the rule doesn't note it now. The app remembers which rows the review asked about, and Transactions doesn't ask about those again, or about an entry that stands for one of them (`apart` in `P/domain/recurring.ts` and in the state). That is in memory only, until the app is closed or the import is undone. Of 300 made-up cases with a question open, 170 ended with one too many before, and none now. When the app is closed between the import and the answer, 108 of them still do.
- **Left.** There is no third question. With three or more entries and rows of one amount within some days, two that are the same and were never shown together can be left, also when there are words. And an entry typed by hand isn't looked for more than 4 days from its row. When the app is closed after the import, before a question that was open under Transactions is answered, or when that is answered on another device, the app can ask about the row once more and before the entry that was typed. A truthful "no" then closes the question about both, as a "no" there always does.
- Tests: "[again] two of one amount" and "[same] two typed by hand of one amount" in `tests/import-matches.test.ts`, "[two of one amount] an entry typed by hand beside the payment (BUG-181, BUG-188)" in `tests/recurring-file.test.ts`, "[another payment] while Transactions still asks about another entry (BUG-181)" there, a step with "UPI 4471" in the first journey of `e2e/journeys/import.spec.ts`, and one with "UPI 99" in "payments that are there already, and what a recurring one holds on to" in `e2e/journeys/recurring.spec.ts`.

### BUG-182. Two recurring payments of one amount: near the end of a file the import can ask about the wrong one

Area: Import, recurring payments. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** Rent, 8,000, is due on Jan 22, and Parents, 8,000 as well, on Jan 29. January's file has one row of 8,000 on Jan 29, without a name, and ends on Jan 31. Rent isn't in it, as it went up. The review asks whether the row is Rent of Jan 22, though Parents is due on the very day of the row. "The same" is right for the money, but February's review then says that Parents isn't in the file. "A different payment" ends right.

**What is right.** The question shows both dates. A row that has the name of a rule stays with it. In 1,500 made-up half years with two rules of one amount and a file each month, 22 of 17,171 questions were wrong because of this.

**Where.** `inStep` in `P/domain/import/matches.ts`: a payment due in the last 4 days of the file gives its row away, also when the row is of its own day.

**Suggested fix.** Let a payment keep a row of its very day: `onBankDay(row, other) && (other.day <= sure || row.day === other.day)`. Tried by the review: those questions are gone, and the tests still pass. When changing this place: a payment is looked at once only, as `without` is a set. Looked at again, one made-up file never came to an end.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-183. The question about two entries for one recurring payment: long, and silent about the bank's amount

Area: Recurring payments, wording. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** The bank's file has confirmed Netflix with 649. The person types it as well, with 699 by mistake. The question says truly that the typed entry stays with its 699, but not that the bank took 649. After "Yes, the same" the balance is 50 too low.
- The text is 60 words long, and "stands for the bank's row" says little to most people.
- "On another device you said that another entry is this payment" also comes when it was said on this device, in the rare chain that Known limits describes (a corrected payment, "Yes", the undo of the import, the same file again).

**What is right.** Every sentence is true of what is stored, except the one about another device. Without an answer the balance is further off.

**Where.** `strayText` and `alikeText` in `P/ui/recurring-view.ts`.

**Suggested fix.** Where the amounts differ and nobody changed the app's entry, add: "The bank took 649, so correct yours after that." Shorter: "Both count now. The app's one is in your bank's file too. Yes: the app's one is deleted, and yours stays, also when you read that file again. No: both stay, as they are two payments." And: "It was said before that another entry is this payment".

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-184. "No, keep both" is asked again after each sync, for a payment that a merge kept after a deletion

Area: Recurring payments, sync. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Medium (what a merge takes of two answers). Worth fixing: Yes.

- **Performance and storage.** None.

**What happens.** A payment that the app added is deleted on the phone. Before a sync the laptop writes a note on it, or reads the bank's file that has it. The merge suggests to keep it, and it stays. Later a second entry of the same amount is typed within some days, and the app asks whether the two are the same. "No, keep both" is taken, but after the next sync the question is back, on both devices, each time.

**What is right.** The money: both count, as the person said. "Yes, the same" ends the question, but takes out a payment that was real. It needs a deletion and a change of one payment before a sync, and a second real payment of its amount within days.

**Where.** `joinSettled` in `P/domain/recurring.ts`: "deleted" wins over an answer that was given later, though `resettled` says which one was said more often.

**Suggested fix.** The payment's own id wins over "deleted" when it was said more often and the payment is there. Tried by the review: one answer is enough then, and five test files stayed green. Not checked: a merge in which that payment itself goes.

**Effort and risk.** S. Medium.

**Stored data.** None.

### BUG-185. Undo merge deletes every recurring payment's rule when a tab with version 1.3.0 did the merge

Area: Recurring payments, sync. Severity: High. Confidence: Confirmed by probe, with the real code of both versions, and in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** None. The copy that a merge keeps for its undo is 15 bytes longer when there is no rule. It is on this device only. Measured with 200,000 entries: 35,154,020 bytes instead of 35,154,005, and no difference in time.

**What happens.** The new version is open in one tab, and 1.3.0 still in another one of the same browser. The older tab merges, and the merge is undone in the new one. All recurring expenses and income are gone. The entries that they had added stay, and nothing new is added when it is due. No deletion is noted and nothing is said.

**Steps.** City Bank with 10,000. A tab with 1.3.0 stays open. In a tab with the new version, Netflix, 649 every month from 5 December. Another device sends an expense of 60. In the older tab: Pull latest, Merge. In the new one: Settings, Undo merge.

**Expected vs actual.** Expected: the expense of 60 is gone again, and Netflix is there with its payment. Actual: the list under Recurring is empty, and the payment of 649 is an entry that belongs to nothing.

**How likely.** Rare: it takes the first days after the update, two tabs, a merge in the older one and an undo in the new one. The loss is for good, as the undo ends its own offer. Other devices have the rules only when this one had sent them.

**Where.** `undoMerge` in `P/state/store.ts`. It writes the kept copy in place of all that is synced, and empties a collection that the copy doesn't have. The copy of 1.3.0 has no rules, as that version doesn't know them. The new version's own copy had no list either when there was no rule, so the two looked the same.

**Stored data.** Nothing to convert. A list in the copy for Undo merge that was left out when it was empty is written now.

**Status. Fixed** (2026-12-29). The new version's copy always has the list of rules, also an empty one, and then the undo puts the rules back as they were, also to none. Without the list the rules stay as they are. That is safe: a rule that is saved while the review is open in the older tab stops its merge, and one saved after it ends the offer to undo. The other way round, 1.3.0 undoing a merge of the new version, can't be changed any more. No entry is lost by it, but a rule that the merge changed or deleted stays that way, so this device's own version of the rule doesn't come back (`docs/MIGRATION_HISTORY.md`). Tests: "Undo merge after a tab with version 1.3.0 did the merge: the rules stay" (`tests/recurring-sync.test.ts`), with a rule saved at each moment of that merge, and "a phone with everything in it gets the new release" (`e2e/journeys/update.spec.ts`), with both versions open in one browser. Once 1.4.0 is out, that journey opens 1.4.0 as the older one, so only the first test covers this.

### BUG-186. Recurring payments from before a balance correction count twice, and nothing asks

Area: Recurring payments, balances. Severity: High. Confidence: Confirmed by probe and in the browser. Effort: S to M. Fix risk: Low. Worth fixing: Yes, before the release of recurring payments.

- **Performance and storage.** Nothing stored. Measured on a computer, not a phone, with 200,000 entries and 40 rules, where the form took 5 to 10 ms for each change before. It takes 2 to 5 ms more with 200 corrections, and up to 10 ms more with 4,000. Only for a payment on a card with auto-pay, where the balance of the card or of the account that pays it was set since, it works out the bills twice: about 25 ms more for each change with 2,000 entries on the card, about 100 ms with 16,700. A question about a payment costs 4 to 7 ms once, when it is shown and the data has changed, and as much more as the form when it is about such a card. The text about payments that wait for an archived account works out once more what is due, when it is shown and the data has changed: 0.2 to 0.4 seconds with those 40 rules, of five years each, and only when that account, or for a card any account, was corrected. "Correct the balance" works out once more what is due, when it opens, when its date changes and after a change of the data. That takes about 0.3 seconds with those rules, as the look for what is due after each change in the app does.

**Steps.** Five cases, the first four on a bank account.

1. A new one. Opening balance 200,000 as of 1 October 2026. Three rents of 25,000 were paid and never typed. On 10 March 2027 "Correct the balance" to 125,000, as the bank has it. Then add a recurring rent of 25,000 a month from 1 January 2027.
2. A new price. Opening balance 10,000, and Netflix for 649 from 5 December. The bank took 699 each time. On 10 February 2027 correct the balance to 7,903. Then change the price to 699, starting with the payment of 5 December.
3. A question. The app asks whether an entry is the payment of 5 December. The balance is corrected first, to 8,702 (10,000 less two payments of 649), and then the answer is "No, add it".
4. Too early. Opening balance 10,000, and Netflix for 649 from 5 December, on a device with a folder in Drive that Google has signed out. It is opened on 10 February for the first time since. The app adds the three payments after half a minute. Correct the balance to 8,053, as the bank has it, before that.
5. A card with auto-pay. Its statement closes on the 20th, and a bank account with an opening balance of 10,000 pays it on the 5th. A purchase of 100 on 10 December, January and February each: the bank account has 9,700. The bank took 649 more each time, for Netflix. On 10 March 2027 correct its balance to 7,753. Then add a recurring Netflix for 649 a month on the card, from 5 December.

**Expected vs actual.** Expected in cases 1, 2, 3 and 5: a question before it is saved, and what it does to the balance. Actual: nothing is asked, and the balance is 50,000 where the bank has 125,000, 7,753 instead of 7,903, 8,053 instead of 8,702, and 5,806 instead of 7,753. Expected in case 4: 8,053. Actual: a correction of -1,947, and 6,106 once the payments are in.

**Cause.** The form asked about payments from before the day of the opening balance only, and only about those that are added, not about recorded ones that change. A correction sets what the account had at the end of its day, so whatever was due by then is in the balance already. An import has asked about that since BUG-89. In case 5 the payments are on the card, and auto-pay then works out its past payments again, which lowers the account that made them. In case 4 "Correct the balance" worked with a balance that lacked the payments, and said nothing of them. The same happened in an app that was open overnight: until it was looked at again nothing told it that a payment was due.

**Status. Fixed** (2026-12-29). The later of the two days counts, the opening balance's or that of the account's last correction (`correctedOn` in `P/domain/corrections.ts`, which finds those in the old form too, `balancesSet` in `P/ui/recurring-form.ts`).

- The form names the payments that were due by the day of the correction, says by how much the balance is wrong after saving, and asks before it saves. For a change of recorded payments it goes by the difference it makes to each account: 150 in case 2, both accounts when payments move from one to the other, and nothing for another category or person. Each account gets one figure, the sum of all that moves it. It is "about" that much for an account with interest, as the interest on it changes too. Payments that move to an account from before its opening balance are asked about too.
- For a payment on a card with auto-pay the form compares the bills before and after (`paymentsChanged` in `P/domain/autopay.ts`, which asks `desiredAutopayTransfers`), and names the account that pays them, by how much it is off, and which of its payments change: 1,947 in case 5. A balance of the card that was corrected is off only by what no bill has yet. A bill that the bank's file has keeps its amount, and a statement from before auto-pay started has no payment, so nothing is asked about those.
- "Start with" offers the first payment after that day and after the last statement that a changed bill settles, for a change of recorded ones as well. A change that also adds payments, as a later last day does, has no such date, as the added ones from before it would get the amount and the account from before the change. "Save it anyway" does what was typed. The text then says, once, to delete each correction that was only for this, and where to find them.
- The questions about payments under Transactions say by how much an answer would make a corrected balance wrong, and so does the text about payments that wait for an archived account. That one leaves out those that look like an entry, as they are asked about then and not added. Both also name the account that pays a card's bills. Resume and Start again say it when the payment of today would be added and the balance was corrected today.
- "Correct the balance" says how many recurring payments of the account were due by its date and aren't in yet, and why, and can't be recorded before they are (`dueToCome` in `P/domain/balance-correction.ts`). They come by themselves within about a minute, also without a connection. The window asks for them too, by the same rules, for an app that was open overnight. When they can't be stored it says why, and that opening it again tries once more. Those that wait for an answer or for an archived account hold nothing up.
- Not asked: without a correction, for one from before the first payment, on an account that nothing moves or for reporting only, about a new price for payments from before the opening balance of the account they are on, or moving them away from it, and about payments that a person changed or a file has, as they stay as they are. An opening balance of 0 still says nothing about payments from before it, as in the rest of the app, and the help says so now.

Left: the form doesn't take the correction out by itself, as an import can. What nothing asks about is under "Known limits" of recurring payments in `docs/MIGRATION_HISTORY.md`.

Tests: in `tests/recurring-screen.test.ts` "[recurring] a balance that was corrected since has the payments already", "[recurring] a card that auto-pay settles, and a balance that was corrected since" and "[recurring] a balance corrected before the app has added what fell due", the last step of "a card's statements over two months, on two devices" in `e2e/journeys/cards.spec.ts`, and in `e2e/journeys/recurring.spec.ts` four steps at the end of "payments that are there already, and what a recurring one holds on to", the last one of "three devices that add, stop, change and delete the same ones", and "open for a week more" in the first journey.

**Stored data.** None.

### BUG-187. After "No" or "a different payment", a later entry for the same recurring payment is never asked about

Area: Recurring payments, import. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (what a "No" means for entries that come later). Worth fixing: Yes, with BUG-181.

- **Performance and storage.** Performance: a payment with such an answer costs as much as one without. The look for due payments takes 77 ms before and after, with 200,000 entries, 20 rules and ten such answers. With 6,000 weekly payments and an answer for each one it takes 0.3 to 0.7 s instead of 0.05 s, about as long as it does without any answer. Storage: none for the first "No" about a payment, and 29 bytes when a person says it once more about another entry of the same day. 15 more for each further day of that rule. Approved by the owner on 2026-12-31.

**What happens.** Netflix, 1,237, is due on Feb 28, 2027. A file has "SHOP 7" of 1,237 on Feb 27, and the person says that it is a different payment. Later they type "Netflix", 1,237, for Mar 3 by hand. Nothing asks, and both count: 1,237 too much. The same after "No" under Transactions.

**What is right.** Both entries are in the list, each with its day and note.

**Where.** `planRecurring` in `P/domain/recurring.ts`: once an answer says that the payment stands for itself, no other entry is compared with it.

**Suggested fix.** An answer should count for the entries that the person could see then, and not for one that comes later, above all one with the exact name.

**Effort and risk.** M. Medium: the question must not come back for the entry that was answered (BUG-184 is such a case).

**Stored data.** No new field. `resettled`, which says how often something was said of a day, counts a second "No" too.

**Status. Fixed** (2026-12-31). An answer counts for the entries that were there when it was given. One that a person types after it is asked about under Transactions, by the same measure as any other. No time is stored for it: the app writes the rule with each answer, so the time of the rule's last write says what came later (`saidAt` in `P/domain/recurring.ts`). It holds for answers from before this version too.
- While nothing else looks like the payment, the question doesn't come back for the entry that was answered, also not when a person changes it, or deletes it and types it again.
- A row of a file that comes later isn't asked about because of this. The review of its file does that.
- A second "No", about the entry that came later, is counted (`resettled`). Else the two copies of the rule on two devices would differ in the time only, which a sync takes for no difference. It could keep the older copy, and the question came back after each answer.
- **Left.** The time is that of the rule's last write and not of each answer. In these cases an entry that is typed later isn't asked about, and both count, as before:
  - The rule is changed, or another question about it is answered under Transactions, while the question about that entry is open. To keep the question, the time of each answer would have to be stored. An answer in an import leaves it open, but for one case: the rule names a row of an import that was undone, and the file is read again.
  - The answer was given in an import that was undone, and the file wasn't read again. Before, the app did ask here when the import had compared the row with another entry and not with the recurring payment.
  - The entry was typed on another device before the answer, and arrives after it. One that was typed on a device whose clock is ahead is asked about once that time has come.
  - The answer was about a row that is an entry typed further off, so it is no entry of its own any more. The same when the recurring payment itself stands for another row of a file.
  - One device says "No" to two entries that came later, and another one "Yes, the same" to a third before the two sync. The "No" counts as the later word, and the payment is back.
- **Asked once more.** An entry that was answered can be asked about again, and a second "No" ends it. An entry has the time of its last edit only, so that happens when another entry or a row of a file looks like the payment too, and a person changes the answered one or merges its category. It also happens when a merge keeps the entry for a row of a file, and when it was deleted and a restored backup brings it back. It happens as well when a device that still has v1.5.0 holds the older one of two copies of the rule: it is asked once it has been updated.
- Tests: "[the same payment] typed after the answer (BUG-187)" and "from two devices" in `tests/recurring-same.test.ts`, and a step in "payments that are there already, and what a recurring one holds on to" in `e2e/journeys/recurring.spec.ts`.

### BUG-188. The import can bring a row in twice after a truthful "It is this one" too, not only after "A different payment"

Area: Import, recurring payments. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Medium (which entry a row is asked about). Worth fixing: Yes, with BUG-181.

- **Performance and storage.** Performance: as BUG-181. Storage: None.

**What happens.** The other half of BUG-181. "SHOP 9", 1,237, is typed on Jan 25, 2027, and is also in the bank's file. Netflix, 1,237, is due that day, and the person says that it is the row of Jan 30, which is true. SHOP 9 of the file then comes in a second time without a question, and 1,237 counts twice.

**What is right.** Both entries are in the list, and "Doubles from imports" in Settings lists the two.

**Where.** `sameEntries` in `P/domain/import/matches.ts`, as in BUG-181.

**Suggested fix.** That of BUG-181. Not tried on this case yet.

**Effort and risk.** As BUG-181.

**Stored data.** None.

**Status. Fixed** (2026-12-31), with BUG-181. SHOP 9 of the file is asked about with the SHOP 9 that was typed, and the row of Jan 30 with Netflix. Without such words, "It is this one" frees the row that was asked about first, and the second question then asks about that one. Tests: "[two of one amount] an entry typed by hand beside the payment (BUG-181, BUG-188)" in `tests/recurring-file.test.ts`, and "[again] two of one amount" in `tests/import-matches.test.ts`.

### BUG-189. An entry "for reporting only" is never compared with a recurring payment, and nothing says so

Area: Recurring payments, wording. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** A subscription is typed by hand as "for reporting only", so that it moves no money. The recurring payment for the same month is added beside it without a question. The balance is right, but spending has it twice.

**What is right.** It is on purpose: such an entry moves no money, so it can't stand for a payment that does.

**Where.** `movesLike` in `P/domain/recurring.ts`, and `P/ui/recurring-help.ts`, which doesn't mention it.

**Suggested fix.** A sentence in the help: entries "for reporting only" aren't compared.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-190. A rule that can't be added at the moment still counts in "a month"

Area: Recurring payments, wording. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** A rule whose account is gone, is archived or has another currency adds nothing until the person puts it right, and its line says so. The total "a month" above the list still has its amount in it, and the help doesn't say so.

**What is right.** The line of the rule names what is wrong.

**Where.** `listRules` in `P/ui/recurring-view.ts`, `P/ui/recurring-help.ts`.

**Suggested fix.** Say it next to the total, or in its help. Leaving the amount out would make the total drop without a word.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-191. A hand-edited file with a weekly rule from 1970 passes the check and plans 2,974 entries at once

Area: Recurring payments, backup, sync. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** None.

**What happens.** `EARLIEST` in the check of a rule is meant to stop a mistyped year from adding a mass of entries. 1970 is allowed, so a weekly rule from Jan 1, 1970 has 2,974 payments due on Dec 29, 2026. The form allows no first day more than a year back. Only a file that somebody changed by hand has such a rule.

**What is right.** A first day before 1970 is refused.

**Where.** `EARLIEST` in `P/model/rule-shape.ts`.

**Suggested fix.** A later year, or a limit on how many payments one rule can have due when a file is read. A rule that the form accepts must never be refused in a file.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-192. A recurring rule that this version can't read is deleted without a word by a merge, a load or a restore

Area: Recurring payments, sync, restore. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Performance: one read of the rules at each merge, load and restore, 2.5 ms for 40 rules in the browser. With 200,000 entries the whole write takes as long as before. Storage: the rule that stays, as it was.

**What happens.** A damaged rule in the browser's storage isn't shown. An edit left it where it was. The next merge, a snapshot that is loaded by itself and a restore took it out. Nothing was said and no deletion was noted. An undo of the merge didn't bring it back. Nothing writes such a rule today. A later version could: with a new "every two weeks", a tab that is still open with this version would have deleted those rules with its next merge.

**What was right.** The other devices weren't told to delete anything. A file or snapshot with a damaged rule is refused as a whole.

**Where.** `stripLocal` in `P/state/store.ts` leaves out what `isWholeRule` refuses, and `importAll` with "replace" empties the collection.

**Stored data.** Nothing to convert, no new field. The copy for Undo merge has all rules of this device now, also those that can't be read.

**Status. Fixed** (2026-12-29), in 1.4.0 already, as a tab without the fix would still delete them. `unreadRules` in `P/state/store.ts` puts the rules that can't be read back in the same transaction. A rule goes when a deletion of it is noted that is newer than its last change. When the incoming data has the same rule, the later change wins, and in a restore the backup's own always does. While such a rule stays, this version doesn't show it and adds nothing for it. Also after "Replace with backup" nothing on the screen says that it is there.

**Limits, only once a later version writes such a rule.** Whoever adds a new kind of rule has to look at these.
- This version leaves the rule out of what it sends and out of backups, and still counts everything as sent. The later version sends it with its next change.
- While this device keeps a newer rule that it can't read and the others have the older one, the devices combine at every exchange, without a question. Nothing is added twice.
- A deletion from a clock that is ahead isn't believed until that time has come. Then the rule goes with the next load or merge. A rule that can be read stays.
- The rule stays in the browser when another folder is connected and loaded, and the later version then sends it there. A fix for later: put nothing back in the first load after a change of folder.

Tests: the part on rules that can't be read in `tests/recurring-sync.test.ts`. There is no journey, as no version writes such a rule yet.

### BUG-193. A rule with an id that the storage can't hold passes the check, and the restore then fails with a general message

Area: Recurring payments, restore. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

- **Performance and storage.** None.

**What happens.** A backup changed by hand has a rule with the id `recurring:` followed by the character U+FFFF and more text. The check of the file accepts it. The storage refuses it while it writes, so the restore ends with a general message, which says to free up space. That is the wrong hint.

**What is right.** Nothing is changed: the whole restore is taken back.

**Where.** `isWholeRule` in `P/model/rule-shape.ts`, and `refuseForeign` in the storage.

**Suggested fix.** The check refuses an id outside the range that the storage uses.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-194. Merging categories in a tab that is behind can leave the old category in a rule that another tab just added

Area: Recurring payments, Manage, two tabs. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Performance: one read of the rules and entries when two categories are merged. Storage: None.

**What happens.** One tab saves a rule with the category Films. A second tab that hasn't heard of it yet merges Films into Fun. The rule keeps the id of a category that is gone, so its payments have no category until the person picks one. An ordinary entry that the first tab just added keeps it in the same way, in 1.3.0 too.

**What is right.** No money figure is wrong.

**Where.** `mergeCategories` in `P/state/store.ts` works from the rules and entries in this tab's memory. `wouldUndo` reads only the records that the write touches, so it doesn't see a new one.

**Suggested fix.** Read the stored rules and entries in the same write.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-195. Some unit tests fail on a computer set to English (India) or to India's time

Area: Tests. Severity: Low. Confidence: Confirmed by running them. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** `recurring-same`, `recurring-autopay`, `recurring-file`, `recurring-screen` and `import-recurring` compare whole sentences with a date in them, and fail where dates are written another way, as with en-IN. In `tests/crash/random.test.ts` 13 of 300 histories fail with TZ=Asia/Kolkata, 30, 55, 177 and 255 among them: the test takes the day in UTC and the app the local one.

**What is right.** The app: it shows dates as the computer is set, and uses the local day. GitHub's run isn't affected.

**Where.** Those tests, and `today` in `tests/crash/random.test.ts`.

**Suggested fix.** Write the expected dates with the app's own function, and take the local day in the random test.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-196. A reload in the second after a new release was fetched can hang until the page is reloaded once more

Area: Update, service worker. Severity: Medium. Confidence: Confirmed in the browser. Effort: M. Fix risk: High (how every update reaches people). Worth fixing: Yes, after 1.4.0.

- **Performance and storage.** Performance: not measured, none expected. Storage: None.

**What happens.** The new release's service worker calls `skipWaiting` as soon as it has its files. Chromium then replaces the old worker about a second later, also when that one is answering a request for the page. That request can get lost: the tab goes on loading and never ends. 1.3.0 and older do the same.

Measured with reloads timed for the worst moment, on a small page with the app's own `sw.js`:

| | Updates | Hangs |
|---|---|---|
| Chromium 153, driven by Playwright | 89 | 13 |
| Chromium 158, driven by Playwright | 23 | 2 |
| A worker of four lines with `skipWaiting`, Chromium 153, driven by Playwright | 19 | 7 |
| The app's worker without `skipWaiting`, Chromium 153, with and without Playwright | 153 | 0 |
| The app's worker, Chromium 153 with nothing attached | 191 | 1 |

A full Chrome 158 was left out: it stopped at plain reloads too, without a new release.

So it isn't the code in the worker, and Playwright only makes it more frequent. In a hang the old worker asked the website, which answered within milliseconds, but the answer never reached the worker. It was stopped a second later, so its own limit of five seconds never came. This is what stopped "one device still has the release before this one" on GitHub. The same journey stopped at the same place in 1 of 22 runs with Chromium 153 on another computer, and "a phone with everything in it gets the new release" in 2 of 20, before its last step was changed.

It has a second face. In 2 of 32 runs that opened a tab right after the release and then asked the worker which build it is, the old worker didn't answer any more. The new one had been fetched and stayed waiting for the 10 seconds that the test looked, so no tab heard of the release. The same happened in 6 of 34 runs in which Playwright's own switch had taken the browser offline and back just before the release, and in none of 35 in which it hadn't, or in which only the website didn't answer. Three of the six were watched for longer: the new worker was still waiting after 50 seconds. Waiting for the new worker is therefore no sure way round it. In both journeys the release arrives while no page is loading now, and each passed 20 times in a row with Chromium 153.

That face also comes without a page that loads, when the release arrives while the app is talking to Drive (seen on 2026-12-30, Chromium 158 driven by Playwright, 1.4.0 as the old release): the new worker stayed waiting in 4 of 50 runs, and in none of more than 70 in which the app was quiet. An open tab then doesn't say that there is a new release.

**What is right.** No data is touched. In the 6 hangs of the app's worker that were looked at, the old page went on working and a second reload opened the app.

**Where.** `install` in `public/sw.js`.

**Suggested fix.** Let the new worker wait, and take over when the person taps Reload or has closed the app everywhere. It changes how a release arrives and how a page hears of one (`src/lib/app-update.ts`), so it needs its own journeys. Tried and not enough: an old worker that leaves requests to the browser while a new one is waiting (3 hangs in 65).

**Effort and risk.** M. High: a mistake in the worker keeps people on an old release.

**Stored data.** None.

### BUG-197. An entry can be saved on an account that another tab has just removed

Area: Entries, two tabs. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Performance: one read of the account for each entry that is saved, not measured yet. Storage: None.

**What happens.** "Correct the balance" or the form of a new entry is open. Another tab restores a backup that doesn't have the account. The save goes through, and the entry is on an account that doesn't exist. 1.3.0 does the same.

**What is right.** No other account's balance changes.

**Where.** `saveTransaction` in `P/state/store.ts` doesn't look whether the account is there.

**Suggested fix.** Refuse the save when the account isn't stored any more, and say so.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-198. The docs speak of a strict Content Security Policy, and the app has none

Area: Security, build. Severity: Medium. Confidence: Confirmed in the built page. Effort: S. Fix risk: Medium (a list that is too short breaks sign-in or sync). Worth fixing: Yes.

- **Performance and storage.** None. The page is 1.4 kB longer.

**What happens.** `docs/PLAN.md`, `docs/MIGRATION_HISTORY.md` and `CLAUDE.md` name a strict Content Security Policy as the first defence of the data on the device. `index.html` had none, no code made one, and GitHub Pages sends no such header. So nothing held back a mistake in the code or in a library: a script that got into the page could have sent everything to any website.

**How likely.** No such mistake is known. React escapes what it shows, the app never writes HTML from text, and it has few libraries. What was missing is the second lock, which the docs said was there.

**Where.** `index.html`, `vite.config.ts`.

**Suggested fix.** A `<meta http-equiv="Content-Security-Policy">`, as a page on GitHub Pages can't send a header. It starts from "nothing" and names each host with its reason.

**Effort and risk.** S. Medium: the journeys use a pretend Google, so a host that only the real one needs would be missed there.

**Stored data.** None.

**Status. Fixed** (2026-12-28). The build puts the policy into the page before anything that loads (`src/lib/site-policy.ts`, `vite.config.ts`). The browser now refuses scripts written in the page, text run as code, and every request to a host that isn't listed. Listed are this site, the price, rate and wallet services, and Google. Google's four domains are allowed whole: Google names no full list for its folder picker, and a missing host would lock people out of sync. A host that the code asks and the list doesn't have, or the other way round, fails `tests/site-policy.test.ts`; the journey "a phone with everything in it gets the new release" looks for the policy in the page that was built; a refused request fails any journey, as the browser writes an error for it (tried: without the host of the exchange rates, "a fund and a coin: bought, sold and priced" fails). Checked with the real public scripts of Google in Chromium, without an account: sign-in's script and its window, the picker's script and its frame, with nothing refused. What it doesn't cover: another site can still show the app in a frame (a `<meta>` can't forbid that), where the page itself, a link or a new window goes, and requests of the service worker, which only asks this site. Anybody can also receive data on Google's domains, in a form of their own for example. Not tried: what lies behind a real sign-in, and Safari. Both are on the list in `e2e/README.md` to check by hand. The development server has no policy, as it needs scripts in the page.

### BUG-199. A new release deletes what other apps on the same website have kept

Area: Offline, release. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** None.

**What happens.** The app's worker keeps its copy for use offline in one of the browser's caches. The browser has one list of caches for the whole website (name.github.io), not one for each app on it. When the worker of a new release took over, it deleted every cache but its own, so also those of any other app there. All releases up to v1.4.0 do so.

**How likely.** Only for somebody who uses another app on the same name.github.io that keeps something in such a cache. As a rule that is its copy for use offline, which it gets again at its next opening with a connection. Until then it may not open without one. The data of this app isn't touched, and neither is what the other app keeps in a database or in `localStorage`.

**Where.** `public/sw.js`, the answer to "activate" (lines 83 and 84 in v1.3.0).

**Suggested fix.** Delete only old caches of our own. Their names start with `pf-`.

**Effort and risk.** S. Low: every release so far has used one name, `pf-shell-v1`, so nothing of ours is left behind.

**Stored data.** None.

**Status. Fixed** (2026-12-29). The worker deletes only caches whose name starts with `pf-`, and of those it leaves the app's copy. `tests/release.test.ts` checks which ones go. The journey "a phone with everything in it gets the new release" puts another app's cache on the phone and finds it whole after the new release took over; with the old line put back it fails.

Left: releases up to v1.4.0 still do it once more when they take over in a rollback.

### BUG-200. A name that is one very long word makes the Manage screen wider than the phone

Area: Manage, layout. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** A person, account or category whose name has a word of 38 letters or more, without a space in it, isn't broken over two lines on the Manage screen. On a phone of 390 px the page becomes 409 px wide for a person or an account, and 457 px for a category. On a phone of 320 px a word of 30 letters is already too long. In the pretend phone of the journeys a tap on the bottom bar then missed it. A real phone wasn't tried.

**How likely.** Rare: names with spaces are broken as they should be, also long ones, and a word of 32 letters still fits. The other screens weren't seen with such a name, as the tap missed.

**Where.** `P/ui/Accounts.tsx`, the first `<span>` of each row in the three lists.

**Suggested fix.** `min-w-0 [overflow-wrap:anywhere]` on it, as other lists have. Look at the other screens with such a name too.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-201. The search under Transactions can miss a note with an accent

Area: Transactions, search. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** The search takes a little longer, only while it has words in it. With 200,000 entries it was about 35 ms instead of 15 ms.

**What happens.** An "é" can be stored in two ways that look the same: as one sign, or as an "e" with an accent after it. The search compares the signs. So "café" typed one way doesn't find a note "Café" that is stored the other way, and the totals above the list leave that entry out.

**How likely.** Rare. A keyboard gives the first form. The second can come with an imported file or a text that was copied.

**Where.** `compileTxnFilter` in `P/domain/transactions.ts`.

**Suggested fix.** Bring both texts to one form with `normalize("NFC")` before they are compared. The note stays as it was stored.

**Effort and risk.** S. Low.

**Stored data.** None.

### BUG-202. An account that was emptied can show as "€0" on the Dashboard, with a warning about its cash

Area: Dashboard, Allocation and By account / broker. Severity: Low. Confidence: Confirmed in the browser. Effort: S. Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** None.

**What happens.** An account opens with 250.30 euro, and 100.10 and 150.20 are spent. "By account / broker" has a row "Euro Bank, cash €0 ($0), 0%, $0". Other emptied accounts have none. Adding up cents leaves 0.00000000000003, or as little below zero, and only what is above zero gets a row.

It can also bring up the note under the list: "Broker has cash beside bought holdings whose money moves through no account. If that cash still includes money you spent buying them, it is counted twice". That is for an emptied account with a holding filed under it that was bought and isn't linked to an account. There is no such cash, and who follows the advice takes the price of the holding out of an account that is empty.

The Allocation card did the same by type: "Owed to you, 0%, $0" once somebody had paid back what they owed.

**What is right.** Every total. The Allocation card by currency leaves such a row out (B40).

**Where.** `exposureRows` in `P/domain/exposure.ts`, where the row's cash is added up, and `allocation` in `P/ui/Dashboard.tsx`.

**Suggested fix.** `Math.max(0, withoutResidue(...))` around that cash. The row, its text and the note all go by it. Tried in a review: the text and the note are gone.

**Effort and risk.** S. Low.

**Stored data.** None.

**Status. Fixed** (2026-12-31), approved by the owner. Cash below half a cent counts as none in either card now: no row, no text and no note. A type whose investments are all worth 0 has no row by type now either, as in the other two lists. The same leftover could put a person who has nothing in the filter "Whose money", which is fixed with it. Tests: "an emptied account has no row" in `tests/exposure.test.ts` and a check in the journey "a deposit that pays out, and a flat that is let".

### BUG-203. A second tab brings an old password back, without a word

Area: Password, two tabs. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Medium (every way to set, change, reset or enter a password). Worth fixing: Yes.

- **Performance and storage.** One more read of the settings, once, when another tab has set or changed the password. Otherwise as many as before at each step (counted), no request more, and nothing stored differently.

**What happens** (seen in v1.5.0). The app is open in two tabs of one browser, without a Google Drive folder. In the second tab, tap "Require password again". In the first one, change the password from "one" to "two". The second tab refuses "two" and opens with "one". From then on "one" is the password again, also after a reload, and "two" opens nothing. Nothing says so, and the next backup needs "one".

The same with a folder, while Google Drive can't be reached. And when two open tabs each set a first password, the later one replaced the other: a backup that was made with the first one stayed as it was, but this device had another password than the first tab said.

**How likely.** Rare: it needs two open tabs, of which one is locked, or a first password that is set twice. No entry is lost, and the old password is one that the person knows.

**Decided.** The owner asked for the fix on 2026-12-31.

**Status. Fixed** (2026-12-31). Tabs share what is stored and not what they hold in memory. A locked tab went by its own copy of the password file, which it had read when it was opened, and wrote that one back.
- A tab now notices that the stored password file is another one before each step with a password, and goes by that. The tab that is behind refuses the old password and takes the new one.
- A new password file is stored only in place of the one that the step began with. When two tabs set or change the password in the same moment, the second is told "The password was set or changed in another tab just now, so the one you entered here wasn't taken. Try again."
- A first password is refused when another tab has already set one: "That password wasn't taken. This browser already has another one, entered in another tab: use that one." The tab then goes on with that one, without asking for it, as it would after a reload. When the other tab has locked it since, this one shows that it is locked.
- Tests: "[BUG-203]" in `tests/folder-password.test.ts`, and the journey "a password that is changed in one tab while another one is locked, with no Drive folder" in `e2e/journeys/password.spec.ts`.

### BUG-204. Undoing an import takes out the payout of a settled deposit without a word

Area: Import, fixed deposits. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S to M (estimate). Fix risk: Low. Worth fixing: Yes.

- **Performance and storage.** Estimate: next to nothing, and only when an import is undone. Storage: none.

**What happens.** A deposit can be settled with an entry that is in the bank already, for example one that an import brought. Undoing that import later takes the entry out. The question before it and the message after it don't mention the deposit.

Steps:
1. City Bank has 1,000 rupees. A deposit of 100,000 rupees at 7% simple interest runs from Dec 15, 2025 to Dec 15, 2026.
2. Import a file into City Bank with a purchase of 250 and a credit of 107,000 "FD CLOSURE 0042".
3. Settle the deposit into City Bank and pick that credit under "Already in this account?". City Bank has 107,750.
4. Undo the import in Settings.

What should happen: before anything is taken out, the app says that one of the entries is the payout of the deposit, and what becomes of the deposit.

What happens instead: the question says "This takes out what it added (2 transactions), including rows you edited since", and then "Import undone. Took out 2 transactions." City Bank is back at 1,000. The deposit stays settled, with a sale of 107,000 that belongs to an entry that is gone. So net worth has neither the deposit nor its money: it is 107,000 too low.

Importing the file again doesn't put all of it right:
- Into the same account: the money is back, and so is the tie to the deposit. But the entry isn't left out of reports any more, so 107,000 counts as income. It should be 0, as the money only moved.
- Into another account, because the first one was the wrong one: the money is there, but nothing ties it to the deposit. The 107,000 counts as income here too, and "Review" isn't offered.

Seen in v1.5.0, and in the code of 2026-12-31.

**How likely.** Rare. It takes an import that is undone after a deposit was settled with one of its rows, on the same device and within 30 days. The usual reason to undo is a file in the wrong account, and then the second case follows.

**What is right.** The bank's balance is right for the entries that are left. No entry is lost for good while the person has the file. There is a way back, but nothing on the screen names it: remove the "Sell" from the deposit's history, change the note of the bank entry to "FD settled: " and the deposit's name, and tap Review. That was tried, and it ties the entry again and leaves it out of reports.

**Known.** The "Left" list of BUG-146 says that undoing such an import isn't covered.

**Decided.** Nothing yet.

### BUG-205. A payout in another currency can't be corrected: Total return goes on by what was recorded first

Area: Returns, fixed deposits. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: M (estimate). Fix risk: Medium (Total return is worked out from it). Worth fixing: Later.

- **Performance and storage.** Estimate: none.

**What happens.** When a deposit pays out into an account in another currency, its sale keeps three things: the amount in the deposit's currency, what arrived in the account's currency, and the rate. The form of the "Sell" shows only the first one. A correction there leaves the other two as they were, and nothing says so. Total return uses all three.

Steps:
1. A deposit of 100,000 rupees at 7% simple interest runs from Dec 15, 2025 to Dec 15, 2026. A dollar is 80 rupees on that day.
2. Settle it into Dollar Bank: 1,284 dollars at the bank's rate of 0.012 dollars for a rupee, which is 107,000 rupees.
3. The bank took tax off, so 105,000 rupees or 1,260 dollars is right. Change the "Sell" to 105,000, and the bank entry to 1,260.

What should happen: Total return is 0.8%, as 1,260 dollars are worth 100,800 rupees on that day. The app shows 0.8% when the same payout is settled with these figures from the start.

What happens instead: Total return is 5.0%. The sale still says that 1,284 dollars arrived.

| | Total return | Right |
|---|---|---|
| Settled with 1,284 dollars at 0.012 | 2.7% | 2.7% |
| Both corrected, to 105,000 and 1,260 dollars | 5.0% | 0.8% |
| Settled with 1,337.50 dollars at the day's rate of 0.0125, both corrected | 5.0% | 5.0% |
| The same, only the "Sell" corrected | 5.0% | 7.0%, as the bank still has 107,000 rupees in dollars |

So with both corrected, the error is about as large as the gap between the bank's rate and the day's rate, 4% in the example.

Seen in v1.5.0, and in the code of 2026-12-31.

**How likely.** Rare: a deposit that pays out in another currency, and a payout that is corrected afterwards.

**What is right.** Balances, net worth and Portfolio return go by the corrected figures. Nothing is lost. There is a way to put it right: correct the bank entry, remove the "Sell" from the deposit's history, tap Review, and type the bank's rate. Total return is then 0.8%. No screen says that this is the way.

**Known.** The first point in the "Left" list of BUG-146, and "Known limits" of settled deposits in `docs/MIGRATION_HISTORY.md`. This entry adds the figures.

**Decided.** Nothing yet.

### BUG-206. The "Sell" of a settled deposit doesn't say that the bank has an entry for the same money

Area: Investments, fixed deposits. Severity: Medium. Confidence: Confirmed in the browser. Effort: S (estimate). Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Estimate: next to nothing, when the form opens. Storage: none.

**What happens.** Settling a deposit writes a "Sell" on the deposit and an entry in the bank. They are two records of the same money. Changing one leaves the other as it is. The form of the "Sell" doesn't say so, and names no entry.

Steps:
1. A deposit of 100,000 rupees paid out 107,000 into City Bank on Dec 15, 2026. City Bank had nothing before.
2. The bank took tax off, and 105,000 is right. Under Investments, Closed, open the deposit, tap its "Sell", type 105,000 and save.

What should happen: the form says that this money is also an entry in City Bank, and that it has to be changed there too.

What happens instead: nothing is said, before or after. The deposit says 105,000, and City Bank still has 107,000. Net worth is 2,000 too high until somebody finds the entry. Total return says 5.0%, with 107,000 in the bank for the 100,000 that went in.

The word "remove" beside the "Sell" takes it out at once, without a question. The bank entry stays. The deposit is then missing from the returns, and a line above the list says so and offers Review.

Seen in v1.5.0, and in the code of 2026-12-31.

**How likely.** A payout that is a little less than the app suggested is common, as banks take tax off. Most people see that in the bank's list. Those who go to the deposit first run into this.

**What is right.** Nothing is lost. Changing the bank entry to 105,000 as well puts all figures right.

**Known.** BUG-146 is the other direction, and was closed with a hint in the form of the bank entry. That hint sends people to this form. `docs/MIGRATION_HISTORY.md` has it as a known limit.

**Decided.** Nothing yet.

### BUG-207. "Review" of a settled deposit says "No matching entry" when the bank entry is marked Shared

Area: Investments, fixed deposits. Severity: Low. Confidence: Confirmed by probe and in the browser. Effort: S (estimate). Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Estimate: none.

**What happens.** A settled deposit without a sale is listed under "Review". The app looks for the bank entry of the payout and ties the two. It only takes an entry of the same person as the deposit. When a deposit is settled, an entry marked Shared can be picked too.

Steps:
1. Asha has a deposit of 100,000 rupees at 7% simple interest until Dec 15, 2026. On Dec 17 it paid 105,500 into City Bank. The entry is called "FD settled: Year deposit".
2. Change the person of that entry to "Shared (everyone)".
3. Remove the "Sell" from the deposit's history, and tap Review.

What should happen: Review finds the entry, with 105,500.

What happens instead: it says "No matching entry" and suggests 107,000 on Dec 15, the value with full interest. With "Add sale" the deposit has a return of 7.0% in place of 5.5%, and isn't tied to its entry.

The same happens to every entry with a name of its own, also when its person is right: one that came with an import and was picked when the deposit was settled ("FD CLOSURE 0042"). That is the more likely case.

Seen in v1.5.0, and in the code of 2026-12-31.

**How likely.** Rare. Review is for deposits that were settled before the app recorded a sale, and for those whose "Sell" was removed. The entry that the app itself writes has the deposit's person, so somebody must have changed one of the two.

**What is right.** Balances and net worth. The suggested amount can be typed over: with 105,500 on Dec 17 both returns are right. Nothing is lost.

**Known.** The first point in the "Left" list of BUG-146 names both limits, and `docs/MIGRATION_HISTORY.md` says that the entry is found by its note and owner.

**Decided.** Nothing yet.

### BUG-208. A wrong exchange rate of a past day is believed, and kept for good

Area: Exchange rates, returns. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S to M (estimate). Fix risk: Low to Medium (a check that is too strict refuses a currency that really fell). Worth fixing: Later.

- **Performance and storage.** Estimate: next to nothing for a check of what arrives. More requests if a doubtful rate is asked for again. Storage: none, or a mark on a doubtful rate, on this device only.

**What happens.** For days before the app's own rates begin, it asks frankfurter.dev. Any number between 0.0001 and 1,000,000 for a dollar is taken. It isn't compared with the rates of the days around it or with today's. It is kept on the device and never asked for again, and the figures that use it aren't marked "approx.".

Steps, with a pretend service:
1. Show the app in US dollars. A dollar is 80 rupees, today and in all these years. Asha has had 100,000 rupees in a bank since Dec 15, 2024, and bought a fund for 80,000 rupees on Dec 16, 2024. It is worth 96,800 now.
2. Let the service answer 8 rupees for a dollar for past days.

What should happen: a rate that is ten times off isn't used, or the figure says that it isn't sure.

What happens instead:

| | Shown | Right |
|---|---|---|
| Portfolio return: invested | $10,000 | $1,000 |
| Portfolio return: gain | -$8,790 | $210 |
| Portfolio return: a year | -65.3% | 10.0% |
| Net worth over time: money put in | $22,500 | $2,250 |
| Net worth over time: growth | -$20,040 | $210 |

The service is right again after that, and the app is opened again: nothing changes. A probe with 40 days in between gives the same. No button asks anew. Only clearing the site's data in the browser helps, and that deletes the app's data too.

Seen in v1.5.0, and in the code of 2026-12-31. The card "Net worth over time" (B05, new on 2026-12-31) is one more place that shows it. Total return uses the same rates.

**How likely.** Not seen in real use. The service passes on the reference rates of central banks. BUG-147 was the same trust in the service for the rates of today, and that check doesn't cover past days. An error of ten times stands out, as here. One of a few percent would not.

**What is right.** Balances and net worth of today don't use these rates. Nothing in the person's data is changed, and another device asks for its own rates. A rate outside the wide range is refused, and is asked for again later.

**Decided.** Nothing yet.

### BUG-209. An old transfer between two currencies is missing from both accounts when its day has no rate

Area: Accounts, transfers, exchange rates. Severity: Low. Confidence: Confirmed by probe. Effort: S to M (estimate). Fix risk: Medium (balances change). Worth fixing: Later.

- **Performance and storage.** Estimate: none for the balances. If what arrived is saved, one small field on each such transfer.

**What happens.** A transfer between two currencies has the amount sent and the amount that arrived. When what arrived isn't saved, the app works it out with the rate of that day. When it has no rate for one of the two currencies on that day, it leaves the whole transfer out, on both accounts.

Steps, with a probe:
1. City Bank has 100,000 rupees and Dollar Bank 1,000 dollars.
2. A transfer of 8,000 rupees from City Bank to Dollar Bank on June 10, 2026, without what arrived.
3. The rates that the app stored on June 10 lack the rupee, and so do those of the 6 days before. Today a dollar is 80 rupees. The app shows US dollars.

What should happen: 92,000 rupees and 1,100 dollars, or a clear word at the balance.

What happens instead: 100,000 rupees and 1,000 dollars. The transfer has the mark "not in balance: no rate" in the list of entries. Its form says why, and that what arrived should be typed.

It depends on the currency the app is shown in. In rupees the same data gives 92,000 and 1,100, as the app then uses today's rate for that day.

A device that has no rates at all leaves the transfer out too, until the first ones arrive. A day on which the app wasn't opened is no problem: the last rates before it count, however old they are.

Seen in v1.5.0. In the code of 2026-12-31 it is rarer, as a rate from up to 6 days before is used (BUG-147).

**How likely.** Very rare, as two things have to come together.
- The transfer has no amount that arrived. Since v1.0.0 the form asks for it, and no import of any release writes such a transfer. One way is left: one device adds a transfer between two accounts in rupees, while another one changes the second account to dollars, which is allowed while it is empty there. After the merge the transfer is like that. This was tried, and it still happens.
- The stored rates of that day lack a currency. That needs a day on which the rate service left one out (BUG-147). Not seen in real use.

**What is right.** Net worth: both ends are left out, so the money is still counted once. Nothing is lost. Opening the transfer and typing what arrived puts it right for good.

**Decided.** Nothing yet.

### BUG-210. An exchange rate typed in Settings doesn't reach another open tab

Area: Settings, exchange rates, two tabs. Severity: Low. Confidence: Confirmed by probe and in the browser. Effort: S (estimate). Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Estimate: next to nothing. The settings are read already when a tab is looked at again. Storage: none.

**What happens.** A tab that is looked at again reads the data anew when another tab has changed it (BUG-83). A rate typed in Settings doesn't count as such a change, so the tab goes on with the old one.

Steps:
1. City Bank has 100,000 rupees, and the app shows US dollars. The rate is 80 rupees for a dollar. Open the app in two tabs.
2. In the first tab, type 90 as the rate in Settings. Net worth there is $1,111.
3. Go to the second tab.

What should happen: $1,111 there too.

What happens instead: $1,250, and 80 in its Settings. An entry in the second tab uses the old rate as well: 10 dollars paid from City Bank are filled in as 800 rupees, not 900. Once saved, that amount stays.

After the second tab has saved an entry of its own, it contradicts itself: Settings shows 90, and net worth is still counted with 80.

The new rate arrives when the first tab saves an entry and the second is looked at again, when the second tab fetches rates (within an hour or two, with a connection), when a rate is typed in it, or when it is loaded again.

Seen in v1.5.0, and in the code of 2026-12-31.

**How likely.** Rare: two tabs, and a rate typed by hand. Then it happens every time.

**What is right.** The typed rate is stored and isn't overwritten by the second tab. The rate and the amount can be seen and changed in the form before an entry is saved.

**Decided.** Nothing yet.

### BUG-211. A new password that Google Drive didn't confirm isn't put into the folder by the next sync of another tab

Area: Sync, password, two tabs. Severity: Low. Confidence: Confirmed by probe. Effort: S (estimate). Fix risk: Medium (which password file counts in a shared folder). Worth fixing: Yes, small.

- **Performance and storage.** Estimate: at most one small request more at a sync. Storage: none.

**What happens.** The password is changed while Google Drive doesn't answer. The app says: "The new password is saved on this device, but Google Drive didn't confirm it for the shared folder. The next sync that goes through puts it there." That is so for the tab in which it was changed. A second tab of the same browser that has synced before doesn't put it there, however often it syncs.

Steps, with a pretend Google:
1. Open the app in two tabs, connected to a folder. Sync in both.
2. In the first tab, change the password while uploads to Google Drive fail. The message above appears.
3. Google Drive works again. Add three entries in the second tab, and sync after each one.
4. Set up a new phone with the folder.

What should happen: the phone gets in with the new password.

What happens instead: all three syncs go through, and the phone gets in only with the old password. With the new one it says "Incorrect password".

It ends with the next sync of the first tab, also with "Sync now" when there is nothing to send. If the first tab is closed, it ends when the app is loaded again and then syncs. Loading it alone isn't enough.

Seen in v1.5.0, and in the code of 2026-12-31.

**How likely.** Rare: Google Drive has to fail in that moment, and a second tab has to be open and be the one that is used on.

**What is right.** No data is lost, and all devices that are connected go on syncing. The message says that other devices may still need the old password until then. Somebody who no longer knows it can't add a new device in the meantime.

**Decided.** Nothing yet.

### BUG-212. Restoring an older backup brings its old password back, without a word

Area: Password, backup. Severity: Medium. Confidence: Confirmed by probe and in the browser. Effort: S. Fix risk: Medium (what a restore does on a new, a locked and an open device). Worth fixing: Yes.

- **Performance and storage.** Only while a backup is restored on a device that has a password: without a Google Drive folder the password is checked once more, about 0.1 s (measured on a computer). With a folder that didn't get the password of now yet, typing that one sends four requests more, which put it there. One of them loads the newest snapshot. Nothing is stored differently.

**What happens** (seen in v1.5.0, and in the code of 2026-12-31).
1. Set the password "one" and download a backup.
2. Change the password to "two", and tap "Require password again".
3. Restore the backup. It asks for the password of that time, so enter "one".

What should happen: the data of the backup is back, and the password is still "two".

What happened instead: the data was back and the device was open, with "one" as its password again. After a reload "two" opened nothing, and the next backup needed "one". Nothing said so. With a Google Drive folder, "two" went on working while Google Drive could be reached.

The same happened with a backup from somebody else or from another set of devices, and with one from before a password reset, also when the device was open. Its password became the password of this device. With a folder, the next sync then stopped and asked for the folder's password.

**How likely.** Rare: it needs a backup from before a change of password, or from elsewhere. But it happens just when somebody is putting their data back. They can then be locked out without knowing why. No entry is lost.

**Decided.** The owner asked for the fix on 2027-01-01.

**Status. Fixed** (2027-01-01). A backup holds the password file of the time when it was made, and a restore took that one over, also on a device that had its own.
- A device that has a password now keeps it. The password that is typed for the backup opens the file. It also unlocks the device when it is the password of now. Otherwise a locked device stays locked, with the data restored, and an open one stays open. A device that wasn't unlocked since July 2026, when the app got password files, stays locked and then opens with its own password, unless another device has given the folder such a file already.
- The window that asks for the backup's password says: "The backup doesn't change this device's password." When the device stays locked, the page then says: "The backup is restored. This device is still locked: unlock it with its own password."
- A device without a password still takes the folder's password when that is the one typed, and the backup's otherwise, as before. That is how a new phone is set up from a backup.
- Left: a device that is connected to a folder and has no password yet takes the one of an older backup, without a word. After a reset, or with a backup from elsewhere, the next sync asks for the folder's password. After a change of password it goes on: the old one still opens this device while Google Drive can't be reached, until the new one is typed here.
- Left: somebody who forgot the password of now can't open a locked device with an older backup and its password any more. "Forgot your password? Reset it." is the way for that. It refuses when the folder has newer changes than this device, and while Google has signed the app out (BUG-213). If no other device is open either, those changes can still be reached when the password was changed and not reset: connect a browser that has no data of this app yet to the folder, and restore the older backup there.
- Tests: "[BUG-212]" in `tests/folder-password.test.ts`, and the step "a backup from before a change of password brings its data to the locked phone, and not its password" in `e2e/journeys/backup.spec.ts`.

### BUG-213. A forgotten password can't be reset while Google has signed the app out, and the button to sign in again is hidden

Area: Password, Google sign-in. Severity: Medium. Confidence: Confirmed by probe, the hidden button by reading. Effort: S (estimate). Fix risk: Low. Worth fixing: Yes, small.

- **Performance and storage.** Estimate: none.

**What happens.** Somebody who forgot the password is told to use "Forgot your password? Reset it." For a device with a Google Drive folder that needs Google, and Google signs the app out about every hour. So a locked device is usually signed out. The reset then says to reconnect Google, but Settings shows no Reconnect button while the device is locked, and the line at the top of the page says to unlock first. The two send the person to each other.

Steps, with a pretend Google:
1. Connect a folder, set the password "one", add an entry and sync.
2. Tap "Require password again".
3. Wait two hours, and open the app again.
4. Tap "Forgot your password? Reset it." and enter "two" as the new password.

What should happen: the password is reset, or the app says how to sign in to Google and has a button for it.

What happens instead: "Google sign-in expired. Reconnect Google to resume syncing." There is no Reconnect button on the page.

There is a way round it: tap "Re-pick folder" in Settings, pick the same folder, and reset after that. It was tried: the entry is there, and a new device gets in with "two". Nothing in the app says so.

Seen in v1.6.0. v1.5.0 does the same, but there an older backup and its password also opened the device. Since BUG-212 was fixed they don't.

**How likely.** Rare: the password has to be forgotten. But then it happens nearly every time.

**What is right.** No data is lost. The data on the device stays there, and the app shows it.

**Decided.** Nothing yet.

### BUG-214. After a password change on another device, a backup from this one still needs the old password

Area: Password, backup, several devices. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M (estimate). Fix risk: Medium (which password file a device goes by). Worth fixing: Yes.

- **Performance and storage.** Estimate: none.

**What happens.** The password is changed on one device. Another device that is open goes on syncing, and doesn't ask for the new password. A backup that is downloaded there is still sealed for the old one, and nothing says so.

Steps, with a pretend Google:
1. Connect a phone and a laptop to one folder, with the password "one". Sync both.
2. On the phone, change the password to "two".
3. On the laptop, add an entry and sync. Open the app again, and sync once more.
4. Tap "Download backup" on the laptop, and restore the file on a new device.

What should happen: the file opens with "two", or the laptop asks for the new password first, as a second tab does since BUG-30 was fixed.

What happens instead: the file opens with "one" only. A backup from the phone opens with "two".

It ends when the new password is typed on the laptop: tap "Require password again" and unlock with "two". The next backup opens with "two".

So these texts aren't true on such a laptop: the ⓘ of "Backup & restore" and the window that asks for a backup's password both say that a file opens with the password that was in use when it was downloaded.

Seen in v1.6.0 and in v1.5.0.

**How likely.** It happens each time that somebody with two devices changes the password on one and makes a backup on the other. It does harm when the backup is needed and the old password is forgotten, which can be why it was changed.

**What is right.** No data is lost. What is synced opens with the new password, and the old one doesn't unlock the laptop any more once it is locked.

**Decided.** Nothing yet.

## Already in the backlog, not repeated as bugs

These were seen again during the audit. `docs/BACKLOG.md` already describes them, so they have no entry above.

- No confirmation and no undo when deleting a transaction, a holding or one entry of a holding (B01, partly done 2026-12-25: deleting a holding asks first).
- No account shows its own balance anywhere, so a wrong balance cannot be spotted (B04, whose balances per account are built: Show balances on the Accounts screen, and one account's balance above its transactions). This made BUG-01 (fixed since) and the opening-balance items much harder to notice.
- The category list is not added up under parent categories (B06).
- The ledger totals and the category list use today's exchange rate, the monthly chart uses each day's rate, so the same period can show two totals (B07, done 2026-12-31).
- A value of any age counts as current, the fund price's own date is thrown away, and a value typed today loses to a price refresh (B11, done 2026-12-22 except the fund price's own date).
- There is no way back after Replace, Merge or Restore (B03; Merge has one now, Undo merge). Several sync items above would hurt much less with it.
- Import does not remember a bank's column mapping, and rows typed by hand are not compared with file rows (B08). Also seen in the import and in the same spirit: the first line with text is always taken as the header, only commas are accepted as the separator, "row N" in messages counts data rows and not file lines, and an import id contains the full note text.
- A row deleted on one device can come back after a merge. The backlog lists this under "Considered and not recommended". Two of its consequences are new and are entered above as bugs, because nobody deleted anything on purpose there: the doubled holding after "Set quantity held", and the restore that does not hold.
- Two tabs refreshing wallets at once, and a receipt token that keeps its value when its position answers without it (both under "Considered and not recommended").

## By design, noted so nobody is surprised

- These settings stay on the device and are not part of a backup or of sync: the display currency, cached exchange rates, manual exchange-rate overrides, tokens added to the wallet token list, and the import's remembered names.
- The data key can be exported by the page that holds it. That is needed for backups and password changes.
- If the owner stops tracking a lending position whose share token is on their own token list, the money comes back at the next full refresh as a token holding.
- Wallet reading covers the documented set only. Token accounts other than the standard one are read as 0. Native stake accounts, liquidity pool positions, other protocols and other chains are not read.

## Checked and found correct

- Yearly return (XIRR) on ordinary inputs: 10% over one year, a leap year (9.9714%), a 50% loss over two years, a 99.9% loss, very large amounts, and a case with two valid answers (`probe_returns.ts` case 1 and 3).
- XIRR on 4,000 made-up but realistic series (monthly purchases over 1 to 120 months, occasional withdrawals, final value from 5% to 600% of the money put in), compared with an independent solver: no wrong answer, no missing answer, largest difference 0.0000000002% (`probe_xirr_fuzz.ts`).
- "Total return": salary in and spending out with no growth gives 0%, idle cash next to a 20% holding gives 10%, savings interest of 5% for one year gives 5.00% and a value of 1,050 (`probe_returns.ts` cases 5 to 7).
- Savings interest (daily balance, credited monthly to yearly, no interest while overdrawn) against an independent day-by-day simulation of 600 random accounts: largest difference under one millionth of a currency unit. Fixed deposit growth matches the textbook formula for whole periods and stops at maturity. A term of one calendar year that contains 29 February is counted as 366/365 of a year, about 0.02% more than a bank would pay (`probe_interest_fuzz.ts`).
- Returns in another currency: each cashflow is converted at its own day's rate when that rate is known (gain 0 where the holding only moved with the currency), a missing past rate falls back to a cached rate and is counted as "approx.", and nothing is converted when the holding is in the display currency (`probe_fx_returns.ts`). Both sides of a conversion are checked before a rate is called exact (`holdings.ts:492`).
- Per-person parts of every account add up to the account's balance, including equal splits (`probe_networth.ts`, totals 900 and 3,500).
- Card auto-pay in the plain case: one payment per closed statement, for the statement amount, on the due date (`probe_accounts.ts` case 3).
- A currency with no exchange rate counts as 0 and the Dashboard, the ledger and the Investments summary each say so (`Dashboard.tsx:247-250`, `Expenses.tsx:376-378`, `Investments.tsx:362`).
- A transfer whose other account is missing, or that cannot be converted, is skipped as a whole, never half applied (`networth.ts:163-178`).
- An account's currency is locked once it has history (`Accounts.tsx:405-459`). Also when an investment uses it only as its cash account, since BUG-135. A person, account or category that is still used cannot be deleted (`store.ts:439-455` and the matching guards).
- Settling a fixed deposit into an account in another currency converts the suggested amount at today's rate and stores it in the account's currency (`Investments.tsx:1645-1652`, `store.ts:636-647`).
- The savings-interest option warns that it is an estimate and that recorded interest income would be counted twice (`Accounts.tsx:531-534`).
- Type check and the 14 existing test suites pass at this commit.

**Import**
- A realistic broker file with negative buy amounts, fees, a sell and a dividend: units 16, cost 2,002, proceeds plus dividend 484, all as worked out by hand (`probe_import_sanity.ts`).
- The same file with the same mapping adds nothing the second time. Two identical rows on the same day inside one file are both kept.
- A bond priced per 100 of face value: cost 9,883 as expected.
- When an import covers a holding's whole history, the opening estimate is replaced, cost is kept, and undo restores the estimate exactly.
- File reading: byte order mark, Windows line ends, quoted commas and Indian digit grouping are read correctly. 31/02 is refused and never rolls into March (`probe_import_parse.ts`).
- "Reporting only" leaves the account balance unchanged. A USD row for an INR account is skipped with a reason. Undo never touches rows the owner typed. An imported row that was edited later is still seen as already imported.
- 60,000 rows take under 0.3 seconds per step. Empty files and files with only a header give a clear message (`probe_import_misc.ts`).

**Sync, merge and backup**
- A backup written and read back is identical for every collection and field. A wrong password, one changed character and a cut-off file are all refused before anything is written (`probe_sync_backup_roundtrip.ts`).
- A backup in the old format restores and is upgraded (`probe_sync_v1_backup.ts`).
- 120 per-conflict choices in a merge land on the right records, and the dialog's counts match the result (`probe_sync_merge_choices.ts`). The dialog shows every conflict. A merge cannot create a reference to a record that neither side has.
- Replace and merge are refused if the data changed while the review was open. After a restore, the next upload never overwrites unread data in the folder without asking.
- Fixed ids prevent duplicates for daily automatic values, wallet holdings, card auto-pay and rows imported twice.
- Encryption settings as read in the code: PBKDF2 with SHA-256 and 600,000 rounds, a 16-byte salt, AES-GCM with a 256-bit key, a fresh 12-byte nonce for every write, and a wrapping key that cannot be exported. A locked vault never writes plain text. A password change keeps the data key.
- The database adapter handles an aborted transaction in its normal write path, and a schema upgrade never deletes a store.

**Wallets**
- EVM amounts: 9 positions compared with exact whole-number maths, all equal to the cent. This covers 18, 8 and 6 decimals, a balance beyond 2 to the power 64, ETH priced apart from wrapped ETH, the same address on two chains as separate holdings, Aave as supplied minus borrowed, and a position with more debt than deposits (`probe_wallet_evm_numbers.ts`).
- The call data the app sends was decoded with a separate decoder written from the ABI rules, and matches.
- Failures: 13 EVM cases and 20 Solana cases (nodes down, rate limits, error objects with a success status, empty or short answers, prices missing or 0, one chain down). Every value stayed and every case was reported, except the well-formed but wrong answers listed above (`probe_wallet_evm_failures.ts`, `probe_wallet_sol_failures.ts`).
- Money counted once: 600 random sequences of 45 steps each (wallet changes, 11 kinds of failure, stop tracking, track again, delete, token list changes), 24,266 checks, 0 failures. Share tokens of lending positions were never counted next to their position (`probe_wallet_fuzz.ts`).
- Two wallets of the same chain family: each account got its own wallet's money, and a stranger's row in a combined answer was ignored (`probe_wallet_twowallets.ts`).
- Privacy: 32 captured requests to 6 hosts carried only the wallet address, token addresses and derived token account addresses. No names, ids, amounts or extra headers (`probe_wallet_privacy.ts`).
- A value typed or edited by hand today is not overwritten by a refresh.

## Not covered

- Only BUG-01 and the holding currency item were run in a browser (desktop size). Nothing was run on a real phone. The decimal keypad statements in BUG-01 and the decimal comma item rest on how phone keypads are known to behave.
- No real Google account, Google Sheet, price service, exchange-rate service or wallet node was contacted. The exact answers of those services (for example how Google Finance reports London prices in pence) were not checked.
- The retirement calculator and its import of Portfolio data, except where its code comments confirm a Portfolio behaviour.
- Performance with very large data sets, and storage limits of the browser.
- The Google account guard and folder password logic were reviewed in depth before this audit. Here only the six known items and what was noticed next to them were checked again.
- Layout, accessibility and wording beyond the cases listed.
- The browser's own database (IndexedDB) was never run. The probes use the in-memory database. The item about a damaged plain backup and the item about silent save failures rest on how IndexedDB is specified to behave, and each deserves one check in a real browser before or with the fix.
- The import wizards were not run in a browser. Imports from two tabs or two devices at once, and real bank or broker files, were not tried.
- Real Google Drive behaviour, races between tabs, how the sync dialogs render, and very large data sets in sync.
- Live wallet services: the real shape and units of the lending services' answers, whether one request really accepts several wallets, and whether a service still answers without a key. Token-2022 tokens with interest or scaling. How two devices settle the same day's wallet value.
