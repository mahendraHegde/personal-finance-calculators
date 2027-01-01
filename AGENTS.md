# Repo rules

Rules for every change in this repo, for coding agents and for people. Agents that look for an
`AGENTS.md` read this file by themselves. Claude Code reads `CLAUDE.md`, which has one line that
brings this file in. Change the rules here, and leave that line alone.

## What this app is

- A static site on GitHub Pages with no server. Everything runs in the user's browser, often on a
  phone.
- Data lives in IndexedDB on the device, and the app loads each collection fully into memory
  (`docs/PLAN.md`). Sync writes encrypted full snapshots to the user's own Google Drive folder,
  which keeps up to 1,000 of them.
- People make money decisions from these numbers. A wrong figure is worse than a missing one.

## Mobile first

The app is used on phones as much as on a computer (installable as a PWA). Every screen and
dialog must work well on both.

- Check every changed screen at 390 px wide in portrait and on a desktop width: no sideways
  scrolling, no clipped or overlapping text, no buttons squeezed onto two lines.
- Touch first: tap targets about 44 px or larger, nothing that only works on hover (ⓘ help opens
  on tap), no action that needs a right click or a keyboard shortcut.
- Number fields bring up the right keypad. A field that can hold a negative number needs a way to
  enter one on a phone, because the iPhone decimal keypad has no minus key (BUG-01 in
  `docs/BUGS.md`).
- Dialogs fit the screen, scroll inside when long, and keep their main button reachable.
- Long lists load in pages ("Load more") rather than all at once.

## Every feature explains itself

People who use the app don't know all of its features, or what each one is for. There is no manual
but the short README, so the app has to tell them, at the place where they need it.

- A new or changed feature ships with its explanation in the same change: what it does, when it is
  useful, and what it changes (balances, net worth, reports, other devices). Use an ⓘ (`InfoTip`)
  or a short line of text, in plain words.
- People must be able to find it. A feature that sits behind a menu, a tick box or a setting, or
  shows only in some cases, is mentioned where someone would need it: in the form, in a message, or
  on the empty screen, which says what can be done there and how to start.
- A choice says what happens either way, and options that sound alike say how they differ (for
  example "For reporting only" and "Leave out of net worth").
- Before calling a change done, read the screen as someone who has never seen the feature: it should
  be clear what it is for and when to use it.

## The README is for the people who use the app

`README.md` is the first thing that somebody new reads, and most of them aren't developers.

- MUST: a change that makes a sentence in it untrue, or adds something that somebody new would want to
  know (a feature, a service that is asked, a step to set something up), updates it in the same change.
  A push shows it on GitHub before the app has the change, so release soon after such a push.
- Say what it does for the reader, in a line or two and in plain words. How it works inside goes in
  `docs/`, and the details of a feature go in its ⓘ in the app.
- Write it as you would tell a friend. No sales talk ("powerful", "seamless", "modern"), no filler,
  no emoji, not three words where one will do, and no sentence that says the last one again.
- Check each claim against the app before you write it, names of buttons and screens included. No
  number without knowing where it comes from.
- What people have to know so that they don't lose data comes before any feature list gets longer.
- Notes for developers stay short, at the end, with links to where the rest is. Don't write another
  guide for them: this file, `docs/` and `e2e/README.md` are it.

## Performance, memory and storage: weigh cost against benefit

Storage and compute are not free in a browser, but saving them is not the goal either. Every
decision is a trade-off: say what a change costs and what it buys, then pick the cheapest design
that keeps the benefit. Never drop something useful just because it takes space.

- State both sides. Cost: CPU on a phone, memory, IndexedDB space, sync upload size, network
  requests. Benefit: what the user can see, check, undo or rely on because of it. Entries in
  `docs/BACKLOG.md` and `docs/BUGS.md` say what their change costs in speed and storage: an estimate
  until it is built, and what was measured after that. Plans and pull requests say it too.
- History is usually worth its space. Records that let people audit a figure, undo a mistake or
  see how something changed over time (past rates, past values, a holding's events, sync
  snapshots) stay, even when they grow. Keep them cheap instead: small records, no duplicated
  fields, thinning old entries (for example keep every one for a while, then one a month) when
  that loses little.
- Prefer working a figure out from stored records over storing a derived copy that can go stale or
  clash in a merge. Store it when working it out is expensive, or when it must stay as it was even
  if its inputs change later (that is history, not a copy).
- Aim for work that grows with the number of records, not records times days or months: walk once
  in date order. Don't redo whole-ledger work on every render or keystroke; memoise on the inputs
  that matter.
- Heavy maths (Monte Carlo, solver searches, long history scans) runs on demand or in the worker,
  not on every edit.
- Network on a user action: paced, with a timeout, cached. No new background polling without the
  owner agreeing to it. Ask before adding a request to a new host.
- Caches (localStorage or IndexedDB) have a stated size or age limit, and the app still works when
  they have been cleared.
- Before shipping a feature, try it on a large made-up dataset (about 10 years, 200,000
  transactions, that is 20,000 a year, and a few hundred holdings) and say what was measured.

## Correctness of money figures

- Fail closed. A missing exchange rate, unknown cost or bad date shows the "no value" dash with
  the reason, never 0 or a guess.
- Totals must not depend on the order rows are displayed in: floating-point sums change with
  order, so add in one fixed order.
- Tests take expected values from an independent derivation (hand maths, a closed form), never
  from running the code and pasting its output. Existing tests have pinned bugs before, so a
  green suite proves little; mutation-test new behaviour.
- Every input, section and result has an ⓘ explanation in plain language, accurate to what the
  code does and readable on a 390 px wide phone. Update it in the same change as the behaviour.

## Tests

What to write:

- MUST: a change that saves, changes, deletes, syncs, imports or restores data, or that changes a
  balance, comes with an end-to-end test in the same commit (`e2e/`, see `e2e/README.md`). The test
  does what a person does on the real screens, then checks the stored records and the balances
  against figures worked out by hand, also after a reload. If the data syncs, it checks a second
  device, and a device on the previous release when stored data changes.
- A bug fix starts with a test that fails without the fix.
- Unit tests (`tests/`) are for calculations and for rules with many cases: dates, interest,
  balances, matching, merging. Don't write one that only repeats what an end-to-end test checks.
- Text, styling and docs need no new test.
- Few journeys that check a lot, not many small tests. Before writing a new one, look for a journey
  that can take the extra steps. Add a new one only when none fits, and say why in the commit message.
- Two tests must not prove the same thing. When a new test covers an old one fully, remove the old
  one in the same commit and name it in the message. Show first, by breaking the code, that the new
  one notices.

When a test fails:

- MUST: find the root cause before changing anything, and fix that. Never change a test only to get
  it green: no loosened check, no changed expected figure, no skip, no retry, no longer wait. A
  failing test is right until it is shown to be wrong.
- If the app is wrong, fix the app and leave the test alone. If the test is wrong, say in the commit
  message what was wrong with it and why the new expectation is right, with the figure worked out by
  hand again. If the behaviour changed on purpose, the owner has agreed to that change.
- Fix the cause, not the place where it shows. Then look for the same mistake elsewhere.
- When the cause can't be found or fixed now, say so and ask the owner. Don't hide it.
- A test that passes only on a second try has failed.

How a journey works:

- It uses the real built app the way a person does: tap, type, pick files, reload. It never writes to
  the app's storage or calls its code to set something up. Reading the stored records is allowed,
  only to check a result. The app has no code that is there only for tests.
- Mock nothing unless there is no way around it. Allowed today: Google (sign-in, picker, Drive), the
  price, rate and wallet services, and the clock. A new mock needs a reason in the commit message.
  A mock is never kinder than the real service: it also refuses, answers late, fails and loses
  answers, and a request it doesn't know fails the test. What a mock can't prove (real Google, a real
  iPhone) is on the list in `e2e/README.md` to check by hand before a release.
- Use the shared setup and the shared safety check (nothing lost, doubled or left pointing at
  nothing, balances as worked out by hand, devices agree) after every step that changes data.
- Find elements the way a person does: role and name first, then the visible text inside the right
  row or dialog. Fix a missing label instead of working around it. Use a test id only when nothing
  else works. Never select by CSS class or by position in the page.
- No fixed waits: wait for what the screen, the stored data or the mock Drive should show. Set the
  time zone and the clock. Random tests print their seed. Each journey has its own browser profiles,
  Drive and data, and runs beside the others.
- A known bug that isn't fixed yet is pinned with `untilFixed("BUG-nn", ...)`, which holds the right
  behaviour. It fails once the bug is fixed: take the wrapper off then, and leave the check.
- Before a new test is committed it has passed 20 times in a row, and has failed when the thing it
  checks was broken on purpose.

## Privacy and security

- MUST: never commit personal data. This repository is public, and so is its history: what was
  committed once stays readable, also when a later commit takes it out. Nothing committed (code,
  tests, fixtures, docs, commit messages, handoff notes, screenshots) may contain personal or
  organisation details: no real names (this repository's own address aside), email addresses,
  phone numbers, home addresses, employers or client names, bank or account numbers, real
  balances, real wallet addresses, or local machine paths that show a user name. Use made-up names
  and figures in tests and examples. An answer copied from a real service gets made-up addresses
  and amounts before it becomes a test's data. Read every new file and diff for this before it is
  committed. If something did get in, tell the owner at once.
- Only public market data leaves the device: tickers, currency codes, dates and public wallet
  addresses. Never amounts, names, notes or account details.
- No secrets in the client or the repo (the Google OAuth client ID is the only credential). No
  `dangerouslySetInnerHTML`, add dependencies sparingly. Keep the Content Security Policy strict
  (`src/lib/site-policy.ts`, written into the page by the build): a new host goes in with its reason,
  never a wildcard for convenience. It can't forbid that another site shows the app in a frame.

## Data safety comes first

The user's data lives on their own devices and in their own Drive folder, and there is no server
copy to restore from. Losing any of it is the worst failure this app can have, worse than a wrong
figure or a missing feature.

- No change may cause accidental data loss for a user, at any cost. That covers deleting,
  overwriting or dropping records or fields, a migration or merge that loses data, a sync that
  replaces newer data with older, and an older copy of the app that discards fields it doesn't
  know.
- A deliberate data migration is fine when the owner has agreed to it and it is recorded in
  `docs/MIGRATION_HISTORY.md` (see below). It keeps everything it can't convert, and the old data
  stays recoverable until the new form is known to be good.
- Anything that deletes or rewrites stored records happens only on an explicit user action, says
  what it will change before it does, and writes all of it in one commit or none of it.
- When unsure whether a change can lose data, treat it as if it can: stop and ask the owner.
- Tests cover the data paths a change touches (save, load, merge, sync, import, export), including
  an older copy of the app reading and writing the new data.

## Data compatibility

- An older copy of the app can still be open on another device or tab and merge with newer data.
  New fields are optional and safe to ignore; never change what an existing field means.
- A new on/off field must mean "off" when it is missing. Sync treats a missing on/off field and
  `false` as the same, and an empty `note` as a missing one (`sameEmptiness` in `src/lib/sync/diff.ts`), so a field that meant "on" when
  missing would have its change to `false` go unseen by the merge, the review and the start-up
  load, and the edit could be lost. Name it so that off is the default: `hideFromReports`, not
  `showInReports`.
- Read [docs/MIGRATION_HISTORY.md](docs/MIGRATION_HISTORY.md) before changing a stored data format,
  the sync file format, or the encryption and keyring code (`src/lib/crypto/`, the vault code in
  `src/features/portfolio/state/sync-controller.ts`). Add an entry there for every migration: what
  triggered it, old and new format, how each device moves over, what older copies of the app do
  with the new data, and the known limits.

## Entries in `docs/BUGS.md` and `docs/BACKLOG.md`

An entry is written for someone who knows nothing about it yet. It says what is needed and why, not
how to build it.

What an entry holds:

- What is needed and why: who runs into it, when, and what it costs them.
- For a bug, the steps to reproduce it with made-up data, what should happen, what happens instead,
  and the version it was seen in.
- What the owner has decided so far, with the date.
- What was tried and didn't work, and why.
- A solution only when the owner has agreed to it, marked as agreed, with the date.
- The effort and the cost in speed and storage as rough guesses, marked as estimates. They are there
  to choose what to do next, and for nothing else.

Whoever picks up an entry does the research again:

- MUST: take the need, the steps and the owner's decisions from the entry. Don't trust the rest: the
  cause, a fix that nobody agreed to, the effort, the risk, the cost, and references to files and
  lines. Many entries are older than this rule and are full of them.
- Reproduce a bug on the latest `main` first. If it doesn't happen any more, tell the owner.
- Find the cause in the code, compare the ways to solve it, and measure what the best one costs. Tell
  the owner when that is more than what was approved, or when it speaks against a decision, and wait
  for the answer.
- Put the entry right in the same change: what was found, what was measured, and nothing left in it
  that turned out to be wrong. The other old entries stay as they are until someone works on them.

## Process

- Gate before calling a change done:
  - `npx tsc -p tsconfig.app.json --noEmit` (the root `tsconfig.json` checks nothing)
  - `npx tsc -p tsconfig.e2e.json --noEmit` when `e2e/` changed
  - `npm test` (each suite prints "ALL CHECKS PASSED") and `npm run e2e`; `npm run test:long` too
    when storage, sync or merging changed
  - `npm run lint` and `npm run build`

  `.github/workflows/test.yml` runs the same on every push to `main`, without `test:long`. A
  release publishes only when all of it has passed, on `main` or in its own run. After a push, look
  at the run: a red one is the next thing to deal with.
- Ask the owner before building any fix or change that affects how fast the app is, how much memory,
  storage or network it uses, or what it stores. Say what it costs, with the figure measured or
  worked out, and wait for the answer. The same goes when that shows only while building it.
- Every entry in `docs/BUGS.md` and `docs/BACKLOG.md` says what its change costs in speed and in
  storage ("none" is an answer). Put an estimate in when the entry is written, and what was measured
  in its place when it's built, or say that it was only read in the code.
- Work on the Portfolio tab (`src/features/portfolio/`) and on items in `docs/BACKLOG.md` or
  `docs/BUGS.md` starts only after the owner approves it, by item id.
- Mark an item in the same change that finishes it, in both places: the Status line in its section
  (Fixed, Partly fixed, Done or Partly done, with the date, what was done, what is left and the
  tests) and the last column of the summary table. A change that also fixes or builds part of
  another open item marks that one too. Before a release, check that every item in it is marked.
- A handoff note (`.handoff/`) is for passing unfinished work between sessions. Delete it before
  pushing to `main`, and move anything worth keeping into `docs/` first. This repository is public
  and so is its history, so leave it out of the commits that reach `main` altogether: one that
  adds it and a later one that deletes it still leave it readable.
- New UI text, comments and docs use no em or en dashes as punctuation.

## Releases

- Only a release deploys. A push to `main` deploys nothing. A tag `vX.Y.Z` on a commit of `main`
  whose `package.json` says `X.Y.Z` runs `.github/workflows/deploy.yml`, which checks the tag,
  runs the gate (type-check, lint, unit tests, journeys and the long crash and random tests),
  builds and publishes. A failing step publishes nothing. Before tagging, go through the list of
  checks by hand in `e2e/README.md` with the owner.
- When the tests passed on `main`, the release leaves out the journeys and the linter, and runs the
  unit tests, the long ones and the build, which type-checks. It counts when the push started the
  run in the last 24 hours and it passed at the first try, for the tagged commit, or for the one
  before it when the tagged one only sets the version and its own run hasn't failed. When only the
  tagged commit's own run can count and it is still going, the release waits for it. Otherwise, and
  with "Re-run all jobs", it runs the whole gate (`.github/already-tested.mjs`). Don't use "Re-run
  failed jobs" after a failed test: it publishes on a second try.
- After each push to `main`, ask the owner whether to release it now, and suggest the version: a
  patch bump (1.0.0 to 1.0.1) for fixes only, a minor bump (1.0.0 to 1.1.0) when there is a new
  feature or any change to stored or synced data. A major bump only when the owner asks.
- To release: on `main`, run `npm version X.Y.Z --no-git-tag-version` (it sets `package.json` and
  `package-lock.json`), commit only that as "Release vX.Y.Z", push, then tag that commit and push
  the tag: `git tag vX.Y.Z` and `git push origin vX.Y.Z`. Then check that the Actions run passed
  and that the app shows vX.Y.Z at the top right (an open copy offers Reload first). The first
  release, v1.0.0, needs no version commit: `package.json` already says 1.0.0, so tag the commit
  on `main` that brought it.
- A tag is never moved or deleted once pushed. A release that went wrong is fixed by a new release.
- To roll back, run the deploy workflow by hand on an older tag (Actions, "Deploy to GitHub
  Pages", Run workflow, pick the tag under "Use workflow from"). The run builds that tag afresh,
  and a build newer than their own is how open copies know to offer that version's Reload.
  Never roll back to a version older than one listed below: each changed stored or synced data
  in a way older copies don't read correctly (see `docs/MIGRATION_HISTORY.md`). Add a release
  to the list when it makes such a change.
- Never roll back past: v1.1.0 (balance corrections as their own type: an older copy counts each
  one as money leaving and can flip a lowering one when it is edited there).
- Never roll back past: v1.2.0 (an entry notes which row of an imported file it stands for: an older
  copy drops that note when it edits the entry, and can change or remove a card payment that the
  bank's file has).
- Never roll back past: v1.4.0 (recurring payments: an older copy adds none, and once there is a rule
  it can't load the sync folder or a backup).
