# Portfolio app: bug audit

## What this is

An audit of the Portfolio (investment) app at commit 3b065d6, the version that is deployed. The aim was to find and document problems, not to fix them. No source or test file was changed.

There are 84 entries: 2 Critical, 20 High, 32 Medium and 30 Low. BUG-80 and BUG-81 were added on 2026-12-18 by a later review of sync, BUG-82 and BUG-83 on 2026-12-19, and BUG-84 on 2026-12-19 while measuring B22 on the large test data. The entries marked "Yes, soon" in the last column of the summary are the ones to start with. Several entries are small and share one cause, so the number of separate fixes is lower than 84.

**In scope.** Everything under `src/features/portfolio/` and the libraries it uses (`src/lib/money`, `fx`, `prices`, `sync`, `storage`, `crypto`, `google`, `solana`, `evm`, `util`), and how `src/App.tsx` mounts it. The retirement calculator was out of scope.

**How it was done.**
- Five passes: the money and returns logic, CSV import, sync merge and backup, the six known sync items, and wallets. The last four were done by helper reviewers. Their key probes were run again and their line references spot-checked before a finding was entered here.
- Reading the code from first principles. The existing tests were not trusted, because they were written to match the code. They all pass at this commit (14 suites, type check clean), including for every bug below.
- Probes: small scripts that load the real modules and print what they return, next to a value worked out by hand. Each finding says which probe shows it and what it printed. The probes are kept outside the repository by the owner and run with `npx --prefix <repo> tsx <probe file>`; they import the app's modules from a frozen copy of this commit. They are not needed to fix anything: each entry gives the steps and the expected figures.
- Sync, backup, wallet and import probes use an in-memory database and a pretend Google or a pretend network. No real account, wallet address or network service was used.
- Two findings were also checked in a browser: a private headless Chrome with a throwaway profile and made-up sample data, driven by script (`ui_*.js` in the probe folder). The other findings about forms are from reading the form code, and say so.

**How to read the labels.**
- Severity. Critical: a wrong money figure a person would act on, or lost or damaged data, in a normal flow. High: the same in an unusual but realistic situation, or a seriously misleading display. Medium: wrong in edge cases, or confusing, with limited harm. Low: wording, cosmetics, minor robustness.
- Confidence. "Confirmed by probe", "Confirmed by reading" (the exact lines are given), or "Suspected" (with the reason it was not confirmed).
- Effort. S: under an hour. M: a few hours. L: a day or more.
- Fix risk. How likely a fix is to break something else. It says when stored data would need a repair.
- The six open items from the earlier sync review are included and marked "known, from the sync review". Each was checked again and is still true at this commit.

## Summary

| ID | Title | Area | Severity | Confidence | Effort | Fix risk | Worth fixing |
|---|---|---|---|---|---|---|---|
| BUG-01 | A loan or card debt typed as a normal (positive) number is counted as money you own | Net worth, Accounts | Critical | Confirmed by probe and in the browser | M | Medium (existing accounts need a one-time review, no schema change) | Yes, soon |
| BUG-02 | Importing broker history into a holding that was added by hand doubles its units and cost, with no warning | Import, holdings | Critical | Confirmed by probe | M | Medium (replacing hand-entered buys must be an explicit, undoable choice) | Yes, soon |
| BUG-03 | Correcting a holding's quantity on one device, then merging on another, counts the holding twice, and the first device takes the result back without asking | Sync, merge | High | Confirmed by probe | S to M for the direct causes, L for a general fix | Low for the direct fixes, High for recording deletions in general (changes stored data and merge together) | Fixed |
| BUG-04 | A backup restore is undone by any other device that merges, and the restoring device takes the removed rows back without asking | Sync, restore | High | Confirmed by probe | S for the wording, M for the guard | Low | Fixed |
| BUG-05 | On merge, an edit to an account, holding, person, category or holding entry made on the other device is pre-selected to be thrown away | Sync, merge | High | Confirmed by probe | M | Medium (more starts would show a review unless bookkeeping fields are ignored in the comparison) | Fixed |
| BUG-06 | "By family member" ignores money moved between two people's accounts | Net worth by person | High | Confirmed by probe | M | Medium (changes every per-person figure, nothing stored changes) | Fixed |
| BUG-07 | A holding entered by cost only, then given a buy with units, is priced as if only the new units exist | Investments, live prices | High | Confirmed by probe | S | Low | Fixed |
| BUG-08 | A fixed deposit with a value typed by hand ignores every deposit added after that value | Investments, fixed deposits | High | Confirmed by probe | S | Low | Fixed |
| BUG-09 | A holding's currency can change after it has history, and choosing an account changes it without asking | Investments, holding form | High | Confirmed in the browser | S | Low | Fixed |
| BUG-10 | Settling a fixed deposit erases the interest it earned from both return figures | Returns, fixed deposits | High | Confirmed by probe | M | Medium (a repair of already settled deposits is optional and needs care) | Fixed |
| BUG-11 | Switching card auto-pay off, archiving the card or changing the paying account rewrites every past auto-payment | Accounts, card auto-pay | High | Confirmed by probe | M | Medium (every synced device rebuilds these rows, so all must run the new rule) | Fixed |
| BUG-12 | Transaction import turns expenses into income for card exports and for expense sheets that contain one refund | Import, transactions | High | Confirmed by probe | S | Low | Yes, soon |
| BUG-13 | Negative numbers in separate debit and credit columns flip the direction of every such row | Import, transactions | High | Confirmed by probe | S | Low | Fixed |
| BUG-14 | Importing the same file twice doubles everything if one column is mapped differently the second time | Import, duplicates | High | Confirmed by probe | M | Low (the extra check must only warn, never drop rows) | Yes |
| BUG-15 | An account created by an import is not remembered, so the next import can land in another person's account of the same name and add every row again | Import, transactions | High | Confirmed by probe | S | Low | Yes |
| BUG-16 | A repeat import creates a second copy of a holding that was archived, renamed, or first imported under another account choice | Import, holdings | High | Confirmed by probe | M | Medium (a new optional field on holdings that syncs) | Yes |
| BUG-17 | Importing both a bank and a card statement counts card payments twice in reports and invents income | Import, transactions, reports | High | Confirmed by probe (a known design limit: the wizard does not mention it) | S for a warning, M to L for pairing | Low | Yes |
| BUG-18 | Importing part of a holding's history deletes the owner's cost estimate and collapses the cost basis | Import, holdings | High | Confirmed by probe | M | Medium (keeping an estimate can count money twice, so the choice must be visible) | Yes |
| BUG-19 | Restoring a damaged plain backup can wipe most of the local database while the screen still shows the old data | Storage, restore | High | Confirmed by reading (the browser database was not run; rests on standard IndexedDB behaviour) | S to M | Low | Yes, soon |
| BUG-20 | A price or wallet refresh has no visible effect when a value with a later date exists, and still says "Updated" | Investments, refresh | High | Confirmed by probe (wallet refresh), confirmed by reading (ticker price refresh) | S to M | Medium (the rule "never overwrite a value entered by hand" must stay intact) | Fixed |
| BUG-21 | Wallet holdings keep counting at their last value, with no warning, once no account reads the wallet any more | Wallets | High | Confirmed by probe | M | Low (do not archive holdings automatically, their cost records live on them) | Yes |
| BUG-22 | A buy or sell dated in the past leaves the saved value at the old quantity | Investments, valuation | Medium | Confirmed by probe | S | Low | Fixed |
| BUG-23 | A sale can leave a holding with negative units: property or gold entered by value cannot be sold, and overselling is accepted | Investments, sell | Medium | Confirmed by probe | M | Low | Yes |
| BUG-24 | A fixed deposit shows no value for the rest of the evening after an entry dated today, for people west of UTC | Investments, fixed deposits, time zones | Medium | Confirmed by probe | S | Low | Yes |
| BUG-25 | The "As of" date of an opening balance is ignored: older transactions added later are counted on top of it | Accounts, balances | Medium | Confirmed by probe | M | Medium (changes balances of accounts that have rows before the date) | Partly fixed. The rest: Yes |
| BUG-26 | Editing the amount of a transfer between two currencies keeps the old amount on the receiving side | Transactions, transfers | Medium | Confirmed by reading | S | Low | Yes |
| BUG-27 | Number fields do not accept a decimal comma, and two places drop the typed value silently | Forms | Medium | Confirmed by reading | S | Low | Yes |
| BUG-28 | Card auto-pay pays a statement a second time when it was paid by hand before the due date | Accounts, card auto-pay | Medium | Confirmed by probe | M | Medium (auto-pay rows are derived on every device) | Later |
| BUG-29 | Restore applies any JSON that parses: a file without a numeric version cuts the device off from sync while it says "synced" | Sync, restore | Medium | Confirmed by probe | S to M | Low (files that load today could be refused, so keep accepting numbers written as text) | Yes |
| BUG-30 | "Change password" says existing backups stay readable, but a backup downloaded earlier opens on a new device only with the old password | Backup, password | Medium | Confirmed by probe | S | Low | Yes, soon |
| BUG-31 | A restore cannot be completed when the folder holds a snapshot this device has not read | Sync, restore | Medium | Confirmed by probe | M | High (it is exactly the overwrite the upload guard exists to stop) | Partly fixed. The rest: Later |
| BUG-32 | The merge dialog lists conflicts that are not real differences | Sync, merge | Medium | Confirmed by probe | S | Low | Yes |
| BUG-33 | If a save or delete fails, the form still closes and nothing is said | Forms, robustness | Medium | Confirmed by reading | M | Low | Partly fixed. The rest: Yes |
| BUG-34 | A lending service that answers "OK" with an empty or partial list sets real positions to 0, with no warning | Wallets, Solana lending | Medium | Confirmed by probe for the app's behaviour. Not known whether the services ever answer this way (no live service was contacted) | S for a banner line, M for the rest | Low for the banner line. Medium for the rest (a closed position could keep its value if a service really drops closed rows) | Yes |
| BUG-35 | Recording a buy dated today on a wallet holding blanks its value, and a failed re-read says nothing | Wallets | Medium | Confirmed by probe | S | Low | Partly fixed. The rest: Yes |
| BUG-36 | Returns show a total loss after money moves between two positions of the same wallet | Wallets, returns | Medium | Confirmed by probe | S for a note, M to L for a "moved to" action | Low for the note | Yes |
| BUG-37 | After a forgotten-password reset, reloading the same tab stalls sync on "Vault doesn't match" (known, from the sync review) | Sync, folder password | Medium | Confirmed by probe (known, from the sync review; still true) | S | Low | Yes |
| BUG-38 | An interrupted forgotten-password reset leaves no way forward in the app after reopening (known, from the sync review) | Sync, folder password | Medium | Confirmed by probe (known, from the sync review; still true) | M | Medium (touches the rule for dropping a key and the check before every upload) | Yes |
| BUG-39 | A device gives up the folder's key when the newest snapshot from another device is damaged and the password file is missing (known, from the sync review) | Sync, folder password | Medium | Confirmed by probe (known, from the sync review; still true) | M | Medium (this check is what stops a device putting its password file into someone else's folder) | Yes |
| BUG-40 | "Turn on protection" can start a second key over a folder that is already encrypted | Sync, folder password | Medium | Confirmed by probe | S | Medium (the guard decides when a device may create a key) | Yes |
| BUG-41 | Undoing an import deletes the account it created, together with the opening balance the owner added afterwards | Import, undo | Medium | Confirmed by probe | S | Low | Yes |
| BUG-42 | "Type" column mode misreads common values and ignores the sign of the amount | Import, transactions | Medium | Confirmed by probe | S to M | Low | Yes |
| BUG-43 | A reversed buy (negative quantity and negative amount) adds cost instead of being skipped | Import, holdings | Medium | Confirmed by probe | S | Low | Yes |
| BUG-44 | European number formats are half accepted: some rows are skipped and others come in wrong by a factor of 1000 | Import, number parsing | Medium | Confirmed by probe | S to M | Low | Yes |
| BUG-45 | Holdings import writes amounts of another currency into a holding without converting, with only a warning line | Import, holdings | Medium | Confirmed by probe | S | Low | Yes |
| BUG-46 | Share splits, bonus shares and reinvested dividends cannot be imported correctly, and the defaults drop or misfile them | Import, holdings | Medium | Confirmed by probe | S to M | Low | Yes |
| BUG-47 | Import fees: a fee column written as negative numbers is dropped, and a fee is added twice when the amount already includes it | Import, holdings | Medium | Confirmed by probe | S | Low | Later |
| BUG-48 | A CSV file that breaks the quoting rules can change amounts or lose rows with nothing reported | Import, file reading | Medium | Confirmed by probe | S | Low | Yes |
| BUG-49 | The "which currency is this file in" question is skipped when a currency column exists but does not hold currency codes | Import, transactions | Medium | Confirmed by probe | S | Low | Yes |
| BUG-50 | Choosing the file in the transaction import jumps past the options of step 1 | Import, transactions | Medium | Confirmed by reading | S | Low | Yes |
| BUG-51 | A real purchase is dropped as a duplicate when an identical row arrives in another file for the same holding | Import, duplicates | Medium | Confirmed by probe | M | Low | Later |
| BUG-52 | A transaction dated in the future already changes today's balance and net worth | Accounts, balances | Low | Confirmed by probe | S | Low | Later |
| BUG-53 | Yearly return (XIRR) gives a wrong or missing answer in three edge cases | Returns | Low | Confirmed by probe | S | Low | Later |
| BUG-54 | A fee typed on a dividend, value or adjustment entry is saved but never used | Investments, entries | Low | Confirmed by probe | S | Low | Later |
| BUG-55 | Google Finance prices are matched by row position, so two refreshes at once could swap prices | Live prices, Google Sheet | Low | Confirmed by reading | S | Low | Later |
| BUG-56 | The first deposit or cost of a holding can only be edited through "Set quantity held", which demands a quantity | Investments, holding detail | Low | Confirmed by reading | S | Low | Later |
| BUG-57 | A manual exchange rate is applied on every keystroke while it is being typed | Settings, exchange rates | Low | Confirmed by reading | S | Low | Later |
| BUG-58 | The amber message in Settings stays after the folder's password has been accepted (known, from the sync review) | Settings, sync messages | Low | Confirmed by reading (known, from the sync review; still true) | S | Low | Yes |
| BUG-59 | Restoring a backup with the folder's password leaves the "different password" banner up (known, from the sync review) | Sync, restore | Low | Confirmed by probe (known, from the sync review; still true) | S | Low | Yes |
| BUG-60 | Password messages contradict each other, and say "your data" where the folder's password is meant (known, from the sync review) | Sync, wording | Low | Confirmed by probe (known, from the sync review; still true) | S | Low | Yes |
| BUG-61 | The reset's "this device is behind" message tells the owner to use a control that does not exist | Sync, wording | Low | Confirmed by reading | S | Low | Yes |
| BUG-62 | A crash between two writes can leave the device's key and its password record out of step | Sync, folder password | Low | Suspected (by reading, the window is one step wide and was not reproduced) | M | Medium | Later |
| BUG-63 | The import undo list keeps only the last 25 imports, while the screen says "kept for 30 days" | Import, undo | Low | Confirmed by probe | S | Low | Yes |
| BUG-64 | Import date edge cases: future dates in holdings, two-digit years, trailing characters, silent day-first guess | Import, dates | Low | Confirmed by probe | S | Low | Yes |
| BUG-65 | Common ways of writing amounts are refused, so rows or whole files are skipped | Import, number parsing | Low | Confirmed by probe | S | Low | Yes |
| BUG-66 | Undo can leave an empty holding behind, or restore an old cost next to a newer one | Import, undo | Low | Confirmed by probe | S | Low | Later |
| BUG-67 | A cell that equals a built-in JavaScript property name (such as "constructor") crashes the transaction import | Import, robustness | Low | Confirmed by probe | S | Low | Later |
| BUG-68 | The import's column guesses can pick the wrong column | Import, column mapping | Low | Confirmed by probe | S | Low | Yes |
| BUG-69 | Smaller gaps between the import preview and what is written | Import, holdings | Low | Confirmed by probe | S | Low | Later |
| BUG-70 | An imported row that the owner deleted comes back on the next import of the same file | Import, duplicates | Low | Confirmed by probe | S to M | Low | Later |
| BUG-71 | A device with a wrong clock wins merge defaults and is labelled "edited more recently" | Sync, merge | Low | Confirmed by probe | S | Low | Fixed |
| BUG-72 | The review before a replace or restore lists at most 50 rows of each kind, and applies all of them | Sync, review dialog | Low | Confirmed by reading | S | Low | Later |
| BUG-73 | A damaged encrypted backup is reported as a wrong password | Backup, wording | Low | Confirmed by probe | S | Low | Yes |
| BUG-74 | A restore does not check whether the data changed while its review dialog was open | Sync, restore | Low | Confirmed by reading | S | Low | Fixed |
| BUG-75 | Picking sides per conflict can produce a category three levels deep, which the two-level screens cannot show | Sync, merge | Low | Confirmed by probe | S | Low | Later |
| BUG-76 | Saving the key in the browser would never finish if its database transaction were aborted | Storage, key store | Low | Confirmed by reading | S | Low | Later |
| BUG-77 | Two listed lending positions that map to the same key: the second is dropped without a word | Wallets, Kamino | Low | Confirmed by probe for the app's behaviour. Not known whether the service ever lists two entries with one key | S | Low | Later |
| BUG-78 | Address checks: a mistyped EVM address is accepted, and a 32-byte secret has the same shape as a Solana address | Wallets, address entry | Low | Confirmed by probe | S to M | Low | Later |
| BUG-79 | Smaller wallet robustness points | Wallets, robustness | Low | Confirmed by probe or by reading, as marked | S each | Low | Later |
| BUG-80 | A card payment that fell due while the app was closed turns a simple catch-up into a review | Sync, card auto-pay | Medium | Confirmed by probe | S | Low | Fixed |
| BUG-81 | A card payment is recorded with this device's old card settings when another device changed them before the due date | Sync, card auto-pay | Medium | Confirmed by probe | M | Medium (when auto-pay runs is shared by every review path) | Fixed |
| BUG-82 | A merge asks which amount to keep for a card payment that auto-pay works out again anyway | Sync, merge, card auto-pay | Low | Confirmed by probe | S | Low | Fixed |
| BUG-83 | A tab keeps showing data another tab has since changed, such as a merge that tab undid | Sync, two tabs | Low | Confirmed by probe | S | Low | Fixed |
| BUG-84 | With a large history, opening Net worth, Holdings, a return or a breakdown on the Dashboard blanks the whole app | Returns, Dashboard | High | Confirmed in the browser | S | Low | Fixed |

## The bugs in detail

### BUG-01. A loan or card debt typed as a normal (positive) number is counted as money you own

Area: Net worth, Accounts. Severity: Critical. Confidence: Confirmed by probe and in the browser. Effort: M. Fix risk: Medium (existing accounts need a one-time review, no schema change). Worth fixing: Yes, soon.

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

### BUG-02. Importing broker history into a holding that was added by hand doubles its units and cost, with no warning

Area: Import, holdings. Severity: Critical. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (replacing hand-entered buys must be an explicit, undoable choice). Worth fixing: Yes, soon.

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

### BUG-03. Correcting a holding's quantity on one device, then merging on another, counts the holding twice, and the first device takes the result back without asking

Area: Sync, merge. Severity: High. Confidence: Confirmed by probe. Effort: S to M for the direct causes, L for a general fix. Fix risk: Low for the direct fixes, High for recording deletions in general (changes stored data and merge together). Worth fixing: Yes, soon.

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

**What happens.** Only transactions record when they were last edited. For the five other kinds of record the merge cannot tell which copy is newer and pre-selects this device's copy. If the other device made the edit, accepting the defaults reverts it. The device that made the edit has nothing unsynced, so its review then says "This device has no unsynced changes, so this just brings it up to date" although its own edits are being reverted. The merge dialog does explain that undated conflicts start on this device's copy, and each one can be changed by hand.

**Steps.** Phone: settle a fixed deposit (holding archived, 535,000 paid into the bank) and correct the bank's opening balance to 2,500. Tablet (has not seen this, has one unsynced edit): merge and accept the pre-selected choices.

**Expected vs actual.** Expected: the newer edits win, or at least are not the default loser. Actual on the tablet: the deposit is active again while the 535,000 payout is kept, so that money counts twice, and the opening balance is back to 1,000. The phone is then offered this as a simple update.

**Evidence.** `src/lib/sync/merge.ts:177-180` (`bothTimestamped && bAt > aAt ? "theirs" : "mine"`), `src/features/portfolio/model/types.ts` (only `Transaction` has `updatedAt`), `src/features/portfolio/ui/MergeModal.tsx:107-117`, `src/features/portfolio/ui/DiffModal.tsx:225-226`. Probe `probe_sync_untimed_default.ts` printed `conflict holdings/FD1: fields=archived pre-selected=mine fromTimestamps=false mine=[null] theirs=[true]`, `TABLET after merge with the pre-selected choices: FD archived: undefined | bank opening: 1000 | settle txns: income 535000 into A1`, `phone diff: {"added":1,"removed":0,"modified":2,"changed":true} | hasLocalChanges: false`.

**Suggested fix.** Stamp an edit time in every save method for all six kinds of record. The merge already prefers the newer copy when both have a stamp. Change the "just brings it up to date" text when the difference contains changed records.

**Effort and risk.** M. Risk Medium: the comparison counts a stamp-only difference as "changed", so it must ignore bookkeeping fields or more starts will show a review.

**Stored data.** No migration. Records without a stamp behave as today.

**Worth fixing.** Yes. The default choice is wrong exactly when two people use the app.

**Status. Fixed** for records saved from now on. Every local write stamps the people, accounts, categories, holdings and holding entries it puts with `editedAt` (`stampEdits`, called from `commit` in `src/features/portfolio/state/store.ts`; a merge, pull or restore writes records as they arrived). The merge reads `editedAt` where a record has no `updatedAt`, so it pre-selects the newer copy as it does for transactions, and a copy that differs only in its edit time is no conflict and no change in the pull review (`src/lib/sync/merge.ts`, `src/lib/sync/diff.ts`). The pull review no longer says "just brings it up to date" when records changed; it asks the user to check them. Since 2026-12-18 it also counts the changed records whose copy on this device is the newer one by the merge's own rule (a later edit time, or the only one: `newerHere` and `suggestFor` in `src/lib/sync/merge.ts`). When there are any it warns that loading puts the older copies back and offers Merge, which pre-selects this device's copies, also on a device with nothing unsynced: the device that made an edit used to be offered only the load, after a merge elsewhere had kept the older copy. It still names the case where the other device's copy is right (kept there on purpose, or changed with an older version of the app). A device on an older version of the app still offers only the load there. Test "a merge elsewhere kept an older copy" in `tests/two-devices.test.ts`. A different name from `updatedAt` on purpose: an older copy keeps the stamp unchanged when its forms edit a record, and its merge would then prefer that stale time. Test "[store] BUG-05" in `tests/store.test.ts` replays the steps above: the phone's two edits and the tablet's own rename are each pre-selected. Limits: a record last saved before this change has no stamp. Since 2026-12-18 a merge pre-selects the copy that has one (BUG-71), so the first edit made on a current copy is kept, while an edit made with an older version, which records none, loses that default, also on a device updated after making it (the row says to check it); the stamp is the device's clock; and one stamp covers the whole record, so edits to different fields of one record on two devices are still one conflict. See docs/MIGRATION_HISTORY.md.

### BUG-06. "By family member" ignores money moved between two people's accounts

Area: Net worth by person. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (changes every per-person figure, nothing stored changes). Worth fixing: Yes.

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

**Status. Fixed.** A payment once recorded is history. The reconcile keeps every recorded payment with its paying account and date, and a change of settings (auto-pay off, card archived, another paying account, statement or due day) applies only to statements after the last recorded payment (`desiredAutopayTransfers` in `src/features/portfolio/domain/autopay.ts`). A recorded payment's amount still follows the card's real transactions, and it goes only when its statement owes nothing. Turning auto-pay on again counts the recorded payments in the running total, so the first new payment covers only what is still owed (the trap described before this fix). Deleting an account that has recorded auto-payments is refused with a pointer to Archive, as the delete dialog already did. The help text says this. Test "[autopay] BUG-11" in `tests/portfolio.test.ts` replays the steps above: archived or switched off, the bank stays at 5,000 and the card at 0; with another paying account the old bank stays at 5,000 and the next payment comes from the new one. The agreed design said settings would need dates; they don't, because the app records each payment when it falls due, so every payment made before a change is already recorded when the change is saved. Limits: a device still on an older version rebuilds the payments its old way and syncs that (the user accepted this on 2026-12-14: update every device after deploying); payments it deleted are not brought back. Cards switched off before this fix keep their lost payments (none in the user's data). See docs/MIGRATION_HISTORY.md.

### BUG-12. Transaction import turns expenses into income for card exports and for expense sheets that contain one refund

Area: Import, transactions. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

**What happens.** If any amount in the file is negative, the wizard picks "the sign decides" with "negative means expense". A card export where purchases are positive and the payment is negative then comes in with every purchase as income. A hand-kept list of expenses with one negative refund row does the same.

**Who it affects and when.** People importing card statements, or their own expense sheet. The choice can be changed on step 2, and the review shows counts of expenses and income, but no money totals.

**Steps.** Rows: Rent 25000, Groceries 3200, Shoes 4000, Shoes returned minus 4000. Balances switched on, bank opening balance 100,000.

**Expected vs actual.** Expected: three expenses and one refund, balance 71,800. Actual: Rent, Groceries and Shoes as income, the refund as an expense, balance 128,200.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:115` and `:169-176` (mode choice), `src/features/portfolio/domain/import/transactions.ts:252-262`. Probe `probe_import_more.ts` printed: `mode picked: sign`, `Rent:income:25000 | Groceries:income:3200 | Shoes:income:4000 | Shoes returned:expense:4000`, `bank balance after import: 128200 (true: 100000 - 28200 = 71800)`.

**Suggested fix.** Treat the more frequent sign as the expense side. Show "money out" and "money in" totals on the review step.

**Effort and risk.** S. Risk Low. A file with more credits than debits would be guessed wrong, but the totals would show it.

**Stored data.** Affected rows have the wrong type. Undo and import again within the undo window, otherwise fix by hand.

**Worth fixing.** Yes, soon. A whole statement lands inverted and only the counts hint at it.

### BUG-13. Negative numbers in separate debit and credit columns flip the direction of every such row

Area: Import, transactions. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

**What happens.** With separate debit and credit columns, a negative debit is read as money in and a negative credit as money out (the code treats a negative as a reversal). Banks that write every debit as a negative number get all expenses imported as income. Card exports that write credits as negative numbers get refunds and payments imported as expenses. There is no setting for this in that mode.

**Steps.** Debit column with minus 25000.00 and minus 3200.50, credit column with 150000.00.

**Expected vs actual.** Expected: two expenses and one income. Actual: three incomes.

**Evidence.** `src/features/portfolio/domain/import/transactions.ts:219-229`. Probe `probe_import_txn.ts` printed `Rent:income:25000 | Groceries:income:3200.5 | Salary:income:150000 skipped: 0`. Probe `probe_import_more.ts` printed `Restaurant:expense:1200 | Refund - shoes:expense:800 | PAYMENT THANK YOU:expense:4200`.

**Suggested fix.** If every filled cell of a column has the same sign, read the column as amounts without sign. Treat a negative as a reversal only when the column mixes signs. Or add a visible switch.

**Effort and risk.** S. Risk Low.

**Stored data.** Undo and import again, or fix by hand.

**Worth fixing.** Yes, soon. Same effect as the previous item for another common file layout.

**Status. Fixed.** In debit and credit mode, a column whose every non-zero value is negative is read without the sign; a negative is a reversal only in a column that mixes signs. The audit's two files now give "expense:25000 | expense:3200.5 | income:150000" and "expense:1200 | income:800 | income:4200". Rule in `toCanonicalTxnRows` (`src/features/portfolio/domain/import/transactions.ts`); tests "[import-txn] BUG-13" and the reworked sign test in `tests/import-transactions.test.ts` (the old test pinned a file whose only debit was negative as a refund, which is the bug). A row's direction is part of its import id, so a row read from a minus sign is also matched against the same row imported earlier the other way round (before this fix, or from a file of the same month whose column read the sign differently). It is skipped like any row already imported, and the preview says how many and asks the user to check which direction is right (the stored row can be the right one, when an earlier file read its column the other way). A row this file owns under that id itself, such as a same-day reversal next to its charge, is still imported: the match counts this file's own rows first. The import screen explains the rule under "Separate debit & credit columns".

### BUG-14. Importing the same file twice doubles everything if one column is mapped differently the second time

Area: Import, duplicates. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Low (the extra check must only warn, never drop rows). Worth fixing: Yes.

**What happens.** A row is recognised as "already imported" by an id built from the cells of the mapped columns. Column choices are guessed afresh on each import and are not remembered. If the owner maps one optional column differently the second time (price, reference, description), no row matches and everything is added again. Both wizards promise the opposite: "Re-importing the same file later is safe" and "re-importing the same file won't duplicate anything".

**Steps.** Import a holdings file with Price mapped. Import it again with Price left as "none". Or a transactions file with and without the description column.

**Expected vs actual.** Expected: nothing new the second time. Actual: all rows again, units and cost doubled (200 units, 292,000), ledger doubled (4 rows, 56,400 where 2 rows and 28,200 are true).

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:299-306`, `src/features/portfolio/domain/import/transactions.ts:372-384` and `:656-669`. Texts at `src/features/portfolio/ui/ImportHoldings.tsx:496` and `:585`, `src/features/portfolio/ui/ImportTransactions.tsx:753`. Probe `probe_import_holdings.ts` printed `2nd plan totals: {"newHoldings":0,"existingHoldings":1,"newEvents":2,"duplicates":0,"replacedOpenings":0}` and `after 2nd import (same file): {"events":4,"units":200,"invested":292000}`. Probe `probe_import_txn.ts` printed `2nd plan: imported 2 duplicates 0` and `ledger: {"n":4,"expense":56400,"income":0} (true: 2 rows, 28200)`.

**Suggested fix.** Remember the column mapping per set of headers and reuse it (backlog B08 plans this). Add a second, looser check before writing: a new row with the same date, direction and amount as an already imported row in the same holding or account is listed as "looks already imported" and needs a confirmation.

**Effort and risk.** M. Risk Low if the loose check only warns.

**Stored data.** Doubled data needs undo, or a "find duplicate imported rows" tool.

**Worth fixing.** Yes. The screen tells people it is safe.

### BUG-15. An account created by an import is not remembered, so the next import can land in another person's account of the same name and add every row again

Area: Import, transactions. Severity: High. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** The "already imported" id includes the account. When an import creates an account under the file's own name, no link from the file's label to that account is saved. On the next import the wizard prefills the first account with that exact name. If another person already has an account of that name, all rows go into that account and none is seen as a duplicate. The same happens when the created account is renamed later: the wizard then proposes to create another one.

**Steps.** An account "HDFC" exists for person A. Import a file with bank "HDFC" for person B and choose "Create this account". Import the same file again and accept what the wizard proposes.

**Expected vs actual.** Expected: 2 rows, 28,200, all in B's account. Actual: 4 rows, 56,400, half of them in A's account.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:263-298` and `:600-618`, `src/features/portfolio/domain/import/transactions.ts:347-352` and `:559-577`. Probe `probe_import_txn.ts` printed `2nd import prefill for 'HDFC' -> A-ravi (... not the one the first import created)` (made-up names), `2nd plan: imported 2 duplicates 0`, `ledger: {"n":4,"expense":56400,"income":0}`. Probe `probe_import_more2.ts` printed `renamed to "Salary a/c": prefill -> CREATE a new account; would import 2, duplicates 0`.

**Suggested fix.** After writing, save the link from each file label to the account actually used, including created ones. When several accounts share the exact name and no link exists, leave the choice empty and make the owner pick.

**Effort and risk.** S. Risk Low.

**Stored data.** Duplicates in the wrong account need undo or manual clean-up.

**Worth fixing.** Yes. It mixes two people's money and doubles the rows.

### BUG-16. A repeat import creates a second copy of a holding that was archived, renamed, or first imported under another account choice

Area: Import, holdings. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (a new optional field on holdings that syncs). Worth fixing: Yes.

**What happens.** Imported entries are tied to their holding, and the holding is found only by ticker or name among the active holdings of the account chosen on step 1. If that search fails, the file's whole history is written again under a new holding. This happens when the holding was set to "Stop tracking", when it was renamed and given its proper ticker (which the review note itself suggests), and when the account chosen on step 1 differs from the first import. The account choice is not remembered.

**Expected vs actual.** Expected: the rows are recognised as already imported. Actual: a second holding with the same history, so the position counts twice. The review shows it as a "new" holding.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:373`, `:409-411`, `:307-317`. Probe `probe_import_holdings.ts` printed `re-import plan totals: {"newHoldings":1,"existingHoldings":0,"newEvents":2,"duplicates":0,"replacedOpenings":0}` and `holdings now: INFY archived=true | INFY archived=false  events: 4`. `probe_import_misc.ts` shows the renamed and the other-account cases.

**Suggested fix.** Store the file's own symbol on the holding it was imported into and match on that first. Include archived holdings in the match and say so. Flag a "new" holding whose rows equal imported rows of another holding.

**Effort and risk.** M. Risk Medium.

**Stored data.** Duplicate holdings must be deleted by hand.

**Worth fixing.** Yes. Monthly re-imports are the normal use, and renaming a holding is normal too.

### BUG-17. Importing both a bank and a card statement counts card payments twice in reports and invents income

Area: Import, transactions, reports. Severity: High. Confidence: Confirmed by probe (a known design limit: the wizard does not mention it). Effort: S for a warning, M to L for pairing. Fix risk: Low. Worth fixing: Yes.

**What happens.** The import only creates income and expense rows, never transfers. A card bill paid from the bank is an expense in the bank file and income in the card file, on top of the card purchases themselves. Balances stay right. Spending and income in reports do not. The code comment and backlog B08 (open question) know that transfers are left out. The wizard says nothing.

**Steps.** Bank row "card bill payment 20000". Card rows "restaurant 20000" and "payment received 20000".

**Expected vs actual.** Expected reports: expense 20,000, income 0. Actual: expense 40,000, income 20,000.

**Evidence.** `src/features/portfolio/domain/import/transactions.ts:42-46`. Probe `probe_import_txn.ts` printed `reports: {"n":3,"expense":40000,"income":20000} (true spending: 20000 expense, 0 income)` and `balances: [["BANK",80000],["CARD",0]]`.

**Suggested fix.** First a plain sentence on the review step. Then detect likely pairs (same amount, opposite direction, a few days apart, two own accounts) and offer "skip" or "record as a transfer".

**Effort and risk.** S for the text, M to L for pairing. Risk Low if it only advises.

**Stored data.** No automatic repair.

**Worth fixing.** Yes. Importing both statements is what most people do, and yearly spending is then overstated by the whole card bill.

### BUG-18. Importing part of a holding's history deletes the owner's cost estimate and collapses the cost basis

Area: Import, holdings. Severity: High. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (keeping an estimate can count money twice, so the choice must be visible). Worth fixing: Yes.

**What happens.** An opening estimate without units is replaced whenever the earliest imported buy is dated on or before the estimate. A hand-added estimate is dated today by default, so any import "starts earlier", including a 12-month broker export that covers a small part of the history. The cost then falls to the imported buys only, and gain and return are overstated.

**Steps.** Opening estimate of 500,000 dated 2024-06-01. Import one buy of 56,000 dated 2023-06-12.

**Expected vs actual.** Expected: the estimate is kept, or a question is asked. Actual: the estimate is deleted, invested goes from 500,000 to 56,000, no warning. The review does show the cost change and "(est. replaced)", and undo restores the estimate exactly.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:516-526`. Probe `probe_import_holdings.ts` printed `replaced openings: [ 'o1' ] invested 500000 -> 56000 warnings: []`.

**Suggested fix.** Make replacement a choice per holding that shows both totals. Default to "keep" when the imported buys add up to far less than the estimate.

**Effort and risk.** M. Risk Medium.

**Stored data.** Cannot be detected from the data afterwards.

**Worth fixing.** Yes. Broker exports are usually limited to recent years, so this is the common case, not the rare one.

### BUG-19. Restoring a damaged plain backup can wipe most of the local database while the screen still shows the old data

Area: Storage, restore. Severity: High. Confidence: Confirmed by reading (the browser database was not run; rests on standard IndexedDB behaviour). Effort: S to M. Fix risk: Low. Worth fixing: Yes, soon.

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

### BUG-20. A price or wallet refresh has no visible effect when a value with a later date exists, and still says "Updated"

Area: Investments, refresh. Severity: High. Confidence: Confirmed by probe (wallet refresh), confirmed by reading (ticker price refresh). Effort: S to M. Fix risk: Medium (the rule "never overwrite a value entered by hand" must stay intact). Worth fixing: Yes.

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

**What happens.** The owner clears the wallet address on the account, or archives the account. The wallet's holdings stay active and stay in net worth at the last value read, for good. The app has a note for this ("N wallet holdings aren't read any more"), but it is produced only inside a refresh that still has at least one wallet to read. With no reader left the refresh returns nothing, so nothing is said. The "Refresh prices" button also disappears when there are no ticker holdings. The account form gives no warning when the address is cleared, and archive has no confirmation. The only hint is one sentence inside each holding's detail dialog.

A third case is reported correctly and is only a note here: moving the address from one account to a new one counts the wallet twice (20,000 for a 10,000 wallet) until the old holdings are stopped, and the banner does say so.

**Steps.** One crypto account with a wallet. Refresh (10,000). Clear the address, or archive the account. Empty the wallet.

**Expected vs actual.** Expected: a warning, or the holdings stop counting. Actual: 10,000 stays in net worth and nothing says it is no longer read.

**Evidence.** `src/features/portfolio/services/wallet-service.ts:57` (`if (wallets.length === 0) return null`), `src/features/portfolio/domain/wallets.ts:477-494`, `src/features/portfolio/ui/Investments.tsx:401` (button rule), `:702` and `:1277-1279`, `src/features/portfolio/ui/Accounts.tsx:398` and `:68-99`, `src/features/portfolio/domain/networth.ts:289-290` (only the holding's own archived flag is checked). Probe `probe_wallet_orphaned.ts` printed `address removed: Refresh prices button shown=false; refresh result wallets=null; anything to tell=false; still counted=10000 (wallet is empty)` and the same for `account archived`.

**Suggested fix.** Work out the unread wallet holdings outside the read and show them in the banner even when there is nothing to read. Keep the Refresh button while any active wallet holding exists. Add a "not updating" badge in the list. In the account form and on archive, warn when the account has wallet holdings with a value, and offer to stop tracking them.

**Effort and risk.** M. Risk Low.

**Stored data.** No repair. Affected people would see the new warning.

**Worth fixing.** Yes. Archiving an emptied wallet's account is the natural thing to do, and it freezes the old amount into net worth.

### BUG-22. A buy or sell dated in the past leaves the saved value at the old quantity

Area: Investments, valuation. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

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

### BUG-24. A fixed deposit shows no value for the rest of the evening after an entry dated today, for people west of UTC

Area: Investments, fixed deposits, time zones. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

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

### BUG-25. The "As of" date of an opening balance is ignored: older transactions added later are counted on top of it

Area: Accounts, balances. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (changes balances of accounts that have rows before the date). Worth fixing: Yes.

**What happens.** An account's balance is its opening balance plus every transaction on it, whatever the dates. The "As of" date next to the opening balance is used only for interest and for the return calculation. If someone enters today's real balance "as of today" and later adds or imports older transactions, those are added again, although they are already inside the opening figure.

**Who it affects and when.** Anyone who starts with a current balance and later brings in older history, for example a statement file from the previous months to see spending by category. The transaction import has a "reporting only" switch that is on by default and avoids this, but nothing connects it to the "As of" date: rows typed by hand, and imports with balances switched on, are added on top.

**Steps.** Bank account with opening balance 5,000 as of 2026-12-01. Add income 3,000 dated 2026-10-05 and an expense of 1,000 dated 2026-10-20.

**Expected vs actual.** Expected balance today: 5,000 (the October rows led to the 5,000). Actual: 7,000.

**Evidence.**
- `src/features/portfolio/domain/networth.ts:146`: the opening balance is seeded with no date. `:161-193`: every transaction is applied with no date test. The date is read only at `:202` (interest) and `:379` (returns).
- `src/features/portfolio/ui/Accounts.tsx:465-475`: the field is labelled "As of (optional)".
- Probe `probe_accounts.ts` case 1 printed: `expected balance today: 5000. actual: 7000`.

**Suggested fix.** Either leave transactions dated before the "As of" date out of the balance (they still count in reports), or warn when a transaction or an import lands before that date and offer "reporting only".

**Effort and risk.** M. Risk Medium. The first option changes the balance of every account that already has rows before its date, so it needs a clear message. The warning alone is low risk.

**Stored data.** No migration. A changed rule would correct affected balances by itself.

**Worth fixing.** Yes. The label promises a balance "as of" a day, and the common habit of importing older statements breaks it without any sign.

**Status. Partly fixed** (2026-12-14). The Dashboard, with Net worth or By account / broker open, warns when an account has entries or linked trades dated before its "As of" date, with how much they add up to and what to do (`before-opening` in `src/features/portfolio/domain/balance-checks.ts`; tests: `tests/exposure.test.ts`), and a buy paid from an account says so when it is dated before that day. Left: the balance still counts those entries until the owner corrects them, and typing or importing any other old entry says nothing at that moment.

### BUG-26. Editing the amount of a transfer between two currencies keeps the old amount on the receiving side

Area: Transactions, transfers. Severity: Medium. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Yes.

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

### BUG-27. Number fields do not accept a decimal comma, and two places drop the typed value silently

Area: Forms. Severity: Medium. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Yes.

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

### BUG-28. Card auto-pay pays a statement a second time when it was paid by hand before the due date

Area: Accounts, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (auto-pay rows are derived on every device). Worth fixing: Later.

**What happens.** The auto-pay amount for a statement is the card's debt on the statement date. Payments or refunds that reach the card after the statement date but before the due date are not taken off. So if the owner records a payment by hand in that window, the app still creates its own full payment on the due date. The next statement corrects the total, but until then the paying account shows too little money and the card shows a credit.

**Who it affects and when.** Card users with auto-pay switched on who sometimes pay early, pay extra, or get a refund after the statement date.

**Steps.** Card with statement day 25, due day 5 of the next month. Spend 100 on 10 January. Pay 100 by hand on 3 February.

**Expected vs actual.** Expected: no auto-pay on 5 February, bank down by 100. Actual: an auto-pay of 100 on 5 February as well, bank down by 200.

**Evidence.**
- `src/features/portfolio/domain/autopay.ts:142-158`: `owed` is built from changes dated up to the close only, minus earlier auto-pays.
- Probe `probe_accounts.ts` case 4 printed: `on Feb 10: expected no auto-pay for January (already paid). actual: 100 on 2026-02-05` and `bank balance on Feb 10: expected -100 (one payment). actual: -200`. Case 3 shows the plain case is right: `100 on 2026-02-05, 80 on 2026-03-05`.

**Suggested fix.** Take credits to the card dated after the close and up to the due date off that statement's amount (a real card's auto-pay collects only what is still unpaid).

**Effort and risk.** M. Risk Medium. The rows are rebuilt on each device from the same data, so all devices must run the new rule or they will rewrite each other's rows until updated.

**Stored data.** No migration. The rows are rebuilt.

**Worth fixing.** Later. It corrects itself within one statement and only affects people who mix manual and automatic payments.

### BUG-29. Restore applies any JSON that parses: a file without a numeric version cuts the device off from sync while it says "synced"

Area: Sync, restore. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low (files that load today could be refused, so keep accepting numbers written as text). Worth fixing: Yes.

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

### BUG-30. "Change password" says existing backups stay readable, but a backup downloaded earlier opens on a new device only with the old password

Area: Backup, password. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes, soon.

**What happens.** A backup file carries the data key wrapped with the password that was in force when the file was downloaded. That is by design and old files cannot be changed. The dialog says "All your existing backups and synced data stay readable" and that only the password that unlocks them changes. Someone who loses every device and remembers only the new password cannot open an older backup. Second part: a backup downloaded from another tab that was already open still uses the old password even after the change, because that tab keeps the old password record in memory.

**Evidence.** `src/features/portfolio/ui/Settings.tsx:613-617` (text), `src/features/portfolio/state/sync-controller.ts:2982-2999` (`exportBackup` reads the tab's memory), `:2037-2051`. Probe `probe_sync_backup_roundtrip.ts` printed `old backup opens with the NEW password on a fresh device: false` and `old backup opens with the OLD password on a fresh device: true`. Probe `probe_sync_backup_two_tabs.ts` printed `opens with the new password: false | opens with the old password: true`.

**Suggested fix.** Correct the text. After a password change, prompt for a fresh backup and say that earlier files need the earlier password. In `exportBackup`, read the password record from stored settings, not from the tab's memory. Mention "the password in use when it was downloaded" in the wrong-password message.

**Effort and risk.** S. Risk Low.

**Stored data.** Old files cannot be changed.

**Worth fixing.** Yes, soon. The text is wrong in exactly the case where a backup is needed: after losing the devices.

### BUG-31. A restore cannot be completed when the folder holds a snapshot this device has not read

Area: Sync, restore. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: High (it is exactly the overwrite the upload guard exists to stop). Worth fixing: Later.

**What happens.** After a restore, the upload is refused if the folder has unread data from another device. That guard is right. But the review then offers only "Replace" (which brings back everything the restore removed) or keeping the local data (sync stays blocked). There is no way to say "publish my restored data as the new truth".

**Evidence.** `src/features/portfolio/state/sync-controller.ts:2258-2266`, `src/features/portfolio/ui/DiffModal.tsx:177`. Probe `probe_sync_restore_flow.ts` part B printed `phone push: error / Remote has newer changes ...` and `merge would give: bad1,bad2,t-tablet,t1 | conflicts 0`.

**Suggested fix.** A deliberate, strongly warned "publish this device's data over the folder" for the restore case, which records the unread files as replaced.

**Effort and risk.** M. Risk High, needs its own confirmation and tests.

**Stored data.** No repair.

**Worth fixing.** Later, together with the two merge items above, since they share the design question of how deletions travel.

**Status. Partly fixed** (2026-12-14), with BUG-04. A restore remembers the records it removed, so Pull latest and then Merge suggests leaving them out, where it used to bring them back (tests: `tests/google.test.ts`, `tests/deletions.test.ts`). Left: there is still no "publish this device's data over the folder", and a record the restore took back to an older version is still compared with the folder's newer one.

### BUG-32. The merge dialog lists conflicts that are not real differences

Area: Sync, merge. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** Two devices that refresh prices on the same day write the same value under the same id with a different creation time, and the merge asks about every such holding. An empty text against a missing field gives a conflict whose two cards look identical. This fills the list with noise and trains people to accept the defaults, which are the problem in the item about undated records.

**Evidence.** `src/lib/sync/merge.ts:110` (only `updatedAt` and `author` are ignored) and `:116-131`. Probe `probe_sync_merge_rules.ts` printed `conflict holdingEvents/auto-H1-2026-12-09: pre-selected mine | cards: createdAt: [9 Dec 2026, 12:00 pm] vs [9 Dec 2026, 9:30 pm]` and `conflict transactions/t1: ... | cards: note: [- none -] vs [- none -]`.

**Suggested fix.** Ignore `createdAt` when comparing, and treat empty text like a missing field.

**Effort and risk.** S. Risk Low.

**Stored data.** No migration.

**Worth fixing.** Yes. Fewer false conflicts make the real ones visible.

### BUG-33. If a save or delete fails, the form still closes and nothing is said

Area: Forms, robustness. Severity: Medium. Confidence: Confirmed by reading. Effort: M. Fix risk: Low. Worth fixing: Yes.

**What happens.** The ledger starts the save and closes the form without waiting for the result. If the write fails (storage full, the browser's private mode, a database error), the error is not caught. The row is simply not there. The same pattern is used for delete, for people and accounts, for several holding actions, for the display currency and for manual exchange rates. There is no global notice for a failed write. When a database request fails, the error passed on can also be empty, so a message would read "null".

**Evidence.** `src/features/portfolio/ui/Expenses.tsx:473` (`void store.saveTransaction(t); setShowForm(false);`), `:479` (delete), `src/features/portfolio/ui/Settings.tsx:266` and `:682`, `src/features/portfolio/ui/Accounts.tsx:334` and `:628`, `src/features/portfolio/ui/Investments.tsx:766`, `:1470`, `:1566`, `:1579`, `:1583`. `src/features/portfolio/state/store.ts:339-343` (state is not updated on failure). `src/lib/storage/indexeddb-adapter.ts:30-36` (rejects with `tx.error`, which can still be empty at that moment).

**Suggested fix.** Wait for the save, keep the form open on failure and show the reason, as the fixed deposit settle dialog already does (`Investments.tsx:1661-1690`).

**Effort and risk.** M (many call sites). Risk Low. Add one global notice for failed writes as a net.

**Stored data.** No repair.

**Worth fixing.** Yes. Failures are rare, but when storage is full every entry is lost one by one with no message.

**Status. Partly fixed** (2026-12-14). Adding or editing a holding's transaction waits for the save, and the form stays open with "Not saved" and the reason when it fails (`EventForm` in `src/features/portfolio/ui/Investments.tsx`; no test covers it). Left: saving or deleting in the transaction list, the person and account forms, deleting a holding's entry, the display currency, manual exchange rates, and one notice for any failed write.

### BUG-34. A lending service that answers "OK" with an empty or partial list sets real positions to 0, with no warning

Area: Wallets, Solana lending. Severity: Medium. Confidence: Confirmed by probe for the app's behaviour. Not known whether the services ever answer this way (no live service was contacted). Effort: S for a banner line, M for the rest. Fix risk: Low for the banner line. Medium for the rest (a closed position could keep its value if a service really drops closed rows). Worth fixing: Yes.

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

### BUG-35. Recording a buy dated today on a wallet holding blanks its value, and a failed re-read says nothing

Area: Wallets. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** The holding's own text says "Add buys here for your cost", and the form defaults to a buy dated today. Any buy, sell, dividend or quantity record dated today or later marks the latest value as out of date, so the holding shows a blank and drops out of net worth. The app then reads that wallet again, but it throws the outcome of that read away. If the wallet cannot be read (offline, service down, no price), the holding stays blank with no message until a later refresh works.

**Expected vs actual.** Expected: the value is kept, or the owner is told. Actual: `morning refresh: SOL holding = 10000`, `right after saving the buy: SOL holding = null`, `revalue with the network down: SOL holding = null`, while the same buy dated in the past leaves 10,000.

**Evidence.** `src/features/portfolio/domain/holdings.ts:56-82`, `src/features/portfolio/ui/Investments.tsx:457-461` (`revalue` drops both outcomes), `:766`, `:1566`, `:1791`, `:1283`. Probe `probe_wallet_buytoday.ts`.

**Suggested fix.** Let `revalue` pass its wallet report to the banner when it has problems or skipped lines. A larger option is to keep showing the last wallet reading, marked as out of date.

**Effort and risk.** S. Risk Low. The larger option touches the rule that other holdings rely on.

**Stored data.** No repair.

**Worth fixing.** Yes. Following the app's own advice makes 10,000 leave net worth without a word.

**Status. Partly fixed** (2026-12-22), with B11. A re-read that fails is no longer silent: the holding's card shows the reason ("Last refresh: ...") until a value is saved after it (`src/features/portfolio/ui/price-news.ts`, tests: `tests/holding-values.test.ts`). Left: the value still leaves net worth until a read succeeds.

### BUG-36. Returns show a total loss after money moves between two positions of the same wallet

Area: Wallets, returns. Severity: Medium. Confidence: Confirmed by probe. Effort: S for a note, M to L for a "moved to" action. Fix risk: Low for the note. Worth fixing: Yes.

**What happens.** The owner records a cost on a token holding (10,000 of USDC) and later deposits that token into a lending position. This is a normal thing to do. The token holding now reads 0 and keeps its cost. The new lending holding has a value and no cost, so the portfolio return leaves it out. Net worth is right. The return summary shows a loss of 10,000 that never happened. Nothing tells the owner to record a sell on one holding and a buy on the other. The design ("values only, buys and sells stay the owner's own records") is stated in the code, the misleading result is not.

**Expected vs actual.** Expected: no gain and no loss. Actual: `USDC · Phantom: value=0 invested=10000 gain=-10000`, `Jupiter Earn USDC · Phantom: value=10000 invested=0 gain=null`, `portfolio return: invested=10000 value=0 gain=-10000 xirr=null included=1/2`.

**Evidence.** `src/features/portfolio/domain/holdings.ts:534` and `:591-600`, `src/features/portfolio/domain/wallets.ts:6-7`. Probe `probe_wallet_move_returns.ts`.

**Suggested fix.** When a refresh sets a wallet holding with recorded cost to 0, add a note ("if you moved it, record a sell here and a buy on the new holding"). A one-tap "moved to" action that writes both records is the larger version.

**Effort and risk.** S for the note. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes, the note. A false total loss is alarming.

### BUG-37. After a forgotten-password reset, reloading the same tab stalls sync on "Vault doesn't match" (known, from the sync review)

Area: Sync, folder password. Severity: Medium. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: S. Fix risk: Low. Worth fixing: Yes.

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

### BUG-38. An interrupted forgotten-password reset leaves no way forward in the app after reopening (known, from the sync review)

Area: Sync, folder password. Severity: Medium. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: M. Fix risk: Medium (touches the rule for dropping a key and the check before every upload). Worth fixing: Yes.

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

### BUG-39. A device gives up the folder's key when the newest snapshot from another device is damaged and the password file is missing (known, from the sync review)

Area: Sync, folder password. Severity: Medium. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: M. Fix risk: Medium (this check is what stops a device putting its password file into someone else's folder). Worth fixing: Yes.

**What happens.** When the folder has snapshots but no password file, a tab that has not yet "proved" its key tests it on one file only: the newest snapshot from another device. If that file is damaged, the tab decides its key is not the folder's, deletes the key from the device and asks for "the folder's current password". Older snapshots that the key does open are never tried. Typing the correct password then fails too ("No password set yet" from one button, "already encrypted but its key isn't available" from the other).

**Who it affects and when.** Needs three things together: the password file deleted by hand in Drive, the newest snapshot from another device damaged, and a tab that never proved its key (a tab that started the folder, or a freshly opened one). Rare, but the result is a device locked out with the right password. Data on the device stays intact.

**Way out today.** Reload and sync another device that still holds the key, so it puts the password file back, then type the password here. If no device holds the key, the folder's snapshots cannot be opened.

**Evidence.**
- `src/features/portfolio/state/sync-controller.ts:766-835` (`ensureRemoteKeyring`), `:818-829` (drop on a failed proof), `:2169-2178` and `:2220` (`tryKey` looks at one file).
- Probe `probe_known_prove.ts` printed: `phone edit + sync: threw KeyNotThisFoldersError: This folder is protected with a different password from the one this device has.` then `phase=no-vault ... hasVault: false`, and `'I already have one' with the correct password: threw Error: No password set yet`. Controls with nothing damaged kept the key.

**Suggested fix.** In the proof, walk the other snapshots newest first (up to about five) and accept the first one the key opens. When the folder has no password file at all, do not delete the key on a failed proof: stop the sync with an error and upload nothing.

**Effort and risk.** S to M. Risk Medium.

**Stored data.** No repair.

**Worth fixing.** Yes. Unlikely, but it throws away the only thing that cannot be recreated: the key.

### BUG-40. "Turn on protection" can start a second key over a folder that is already encrypted

Area: Sync, folder password. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Medium (the guard decides when a device may create a key). Worth fixing: Yes.

**What happens.** Before a device creates a new key for a folder, a guard checks whether the folder already holds encrypted snapshots. It looks at the newest snapshot only. If the password file is missing (deleted by hand) and the newest snapshot is cut off so it no longer reads as a snapshot, the guard says "empty folder" and a new key and password file are created with any password. Devices that hold the folder's real key then see a password file for another key, give up their key on the next start, and are asked for a password nobody in the family set.

**Who it affects and when.** Needs two faults made by hand or by a failed upload (no password file, newest snapshot unreadable). Rare. The effect is that the folder's real key is thrown away by the other devices.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:608-613` (`folderHasV2Snapshots`), `:889-895` (`createFreshVault`), `:800-803` (the other device drops its key). Probe `probe_known_freshmint_guard.ts` printed, newest snapshot intact: `'Turn on protection' ... threw Error: This folder is already encrypted but its key isn't available yet`. Newest snapshot cut off: `resolved | phase=ready` and `password files in the folder now: file-7(v1,dek=31d63e)`, then `tablet (holds the real key) opened again, edit + sync: threw KeyNotThisFoldersError` and `tablet types the family password: threw Error: Incorrect password.`

**Suggested fix.** Refuse to create a key when the folder holds any snapshot at all that is not a readable old-format file. Look at every snapshot, not the newest.

**Effort and risk.** S. Risk Medium: a folder with one corrupt leftover file would then need a manual clean-up before protection can be turned on, so the message must say what to do.

**Stored data.** No repair possible once the real key has been dropped everywhere. Device data stays intact.

**Worth fixing.** Yes. Same family as the previous item: a rare fault must not cost the key.

### BUG-41. Undoing an import deletes the account it created, together with the opening balance the owner added afterwards

Area: Import, undo. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** On undo, an account the import created is kept only if a remaining transaction, a holding or another card's auto-pay still uses it. An opening balance, interest setting or new name given by the owner does not count. Typical path: the import creates the bank account, the owner types its balance, and later undoes the import to run it again with other options. The confirm text does say the new account is removed, and also says "Records you created yourself are untouched".

**Expected vs actual.** Expected: the account stays because it was edited. Actual: the account and its 500,000 balance are gone, and net worth drops by 500,000.

**Evidence.** `src/features/portfolio/state/store.ts:1312-1334`, `src/features/portfolio/ui/Settings.tsx:1085-1093`. Probe `probe_import_undo.ts` printed `before undo: accounts 2 balances: Cash=0, HDFC=500000` and `after undo: accounts Cash balances: Cash=0`.

**Suggested fix.** Remember the account as it was created and keep it on undo if it changed since (opening balance, interest, auto-pay, wallet, name). Say "kept, you edited it".

**Effort and risk.** S. Risk Low (an empty account may be left behind).

**Stored data.** None possible. The balance is gone and must be typed again.

**Worth fixing.** Yes. Undo is the safety net, and here it removes something the owner typed.

### BUG-42. "Type" column mode misreads common values and ignores the sign of the amount

Area: Import, transactions. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Yes.

**What happens.** Any header that contains "type" (for example "Payment Type") switches the wizard to type-column mode. Unknown values default to expense, and values are matched by how they start. Defaults then include: "Credit Card" as income, "Credit Card Payment" as income, "Income Tax" as income, "Direct Deposit" as expense, "Interest Credit" as expense, "POS Refund" as expense, "Dividend" as expense. In this mode the sign of the amount is dropped, so a purchase of 4,000 and its refund of minus 4,000 are recorded as 8,000 of spending. The value list is shown on step 2 and can be corrected there.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:71-77`, `:143`, `:176`, `src/features/portfolio/domain/import/transactions.ts:240-251`. Probes `probe_import_misc.ts`, `probe_import_txn.ts` and `probe_import_guess.ts`. One printed line: `Shoes:expense:4000 | Shoes returned:expense:4000  => net spend recorded 8000, true net 0`.

**Suggested fix.** Leave unknown values without a choice and require one. Match whole words. Do not read "credit card" or "debit card" as a direction. Prefer the sign when the amounts are signed.

**Effort and risk.** S to M. Risk Low.

**Stored data.** Undo and import again.

**Worth fixing.** Yes. The defaults are wrong for very common bank wording.

### BUG-43. A reversed buy (negative quantity and negative amount) adds cost instead of being skipped

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** The code comment says a buy with a negative quantity is skipped. The quantity is dropped, but the amount is made positive and the row is kept as a buy without units.

**Steps.** Buy 100 at 10 (1,000), then "Buy, quantity minus 100, amount minus 1,000" (the broker's reversal of that buy).

**Expected vs actual.** Expected: 0 units and 0 cost, or the reversal skipped with a reason. Actual: 100 units, cost 2,000, nothing skipped, no warning.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:144-158` and `:175-185`. Probe `probe_import_holdings.ts` printed the second row as `{"date":"2023-01-11","action":"buy","symbol":"ABC","amount":1000}` and `after: units 100 invested 2000`.

**Suggested fix.** Skip a buy whose quantity is negative, with a reason shown in the skipped list.

**Effort and risk.** S. Risk Low.

**Stored data.** Imported buys without units inside holdings that track units can be listed for review.

**Worth fixing.** Yes. It doubles the cost of a cancelled order.

### BUG-44. European number formats are half accepted: some rows are skipped and others come in wrong by a factor of 1000

Area: Import, number parsing. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Yes.

**What happens.** "1.250,00" and "3,50" are refused with a reason. In the same file "12.500" (twelve thousand five hundred) is read as 12.5, and "0,125" as 125. So a European file is neither refused as a whole nor read correctly. Only the holdings wizard mentions that decimals need a dot.

**Evidence.** `src/features/portfolio/domain/import/common.ts:70-84`, `src/features/portfolio/ui/ImportHoldings.tsx:372`. Probe `probe_import_txn.ts` printed `imported: Car=12.5 | Fuel 0.125 share=125` and `skipped: Couldn't read the amount "1.250,00" | Couldn't read the amount "3,50"`.

**Suggested fix.** Decide per column. If any cell of a column is refused as a comma decimal, stop and ask (or read the whole column the European way) and say so on the review.

**Effort and risk.** S to M. Risk Low.

**Stored data.** Cannot be detected afterwards.

**Worth fixing.** Yes. EUR is one of the offered currencies, and the error is silent for the rows that slip through.

### BUG-45. Holdings import writes amounts of another currency into a holding without converting, with only a warning line

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** A row marked USD that is merged into an INR holding is stored as if it were INR. The transaction import skips such rows. For a new holding with rows in several currencies, the default currency is used for all of them.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:427-430` and `:488-490`. Probe `probe_import_holdings.ts` printed `plan currency: INR after.invested: 4000 warnings: ["Row currency USD differs from the holding's INR."]`.

**Suggested fix.** Skip those rows with a reason, as the transaction import does.

**Effort and risk.** S. Risk Low.

**Stored data.** Affected entries cannot be told apart later.

**Worth fixing.** Yes. A warning line is not enough for an amount that is wrong by the exchange rate.

### BUG-46. Share splits, bonus shares and reinvested dividends cannot be imported correctly, and the defaults drop or misfile them

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Yes.

**What happens.** There is no action for "units change at no cost". Rows such as "Stock Split", "Bonus", "Rights Issue" and "Transfer In" default to Ignore, so the units held, and with live prices the value, are too low. "Buyback" defaults to Buy although it is a sale. A reinvested dividend is wrong either way: as a dividend the new units are missing, as a buy the cost is too high.

**Expected vs actual.** A 100 unit holding with a split to 250: actual units after import 100. Reinvested dividend, true result 1,050 units and 10,000 paid in: mapped as dividend gives 1,000 units and income 500, mapped as buy gives 1,050 units and 10,500 invested.

**Evidence.** `src/features/portfolio/ui/ImportHoldings.tsx:62-80`, `src/features/portfolio/domain/import/holdings.ts:322-347`. Probes `probe_import_holdings.ts` (`units after import: 100 (true: 250)`) and `probe_import_misc.ts`.

**Suggested fix.** Add an action "add units at no cost" and make it the default for split and bonus rows. Test for "buyback" before "buy".

**Effort and risk.** S to M. Risk Low. Files that give a split ratio and not the added units still need manual work.

**Stored data.** No repair.

**Worth fixing.** Yes. Splits and bonus issues are routine, and the holding's value is wrong after the next price refresh.

### BUG-47. Import fees: a fee column written as negative numbers is dropped, and a fee is added twice when the amount already includes it

Area: Import, holdings. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** Fees written as minus 5 are read as "no fee". When a row gives only a total amount that already includes the fee, and the fee column is mapped too, the fee is added on top.

**Expected vs actual.** First case: invested 1,005, proceeds 1,195, gain 190 expected. Actual: invested 1,000, proceeds 1,200, gain 200. Second case: cash paid 1,005, actual invested 1,010.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:199` and `:337-344`, `src/features/portfolio/domain/holdings.ts:347-353`. Probe `probe_import_holdings.ts` printed `fees parsed: [ undefined, undefined ]` and `invested 1010 (cash actually paid: 1005)`.

**Suggested fix.** If all fee cells are zero or negative, use their size. When the cost comes from the amount column, do not add the fee, or ask once.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. Small sums per row.

### BUG-48. A CSV file that breaks the quoting rules can change amounts or lose rows with nothing reported

Area: Import, file reading. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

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

### BUG-49. The "which currency is this file in" question is skipped when a currency column exists but does not hold currency codes

Area: Import, transactions. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** The wizard asks for the file's currency only when no currency column is mapped. With a column that says "Rs" in every cell, the cells are ignored and an account created by the import silently takes the default account's currency. The review does list the new account with its currency.

**Expected vs actual.** A rupee file with a new account "HDFC": expected an INR account or a question. Actual: `created: [ 'HDFC USD' ] txn: [ '94000 USD' ] skipped: 0`.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:671-672`, `src/features/portfolio/domain/import/transactions.ts:551`, `:564`, `:725-729`. Probe `probe_import_more2.ts`.

**Suggested fix.** Let the plan record every created account whose currency was a default, and stop on that with a question.

**Effort and risk.** S. Risk Low.

**Stored data.** A wrong-currency account must be corrected by hand (its currency is locked once it has rows, so it means undo and import again).

**Worth fixing.** Yes. 94,000 rupees shown as 94,000 dollars.

### BUG-50. Choosing the file in the transaction import jumps past the options of step 1

Area: Import, transactions. Severity: Medium. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** The file picker sits above the options, and picking a file goes straight to column mapping. Unless the owner goes Back, the rows go to the first account in the list, with "reporting only" switched on. The owner is "Shared", but it becomes the account's owner if the account dropdown is touched, so the same file gets different owners depending on one click. The review shows the target account only as grey text on the first 10 rows.

**Evidence.** `src/features/portfolio/ui/ImportTransactions.tsx:97-105`, `:126-186`, `:755-798`. Not run in a browser.

**Suggested fix.** Do not move on automatically, or put the file picker below the options. Show the target account, the owner and "reporting only" on the review.

**Effort and risk.** S. Risk Low.

**Stored data.** Undo and import again.

**Worth fixing.** Yes. Rows can land in the wrong account without the owner having seen the question.

### BUG-51. A real purchase is dropped as a duplicate when an identical row arrives in another file for the same holding

Area: Import, duplicates. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Low. Worth fixing: Later.

**What happens.** Two files that feed one holding (for example two folios of the same fund) and contain the same date, units and price are treated as the same row when there is no reference column. The second purchase is not imported. The review shows "1 dup" but not which row. Identical rows inside one file are kept correctly. The transaction import behaves the same per account.

**Evidence.** `src/features/portfolio/domain/import/holdings.ts:299-317` and `:478-486`. Probe `probe_import_holdings.ts` printed `second file plan totals: {"newHoldings":0,"existingHoldings":1,"newEvents":0,"duplicates":1,"replacedOpenings":0}`.

**Suggested fix.** List the rows treated as duplicates and offer "import anyway".

**Effort and risk.** M. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. It needs two files for one holding and no reference column.

### BUG-52. A transaction dated in the future already changes today's balance and net worth

Area: Accounts, balances. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** Balances add up every transaction with no look at the date. A row entered ahead of time (next month's rent, a post-dated payment), or a date typed with the wrong year, moves today's balance and net worth. Interest on savings does ignore future rows, so the two disagree.

**Steps.** Bank with 5,000. Add an expense of 2,000 dated next month.

**Expected vs actual.** Expected today: 5,000. Actual: 3,000.

**Evidence.** `src/features/portfolio/domain/networth.ts:161-193` (no date test). The auto-pay code knows about it: `src/features/portfolio/domain/autopay.ts:195-197` says a future-dated transfer "would wrongly reduce today's balance". Probe `probe_accounts.ts` case 2 printed `expected balance today: 5000 (the rent is not paid yet). actual: 3000`.

**Suggested fix.** Leave rows dated after today out of balances and net worth, and mark them "upcoming" in the ledger.

**Effort and risk.** S. Risk Low. Backlog item B21 (upcoming items) would build on the same rule.

**Stored data.** No repair.

**Worth fixing.** Later. Few people enter future rows today, but a mistyped year gives a wrong net worth with no hint.

### BUG-53. Yearly return (XIRR) gives a wrong or missing answer in three edge cases

Area: Returns. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.**
1. If the money in and out on the first day cancel exactly and only a later inflow remains (for example a buy and a sell on the same day, then a dividend), no yearly rate exists. The solver returns a huge number instead of nothing: 590,558,002, shown as about 59 billion percent.
2. A holding that is now worth 0 (total loss) shows no rate. A person expects minus 100%.
3. The "close enough" test is an absolute amount (0.0000001). For flows smaller than that the first guess of 10% is accepted as the answer.

**Evidence.** `src/lib/money/xirr.ts:42` (zero amounts dropped before the solve, so a final value of 0 leaves no inflow) and `:76` (`Math.abs(f) < 1e-7` accepts a rate where the flows have merely been discounted to almost nothing). Probe `probe_returns.ts` printed: `expected null (no rate solves it); got 590558002.2`, and for the total loss in `probe_holdings.ts` case 6: `xirr (expected -100%): null`, and `tiny amounts ... expected 0.2, got 0.1`. Normal cases were exact (10% over a year, leap year, a 99.9% loss, two valid roots).

**Suggested fix.** After the solve, check that the flows on the first date do not sum to zero and that the rate is inside a sane range, else return nothing. Scale the tolerance by the size of the flows. Show minus 100% when everything was lost.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. The inputs are rare, but an absurd percentage on the screen damages trust in every other figure.

### BUG-54. A fee typed on a dividend, value or adjustment entry is saved but never used

Area: Investments, entries. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** The entry form shows "Fee (optional)" for every type. The fee is added to the cost of a buy and taken off the proceeds of a sell. For a dividend, a value or an adjustment it is stored and ignored. Someone who types tax withheld on a dividend into Fee sees income and return as if no tax was taken.

**Steps.** Dividend of 100 with a fee of 30.

**Expected vs actual.** Expected income 70 (or no fee field). Actual income 100.

**Evidence.** `src/features/portfolio/ui/Investments.tsx:1874-1875` (the field is always shown). `src/features/portfolio/domain/holdings.ts:398-430` (`holdingPnl` uses the fee only for opening, buy and sell). Probe `probe_holdings.ts` case 8 printed `pnl (income expected 70 if the fee counted): { invested: 1000, value: 1000, income: 100, absoluteGain: 100 }`.

**Suggested fix.** Take the fee off a dividend, and hide the field for value and adjustment entries.

**Effort and risk.** S. Risk Low. Past dividends that carry a fee would show lower income after the fix, which is the correct figure.

**Stored data.** No repair.

**Worth fixing.** Later. Small amounts, but the field invites exactly this use.

### BUG-55. Google Finance prices are matched by row position, so two refreshes at once could swap prices

Area: Live prices, Google Sheet. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** Share prices come from a helper Google Sheet. A refresh writes the tickers into rows 1 to n, waits, and reads the rows back. The answer is matched to the tickers by row number only. The ticker written in column A is read back but never compared. If a second refresh (another tab of the same browser with a different list of holdings) writes its tickers into the same rows in between, the first refresh reads prices that belong to other tickers and saves them as values. Separately, the ticker text is written with "USER_ENTERED", so a ticker that starts with "=" is run as a formula in the owner's own sheet.

**Who it affects and when.** Only two tabs on one device, with different holdings loaded, refreshing within the same few seconds. Different devices use different sheets. Not reproduced.

**Evidence.** `src/lib/google/sheets-oracle.ts:31-43` (`parseSheetQuotes` uses `tickers[i]` with `rows[i]`), `:105-122` (always writes to `A1:C{n}`), `:134-155` (no lock around write, wait and read).

**Suggested fix.** In `parseSheetQuotes`, skip a row whose column A does not equal the ticker that was written. Write column A as plain text.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair. A wrong value would be replaced by the next refresh.

**Worth fixing.** Later. Very unlikely, but the fix is a two-line check that makes a wrong price impossible.

### BUG-56. The first deposit or cost of a holding can only be edited through "Set quantity held", which demands a quantity

Area: Investments, holding detail. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** In a holding's history, tapping any entry opens it for editing, except the opening entry. That one opens "Set quantity held". The form requires a quantity above zero, even for a fixed deposit, property or gold where a quantity means nothing. Saving replaces all opening entries with one new entry. A cost left empty (or not understood, see the decimal comma item) removes the recorded cost.

**Who it affects and when.** Anyone who needs to correct the amount or date of a fixed deposit's first deposit, or the cost of an asset entered by value.

**Expected vs actual.** Expected: an editor for amount and date. Actual: the owner must invent a quantity such as 1. The holding then counts as "units tracked", which changes how a later sell behaves.

**Evidence.** `src/features/portfolio/ui/Investments.tsx:1454` (`e.type === "opening" ? setShowQuantity(true) : setEditEvent(e)`), `:1921-1931` (quantity required, cost optional), `src/features/portfolio/state/store.ts:790-817` (deletes every opening and writes one).

**Suggested fix.** Open the normal entry editor for an opening that has no units, and keep "Set quantity held" as a separate button.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. It is confusing more than harmful, but it is the only route to fix a mistyped deposit.

### BUG-57. A manual exchange rate is applied on every keystroke while it is being typed

Area: Settings, exchange rates. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** Each key pressed in a "per USD" field is saved at once as the manual rate. Typing 83.5 first sets the rate to 8, then 83, then 83.5. All totals are recalculated with each of them. If the owner stops halfway, the half-typed rate stays in force. Typing "0" (the start of 0.92) clears the manual rate and replaces the field with the automatic rate, so a rate below 1 cannot be typed from scratch.

**Evidence.** `src/features/portfolio/ui/Settings.tsx:677-684`: `onChange={(v) => void store.setFxOverride(c, v.trim() === "" ? null : Number(v))}`. `src/features/portfolio/state/store.ts:1453-1463`: zero or a non-number deletes the override.

**Suggested fix.** Keep the typed text in the form and save it on leaving the field or on a Save button. Show which rates are manual.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Later. A half-typed rate changes net worth by a factor of ten until someone notices.

### BUG-58. The amber message in Settings stays after the folder's password has been accepted (known, from the sync review)

Area: Settings, sync messages. Severity: Low. Confidence: Confirmed by reading (known, from the sync review; still true). Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** A failed "Sync now" puts "Enter the folder's current password to sync with it" into the amber box at the top of Settings. The password form is a separate part of the screen and cannot clear that box. After the right password is typed the card says "Protected", yet the box still asks for the password until another action is run ("Sync now", "Review now", leaving Settings and coming back).

**Evidence.** `src/features/portfolio/ui/Settings.tsx:90` (`msg`), set only at `:133`, `:175`, `:360`, `:488`, cleared only at `:171`. The form `VaultSection` (`:872-1018`) is rendered with no props (`:286`), and its `act` (`:885-897`) only touches its own error. Not rendered in a browser.

**Suggested fix.** Clear an error message when the sync phase moves from locked or no-password to ready, or pass a "password accepted" callback into the form.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. One line, and it removes a message that contradicts the card below it.

### BUG-59. Restoring a backup with the folder's password leaves the "different password" banner up (known, from the sync review)

Area: Sync, restore. Severity: Low. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** When a device that was asked for the folder's password restores a backup with that password, it takes over the folder's key and is ready. The request for the password is not cleared, because the restore route (`adoptForRestore`) does not call `passwordGiven()`. The banner keeps saying "This folder is protected with a different password ..." until the next look at the folder, usually the autosave a few seconds later, longer if Google cannot be reached.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:3009-3025` (`adoptForRestore`), `:631-633` (`passwordGiven`, called only at `:619` and `:625`). Probe `probe_known_restore_route.ts` printed: `after the restore is confirmed: phase=ready problem="This folder is protected with a different password from the one this device has. ..."`, while through the form it printed `after the password is accepted: phase=ready problem=undefined`.

**Suggested fix.** Call `this.passwordGiven()` after the folder's password file is adopted in `adoptForRestore` (only in that branch).

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. One line.

### BUG-60. Password messages contradict each other, and say "your data" where the folder's password is meant (known, from the sync review)

Area: Sync, wording. Severity: Low. Confidence: Confirmed by probe (known, from the sync review; still true). Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.**
- The locked form's grey hint says a wrong password "just means it doesn't match the one you set". When another device has reset the folder's password, the red error above it says "This shared folder already has a password, and that isn't it: enter the folder's." Both show at once.
- "this isn't the password your data was protected with" is shown when the password was changed on another device, and on a brand-new device with no data that joins an old-format folder. In both cases the folder's password is meant.

**Evidence.** `src/features/portfolio/ui/Settings.tsx:935`, `:941`, `:947-950` (hint and placeholder). `src/features/portfolio/state/sync-controller.ts:681` (folder sentence), `:716-723` (text at `:721`), `:961` and `:975` (old-format upgrade). Probe `probe_known_wording.ts` reproduces the three sentences.

**Suggested fix.** One helper that picks the sentence by whether the file being opened is the folder's, used at the three places. Reword the hint so it is true in both cases.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. A person locked out needs the message to name the right password.

### BUG-61. The reset's "this device is behind" message tells the owner to use a control that does not exist

Area: Sync, wording. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** A locked device that is behind the folder refuses a password reset and says to "disconnect this folder in Settings first". Settings has "Re-pick folder" and "Use a different Google account", and no disconnect.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:1359-1363` (the message), `src/features/portfolio/ui/Settings.tsx:350-367` and `:428-435` (the controls that exist).

**Suggested fix.** Reword to name "Re-pick folder", or add the control.

**Effort and risk.** S. Risk Low.

**Stored data.** No repair.

**Worth fixing.** Yes. A text change.

### BUG-62. A crash between two writes can leave the device's key and its password record out of step

Area: Sync, folder password. Severity: Low. Confidence: Suspected (by reading, the window is one step wide and was not reproduced). Effort: M. Fix risk: Medium. Worth fixing: Later.

**What happens.** When a device takes on a new key it saves the key in the browser first and the matching password record in settings second. The saved key carries no id. If the tab dies between the two writes, the next start labels the new key with the old record's id. The device looks unlocked with a key that is not the one on record. Sync would stop at "Vault doesn't match", and a downloaded backup would carry a password record that does not open its own contents.

**Evidence.** `src/features/portfolio/state/sync-controller.ts:736-750` (`adoptKeyring`: key at `:738`, settings at `:740`), `:1215-1222` (`takeKeyFromBrowser`), `:2982-3000` (`exportBackup`). `src/lib/crypto/keystore.ts:17-21` and `:34-43` (no key id stored).

**Suggested fix.** Store the key id next to the key and refuse a key whose id does not match the record.

**Effort and risk.** M. Risk Medium (touches how every device unlocks, needs a path for keys saved before the change).

**Stored data.** Keys saved before the fix have no id and must be accepted once.

**Worth fixing.** Later. Very narrow window. The way out is "Require password again", then unlock.

### BUG-63. The import undo list keeps only the last 25 imports, while the screen says "kept for 30 days"

Area: Import, undo. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** Undo records are dropped after 30 days or when more than 25 exist, whichever comes first. Someone who imports three years of monthly statements in one sitting can no longer undo the first eleven.

**Evidence.** `src/features/portfolio/state/store.ts:119-120` and `:1224`, `src/features/portfolio/ui/ImportTransactions.tsx:732`. Probe `probe_import_undo.ts` printed `batches listed: 25 first import still listed: false` and `undo of the first import returns: null transactions still in ledger: 26`.

**Suggested fix.** Say "the last 25 imports, for up to 30 days", or raise the limit.

**Stored data.** No repair. **Worth fixing.** Yes, a text change.

### BUG-64. Import date edge cases: future dates in holdings, two-digit years, trailing characters, silent day-first guess

Area: Import, dates. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.**
- Holdings import has no check for dates in the future (transactions have one). `2205-05-12` and `2069-03-05` are accepted. A buy dated in the future also makes every value of that holding count as out of date.
- Two-digit years 00 to 69 become 20xx. "24/03/05" is read as 24 March 2005. Trailing characters are ignored: "2024-03-051" is read as 2024-03-05.
- When every date in a file could be day-first or month-first, day-first is used with no notice: 03/04/2024 becomes 3 April.
- By reading: the transaction wizard keeps the previous file's day or month order when a second file is ambiguous (`ImportTransactions.tsx:178-181`). The holdings wizard resets it.

**Evidence.** `src/features/portfolio/domain/import/common.ts:103`, `:113`, `:123-125`, `:140-152`. Probes `probe_import_holdings.ts`, `probe_import_txn.ts`, `probe_import_more.ts`, `probe_import_parse.ts`. 31/02 is refused correctly and never rolls over.

**Suggested fix.** Match the whole cell, add the future-date check to holdings, show "dates were ambiguous, read as day first" on the review, reset the guess for a new file.

**Stored data.** No repair. **Worth fixing.** Yes. A wrong month on a whole US-style file is silent.

### BUG-65. Common ways of writing amounts are refused, so rows or whole files are skipped

Area: Import, number parsing. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** A lone "-" in the unused debit or credit cell makes every row unreadable. A leading plus sign drops all credits. Also refused: "500 CR", "500.00 Dr", "Rs. 500", "500-", the Unicode minus sign, the yen sign. These are safe failures (the rows are listed as skipped), but a half-imported statement is easy to miss.

**Evidence.** `src/features/portfolio/domain/import/common.ts:55-88`, `src/features/portfolio/domain/import/transactions.ts:203-212`. Probe `probe_import_txn.ts` printed `rows: 0 skipped: [ Couldn't read the credit "-", Couldn't read the amount "-" ]` and `rows: [ 'Rent:expense:25000' ] skipped: [ Couldn't read the amount "+150000.00" ]`.

**Suggested fix.** Treat a lone dash as empty and accept a leading plus. Consider "CR" and "DR" endings.

**Stored data.** No repair. **Worth fixing.** Yes. Dashes for empty cells are very common in bank files.

### BUG-66. Undo can leave an empty holding behind, or restore an old cost next to a newer one

Area: Import, undo. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.**
- File A creates a holding, file B adds to it. Undo A, then undo B: the holding stays with no entries.
- An import replaces a cost estimate. The owner then sets a quantity by hand. Undo restores the old estimate next to the new opening, so the cost counts twice (292,000 where 146,000 is true).

**Evidence.** `src/features/portfolio/state/store.ts:1256-1267`. Probe `probe_import_undo.ts` printed `left behind: holdings [ 'INFY' ] events 0` and `events after undo: opening:100u:146000 | opening:-u:146000 invested: 292000 (true cost 146000)`.

**Suggested fix.** On undo, also remove a holding that ends with no entries if an undone import created it. Do not restore an opening when the holding has a newer one, and say so.

**Stored data.** No repair. **Worth fixing.** Later. It needs an unusual order of steps.

### BUG-67. A cell that equals a built-in JavaScript property name (such as "constructor") crashes the transaction import

Area: Import, robustness. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** The value lists are plain objects, so a category or bank cell with the text "constructor", "toString" or "valueOf" is looked up as a built-in function and the wizard throws. The Portfolio screens have no error boundary, so the screen goes blank. Very unlikely input.

**Evidence.** `src/features/portfolio/domain/import/transactions.ts:404-415`, `src/features/portfolio/domain/import/holdings.ts:131`, `src/features/portfolio/ui/ImportTransactions.tsx:290`. Probe `probe_import_misc.ts` printed `category "constructor": THROWS TypeError: value.startsWith is not a function`.

**Suggested fix.** Use `Map` or `Object.hasOwn` for the value lists.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-68. The import's column guesses can pick the wrong column

Area: Import, column mapping. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** The first header that contains a keyword wins. Examples: with "Transaction Date, Transaction Type, Scheme Name, Unit Price, Quantity, Amount" the action is guessed as "Transaction Date" and both units and price as "Unit Price". With "Fund House, Scheme" the symbol is guessed as "Fund House", so all schemes of one fund house merge into one holding. "Value Date" is taken as the amount when it comes before "Amount". One "Debit/Credit" column is taken as both the debit and the credit column. The owner can correct the mapping, but the guesses are what most people accept.

**Evidence.** `src/features/portfolio/domain/import/common.ts:47-49`, `src/features/portfolio/ui/ImportHoldings.tsx:120-132`, `src/features/portfolio/ui/ImportTransactions.tsx:139-164`. Probe `probe_import_guess.ts`.

**Suggested fix.** Rank the keywords, and never give one header to two fields.

**Stored data.** No repair. **Worth fixing.** Yes. A bad guess feeds the more serious import items above.

### BUG-69. Smaller gaps between the import preview and what is written

Area: Import, holdings. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.**
- A sell with an amount but no quantity leaves the units unchanged, with no warning.
- Two file symbols sent to one holding each show their own partial "after" figure (60 units and 40 units where the true result is 100).
- By reading: when quantity times price differs from the amount by up to a factor of 3, the price is used silently (`holdings.ts:333-342`), while the review says "Cost basis and units are exact" (`ImportHoldings.tsx:584`).

**Evidence.** Probe `probe_import_more.ts` printed `units after: 100 closed: false warnings: []` and `INFY-EQ: units null -> 60, cost -> 90000 | INFY-BE: units null -> 40, cost -> 56000 (true after: 100 units, 146000)`.

**Suggested fix.** Warn on any difference above a few percent and on amount-only rows in a holding that tracks units. Build the preview per target holding.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-70. An imported row that the owner deleted comes back on the next import of the same file

Area: Import, duplicates. Severity: Low. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Later.

**What happens.** "Already imported" is decided by looking at the rows that exist now. A row the owner deleted on purpose (a duplicate, a wrong entry) is imported again with the next overlapping file. Rows typed by hand are never compared with file rows either (backlog B08 lists that for transactions).

**Evidence.** Probe `probe_import_more2.ts` printed `after the user DELETED that row: would import 1 (the deleted row comes back)`.

**Suggested fix.** Keep a small list of dismissed import ids, or show such rows as "previously deleted" on the review.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-71. A device with a wrong clock wins merge defaults and is labelled "edited more recently"

Area: Sync, merge. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** For transactions the newer edit time wins by default. A copy stamped in the future (a device with a wrong clock) keeps winning until that date passes, and the dialog says it was "edited more recently". When only one side has a stamp, this device's copy is pre-selected even if the other one is stamped.

**Evidence.** `src/lib/sync/merge.ts:98-103` and `:179-180`. Probe `probe_sync_merge_rules.ts` case 1 printed `conflict transactions/t1: pre-selected theirs (says: edited more recently) | cards: amount: [₹250] vs [₹200]` for a copy stamped a year ahead.

**Suggested fix.** Do not claim "more recently" for a stamp that lies in the future of this device's clock.

**Stored data.** No repair. **Worth fixing.** Later.

**Status. Partly fixed** (2026-12-18): the one-sided stamp. A sync review found it worse than written here: the kinds that got `editedAt` with BUG-05 carry no stamp on any record saved before then, so the first current device to edit such a record was the only one with a stamp, and the other device's merge pre-selected its own stale copy. Accepting the defaults put a corrected opening balance back and brought a settled deposit back while its payout stayed. When only one copy has a stamp, the merge now pre-selects that copy and flags it (`suggestionFromOneTimestamp` in `src/lib/sync/merge.ts`); the merge dialog says so in its summary and on the row, and asks for a check when the record was changed with an older version of the app, which records no stamp, so that edit loses this default (also on a device updated since). Tests: "an edit time on only ONE copy" and "the four ways a default is chosen" in `tests/merge.test.ts`, and "data saved before edit times existed" in `tests/two-devices.test.ts`.

**Status. Fixed** (2026-12-19): the stamp in the future. When both copies carry different edit times and either is more than a day past this device's clock (the same limit as the "later than this device's clock" label), the times no longer decide: this device's copy is pre-selected only because one has to be, nothing says either copy was "edited more recently", and the conflict is flagged `clockAhead` (`suggestFor` in `src/lib/sync/merge.ts`, which takes the merge's own time). The merge dialog gives those conflicts their own clause in its summary and a row note asking the person to check this device's date and time and compare both copies. The load review marks such a record "can't tell which is newer", says loading may put an older copy back, and offers Merge (`clockUnclear`). A stamp on only one copy still pre-selects that copy however far ahead it is: that copy was saved after edit times existed and the other wasn't, so its value doesn't matter (the row already warns about the clock). Once the real date reaches the stamp, less a day, the time counts again. Tests: "an edit time far past this device's clock doesn't decide the default" in `tests/merge.test.ts`. Nothing stored changes. An older copy of the app still lets the far stamp win, as before.

**Limits.** The rule compares stamps with the clock of the device that merges, so it acts there and not on the device whose clock is wrong: a device whose clock is still ahead sees its own stamps as current, and its copy still wins there and is called "edited more recently". A merging device whose own clock is more than a day slow sees the other device's real recent edits as "ahead": they are flagged and the default is this device's older copy (before, the newer stamp won, which was right in that case and wrong in the mirrored one; the two can't be told apart from the stamps). Each flagged conflict defaults to the copy of the device that merges, so two devices that each merge keep their own until someone picks, as for records with no edit time. The unattended merge behind a version collision (`sync-controller.ts`, `applyChoices(planMerge(...), {})`) takes the defaults with no dialog, as before; there the flag is not shown.

### BUG-72. The review before a replace or restore lists at most 50 rows of each kind, and applies all of them

Area: Sync, review dialog. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** The counts are complete and a "+N more not shown" note appears, so nothing is hidden outright. But the rows beyond 50 cannot be looked at before a replace that removes them.

**Evidence.** `src/config.ts:33` (`DIFF_ROW_CAP: 50`), `src/features/portfolio/ui/DiffModal.tsx:15` and `:78-108`.

**Suggested fix.** A "show all" switch.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-73. A damaged encrypted backup is reported as a wrong password

Area: Backup, wording. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** When the password is right (the key opens) but the file's contents are damaged, the owner is told that the password does not open the file, and will keep trying passwords.

**Evidence.** `src/features/portfolio/ui/sync-readings.ts:30-48`. Probe `probe_sync_backup_roundtrip.ts` printed `[threw] one flipped ciphertext character: The operation failed for an operation-specific reason`, which that code maps to the password sentence.

**Suggested fix.** In `previewBackup`, catch a failure of the contents after the key opened, and say the file is damaged.

**Stored data.** No repair. **Worth fixing.** Yes, a small change that saves a locked-out person from guessing.

### BUG-74. A restore does not check whether the data changed while its review dialog was open

Area: Sync, restore. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** Pull and merge pass a fingerprint of the data they showed, and are refused if the data changed meanwhile. Restore does not. Edits made in a second tab while the restore dialog is open are replaced without ever appearing in the list of changes.

**Evidence.** `src/features/portfolio/ui/Settings.tsx:210-214` (no `expect`), compared with `src/features/portfolio/state/sync-controller.ts:2835-2881` and `:2917-2926`.

**Suggested fix.** Take the fingerprint with the preview and pass it on apply.

**Stored data.** No repair. **Worth fixing.** Later.

**Status. Fixed.** Both places that restore a backup now go through `reviewRestore` (`src/features/portfolio/ui/restore-review.ts`), which reads the data the list is made from together with the data counter (`dataSeq`), and passes that counter to `applyDocument` as `expectDataSeq`. The write is refused inside the write lock, with nothing written and the backup's vault not switched to, when any data was written after the list was read: an edit, an import or a sync that loaded something, in this tab or another. The message says to pick the file again. Only the counter is compared, not the whole fingerprint a pull uses: a push finishing meanwhile moves only the sync watermark, which a restore doesn't rely on, so it doesn't refuse for that, nor for a settings change or a rate refresh. Test "[store] BUG-74" in `tests/store.test.ts`. Nothing stored changes, so an older copy of the app is unaffected; its own restore still has no check.

### BUG-75. Picking sides per conflict can produce a category three levels deep, which the two-level screens cannot show

Area: Sync, merge. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** If both devices restructured categories and the owner picks a mix of sides, a category can end up under a parent that itself has a parent. The pickers and lists handle two levels only.

**Evidence.** Probe `probe_sync_merge_rules.ts` case 5 printed `["Living<-top","Food<-living","Dining<-food"]`. Display effect by reading `src/features/portfolio/ui/helpers.ts:305` and `:321`, `src/features/portfolio/ui/Accounts.tsx:192`.

**Suggested fix.** After applying the choices, lift any category whose parent has a parent.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-76. Saving the key in the browser would never finish if its database transaction were aborted

Area: Storage, key store. Severity: Low. Confidence: Confirmed by reading. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** The key store listens for a transaction error but not for an abort (for example when storage is full). An aborted save would leave the unlock or password change waiting forever.

**Evidence.** `src/lib/crypto/keystore.ts:40` and `:62`.

**Suggested fix.** Also handle `onabort`, as the main database adapter already does (`src/lib/storage/indexeddb-adapter.ts:30-36`).

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-77. Two listed lending positions that map to the same key: the second is dropped without a word

Area: Wallets, Kamino. Severity: Low. Confidence: Confirmed by probe for the app's behaviour. Not known whether the service ever lists two entries with one key. Effort: S. Fix risk: Low. Worth fixing: Later.

**What happens.** Kamino entries are keyed by the first of several identifiers. Two entries with the same key give one holding at the first value, and the second amount is missed.

**Evidence.** `src/features/portfolio/domain/wallets.ts:367-369`, `src/features/portfolio/services/solana-service.ts:264`. Probe `probe_wallet_misc.ts` printed `parseKamino gives 2 positions worth 300 + 700` and `holdings: Kamino Staking KMNO · Phantom=300; report={"problems":[],"notes":[],"skipped":[]}`.

**Suggested fix.** Add up entries with the same key, or mark the section as not complete and report it.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-78. Address checks: a mistyped EVM address is accepted, and a 32-byte secret has the same shape as a Solana address

Area: Wallets, address entry. Severity: Low. Confidence: Confirmed by probe. Effort: S to M. Fix risk: Low. Worth fixing: Later.

**What happens.**
- A mistyped EVM address is accepted even when its mixed-case checksum is wrong. The app then reads a stranger's (usually empty) address and shows nothing.
- A 32-byte secret written in base58 looks exactly like a Solana address. If pasted, it would be stored, synced and sent to the public services. This shape of key export is rare. The usual 64-byte key, a byte-list key, EVM private keys, seed phrases, short addresses and ENS names are all refused correctly.
- The README says "Refresh prices reads that wallet". Reads also run after editing a wallet holding's records, after Stop tracking, Track again or Delete, and when a token is added in Settings. They go to the same services with the same data.

**Evidence.** `src/lib/solana/address.ts:48-55`, `src/lib/evm/abi.ts:20-22`, `src/features/portfolio/ui/Accounts.tsx:373-392`, `src/features/portfolio/ui/Settings.tsx:745-750`, `README.md:23-29`. Probe `probe_wallet_misc.ts` printed `ACCEPTED as evm: EVM address with one wrong character (checksum not checked)` and `ACCEPTED as solana: 32-byte secret seed in base58 (same shape as an address)`.

**Suggested fix.** Check the EIP-55 checksum when the address is in mixed case. Add one sentence to the README about the extra reads.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-79. Smaller wallet robustness points

Area: Wallets, robustness. Severity: Low. Confidence: Confirmed by probe or by reading, as marked. Effort: S each. Fix risk: Low. Worth fixing: Later.

**What happens.**
- Wallet address changed while a read is running (by probe): the old wallet's amounts are written under the new address, because the check before writing does not compare the address. The window is a few seconds and the next refresh corrects it. `src/features/portfolio/state/store.ts:736-766`. Probe `probe_wallet_inflight.ts` printed `address changed to another wallet mid-refresh: account now has wallet=NEW (1 SOL = $100); holdings created=1; counted=5000; told={"problems":[],"notes":[],"skipped":[]}`.
- Price age and quality are not checked (by reading): the price services' own timestamp and confidence fields are ignored, so an old or low-confidence price is used as fresh. This matters mostly for thinly traded tokens the owner added. `src/features/portfolio/services/evm-service.ts:96-107`, `src/features/portfolio/services/solana-service.ts:129-141`.
- Wallet problems can be lost from the banner (by reading) if tracking is changed while a full refresh is running. `src/features/portfolio/ui/Investments.tsx:404-409` and `:440-446`.
- Adding a token again after its holding was stopped does nothing, with no message (by reading). `src/features/portfolio/domain/wallets.ts:389`.

**Suggested fix.** Carry the wallet address in the refresh plan and drop the plan if it no longer matches. Treat a price older than a few hours, or with low confidence, as "no price". Say why a re-added token is not tracked.

**Stored data.** No repair. **Worth fixing.** Later.

### BUG-80. A card payment that fell due while the app was closed turns a simple catch-up into a review

Area: Sync, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** On opening, the app records any card auto-payment that fell due while it was closed as soon as the data is loaded, before its first look at the sync folder. The payment counts as a change of this device's own, and the look loads another device's new records by itself only onto a device with no changes of its own. So on the day after a due date, records that would have loaded by themselves are shown for review instead, and often for a merge.

**Steps.** Phone and tablet in one folder, a card with auto-pay due on the 5th. The tablet adds an expense and syncs. The phone opens after the 5th. Expected: the tablet's expense loads by itself, then the payment is recorded. Actual: the payment is recorded first and the phone is sent to review.

**Status. Fixed** (2026-12-18). Auto-pay waits for the first look at the folder (`SyncController.afterFirstLook`, used by `AutopayReconciler` in `PortfolioProvider.tsx`), 30 seconds at most. A look that could load nothing although files may be waiting doesn't end the wait: locked with files waiting, or stopped because Google signed the app out. Then the look after unlocking or Reconnect does. The pull review holds auto-pay from before it takes its starting point until its dialogs close (`openPullReview` in `Settings.tsx`), so a review the look asked for isn't refused at its first Load or Merge by the payment being written under it. Until 2026-12-19 the review recorded the payment first instead; BUG-81's fix replaced that with the hold. Tests: "[two devices] a card payment falls due while the app is closed", "...the look asks for a review while a card payment is due", "...Google signs the app out meanwhile" in `tests/two-devices.test.ts`, and "[startup] auto-pay's catch-up waits" in `tests/merge.test.ts`. Limits: while the wait lasts, balances don't show the due payment yet; the ordinary look is under the start-up overlay (8 seconds at most), but a locked or signed-out start can show them so for up to 30 seconds. If the password or Reconnect takes longer than that, the payment is recorded first, as before. Nothing stored changes; an older copy of the app keeps the old order, and the payment's fixed id means both orders end with one payment. Since BUG-81's fix a due payment is recorded after the review, from the settings the device then holds.

### BUG-81. A card payment is recorded with this device's old card settings when another device changed them before the due date

Area: Sync, card auto-pay. Severity: Medium. Confidence: Confirmed by probe. Effort: M. Fix risk: Medium (when auto-pay runs is shared by every review path). Worth fixing: Later.

**What happens.** A device records a due card payment from its own copy of the card's settings. When another device turned the card's auto-pay off, or changed the paying account, before the due date, and this device opens after the due date without having synced in between, it records the payment anyway, from the old paying account. The other device's change then arrives in the review, but the payment is already history (recorded payments are kept by design, BUG-11) and syncs to every device.

**Steps.** Phone and tablet in one folder; a card with auto-pay from BANK, May's statement of 1,500 due on 5 June. On 2 June the tablet turns the card's auto-pay off and syncs. The phone, with one unsent expense of 70, opens on 1 July. Expected: bank 9,930 (10,000 less 70) and no payment. Actual: bank 8,430 and one payment, on both devices once they sync. With the paying account moved to BANK2 instead, the payment still comes from BANK.

**Evidence.** Probe `probe-i1b.ts` cases S3 and S3b (sync review, 2026-12-18). `src/features/portfolio/domain/autopay.ts` keeps a recorded payment as history; the payment is recorded before the review (`openPullReview`), and was recorded before the look at the folder before BUG-80's fix, so this is older than that fix and not changed by it.

**Suggested fix.** Hold auto-pay while a review the look asked for is open, and record the payment after Load or Merge (or after the review is dismissed), from the settings the device then holds. The hold must start before the review takes its starting point and must not end on a timer while the review is open, or BUG-80's refused first tap comes back.

**Status. Fixed** (2026-12-19). A look at the folder that asks for a review holds card auto-pay (`SyncController.holdAutopay`). `AutopayReconciler` in `PortfolioProvider.tsx` records nothing while it is held, and checks again when its short wait is over. The review takes the hold over before it reads its starting point (`openPullReview` in `Settings.tsx`, which no longer records the payment first), and first lets any write already on its way land. Each attempt to open the review holds by itself, and the open review lets go only where it ends: after Load, after Merge, on Cancel or Not now, and when the screen goes (`ReviewHold` in `ui/review-hold.ts`). A first version let go when the screen's shared busy label cleared, which happened while a review asked for by Reconnect in Settings was still loading; the review found that. An attempt that opens nothing (the folder couldn't be read, or no snapshot was found) hands a hold it took over from a look back to the look, with a fresh minute, so a failed first tap doesn't let auto-pay record from the old settings before the next try (`AutopayHold.handBack`). A Merge records a due payment in its own write (`withDuePayments` in `domain/autopay.ts`, called by `commitMerge`), from the card settings and charges it writes, so the merge can still be undone. Its success message counts those payments and says it recorded them, since the merge dialog's counts don't include them. After Load, auto-pay records it from the loaded settings. An Undo merge holds auto-pay the same way, since it sends the person back to Pull latest. A look's hold that no review takes over runs out after a minute. Tests: "[two devices] the tablet turns a card's auto-pay off, or moves it to another account, before the payment falls due" (both cases from the steps above, plus Load, a merge before the due day, and Not now) and "...the look asks for a review while a card payment is due" in `tests/two-devices.test.ts`; "[startup] a look that asks for a review holds card auto-pay", "[merge] I-1, BUG-81" and "[merge] BUG-81: the review's hold on auto-pay is let go exactly when the review is over" in `tests/merge.test.ts`; "[autopay] withDuePayments" in `tests/portfolio.test.ts`. Limits: dismissed with Not now, or with the review not opened within a minute (after a look or an Undo merge), auto-pay records from this device's settings as before. Only the tab with the review open is held: another tab of the app, or an older copy, can still record the payment from its own settings first. When two attempts to open the review overlap and the first fails, the hold it handed back can outlast the review the second opened by up to a minute: auto-pay then records a little later, from the right settings. The Merge only adds and updates payments: one the merged data no longer owes (a refund that arrived with the other device's records, say) is removed by auto-pay's next pass, in a write of its own, which ends the offer to undo the merge, as before this fix. Nothing stored changes. An older copy of the app records the payment before the review, as before; the payment's fixed id means there is still one payment per statement.

**Stored data.** A payment recorded before this fix stays; it can be deleted by hand once auto-pay for that card is off. **Worth fixing.** Later.

### BUG-82. A merge asks which amount to keep for a card payment that auto-pay works out again anyway

Area: Sync, merge, card auto-pay. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

**What happens.** Each device records a card's statement payment by itself, under the same fixed id. When the two devices knew different charges on that card (one had a charge the other hadn't received yet), their payments differ in amount, and the merge lists the payment as a conflict: pick 1,800 or 1,500. The answer doesn't matter. Auto-pay brings a recorded payment's amount up to date from the card's charges on its next pass, a moment after the merge is written, so whichever amount is picked, the right one is written straight after. The question looks important and isn't, and a wrong-looking pick worries the person for nothing. The pull review's "newer on this device" warning (BUG-05) counted the same payment as an edit here to keep.

**Steps.** Phone and tablet in one folder; a card with auto-pay, May's statement of 1,500 due on 5 June. The phone adds a 300 charge from 7 May and doesn't sync. Both open in July and record the payment: 1,800 on the phone, 1,500 on the tablet. The tablet syncs; the phone merges. Expected: no question about the payment, and a payment of 1,800. Actual: the merge asks which amount to keep; either way the payment ends at 1,800.

**Status. Fixed** (2026-12-19). The merge takes a rule from the app (`MergeContext.recomputed`, given as `recomputedFields` in `store.ts`): for a payment auto-pay manages on both sides (`isWorkedOutPayment` in `domain/autopay.ts`), the amount and the currency are not compared. A payment that differs only in those counts as the same, the newer copy is kept, and the merge dialog says how many such payments there were and why it doesn't ask. Its day and paying account are history (BUG-11), so a payment that differs in those is still a choice, with the amount left out of the list. The pull review's warning uses the same rule. Tests: "[merge] an automatic card payment that differs only in its amount is not a choice" in `tests/merge.test.ts`, and "[two devices] both record the same card payment, for different amounts" in `tests/two-devices.test.ts`. Nothing stored changes. An older copy of the app still asks, as before; whichever amount it keeps, its own auto-pay writes the amount again in the same way.


### BUG-83. A tab keeps showing data another tab has since changed, such as a merge that tab undid

Area: Sync, two tabs. Severity: Low. Confidence: Confirmed by probe. Effort: S. Fix risk: Low. Worth fixing: Yes.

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

**What happens.** The money-weighted return (`xirr` in `src/lib/money/xirr.ts:55` and `:60`) finds the first and last date with `Math.min(...times)` and `Math.max(...times)`, which pass every cash flow to the function as a separate argument. A browser allows only so many: in Chrome the call fails from about 125,000, and WebKit (Safari, every browser on an iPhone) caps a call at 65,536 arguments. Total return gives `xirr` one flow for nearly every transaction (about 92% of them on the test data), and the Dashboard works Total return out whenever any of Net worth, Portfolio return, Total return, Allocation, By account / broker or Holdings is open (`needHeavy` and `computeHeavy` in `P/ui/Dashboard.tsx`). Monthly income vs expense and Spending & income by category don't use it and open normally. The error is not caught, so React removes the whole app and the page goes blank until it is reloaded. A reload starts with every section closed, so the app is usable again, but those sections can't be opened. Nothing stored is touched.

`flows.push(...accFlows)` in `totalReturn` (`P/domain/networth.ts:556`) spreads one account's flows the same way, so a single account past the limit would fail there too.

The retirement calculator's Portfolio import gathers an account's flows the same way and passes them to `xirr` (`src/utils/portfolioImport.ts:362` and `:440`). Not tried.

**Steps.** Made-up data over 10 years: 15 accounts (8 earning interest), 300 holdings with 3,000 trades, and 200,000 transactions. Open the Dashboard and tap the eye on Net worth. Expected: the figures. Actual: a blank page and `RangeError: Maximum call stack size exceeded` at `xirr` (`xirr.ts:55`), from `totalReturn`, from `computeHeavy`. The same at the commit before B22. With 100,000 transactions it opens in about 0.4 s.

**Where it starts.** In Chrome, from about 135,000 transactions in the flows Total return can convert; on Safari, likely from about 70,000. A household that enters 10,000 a year reaches the Safari figure in about 7 years.

**Suggested fix.** Find the first and last date with one loop instead of spreading the list, in `xirr`, and append with a loop in `totalReturn`. A test with 200,000 flows, which fails today in Node too (its limit is lower than 200,000), pins it. No stored data changes.

**Status. Fixed** (2026-12-20). `xirr` finds the first and last date in one loop (`src/lib/money/xirr.ts`). The three places that add one account's or one holding's flows to a longer list add them one at a time: `totalReturn` (`P/domain/networth.ts`), `holdingReturnFlows` (`P/domain/holdings.ts`, the same spread, found while fixing; Total return and Portfolio return both use it) and the retirement calculator's Portfolio import (`src/utils/portfolioImport.ts`). The other calls that spread a list into arguments are over lists that stay short whatever the history, for example a deposit's rate bands, one page of a Drive listing (at most 1,000) and the card auto-payments a merge adds. Tests: "[xirr] 200,000 flows, more than a browser lets one call take (BUG-84)" in `tests/lib.test.ts`, "[totalReturn / portfolioReturn] 200,000 entries in one account or one holding (BUG-84)" in `tests/portfolio.test.ts` and "[P1] Portfolio import: a holding with 200,000 trades (BUG-84)" in `tests/retirement-extras.test.ts`. Each fails with the same `RangeError` in Node when its fix is taken out. In Chrome, with the made-up data from the steps above, each of the six sections now opens, at 390 px and 1280 px: Net worth in about 0.85 s (it works the heavy figures out first), Total return in about 0.75 s (opening it builds every account's flows again for the past-rate lookup and works the heavy figures out again; about 0.4 to 0.5 s at 100,000 on the builds before and after the fix), the other four in about 0.1 s or less. The build before the fix still blanks on each of them. Nothing stored changes.

## Already in the backlog, not repeated as bugs

These were seen again during the audit. `docs/BACKLOG.md` already describes them, so they have no entry above.

- No confirmation and no undo when deleting a transaction, a holding or one entry of a holding (B01).
- No account shows its own balance anywhere, so a wrong balance cannot be spotted (B04, whose balances per account are built: Show balances on the Accounts screen, and one account's balance above its transactions). This made BUG-01 and the opening-balance items much harder to notice.
- The category list is not added up under parent categories (B06).
- The ledger totals and the category list use today's exchange rate, the monthly chart uses each day's rate, so the same period can show two totals (B07).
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
- An account's currency is locked once it has history (`Accounts.tsx:405-459`). A person, account or category that is still used cannot be deleted (`store.ts:439-455` and the matching guards).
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
