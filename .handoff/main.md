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

> **How work comes back, decided by the user.** A cloud session never commits and never pushes.
> It hands back ONE cumulative patch: the uncommitted diff of all its work against the base below,
> with the commit message on top, named `handoff-main-<base>-<UTC timestamp>-cumulative-<tag>.patch`.
> A later patch supersedes an earlier one; apply only the newest. The user applies it locally:
> `git apply --index <patch>`, then `git commit -F <(sed '/^diff --git/,$d' <patch>)`, and pushes.
> This replaces the "one commit per batch" and "Patch per batch" agreements below.

**Holder:** local (since `f0c9f00`, the cloud hand-back applied on 2026-12-14; see `Log`)

## Goal

Build the 12 changes specified below, approved by the user on 2026-12-13, in six batches, in order.
For each batch: implement it yourself (Opus 5.5), run the gate, run the adversarial review loop with
a Fable 5.2 reviewer until it returns SHIP, commit, export the patch, then start the next batch.
Batch 6 is skipped by the user's decision (see `Decisions`).

People make money decisions from this app. A wrong figure is worse than a missing one. Read the
repository's `CLAUDE.md` first: its rules apply to every line of this work.

## State

- `main` is at `f0c9f00`, the cloud session's newest cumulative patch
  (`handoff-main-921e3a0-20261214T100541Z-cumulative-deletions.patch`) applied on `921e3a0` as one
  commit, plus the commit that carries this version of the file. Both pushed together on
  2026-12-15 at the owner's word. The repository is the state.
- Gate run locally on `f0c9f00` (2026-12-14): `npm ci`, `npx tsc -b --noEmit` 0, `tsc -p
  tsconfig.app.json --noEmit` 0, lint 0, `npm test` 20 of 20 suites "ALL CHECKS PASSED" (google
  suite passed in the full run), `npm run build` 0 (only the usual chunk-size warning).
- Batches 1 to 5 (items 1 to 9, 11, 12) are built, with BUG-10 marked fixed in `docs/BUGS.md`.
  Batches 1 to 3 reached SHIP from Fable reviewers. Batches 4 and 5 were BLOCKed, fixed, and
  re-reviewed; the outcome of the last round is in `Log`.
- Added at the user's request during the session (not in the 12 items): on the Dashboard, the
  "By account / broker" card got filters, account currency, cash in its own currency, the interest
  estimate inside it and a hint for likely double counting; checks for money counted twice
  (interest estimated and also entered, entries before an opening balance); and "Correct the
  balance" for an account (Manage, open an account). Reviewed by Fable; outcome in `Log`.
- Batch 6 (item 10) not started: the user decided to skip it.
- Committed on top of `f0c9f00` (local, 2026-12-14 and 15) and shipped in the same push: the fixes
  after Fable r19 (reviewed by Opus r19 rounds 1 and 2, both SHIP) and six changes the user asked
  for (see `Decisions`, 2026-12-14): balances on the Accounts list, an account's own ledger with
  its balance and the rows that make it up, a "Put it into" box on a dividend, the interest
  estimate in the Home reports, the cash-only note in Correct the balance, and "Delete all" in the
  merge dialog keeping a kept investment whole. Gate green with 21 suites. Opus r20 reviewed all of
  it: round 1 BLOCK (fixed), every later round SHIP, each round's cheap findings taken (see `Log`).
- Added at the user's request late in the session: "Paid from" on a buy (Investments, a holding,
  Add transaction). It reuses the per-holding cash link, so nothing is stored per trade. A buy
  shows a checkbox: "Take it out of <account>" on a linked holding (ticked for a new buy, the
  stored state for an edited one), or "Take it out of an account" plus the account on a holding
  with no link yet (ticked for a new buy when the account the holding is filed under can pay,
  otherwise unticked). No box before the link start or when no account can pay. A ticked buy of
  an unlinked holding links it from the buy's day in the same save. A buy the user unticks is
  stored with `cashElsewhere: true` and moves nothing, now or after a later link; a box left as it
  started on an unlinked holding marks nothing. A warning (not a block) shows
  when the account holds less than the buy and its fee on that day, counting the trades a new link
  pulls in. One account per holding: change the link in Edit details. A refused save keeps the
  form open with the reason. A holding's history marks such a buy ("Not taken from X") and a
  sale on record elsewhere ("Not paid into X").
- From the BUGS.md list the user gave: BUG-03, 04, 05, 06, 07, 08, 09, 11 and 13 are fixed and
  marked "Fixed" in `docs/BUGS.md`, each with a test; each Status paragraph says what is left.
  - BUG-03 and BUG-04: every device remembers what it deleted, or removed by restoring a backup
    (`settings.deletions`, `src/lib/sync/deletions.ts`), and its snapshots carry the list
    (`SnapshotDoc.deletions`). A merge lists a record one device deleted with Delete or Keep,
    suggesting delete unless it was edited after, the deletion is dated more than a day ahead,
    or it is the device's first merge in that folder. One that a staying record points at is
    kept whatever is chosen (`src/features/portfolio/domain/references.ts`). A Keep, and a row a
    restore or confirmed load brings back over this device's deletion, is stamped just after the
    deletion so it isn't asked again. Start-up asks instead of loading a record this device deleted. A holding's first opening gets
    the id `opening-{holdingId}`. Older copies ignore the field; their merges still bring deleted
    rows back, and the deleting device then asks. `docs/MIGRATION_HISTORY.md` has the details.
  - BUG-11: a recorded auto-payment is history (its account and date stay; its amount follows its
    statement), settings changes apply only to statements after the last recorded payment, and an
    account with recorded auto-payments can't be deleted (archive it).
  - BUG-05: people, accounts, categories, holdings and holding entries carry `editedAt` from every
    local save, so a merge pre-selects the newer copy.
- Two-device check on the pretend Google (2026-12-14): two current devices lost nothing and agree
  (`tests/two-devices.test.ts`, 62 checks, in `npm test`). One current and one older copy
  (`921e3a0`): no loss in the planned steps; one money error in a merge: an edit made on the older
  copy keeps the edit time it found, so both copies carry the same time and the current copy keeps
  its own by default. A deposit settled on the older copy can be undone that way and then counted
  twice beside its payout. The merge dialog now says so for every such tie and asks to check it;
  updating every device closes it.
- Known limits left as they are (each one the reviewers called LOW or NIT):
  - The average time invested (item 6) counts money taken out against the time it was in. A
    holding sold at a loss and bought again can read as invested longer than it really was.
  - A linked buy dated before the link start can't be taken out of the account; the form says the
    link counts from that date. Moving the link start is done in Edit details, Cash.
  - Correct the balance: a figure typed as "1.250,50" (comma decimals) and a part-typed date are
    not caught specially, and its amber note can show twice when two checks fire. A correction is
    sized against the interest estimate up to its day, so a later back-dated rate change moves
    that day's balance again, with no hint. It is rounded to the cent, so with interest the
    corrected day can read a fraction of a paisa off.
  - A deposit settled on one device and renamed on another before they synced: the merge
    pre-selects the rename's whole copy (one stamp per record), so the deposit shows as active
    again and isn't listed for repair. The money stays right. Picking the settling device's copy
    in the merge dialog fixes it.
  - Undoing a holdings import deletes the holdings it created without the cash-link confirmation
    that "Delete holding" now shows, if the user linked one after the import. Undoing a
    transactions import, and removing one trade from a linked holding, also change the linked
    account's balance with only the generic confirm.
  - The check for an entry that matches a linked trade pairs by signed amount to the cent within
    4 days. A real, unrelated entry of the same amount near a trade is flagged too (warn only,
    and the note can't be dismissed for it yet), and a bank line that differs by a charge or
    rounding is not. Trades are matched oldest first, so a run of equal amounts on nearby days
    can be undercounted (never overcounted). A transfer out to another currency with no arriving
    amount and no exchange rate is still compared, though the balance skips it until a rate exists.
  - The correction dialog's figures come from the account as it was when the dialog opened; its
    checks follow later changes (a sync merge while it is open). Close and reopen to refresh.
  - A real same-day reversal arriving in a later statement without its charge is skipped as
    "imported the other way round"; the amber note asks the user to check.
  - Two current devices settling the same linked deposit offline merge to two closing sales, each
    paying into the account (not a regression: the old code gave two "FD settled" entries). The
    repair notice doesn't list a deposit with more than one closing sale yet.
  - The suggested market return can be negative when the actual return is (inside the agreed
    -5% to 30% band).
- Gate at hand-back: `npx tsc -b --noEmit` clean, `npm run -s lint` clean, `npm test` 20 suites
  "ALL CHECKS PASSED", `npm run -s build` exit 0.

## Decisions

- Build the 12 changes below in the batch order below. By: user.
- "Paid from" on a buy uses one paying account per holding (its cash link); no per-buy account. By: user, 2026-12-13.
- Each buy has a visible checkbox to take its cost out of that account or not, ticked by default;
  an unticked buy is marked `cashElsewhere`. It replaced the agent's idea of preselecting only for
  recent dates. By: user, 2026-12-13.
- BUG-05's stamp is a new field, `editedAt`, not `updatedAt`: an older copy keeps a loaded
  `updatedAt` when its forms save, and its merge would read that stale time. By: agent, after
  checking the older copy's code.
- BUG-11: the fix design was agreed (past payments are history, off or archived stops only new
  ones, new settings apply from the change, turning it on again never pays twice). By: user,
  2026-12-13.
- BUG-11: an older copy that still deletes or rewrites past auto-payments is accepted; no version
  guard, and nothing brings deleted payments back automatically. Update every device after
  deploying. No rebuild for cards already switched off (the user has none). By: user, 2026-12-14.
- BUG-11 is built without dated auto-pay settings: a recorded payment is kept as it is and the
  settings in force apply to statements after it. The app records each payment when it falls due,
  so every payment before a change is already recorded when the change is saved; this gives the
  agreed behaviour with no new stored field for older copies to drop. By: agent, 2026-12-14.
- The user syncs several devices with one Google account, so the deleted-id record for BUG-03 and
  BUG-04 is worth doing. By: user, 2026-12-14.
- The deletion record travels in snapshots (an optional field older copies ignore), not only on
  the device, so a device that merges learns what another deleted and suggests deleting it too.
  Only deletions the user made, or a backup restore's removals, are recorded; a pull records
  nothing of its own (a folder's data replacing another's is not a deletion), card auto-payments
  are not recorded (every device rebuilds them), and the list empties when the device moves to
  another folder. Capped at the newest 3,000. A record kept against a deletion gets the time it
  was kept. By: agent, 2026-12-14.
- A merge never deletes a record that a staying record points at (the references the app's own
  deletes guard, plus a holding's trades); a deposit sale's account entry is not one, as the app
  lets that entry go. A device's first merge in a folder suggests keeping what the other device
  deleted there. A deletion dated more than a day ahead of the clock is not trusted (suggested
  keep). Rows a restore or confirmed load brings back over this device's own deletion are stamped
  after it. All from Fable r17. An investment kept that way keeps the trades deleted together
  with it (same device, same moment), from Fable r18. By: agent, 2026-12-14.
- Batch 6 (item 10, crypto history from the chain) is skipped. By: user, 2026-12-13.
- The actual-return band stays -5% to 30% a year. By: user, 2026-12-13.
- Models: the session doing the building runs on **Opus 5.5** (`claude-opus-5-5`). Every adversarial
  reviewer is a subagent on **Fable 5.2** (Agent tool `model: "fable"`). By: user.
- One commit per batch after SHIP, shared as a patch; the user applies and pushes to `main`. By: user.
- From 2026-12-14 every adversarial review uses an **Opus** reviewer, no longer Fable (this replaces
  the Fable 5.2 part of the models decision above). By: user.
- 2026-12-14, after questions about seeing balances: six changes approved ("implement those and
  review until SHIP"). By: user. How each was built, decided by the agent:
  1. Accounts list: a "Show balances" eye; each account's balance in its own currency (and the
     display one), red with "overdrawn" or "owed" below 0, the interest estimate inside it; an
     account with investments filed under it that are still held (not sold out, settled or
     archived, the Investments open list) shows cash, holdings and total. Hidden until tapped,
     worked out only then, with the same scan as net worth. A figure that can't be worked out is a
     dash with the reason.
  2. Transactions filtered to one account (or the only account): its balance today on top; the
     money linked investments moved and the interest estimate per crediting period listed among
     the entries, read-only, sorted by the same rule. They never count in the totals above, and
     any filter they can't match (type, category, owner, holder, currency, search) hides them,
     which the header says.
  3. A dividend of a linked holding gets "Put it into <account>" (ticked for a new one). Unticked
     stores the existing `cashElsewhere` field on the dividend, so it moves nothing in the
     account. Recorded in `docs/MIGRATION_HISTORY.md`.
  4. The interest estimate counts as income in the monthly chart, in the category list as
     "Interest (estimated)", and in the Net worth card's "This month", each saying how much of it
     is estimated: only credited periods, on their crediting day, like a bank's credit entry (the
     running period is in the balance; booking it on today put months of interest in one month,
     Opus r20 HIGH-2). Chart at each day's rate, the other two at today's, as for entries. The
     Transactions totals stay entries only.
  5. Correct the balance says it is for the account's cash only when investments are filed under it.
  6. "Delete all" in the merge dialog no longer sets Delete on a trade whose investment stays
     anyway (`deleteAllChoices`), so the investment comes back whole; Delete tapped on that trade
     afterwards still deletes it alone. Worked out again when a conflict choice changes.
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
- Data safety comes first: no change may cause accidental data loss for a user; an agreed, explicit
  migration is fine (`CLAUDE.md`). By: user.
- One cumulative patch instead of one per batch (see the note at the top). By: user.
- Cash link: an account's own view says "includes N investment movements"; nothing is stored per
  trade. A sale tied to an entry (`txnId`) or marked `cashElsewhere` moves nothing. Repairing a
  linked deposit an older copy settled asks whether the money is already on record, default yes
  (balances stay as they were). An account a holding's cash is linked to can't be deleted.
  By: agent, after review.
- Actual returns (item 6) become the default only with about 5 years of history, the money in for
  about 3 years on average (money taken out counts against it), 80% of the group's value with a
  known cost, and a figure between -5% and 30% a year. By: agent, after review. The 30% top end is
  a choice the user may want lower.
- Earliest stop age (item 9): a full scan of ages when there is no post-retirement allocation (the
  success rate is not always monotone there), binary search otherwise. By: agent, after review.
- By account / broker counts each account's cash plus the holdings filed under it, the same money
  as net worth assets; Investments shows holdings only. A filter switches between the two.
  By: agent.
- A balance correction is one ordinary entry, out of reports (`excludeFromReports`). In Total
  return it is money in or out, not a gain or loss; a gap from interest is fixed by changing the
  rate instead. By: agent, explained to the user.
- Work beyond the 12 items approved during the session: the Dashboard and correction work above,
  "Paid from" on a buy, and BUG-03, 04, 05, 06, 07, 08, 09, 11 and 13. By: user.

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

### Batch 6: crypto history from the chain (item 10). Skipped by the user.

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

1. Done: patch applied as `f0c9f00` on 2026-12-14, the later work committed and both pushed on
   2026-12-15.
2. Update every device right after deploying: reload each open tab and the installed app. Until
   then an older copy can rewrite card auto-payments (BUG-11), bring deleted rows back in a merge
   (BUG-03/04), and hide its own edits behind an equal edit time in a merge. Side: the user.
3. Real two-device check (see `Not verified`). Side: local.
4. Opus r20 ended in SHIP at round 8 (2026-12-15), month-end crediting included. Open, optional:
   - `withInterest` in `account-view.ts`: the `i.amount === 0` line is redundant now.
   - No test covers the app's 30 s retry after a failed sync (none did before either). One that does
     has to undo the switch-off in `tests/_fake-google.ts`.
   - Not taken, deliberately: a NaN balance from corrupt data shows the wrong reason (V9); a
     transfer row in one account's ledger is titled with its source account; no ⓘ on Delete all
     or the Home results (none before); chart months narrower than 44 px at 390 px; older
     duplication in `Dashboard.tsx` (`computeHeavy` revalues holdings, `balanceChecks` recomputes
     movements).
5. When everything is on `main`, delete this file in its own commit.

## Needs the user

- Reload every device and open tab, then the two-device check (see `Not verified`).
- Not approved, do not start: other `docs/BUGS.md` entries (BUG-01 and BUG-02 are Critical and
  confirmed), `docs/BACKLOG.md` items, the sorting follow-ups, and the hand checks of the Google
  account guard (`3b065d6`) against a real Google account, which only the user can do.

## Not verified

- Real sync between two devices on a real Google account and real browsers. The pretend Google
  covered the flows (two current devices; one current and one older), but not Drive's listing lag,
  two pushes at the same moment, per-device key storage, Safari's IndexedDB, a service worker
  keeping a tab on the old code, or two devices' clocks disagreeing. Run: on device A delete a
  transaction and restore a backup that removes another; on device B add a row without syncing,
  then sync and merge with the defaults; open A again. Passes when: the deleted rows stay deleted
  on both, B's row is on both, and A asked nothing (or asked only about rows it deleted). Side: local.
- Everything else was run in the cloud: the gate, hand-derived tests, the pretend-Google tests,
  Fable reviews with probes, and headless browser checks at 390 px and 1280 px with made-up data.

## Environment

- Node and npm (the project's own toolchain): `npm ci`.
- Verify quickly: `npx tsc -b --noEmit` (`tsc -p .` checks nothing).
- Full gate: `npx tsc -b --noEmit`, `npm test` (21 suites, each prints "ALL CHECKS PASSED"),
  `npm run lint`, `npm run build`. CI runs no tests.
- `tests/google.test.ts` takes about 35 s. Its stale-timer failures were fixed on 2026-12-15, so a
  failure now points to a real problem.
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
- cloud, from `921e3a0`, 2026-12-13: built batches 1 to 5 (items 1 to 9, 11 and 12; the user
  skipped batch 6). Added at the user's request: By account / broker filters and currency, the
  double-count checks, Correct the balance, and "Paid from" on a buy with a per-buy checkbox.
  Bugs: 05, 06, 07, 08, 09 and 13 fixed; 03 partly; 04 warning only; 11 help text only, with the
  fix design agreed for a later session. Fable reviews: batches 1 to 3 SHIP; r6a SHIP (batches 4
  and 5); r6b, r6c, r7, r8, r9 and r11 BLOCK, each fixed; r10 and r12 SHIP, their LOWs fixed;
  two combined reviews of all the work BLOCK, each fixed (deleting a linked holding, trades
  before an opening balance, a statement imported into a linked account); r13 (those last
  fixes) SHIP, its LOWs fixed; r14 BLOCK (the correction dialog missed a transfer that doubles
  a trade) fixed; r15 SHIP. Not run: the two-device check in `Not verified`. Handed back as one
  cumulative patch, `handoff-main-921e3a0-20261213T221101Z-cumulative-final.patch`, and stopped there.
- cloud, from `921e3a0`, 2026-12-14 (same session, after the user's answers): BUG-11 fixed to the
  agreed design (Fable r16 SHIP; its LOWs fixed). Two-device check on the pretend Google, current
  and older copies: findings above in `State`, the tie wording fixed, the test kept. BUG-03 and
  BUG-04 fixed with the deletion record. Fable r17 BLOCK: a merge's default deletes could leave a
  record pointing at a deleted parent, and a restore's rows were undone by the next merge; both
  fixed with their LOWs (clock skew, a deleted holding's trades unnamed, joining a folder, junk in
  learned lists) and NITs, each with a test (`tests/deletions.test.ts` "r17", `tests/google.test.ts`
  "r17"). Fable r18 on those fixes: SHIP; its LOWs fixed (a kept investment now keeps the trades
  deleted with it; planning no longer slows down with tens of thousands of entries on one deleted
  record) and its NITs. Fable r19 on those: SHIP, no data defect (42,000 random merges, 0
  violations). Its LOW (a kept investment's own trades greyed out its Delete) and NIT (the trade
  note vanished after Keep all) fixed as it proposed, and checked with its own fuzz: 0 violations,
  and Delete is never shown enabled when it would be overruled. Not reviewed again after that.
  Handed back as one cumulative patch from `921e3a0` (it supersedes the 2026-12-13 one).
- local, from `921e3a0`, 2026-12-14: applied the newest cumulative patch as one commit `f0c9f00`
  (owner's identity, no attribution) and ran the full gate: green. Took the handoff over. Not
  pushed (the owner pushes). Not done here: the real two-device check (owner only), and no review
  of the LOW and NIT fixes made after Fable r19 (out of the scope the owner gave this session).
- local, 2026-12-14 (continued): the user asked for an Opus review of the fixes made after Fable
  r19. Opus r19 round 1: SHIP; its LOW findings fixed (the "comes back whole" note judged in
  `settleDeletions` as `withWhole`; tests for the lock and the note). Round 2: SHIP; its test gaps,
  doc and naming notes taken. Then the six changes in `Decisions` (2026-12-14), built locally, gate
  green (21 suites), own mutation run: 20 mutants, all killed after three more tests. Measured on
  10 years, 20,000 entries, 300 holdings: balance scan about 5 ms with or without the per-period
  interest; an account's ledger rows 0.8 ms; Delete all over 3,000 deletions 5.8 ms.
- local, 2026-12-14 to 2026-12-15: Opus r20 on the six changes and the merge fixes, in the sibling
  worktree `financial-calculators-review-r19` (removed afterwards). Round 1 BLOCK: a sold-out but
  unarchived holding made a broker's Holdings and Total a dash, and Home booked the whole running
  interest period as this month's income; both fixed (`isHeld`, `heldByAccount`; `creditedInterest`
  counts only credited periods), with its LOWs (the ledger now adds up by eye: opening balance,
  "reporting only" and "not in balance" badges, transfer direction, entries after today; clipped
  text; the dividend entry in MIGRATION_HISTORY) and tests. Round 2 SHIP: its LOWs taken (badges
  wrap; `dividendMarked` and `transferDirection` as tested pure functions; an untick kept when the
  box is hidden; tests). Round 3 SHIP: its test gap (the shared scan at each day's rate) and
  wording NITs taken; `isHeld` and `touchesAccount` shared. Round 4 SHIP, findings in `Next steps`.
  Gate green after each round (21 suites); own mutation runs killed every mutant they added. The
  reviewers fuzzed Delete all end to end (no lost or dangling records) and checked the ledger,
  Accounts and Home figures by hand at 390 px and desktop width. Stopped here for the day at the
  owner's request; nothing committed or pushed.
- local, 2026-12-15: resumed at the owner's word. Took round 4's findings: the account card says when
  the period or other filters keep rows the balance counts out of the list (`listNarrowedBy`), and its
  help text says the balance counts every date; one rule for "owed" or "overdrawn" (`belowZeroWord`);
  `ExtraRow`'s comment back on the function; the dividend entry in MIGRATION_HISTORY; each "This
  month" figure keeps its sign when the line wraps. Own mutation run: 7 mutants, all killed. Type
  checks, lint and build green; 20 of 21 suites pass. The google suite failed on and off, on `f0c9f00` too (fixed later, below).
- local, 2026-12-15 (continued): Opus r20 round 5 SHIP (review worktree made again for it). Taken: a
  balance that prints as 0.00 is shown as 0, not as a red "-0.00 owed" (`withoutResidue`,
  `shownBalance`, which replaced `belowZeroWord`), and a period whose interest prints as 0.00 has no
  ledger row; the year lists on Transactions and Home's categories offer years that hold only
  interest or investment rows (`yearChoices`); the card's filter lines say the balance ignores the
  filters; one `hasPeriod`. Gate green, 21 of 21 suites each run by itself; own mutation run: 14
  mutants, all killed.
- local, 2026-12-15 (continued): Opus r20 round 6 SHIP, NITs only (in `Next steps`). Reviewed copy
  checked identical to the checkout; review worktree removed. Nothing committed or pushed.
- local, 2026-12-15 (continued): the owner approved the google test fix and round 6's NITs. The
  pretend devices in `tests/_fake-google.ts` no longer schedule the app's 30 s retry after a failed
  sync (it wrote a leftover device's password file and data into a later section's folder). With
  retries made to come back early at random, the old suite failed 8 of 12 runs on more than a dozen
  different checks; the fixed one schedules none and passed 7 of 7. Also: no chart months or
  category years for interest that prints as 0.00 (`withInterest`, `interestYears`); Correct the
  balance never says "-0"; interest is "credited" on its crediting day, not the day after
  (`accruedInterest` now counts a boundary on `asOf`; totals bit for bit the same over 60,000 random
  cases, 14,719 of them ending on a crediting day). `npm test` green as one chain, 21 of 21.
- local, 2026-12-15 (continued): Opus r20 round 7 SHIP. It reproduced round 6's google failure with
  the old helper, and found no request or key access crossing sections with the new one. One LOW for
  the owner to decide (crediting days at a month's end; decided since, next entry). Review worktree
  removed. Nothing committed or pushed.
- local, 2026-12-15 (continued): the owner approved month-end crediting. An account opened on the
  29th, 30th or 31st is now credited on the last day of a shorter month instead of early in the next
  one, so Home has interest in every month. `addMonthsIso` (`src/lib/util/date.ts`) holds to the
  month's end and `addTenureIso` (deposits) counts by it: one rule. The "Credited" field has an ⓘ that
  says when interest is credited. Accounts opened on the 1st to 28th: bit for bit as before (19,579
  random cases). Deposit dates: as before (300,000 cases). The new totals and dates match a separate
  day-by-day count (12,000 cases). Balances of the affected accounts move a little, and by how much
  depends on the day: on 100,000 at 6%, at most 1.86 (31 Aug 2021, half-yearly), 1.32 (29 Feb 2020,
  yearly), 0.96 (31 Aug 2021, quarterly), 0.31 (31 Jan 2021, monthly), and 0.00 to 0.31 on
  2026-12-15. With a rate that applies to the whole balance by band it can be far more when a credit
  lands near a band's edge. An account corrected to 0 under the old rule can show a small balance
  now. An older copy on another device differs by as much until it is reloaded. No stored data
  changed.
- local, 2026-12-15 (continued): Opus r20 round 8 SHIP. Taken after it, not reviewed again: the new
  ⓘ said "the account's first entry" where the count starts on the first day an entry or a linked
  investment changed the balance (reworded, checked at 390 and 1280 px), one test line for a deposit
  ending in December 9999, and these notes. Gate green, 21 of 21 suites. Review worktree removed.
  Nothing committed or pushed.
- local, 2026-12-15 (continued): the owner asked for the outdated google line to go from `CLAUDE.md`,
  and for the commit and push. Before it: data saved by the live version (`921e3a0`) opened in the
  production build of this one, made-up data, 390 px: no stored record changed, no errors, balances
  as counted by hand. Noted, not changed: `CLAUDE.md` and `docs/PLAN.md` speak of a strict CSP, but the
  app ships none (the live version neither).
