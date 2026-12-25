# Repo rules

Rules for every change in this repo. Claude Code reads this file automatically; it is also the
checklist for any human change.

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

People who use the app don't know all of its features, or what each one is for. There is no manual,
so the app has to tell them, at the place where they need it.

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

## Performance, memory and storage: weigh cost against benefit

Storage and compute are not free in a browser, but saving them is not the goal either. Every
decision is a trade-off: say what a change costs and what it buys, then pick the cheapest design
that keeps the benefit. Never drop something useful just because it takes space.

- State both sides. Cost: CPU on a phone, memory, IndexedDB space, sync upload size, network
  requests. Benefit: what the user can see, check, undo or rely on because of it. Entries in
  `docs/BACKLOG.md` and `docs/BUGS.md` carry "Performance:" and "Storage:" lines; plans and pull
  requests do the same.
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

## Privacy and security

- This repository is public. Nothing committed (code, tests, fixtures, docs, commit messages,
  handoff notes, screenshots) may contain personal or organisation details: no real names, email
  addresses, phone numbers, home addresses, employers or client names, bank or account numbers,
  real balances, real wallet addresses, or local machine paths that show a user name. Use made-up
  names and figures in tests and examples, and read every new file and diff for this before it is
  committed.
- Only public market data leaves the device: tickers, currency codes, dates and public wallet
  addresses. Never amounts, names, notes or account details.
- No secrets in the client or the repo (the Google OAuth client ID is the only credential). No
  `dangerouslySetInnerHTML`, keep the CSP strict, add dependencies sparingly.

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

## Process

- Gate before calling a change done:
  - `npx tsc -p tsconfig.app.json --noEmit` (the root `tsconfig.json` checks nothing)
  - `npm test` (each suite prints "ALL CHECKS PASSED"; nothing runs it on a push to `main`, only the
    deploy of a release tag runs it again)
  - `npm run lint` and `npm run build`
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
  runs the gate (type-check, lint, tests), builds and publishes. A failing step publishes nothing.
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
