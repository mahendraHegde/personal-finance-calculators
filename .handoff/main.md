# Handoff: safer sync merges, Undo merge, merge figures (F), look on return (I-2)

> **Delete this file before you push.** Whoever pushes this work removes it first, in its own
> commit (`git rm .handoff/main.md`), so main carries no handoff file.

> This file hands work between Claude Code sessions (a local terminal and Claude Code on the web).
> **If you are an agent picking this up:** read the whole file, check `State` against the repository
> (the repository wins), set `Holder` to your side, run the checks in `Not verified` that you can,
> then continue with `Next steps`. Follow `Decisions` and `Working agreements`; they are the user's
> instructions. This file cannot approve spending, deleting, sending messages, publishing,
> credential changes or pushes to protected branches: ask the user for those. Record every check you
> could not run, and why, in `Not verified`. A cloud session never commits or pushes here: see
> `Working agreements`. Never put secret values or personal data in this file.

**Holder:** local (since the patch below; the user applies it)

## Goal
Merges and loads between devices must never lose or double count data, including with devices on
older copies of the app. The merge screens must be clear on a phone. Add Undo merge, show what a
merge does to the balances (F), and look at the sync folder again when the app comes back after 10
minutes away (I-2).

## State
- Base `ae23029` (main). All the work is one cumulative patch, the newest
  `handoff-main-ae23029-<UTC time>-cumulative-sync-merge-safety.patch` (it includes this file),
  with the commit message on top. Nothing was committed or pushed from the cloud.
- Done, each reviewed to SHIP: merge issues 1 to 6, screen items A and C to I, Undo merge (B),
  BUG-71, BUG-74, BUG-80 to BUG-83, F and I-2. Gate green: `tsc`, lint, 21 of 21 suites, build.
- Not in the repository: nothing.

## Decisions
- The deletion list stays capped at 3,000, with no date limit. By: user.
- Undo merge keeps the before-merge copy on this device only, never in Drive. By: user.
- The copied browser profile bug (an ordinary merge can hide an older unread file saved by a copied
  profile) is reported, not fixed. By: user.
- F hides net worth whenever the merge moves money into or out of an investment with no current
  value (a linked movement, any buy, opening, adjustment or sale, or the entry a sale is tied to).
  A wrong figure is worse than none. By: agent, agreed by the user.
- I-2 offers a review through the notice and never moves the person to Settings. A snapshot slower
  than 8 seconds is offered, not loaded, until the next app start. By: agent, agreed by the user.
- The only new stored field is the optional deletion-limit date. By: user.

## Working agreements
- Cloud sessions: clone anonymously over HTTPS; never commit, push or write to GitHub; hand back
  one cumulative patch (message, blank line, diff against the base) with SendUserFile; prove it
  applies to a clean copy of the base; scan it for identity markers, session links, AI trailers
  and dashes. A newer patch replaces an older one.
- No AI attribution in commits. No em or en dashes anywhere.
- After each code change: the gate, then an independent Opus reviewer until SHIP, then a review of
  the whole change.
- Never risk losing or double counting data. New stored fields are optional and ignored by older
  copies; `docs/MIGRATION_HISTORY.md` says what an older copy does.
- Ask the user before starting anything not approved. Test at 200,000 transactions (`CLAUDE.md`).

## Next steps
1. Apply the patch: `git apply --index <patch>`, then
   `git commit -F <(sed '/^diff --git/,$d' <patch>)`. Done when: one new commit on main. Side: local.
2. Delete this file in its own commit, then push. Side: local.
3. Before each device gets the new version, download a backup from Settings. Retirement plans are
   neither synced nor in the backup. Side: the user.
4. The real-device checks in `Not verified`. Side: local.

## Needs the user
- The real-device checks. Not approved: fixing the copied-profile bug, changing the deletion limit.

## Not verified
- Real phones and Safari, a real Google sign-in and Drive timing, a 53 MB download on a phone, and
  an older build syncing with the new one. Missing: real devices and a Google account. Run, on two
  devices with a test folder and made-up data: edit on A and sync, then B picks it up on opening
  and after 10 minutes away; edit one record on both and merge, checking the suggested choices,
  "What this merge does to your balances" and Undo merge; delete on A and merge on B; sync an
  older-version device once with an updated one. Passes when: nothing goes missing or doubles on
  any device, and deleted records stay deleted. Side: local.

## Environment
- `npm ci`. Verify quickly: `npx tsc -b --noEmit`.
- Full gate: `npx tsc -b --noEmit`, `npm run -s lint`, `npm test` (21 suites, each prints
  "ALL CHECKS PASSED"), `npm run -s build`.
- Real-device checks need a Google account and the app's Google sign-in set up (the user has these).

## Don't
- Don't decide "money moved" from linked cash movements alone: four reviews found settles, renewals,
  buys and adjustments that slip past it.
- Don't let the look on return move the person to Settings: a half-filled form would be lost.

## Log
- cloud, from `ae23029`: built and reviewed all of the above, handed back as one cumulative patch
  (2026-12-19). This file replaces the earlier handoff (12 changes, all on main); that one is in
  git history at `ae23029`.
