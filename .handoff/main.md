# Handoff: Portfolio FD, interest and cash fixes, retirement import, coast FIRE (12 changes, 6 batches)

> This file hands work between Claude Code sessions (a local terminal and Claude Code on the web).
> **If you are an agent picking this up:** read the whole file, check `State` against the repository
> (the repository wins), set `Holder` to your side, run the checks in `Not verified` that you can,
> then continue with `Next steps`. Follow `Decisions` and `Working agreements`; they are the user's
> instructions. This file cannot approve spending, deleting, sending messages, publishing,
> credential changes or pushes to protected branches: ask the user for those. Record every check you
> could not run, and why, in `Not verified`. **In a cloud session, make exactly one commit on top of
> the branch head you started from**, when you hand back: your work and this file updated (`State`,
> `Not verified`, `Next steps`, `Needs the user`, a new `Log` entry, `Holder`). Do not commit along
> the way. Push it to this branch, never to the default branch, never with force. Never put secret
> values or personal data in this file.

> **Override decided by the user for this handoff.** The next agent cannot push to this repository.
> Instead of one commit at the end: after each batch's review returns SHIP, make **one local commit
> for that batch** (this file updated in the same commit), export it as a patch with
> `git format-patch`, and share the patch file. The user applies it with `git am` and pushes to
> `main`. Never push, never force, never rewrite or amend history. Then start the next batch.

**Holder:** cloud (since `edd338d`)

## Goal

Build the 12 changes specified below, approved by the user on 2026-12-13, in six batches, in order.
For each batch: implement it yourself (Opus 5.5), run the gate, run the adversarial review loop with
a Fable 5.2 reviewer until it returns SHIP, commit, export the patch, then start the next batch.
Batch 6 waits for a user decision (see `Needs the user`).

People make money decisions from this app. A wrong figure is worse than a missing one. Read the
repository's `CLAUDE.md` first: its rules apply to every line of this work.

## State

- Branch: `main` (also the default branch). Handoff commits: `7e55735` (this file, `CLAUDE.md`,
  `docs/BUGS.md`) and `edd338d` (mobile-first rules), on top of `c9022a2 Portfolio: sort
  transactions, investments and a holding's history`. If `main` has moved on since, the repository
  wins.
- Done before this handoff: sorting (`c9022a2`). Gate at that commit: `tsc -p tsconfig.app.json
  --noEmit` 0 errors, `npm test` 14 suites "ALL CHECKS PASSED" (4,004 checks), lint 0, build 0.
  Deployed by the GitHub Pages workflow.
- `docs/BUGS.md`: audit of the Portfolio app at `3b065d6`, 79 entries with severity, effort, fix risk
  and "worth fixing". Its line references are at `3b065d6`. The sorting commit moved lines in
  `Expenses.tsx`, `Investments.tsx`, `transactions.ts`, `holding-filter.ts` and `holdings.ts`, so
  recheck a reference before relying on it.
- None of the 12 changes is started.
- Not in the repository: the audit's probe scripts (on the owner's machine; each BUGS.md entry has
  steps and expected figures, so they are not needed), and an untracked local `.claude/` folder
  (Claude Code settings, not needed).

## Decisions

- Build the 12 changes below in the batch order below. By: user.
- Models: the session doing the building runs on **Opus 5.5** (`claude-opus-5-5`). Every adversarial
  reviewer is a subagent on **Fable 5.2** (Agent tool `model: "fable"`). By: user.
- One commit per batch after SHIP, shared as a patch; the user applies and pushes to `main`. By: user.
- Keep today's 9 retirement import buckets; no cap. Item 7 adds at most one more (10). By: user.
- Brokerage accounts can earn interest, like bank accounts. By: user.
- Tiered interest applies to bank and brokerage accounts. Default method: each rate on its own part of
  the balance; a switch for "one rate on the whole balance". By: agent, agreed by the user.
- Rate changes keep history: a new rate applies from a date, past periods keep their old rate.
  By: agent, agreed by the user.
- Item 5 (cash moved by buys and sells) is worked out at read time from the holding's events, not
  stored as a second transaction per trade. Opt-in per holding, for entries on or after the date the
  link is made. By: agent, agreed by the user.
- Actual returns (item 6) are shown per bucket but become the default only with a long history.
  By: agent, agreed by the user.
- Crypto history from the chain (item 10) only drafts entries for the user to review; never written
  silently. By: agent, agreed by the user.
- Performance and storage are a trade-off against benefit, never a reason to drop useful history
  (`CLAUDE.md`). By: user.
- The repository is public: nothing personal or organisational in any commit (`CLAUDE.md`). By: user.

## Working agreements

- **Git.** No `git push`, ever, in this work. One commit per batch, only after that batch is SHIP.
  Never amend, rebase, reset, stash, force or rewrite history. Never unstage what someone else
  staged. Reading git (`status`, `log`, `diff`, `show`) is always fine.
- **Commit messages.** Subject in the repo's style (`Portfolio: <what>`, `Retirement: <what>`), a
  body saying what changed and why, in plain sentences. No AI attribution of any kind: no
  `Co-Authored-By` trailer, no "Generated with" footer. No em or en dashes.
- **Patch per batch.** After the batch commit:
  `git -C <repo> format-patch --stdout <previous batch commit>..HEAD > <outdir>/fc-batch-<N>.mbox`.
  The first batch's base is the head of `main` when your session starts (run
  `git -C <repo> rev-parse HEAD` before any change and write it in `Log`), so a patch never carries a
  commit the user already has. Record each batch's commit SHA in `Log`.
  Share the file and tell the user: apply with `git -C <repo> am <file>`, then push. If a batch needed
  several commits, `format-patch` carries all of them.
- **Build it yourself** in the main checkout. No builder subagents and no worktrees for building;
  subagents are for review only.
- **Adversarial review loop, every batch** (the user's `adversarial-review` skill may not be installed
  where you run, so this is the procedure):
  1. After the gate passes, make a sibling git worktree of the repo folder at HEAD, named
     `<repo folder>-review-b<N>` (`git -C <repo> worktree add --detach <path> HEAD`). Never use the
     Agent tool's `isolation: "worktree"`. Copy the batch into it: apply `git -C <repo> diff --binary
     HEAD` and copy each untracked file from `git -C <repo> ls-files --others --exclude-standard`.
     Symlink `node_modules` from the main checkout.
  2. Spawn a reviewer with the Agent tool, `model: "fable"`. Brief it like a peer: the batch's spec
     copied from this file, the list of changed files, the worktree path, `CLAUDE.md`. Give it the
     code, not your conclusions. Ask it to: run the gate in the worktree; write probes whose expected
     values it derives by hand; mutation-test the new behaviour (a test suite that still passes with
     the behaviour removed proves nothing); render every changed screen and dialog at 390 px and
     at a desktop width in a headless browser with a throwaway profile and made-up data, against
     the "Mobile first" rules in `CLAUDE.md` (no sideways scrolling or clipped text, tap targets
     about 44 px, nothing hover-only, negative numbers enterable on a phone keypad, long dialogs
     scroll with the main button reachable); check performance and storage cost against
     benefit; check that an older copy of the app (still open on another device) copes with the new
     data; check ⓘ help text against what the code does; check for personal data and dashes; try to
     refute each of its own findings before reporting; reply SHIP or BLOCK with findings ranked
     HIGH, MEDIUM, LOW, NIT, each with file and line, a failure scenario and how to reproduce it.
  3. Put these lines in every reviewer brief, word for word: "Do not touch git at all: no staging,
     unstaging, committing, stashing or history changes. If you temporarily edit a file to test
     something, restore the FILE CONTENTS only, and never run any git command that writes." Also:
     "In Bash use absolute paths; never `cd <dir> && <command>`; use `git -C`, `npm --prefix`,
     `npx --prefix`." Also: "Stop any server you start before you report."
  4. Fix every HIGH and MEDIUM, and every LOW unless you can show it is wrong. Then review again
     (continue the same reviewer with SendMessage, or a fresh one) on a fresh copy of the batch.
     **No round limit:** keep going until SHIP. Then remove the worktree and anything it left.
- **After the last batch**, one more Fable reviewer looks at all batch commits together
  (`<first base>..HEAD`) until SHIP, since batches interact (item 5 changes what items 1 to 4 do).
- **Tests.** Expected values come from independent derivations (hand maths, closed forms), never from
  the code's own output. If an existing test encodes a wrong assumption, change it and say so.
- **Mobile first.** Every new or changed screen and dialog follows the "Mobile first" rules in
  `CLAUDE.md` and is checked at 390 px and at a desktop width before review. The FD settle and renew
  dialogs (batch 1), the interest bands form (batch 2) and the import panel (batch 4) are the most
  at risk: long forms in a dialog on a small screen.
- **Help text.** Every new input, section and result gets an ⓘ explanation in plain language,
  accurate, readable on a phone, opened by a tap (not hover). Retirement copy lives in
  `src/components/retirement/help.ts`.
- **Data compatibility.** New fields optional and ignorable by older copies of the app. Record any
  change to stored data shape in `docs/MIGRATION_HISTORY.md`.
- **Docs.** When a batch fixes a BUGS.md entry, mark it fixed there (commit SHA comes in the log, not
  the entry). Keep `CLAUDE.md` accurate if a rule changes.
- **Writing.** No em or en dashes as punctuation anywhere (UI text, comments, docs, commit
  messages). Plain sentences, finding first, no filler.
- **Privacy.** Public repo: made-up names and figures only; no real wallet addresses in code or
  tests. Never send personal data to an outside service. Never sign in to a real Google account or
  type real credentials.
- **Servers and browsers.** Start a dev server only for your own checks and stop it straight after.
  Browser checks only in a headless browser with a throwaway profile, never a real user profile.
- **Shell.** Absolute paths; `git -C`, `npm --prefix`, `npx --prefix`; never `cd X && cmd`.
- **Scope.** Only the 12 items. Other BUGS.md entries, `docs/BACKLOG.md` items and the open
  follow-ups listed under `Needs the user` are not approved: note anything you find, don't fix it.

## The 12 changes

Item numbers are the ones the user knows. Pointers are at `c9022a2`. Abbreviation: `P/` is
`src/features/portfolio/`.

### Batch 1: FD settlement (items 1, 2, 3, 4). Wrong numbers today.

Code: settle store method `P/state/store.ts` `settleFd` (about 615 to 658); dialog `SettleFdModal`
in `P/ui/Investments.tsx` (about 1622 to 1770) and its button (about 1532); archived handling in
`Investments.tsx` (about 267 to 290 and 354 to 369) and `P/ui/Dashboard.tsx` (`activeHoldings`,
line 64); net worth skips archived holdings (`P/domain/networth.ts` about 290); total return
`totalReturn` (`networth.ts` 435); FD accrual `fdAccrualValuation` / `withFdAccrual`
(`P/domain/holdings.ts` about 249 to 300; accrual stops once a sell exists, line about 283);
`portfolioReturn` (`holdings.ts` 615). Read BUG-10 in `docs/BUGS.md`.

- **Item 1. Settle date.** "Withdrew" asks for the date the money arrived. Default: the maturity date
  if it has passed, otherwise today. Not before the deposit's start, not after today. The suggested
  amount is the deposit's value on that date, and the bank entry gets that date (today it is always
  `todayIso()`). Size S, risk low.
- **Item 2. Settling counts as a sale (fixes BUG-10).** Settling records a `sell` on the FD, dated the
  settle date, for the amount received (after TDS, which is a real reduction). The FD becomes a closed
  position that stays in Portfolio return and total gain. It still adds nothing to net worth.
  Total return must treat the money arriving in the account as moving from the FD to the account,
  not as new money put in. If the receiving account's currency differs from the FD's, work out the
  sell amount in the FD's currency at that day's rate and record which rate was used.
  Repair for FDs already settled: offer a list of settled FDs that have no sell, matched to their
  "FD settled: name" income entry (same owner), and add the sell only for the ones the user confirms
  one by one in the app. Nothing changes without that confirmation.
  Acceptance: 100,000 at 8% compounded yearly from 2024-01-01, maturity 2026-01-01 (731 days, the
  app counts actual/365): value at maturity 116,665, XIRR 8.00%. Settled on 2026-01-01 for 116,665:
  Portfolio return still includes it at 8.00% and gain 16,665, and the figure does not shrink on later
  dates. Today, unsettled, it shrinks (6.36% after six months, 5.27% after a year) and settling drops
  it entirely. Size M, risk medium.
- **Item 3. Renew in one step, with splits.** "Renewed" asks where the payout went: one or more new
  FDs (each: amount, rate, compounding, start date defaulting to the settle date, tenure or maturity)
  and optionally a rest paid into an account to invest later. The parts must add up to the payout
  (allow cent rounding). One store commit: the old FD gets its sell (item 2), the new FDs are created
  with opening events (same owner, account and currency; names default to the old name with
  "(renewed)" or a number), the rest becomes an income entry on the chosen account flagged not in
  reports (until item 5 exists). Net worth must not dip between closing and reopening. Size M, risk
  low to medium.
- **Item 4. Link a maturity credit already recorded.** If the money already shows in the account
  (typed in or from a bank statement import), "Withdrew" offers matching income entries on the chosen
  account: within about 30 days of the settle date and between about 90% and 101% of the expected
  amount (TDS lowers the credit; tune and justify the window). Picking one creates no new entry; that
  entry is marked not in reports (the dialog says so) and its id is stored on the FD's sell (a new
  optional field). If that entry is deleted later, the FD stays closed with its sell. Size S, risk low.

### Batch 2: interest history and tiers (items 12, then 11). Item 12 fixes wrong numbers today.

Code: `Account.interest` (`ratePct`, `frequency`) in `P/model/types.ts`; form in
`P/ui/Accounts.tsx` (interest section about 356 to 417 and 507 to 538, save about 617); accrual in
`accountBalances` (`networth.ts` 85, interest about 146 to 210) using `accruedInterest`
(`src/lib/money/interest.ts` 92 to 175, a walk over balance-change and credit dates); the retirement
import reads account rates in `src/utils/portfolioImport.ts` (about 291 to 296).

- **Item 12. Rate history.** Today one rate is applied from the opening date, so changing the rate
  re-prices all past interest (a cut from 4% to 3% last month lowers every earlier month too). Add a
  dated history: each rate (later each set of bands) applies from its date; past periods keep their
  rate. Editing the rate asks "from when?" (default today). Rate-change dates become extra points in
  the accrual walk; the credit schedule is unchanged. Keep `interest.ratePct` and `frequency` as the
  current values so an older copy of the app still works (it would apply the current rate to the past,
  as today). Check whether an older copy's account edit keeps unknown fields or drops them, and record
  the answer and the consequence in `docs/MIGRATION_HISTORY.md`. Storage: one small entry per change.
  Size M, risk medium.
- **Item 11. Tiered interest.** An account can have bands instead of one rate, for example up to 1L
  at 3%, 1L to 25L at 5%, above 25L at 3%. Default method "each rate on its own part of the balance";
  switch "one rate on the whole balance". Interest is still accrued on each day's balance, so the
  bands follow the balance. Bands are in the account's currency, ascending, last one open-ended;
  validate in the form. Acceptance on a 30L balance for one year without compounding: each part
  1L x 3% + 24L x 5% + 5L x 3% = 1,38,000 (4.6%); whole balance 30L x 3% = 90,000. The retirement
  import uses the effective rate on today's balance (4.6% here), then compounding, then tax, as it
  does for single rates. Decide what `ratePct` holds for older copies (suggest: the effective rate
  when saved) and note it in `docs/MIGRATION_HISTORY.md`. Cost: 3 to 5 bands per balance change, not
  per day. Not covered: brokers that set the rate by total account value rather than cash; say so in
  the help text. Size M, risk medium.

### Batch 3: brokerage interest and coast FIRE (items 7, 8)

- **Item 7. Brokerage interest; a 0% bucket only for cash that earns nothing.** Portfolio: show the
  "Earns interest" section for brokerage accounts too (`Accounts.tsx` about 417:
  `showInterest = type === "bank" || ...`), with history and tiers from batch 2. Retirement import
  (`src/utils/portfolioImport.ts`): group cash by what it earns. Brokerage with a rate goes into
  "Bank & cash accounts" at its rate (value-weighted as now). Brokerage and cash-in-hand accounts with
  no rate go into a new group, for example "Cash earning nothing", 0% return, 0 volatility, included by
  default, listed after the bank group. A bank account with no rate still counts at the assumed 3%,
  and the preview says that rate is assumed. Update `GROUP_INFO`, `ACCOUNT_GROUP`,
  `UNRATED_ACCOUNT_RATE`, `ASSUMED_INTEREST` and the help text. The import only reads Portfolio data
  (read-only IndexedDB, see the file header); keep it that way. Size S, risk low.
- **Item 8. Coast FIRE: "Stop all monthly saving at age".** One optional field in the Monthly Savings
  section (`src/components/retirement_calculator.tsx` about 347 to 375). Blank means save until
  retirement. From that age no more contributions; existing money keeps growing; retirement still
  starts at the retirement age. Engine: `src/utils/retirement.ts` (`advanceSavings` about 381, the
  accumulation loop about 878 to 915; check the Monte Carlo path uses the same code). Define and
  document the year boundary (suggest: no contributions in any year that starts at or after that age).
  Add the field to the params type (`src/types/retirement.ts`), the form params
  (`src/components/retirement/params.ts`) and saved plans (`src/utils/storage.ts`), optional so old
  saved plans load unchanged; valid range current age to retirement age. The solver's "save more"
  line must only scale contributions that still happen. Help text explains coast FIRE in plain words.
  Today the user can already test "coast from today" by removing all monthly savings rows. Size S,
  risk low.

### Batch 4: actual returns and earliest stop age (items 6, 9)

- **Item 6. Actual return per bucket in the retirement import.** For each market group (equity, debt
  funds, gold, crypto, other, liquid funds; not FD or bank, which already use contract rates), work out
  the group's XIRR from its holdings' cash flows (`holdingCashflows` in `P/domain/holdings.ts`, with
  FD accrual applied), each flow converted to INR at its own date using the snapshot's stored past
  rates (`makeFxAt`). If a past rate is missing, use the nearest one and label the figure approximate.
  Show "Your equity: 10.2% a year over 6 years" with a "Use mine" tap in
  `src/components/retirement/PortfolioImportPanel.tsx`. Make it the default only when the history
  covers at least about 5 years and holdings with a known cost make up at least about 80% of the
  group's value; otherwise keep the long-run figure and say why. Holdings with no cost (wallet crypto)
  count as not covered. The help text says the calculator wants after-tax returns and an actual XIRR is
  before tax on unrealised gains. Cost: one XIRR per group when the panel opens; no network, no
  storage. Size M, risk low.
- **Item 9. Solver: earliest age you can stop saving.** Needs item 8. A new line in
  `src/components/retirement/SolverPanel.tsx` / `src/utils/retirementSolver.ts` (`solveGaps` 84):
  the earliest whole age from current age to retirement age at which saving can stop and the plan
  still meets the target success rate. Binary search if success is non-decreasing in the stop age
  (prove it with a probe first; otherwise scan with an early exit). Runs in the worker, only on Solve,
  about 6 projection runs. Clear wording when no age works or when no saving is needed at all.
  Size S to M, risk low.

### Batch 5: brokerage cash moved by buys and sells (item 5)

- Today holdings and account balances are independent: buying a holding takes nothing out of the
  account it sits in, and a sale, dividend or maturity puts nothing back. Tracked broker cash plus a
  buy counts the money twice.
- Design (agreed): a holding can name a cash account (optional `cashAccountId`) and the date the link
  starts (`cashLinkFrom`). The account's balance is then worked out as its transactions plus the
  linked holdings' events dated on or after that date: buy minus (gross plus fee), sell plus (gross
  minus fee), dividend plus amount, FD opening minus amount, FD settle sell plus amount. Nothing is
  stored per trade. Events before the link date are ignored, so balances a user already corrected by
  hand are not reduced twice. Start with same-currency links only (holding currency equals account
  currency) and say so in the form; wallet (`onchain`) holdings cannot be linked.
- Every caller of `accountBalances` / `accountBalancesByPerson` (`networth.ts` 85 and 122) must pass
  the linked events: Dashboard, Accounts, net worth, total return, and the retirement import.
  `totalReturn` must treat linked movements as internal on both sides.
- Batch 1's flows then default to the FD's linked account: the settle payout and any renewal rest go
  there without a separate income entry.
- Open design choice for the builder (decide, record under `Decisions`, and have the reviewer check
  it): how the account view shows derived movements (suggest: a line on the account such as "includes
  12 investment movements" and the movements in the holding's history; leave the expense ledger and
  reports alone).
- Cost: one extra pass over linked holdings' events when balances are worked out; nothing stored.
  Size L, risk medium to high (net worth, returns, sync). New optional fields: record in
  `docs/MIGRATION_HISTORY.md` what an older copy shows (it ignores the link, so its balances show the
  money twice until it reloads).

### Batch 6: crypto history from the chain (item 10). Waits for the user.

- Wallet holdings (`P/domain/wallets.ts`) only store dated values, so they have no cost and no XIRR.
  A "Fill in history from the chain" button would draft buys and sells from the wallet's transfers,
  each priced at that day's market price, for the user to review before anything is saved.
- Known limits to state in the UI: coins moved from an exchange are priced on the day they arrived,
  not when bought; moves between the user's own wallets need every wallet added; swaps and lending
  deposits (Aave, Kamino) need decoding per service; free price history may only reach back a year.
- Cost: many requests per wallet the first time (Solana without an indexer is about one request per
  transaction; 2,000 transactions could take several minutes); paced, resumable, only on tap; show the
  expected request count first. Store only the accepted events plus one "read up to here" marker per
  wallet; cache fetched prices with a limit; never store raw chain data.
- Do not start until the user has chosen the data sources (see `Needs the user`). Size L, risk medium.

## Next steps

1. Read `CLAUDE.md`, this file and BUG-10 in `docs/BUGS.md`. Run `npm ci`, then the full gate on the
   untouched checkout. Done when: the gate is green (if `tests/google.test.ts` fails, rerun it alone
   first; see `Environment`). Side: any.
2. Batch 1 (items 1 to 4). Done when: gate green, Fable review SHIP, one commit, BUG-10 marked fixed
   in `docs/BUGS.md`, this file updated, `fc-batch-1.mbox` shared. Side: any.
3. Batch 2 (item 12, then 11). Done when: as step 2, plus the `docs/MIGRATION_HISTORY.md` entry.
   Side: any.
4. Batch 3 (items 7, 8). Done when: as step 2. Side: any.
5. Batch 4 (items 6, 9). Done when: as step 2. Side: any.
6. Batch 5 (item 5). Done when: as step 2, plus the `docs/MIGRATION_HISTORY.md` entry and the design
   choice recorded. Side: any.
7. Combined Fable review over all batch commits. Done when: SHIP; fixes go in one extra commit and
   patch. Side: any.
8. Batch 6 (item 10) only after the user's answer under `Needs the user`; otherwise skip it and say so.
9. Hand back: update this file (`State`, `Log`, `Holder: local` or `none`), included in the last
   commit and patch. When all work has been applied on `main`, this file should be deleted in its own
   commit (tell the user).

## Needs the user

- Each patch: apply with `git am` and push to `main` (the push redeploys the live site). Blocks
  nothing; batches stack in order.
- Before batch 6: which data sources to use, since full history needs keys. Solana: a paid indexer
  key, or public RPC (slow, rate-limited). Base and Optimism: an explorer API key (free) or a keyless
  explorer. Past prices: a source that reaches back far enough. Batch 6 is blocked until answered.
- After batches 1, 2 and 5 (new stored fields): a two-device check on real data, with an older copy
  of the app open on the second device, since the cloud cannot test real Google sync. See
  `Not verified`.
- Not approved, do not start: other `docs/BUGS.md` entries (BUG-01 and BUG-02 are Critical and
  confirmed), `docs/BACKLOG.md` items B01 to B21, the sorting follow-ups (a test that Expenses passes
  the newest-first rows to its totals; making the sort functions fail to compile on an unhandled
  order), the test-isolation fix for `tests/google.test.ts`, and the hand checks of the Google account
  guard (`3b065d6`) against a real Google account, which only the user can do.

## Not verified

- This session changed docs only (`CLAUDE.md`, `docs/BUGS.md`, this file); the code gate was last run
  at `c9022a2` and was green. Nothing else to verify from this session.
- To be checked by the user after the relevant batches (the builder cannot): real sync between two
  devices, one running the previous release. Missing: a real Google account and two devices.
  Run: on device A (new release) settle an FD, add a rate change, link a cash account; on device B
  (old tab, not reloaded) make an unrelated edit; sync both. Passes when: no data is lost, B's view
  is wrong only in the documented ways, and after B reloads both agree. Side: local.

## Environment

- Node and npm (the project's own toolchain): `npm ci`.
- Verify quickly: `npx tsc -p tsconfig.app.json --noEmit` (the root `tsconfig.json` checks nothing).
- Full gate: `npx tsc -p tsconfig.app.json --noEmit`, `npm test` (14 suites, each prints
  "ALL CHECKS PASSED"), `npm run lint`, `npm run build`. CI runs no tests.
- `tests/google.test.ts` takes about 35 s alone and can fail on a busy machine because stale timers
  from earlier test sections fire into later ones (test isolation, not the app). Rerun it alone with
  `npx tsx tests/google.test.ts` before treating it as a regression.
- UI checks: `npm run dev` (Vite) for the check only, a headless Chrome or Chromium with a throwaway
  profile, made-up data, 390 px wide. If no headless browser is available, list the UI checks under
  `Not verified` for the local side.
- Secrets: none needed for batches 1 to 5. Batch 6 may need API keys; the user provides them by name,
  never committed.

## Don't

- Don't store a second transaction per trade for item 5: it doubles records in every sync snapshot
  and two records for one event can drift apart or clash in a merge.
- Don't apply a new interest rate to the past (item 12 exists because the app does this today).
- Don't make a short-history XIRR the default return (a one-month gain of about 8% reads as 164.8% a year).
- Don't drop useful history to save space; make it cheap instead (`CLAUDE.md`).
- Don't trust a green suite: earlier tests pinned bugs. Derive expected values by hand.
- Don't sum totals in display order: floating-point sums change with order (a sorting review caught
  totals moving by one unit). Add in one fixed order.
- Don't use the Agent tool's `isolation: "worktree"`; use a sibling worktree and remove it after.
- Don't mount the Portfolio app in a browser profile that holds real data.

## Log

- local, from `c9022a2`: shipped sorting (`c9022a2`, deployed); wrote the Portfolio bug audit
  (`docs/BUGS.md`); agreed the 12 changes and their order with the user; wrote the repo rules
  (`CLAUDE.md`); wrote this handoff. Stopped before starting any of the 12 changes.
