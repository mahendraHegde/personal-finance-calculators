# Migration history

A running log of **data-format / crypto migrations** — what changed, why, and how a
device (or the shared Drive folder) moves from the old shape to the new one without
losing data or locking out other devices.

Each entry documents: the trigger, the old vs new format, the migration path, backward
compatibility, and the honest limits. Read this before touching `src/lib/crypto/*` or
the vault/keyring code in `sync-controller.ts`.

---

## 2026-07 — Envelope encryption for the vault (`pfdb-v1` → `pfdb-v2` + keyring)

### Why

The original design derived the file-encryption key **directly** from the passphrase:
`key = PBKDF2(passphrase, salt)`, and that key encrypted every snapshot and backup
(`pfdb-v1`). This has two fatal properties for a **shared folder used by multiple
devices/people**:

1. **Password change is destructive.** A different passphrase → a different key. Every
   file written under the old key becomes permanently unreadable with the new one. There
   is no way to "re-key" an already-written file short of decrypting and rewriting it.
2. **A password change breaks the shared folder for everyone.** If one device re-derived
   its key and started writing snapshots under it, the other devices (still on the old
   passphrase) could not read the new snapshots, and the re-keying device could not read
   the folder's existing ones. The folder splits into two mutually unreadable halves.

The user's explicit requirements were: **(a)** be able to *change* the password and keep
old backups/snapshots decryptable, **(b)** be able to *reset* a forgotten password, and
**(c)** never break a folder shared by several devices — all under a **single shared
password**.

Direct key derivation cannot satisfy these. Envelope encryption can.

### The idea (envelope encryption)

Split the one key into **two keys with different jobs**:

- **DEK — Data Encryption Key.** A *random* 256-bit AES-GCM key. It actually encrypts the
  snapshots/backups. It is generated **once per folder** and **never changes**.
- **KEK — Key Encryption Key.** Derived from the passphrase exactly as before
  (`PBKDF2-SHA-256, 600k iters, 16-byte salt`). Its *only* job is to **wrap** (encrypt)
  the DEK.

The passphrase no longer touches the files. It only guards the DEK. "Wrapping" = encrypting
one key's bytes with another key (plain AES-GCM over the raw DEK bytes — we do **not** use
`crypto.subtle.wrapKey`; we treat the DEK as data and `encryptBytes` it with the KEK).

Because the DEK is stable:

- **Change / reset password** = derive a new KEK from the new passphrase and **re-wrap the
  same DEK**. The DEK — and therefore every file ever written with it — is unchanged, so
  **all old snapshots and backups stay decryptable**. Only a tiny "lock around the key" is
  replaced; not one snapshot is rewritten.
- **Shared folder** = one DEK for the whole folder; the passphrase is just the wrapping.
  Everyone unwraps the same DEK, so everyone can always read every snapshot.

### Where the wrapped DEK lives: the keyring

The wrapped DEK is stored in a **keyring**, kept in the shared Drive folder as its own
immutable, versioned file (tagged `pfApp=portfolio-keyring`, separate from snapshots which
are `pfApp=portfolio`):

```jsonc
// pf-keyring-<version>.pfkeyring  (one shared per folder; latest = max version)
{
  "format": "pf-keyring-v1",
  "version": 3,                       // monotonic; bumped on every password change
  "dekId": "b1f2…",                   // stable random id of THIS DEK (folder-data identity)
  "kdf": { "salt": "…", "iterations": 600000 },
  "wrappedDEK": { "iv": "…", "ciphertext": "…" }   // DEK bytes, AES-GCM-encrypted by the KEK
}
```

Everything in the keyring is safe to be public: without the passphrase there is no KEK, and
without the KEK the `wrappedDEK` is undecryptable noise. **The plaintext DEK and the
passphrase are never written to Drive.** The successful AES-GCM unwrap *is* the passphrase
check — it authenticates, so a wrong passphrase fails to unwrap. (This supersedes the old
`vaultCheck` sentinel; the keyring is the verification token.)

Snapshots become simpler — they carry no per-file KDF anymore, just data sealed with the DEK:

```jsonc
// pfdb-v2   (data encrypted with the DEK; no salt/kdf in the header)
{ "format": "pfdb-v2", "iv": "…", "ciphertext": "…" }
```

### `dekId` — the folder-data identity

Previously the "which vault is this" identity used for session/engine tracking was the KDF
**salt**. Under envelope encryption the salt belongs to the *password* (it changes on a
password change) while the *data* is identified by the DEK. So a new stable field, `dekId`
(a random id minted with the DEK, carried in the keyring and cached locally), becomes the
vault/data identity. A password change keeps the same `dekId` (same DEK) → the sync session
file is preserved; only a genuinely different DEK (fresh vault / different folder) starts a
new session.

### Migration path (v1 → v2), per device

The reader is **backward compatible**; the writer only writes v2.

- **v2 can read both formats.** A `pfdb-v1` file → derive the old direct key from
  `passphrase + that file's embedded kdf` and decrypt. A `pfdb-v2` file → decrypt with the
  DEK. So no old data is ever stranded.
- **First device to run v2 against a folder that has snapshots but no keyring** performs the
  migration on unlock:
  1. Unlock the v1 way (derive the direct key, verify against the latest v1 snapshot).
  2. **Mint a fresh random DEK** (+ `dekId`).
  3. **Create keyring v1**: wrap the DEK with `KEK = PBKDF2(passphrase, salt)`.
  4. **Push one fresh `pfdb-v2` snapshot** of the current state (which already lives in local
     plaintext) at `version = max + 1`.
  5. Cache the DEK in the keystore + the keyring locally.
- **No bulk re-encryption.** Only the *latest* snapshot matters for sync, and the current
  state is already local plaintext, so we just write it once as v2. Old v1 snapshots remain
  as history (still decryptable via passphrase + their embedded kdf if ever restored) and
  simply age out via the normal prune (each device prunes only its own files).
- **Subsequent devices** find the keyring, unwrap the DEK with the shared passphrase, and
  read v2 snapshots directly — no migration step.

**Web-app caveat.** All devices load the same GitHub Pages build, so everyone gets v2 on
their next page load. The only risk window is an **old (pre-v2) tab left open** that receives
a v2 "latest" it cannot parse — its old code raises a decode error (there is no graceful
"reload to continue" prompt: an already-running old build predates this format and can't be
taught to detect it). This is **not data loss** — that tab's own edits stay in its local
IndexedDB and re-sync once it reloads. So after a deploy, **reload open tabs** — that is the
whole migration for a device.

### Keyring sync + concurrency (the shared-folder rules)

The keyring rides the **same discipline the snapshots already use**: monotonic `version`,
immutable-latest-wins, pull-before-push, and a post-write TOCTOU re-check.

- **Adopt (on unlock/sync):** `Drive.keyring.version > local` → pull it, unwrap the DEK,
  cache both. `local > Drive` **or Drive keyring missing**, and we hold the DEK → push the
  local keyring up.
- **Change/reset password:** `version = max(localSeen, driveLatest) + 1`; wrap the DEK with
  the new passphrase; create the new keyring file; TOCTOU re-check — if a higher-versioned
  keyring already appeared, another device re-keyed first, so we adopt theirs instead of
  clobbering. **This writes only the keyring — no snapshot is touched.**
- **Accidental keyring deletion is recoverable.** Any device that holds the DEK (in its
  keystore) + its locally cached keyring can simply re-upload it; the DEK is unchanged so all
  snapshots stay readable. Same resilience as re-pushing a lost `.pfdb`.

The invariant that makes all of this safe: **the DEK never changes.** Two devices
re-creating the keyring concurrently is harmless — both wrap the *same* DEK (shared
passphrase), so unwrapping either yields the same DEK and every snapshot stays readable. The
version guard is not protecting the *data* (the DEK is invariant); it only protects **which
passphrase is current**, so a stale old-passphrase keyring can't overwrite a newer
new-passphrase one and lock out devices that already moved.

The one genuinely tricky case — rare with a shared household password — is **two concurrent
password changes**. Both bump to the same next version; the TOCTOU loser re-reads, sees the
winner, and reconciles. The folder ends with one winning keyring (highest version); the
losing passphrase stops working; the affected device shows *"the password was changed on
another device — enter the new one."* It can keep operating meanwhile on its cached DEK; it
only needs the new passphrase the next time it locks/unlocks. This is inherent
last-writer-wins for the *passphrase*, never for the *data*.

### Forgot-password recovery posture

- If **a device is currently unlocked** (holds the DEK — i.e. it auto-restored the key from
  its keystore on load and is showing your data), it can **re-wrap that DEK under a new
  passphrase without the old one** via **Change password**, and every file stays readable.
  This is the real, non-destructive recovery, and is why the DEK is stored **extractable**
  (see the security trade-off below). Note: a device that was explicitly **locked** ("Require
  password again") has *cleared* its key, so it can't self-recover — do the Change password on
  a device that's still open.
- If **no device is unlocked and everyone forgot the passphrase**, the `wrappedDEK` in the
  keyring is unopenable and the *Drive* copy is unrecoverable — this is end-to-end encryption
  with no backdoor, by design. But each device's **local** data is plaintext, so nothing is
  actually lost: **Reset password** re-keys from an up-to-date device's local data (guarded so
  it can't run from a device that's behind and would orphan newer shared data).

### Security trade-off (deliberate, documented)

The DEK is stored in the keystore as an **extractable** `CryptoKey` (the old direct key was
non-extractable). Extractability is required to re-wrap the DEK under a new passphrase for the
held-key recovery path above. The cost: an XSS payload running in the page origin could export
the DEK.

We accept this because **the local portfolio data is already stored as plaintext in
IndexedDB** — the passphrase only ever protected the *Drive snapshots and exported backups*,
not the local DB. So an attacker with script execution in the origin can already read all the
data directly; exfiltrating the DEK exposes no *additional* data (the shared folder's
snapshots contain the same data). The primary control remains **preventing XSS** (React
escaping, no `dangerouslySetInnerHTML`, minimal dependencies, and after v1.4.0 a Content
Security Policy that limits which scripts run and which hosts can be asked, see
`src/lib/site-policy.ts`; there was none before, BUG-198); key storage is secondary
defense-in-depth. Given the intended use (a family's own shared folder, no
"revoke a member" adversary) the trade-off is sound. Revisit it if the local DB ever becomes
encrypted-at-rest.

### Known bounds (accepted, non-destructive)

Two narrow multi-device windows are bounded rather than fully eliminated; neither
destroys data (snapshots are immutable and the DEK is invariant):

- **Concurrent edit during the one-time migration.** A device migrating v1→v2
  publishes a v2 baseline from the folder's latest v1 data (which it adopts) after a
  "current-device" guard. If *another still-v1* device pushes an edit in the ~1s
  window between that guard and the baseline push, the baseline floors at the
  guard-time version so `runSync`'s pull-before-push guard *detects* the newer
  snapshot and refuses (rather than silently superseding it). **Nothing is lost:**
  that straggler's edit lives in its own local IndexedDB and re-syncs (as a v2
  snapshot) the moment it reloads into v2 — the deploy step is "reload open tabs."
  The catch the migrated device can't do is *merge* the straggler's v1-encrypted
  snapshot before then (its DEK-only codec can't decode a v1 file); it shows a
  transient "another device is still finishing the upgrade — try again shortly"
  message. Requires two v1 devices editing within that window during a one-time
  event — very unlikely for a family, and non-destructive.
- **Straggler keyring pruning.** `KEYRING_KEEP` (20) bounds how many past
  password generations stay on Drive. A device that has been offline across more
  than that many password changes *and* holds no DEK could find its only
  unwrappable keyring pruned. The latest keyring is never pruned, and any device
  that holds the DEK is unaffected (an older keyring wraps the same invariant DEK),
  so this needs 20+ password changes plus a never-unlocking, DEK-less device.

### Data-safety guards on the mint / re-key paths

Because minting or enshrining the *wrong* DEK is the one way this design could lose a
folder, every path that writes a keyring is guarded so it can't fork over data it
doesn't own:

- **Fresh-mint (setup / migration) refuses over an established folder.** `createFreshVault`
  and the migration path will not mint a new DEK when the folder already holds a v2
  snapshot but its keyring is momentarily missing/invisible (deleted, or propagation
  lag) — they surface "already encrypted, key not available yet — try again" instead
  of superseding the folder's real data. (A *deliberate* forgotten-password `resetPassword`
  is the one path that intentionally supersedes; it is guarded separately, below.)
- **No forking on a transient Drive error.** Every keyring/KDF read on the mint paths
  lets a network error *propagate* (never `catch → null → mint`), so a blip can't cause
  a device to fork a fresh DEK over a populated folder.
- **Forgotten-password reset only from an up-to-date device.** `resetPassword`'s
  destructive fresh-mint refuses when this device is *behind* the folder (its local
  state would orphan newer shared data); it points the user to reset from a current
  device, or to `changePassword` on a device that's still unlocked (non-destructive).
- **Wrong-folder / rotation drop.** A device carrying a v2 vault that connects to a folder
  it doesn't own is dropped rather than allowed to stamp its keyring: `reconcileVaultWithFolder`
  drops the local vault when the folder's keyring has a different `dekId`, OR when there is no
  keyring but the folder's latest snapshot is a legacy v1 file (a foreign / not-yet-migrated
  folder). And during sync, `ensureRemoteKeyring` **never lifts our keyring over a newer
  different-`dekId` keyring** (a reset elsewhere whose new-DEK baseline may not be visible
  yet) — it drops and requires re-unlock, so a stale DEK can't be re-enshrined authoritative
  over rotated data.
- **Concurrent change-vs-reset.** `changePassword` detects a concurrent destructive reset via
  the keyring's mirrored `dekId` appProperty (a same-or-higher-version keyring with a
  different `dekId`) — cheaply, from the listing, before the reset's baseline snapshot is even
  visible — and drops rather than enshrining a stale-DEK keyring over new-DEK data. The one
  residual sub-case — a change that WINS the keyring `(version,id)` tiebreak while a
  concurrent reset owns the newer data DEK — resolves as a **non-destructive wedge**, not a
  split: `ensureRemoteKeyring`/`reconcileVaultWithFolder` deliberately key their drop off the
  authoritative *winner* keyring's `dekId` (NOT the mere presence of any different-`dekId`
  keyring — firing on a benign equal-version *loser* keyring, e.g. from a concurrent migration,
  would livelock drop→re-unlock→drop), so the winning device isn't auto-dropped; instead
  runSync's `sessionVerified` backstop refuses to push once it can't decode the reset's
  baseline. No committed data is lost (all local plaintext survives); the folder needs a manual
  reconnect/re-key to converge. This requires two conflicting password operations on two
  devices within the same sub-second — astronomically rare for a family.

### Backward-compatibility summary

| Reader build | `pfdb-v1` snapshot | `pfdb-v2` snapshot | keyring |
|---|---|---|---|
| **v1 (old)** | ✅ reads | ❌ can't parse → decode error until the tab is reloaded | ignores (unknown tag) |
| **v2 (new)** | ✅ reads (passphrase + file's kdf) | ✅ reads (DEK) | ✅ reads/writes |

No data migration is destructive; the only manual step is **reload open tabs after
deploying v2**.

---

## 2026-12: A closing sale on settled fixed deposits (new optional holding event fields)

### Why

Settling a fixed deposit used to archive it with no exit event, so its gain dropped out of both
return figures (BUG-10 in `docs/BUGS.md`). A deposit's events carry money amounts and no units, so
a sale can't close it by netting units to zero the way a share sale does.

### What changed in stored data

Three optional fields on a holding event (`HoldingEvent` in `src/features/portfolio/model/types.ts`),
written only on the sale that settling records:

- `closes: true`: this sale ends the position.
- `txnId`: the account entry the money arrived as (a new entry, or one the user picked).
- `received: { amount, currency, rate }`: only when that entry is in another currency than the
  deposit: what arrived, in the account's currency, and the rate used (account units for one unit
  of the deposit's currency). The sale's own `amount` stays in the deposit's currency.

No existing field changed meaning. Renewing also creates new holdings and `opening` events, in
the shapes the app already uses. Nothing is deleted or rewritten, except that an existing entry
the user links to a sale gets `excludeFromReports: true` (it was income the deposit paid out,
not earnings).

### Migration path

None runs on its own. Deposits settled before this have no sale. Investments lists them and the
user adds each sale only after checking it, one at a time: from the matching "FD settled: name"
entry (same owner) or, with none, from a date and amount the user confirms (the maturity date and
the value then are suggested). Until then they stay out of the returns, as before.

### What an older copy of the app does with the new data

- It ignores the three fields. It still sees the deposit as archived, so it leaves it out of net
  worth and out of its return figures as it always did. The sale shows in the deposit's history.
- Its merge view, if the fields differ between devices, names them by words made from the field
  names ("closes", "txn", "received") instead of the labels a current copy uses.
- If an older copy edits the closing sale and saves it, its form drops the three fields. Its form
  needs units and a price for any sale and a deposit's sale has neither, so it opens blank and
  saves only once those are typed: the saved sale is then units times price, without its amount
  and note, and keeps the deposit's value only if the person types it in again. The deposit then
  reads as an archived deposit with a plain sale and leaves the returns. A current copy notices (`unmarkedSale`: the last sale, no
  `closes`, nothing put back in after it) and lists it in the repair notice. The same shape is
  also what a part withdrawal looks like on a deposit the old flow settled with no sale, so the
  app doesn't guess: the dialog shows what marking would give (put in, paid out, gain, and a
  warning when that is a loss) and the user picks. "Mark as settlement" sets `closes` again on
  that same sale; "Add the settlement" keeps the sale as a part withdrawal and adds a closing sale
  on or after it, from the matching entry or a typed amount. The link to the account entry
  (`txnId`, `received`) isn't restored: for a credit in another currency the entry then converts
  at the day's rate, as any income does. No money figure or record is lost. The test "review
  fixes" in `tests/fd-settle.test.ts` runs this path.

### Known limits

- The link to an "FD settled" entry in the repair list is found by its note and owner, so it is
  only ever offered for review, never applied by itself.
- An archived deposit with a part withdrawal and money added after it (no `closes` sale) is also
  listed, with only "add the settlement": its returns were missing the exit as well.
- If the linked entry is deleted later, the deposit stays closed with its sale, and Total return
  then counts the sale with no matching credit (the money is no longer recorded as arriving).
- If the linked entry's amount is edited later, it no longer cancels the sale exactly: it converts
  at the day's rate like any other income, so the difference counts as money added or taken out,
  as it does in the same currency. Editing only the sale's amount works the same way.
- Renewing into a deposit dated today, west of UTC in the evening, shows the new deposit with no
  value until local midnight. That is BUG-24 (a deposit's entry dated today), not new here.

## 2026-12: Dated interest rates and tiered bands (new optional account field)

### Why

An account had one interest rate, applied from its opening date, so changing the rate re-priced
every earlier month (a cut from 4% to 3% last month lowered all past interest too). Many savings
accounts also pay by balance bands (for example up to 1L at 3%, 1L to 25L at 5%, above 25L at 3%),
which one rate can't express.

### What changed in stored data

- `Account.interestHistory?: InterestPeriod[]`, a top-level field, oldest first. Each entry is
  `{ from, ratePct, bands?, tierMethod? }`: it applies from `from` (an ISO date; `""` on the
  first entry means "from the start") until the next entry starts, and the first entry also covers
  any days before its date. `bands` are `{ upTo?, ratePct }` in the account's currency, ascending,
  the last one without `upTo`. `tierMethod` is `"parts"` (each rate on its own part of the
  balance, the default when absent) or `"whole"` (the rate of the band the balance is in, on all
  of it).
- `interest` is unchanged in shape and meaning. `interest.ratePct` always equals the last entry's
  `ratePct`. For bands that is the effective rate on the balance when they were saved, rounded to
  2 decimals (4.6 for 30L under the example bands), or the highest band rate when that is 0 (an
  empty account), so an older copy never reads banded interest as "no interest".
- The field is written only when it says more than `interest` does: after a dated rate change,
  or with bands. An account with one plain rate stores no history, as before.
- It lives at the top level rather than inside `interest` because an older copy's account form
  rebuilds `interest` whole on save, but keeps top-level fields it doesn't know.

### Migration path

None. An account without the field earns its one rate on all dates, exactly as before. The
history starts the first time the user changes the rate and picks "A new rate from" a date, or
sets bands. "Correct the current rate" changes the latest entry in place instead.

### What an older copy of the app does with the new data

- It reads `interest` only, so it applies `interest.ratePct` (the current rate, or for bands the
  rate saved with them) to all dates, as it always did. Its figures for the past differ from a
  current copy's after a dated change; nothing is stored differently because of that.
- Checked in `AccountForm` (Accounts.tsx): its save is `{ ...initial, ...composeAccountExtras(...) }`,
  so `interestHistory` survives any edit there, and an unchanged rate is written back exactly
  (the rate is shown as text and parsed back to the same number). The test "Older copies of the
  app" in `tests/interest-terms.test.ts` runs that save path.
- If it changes the rate, `interest.ratePct` no longer matches the last entry. Nobody recorded from
  when, so a current copy applies that rate to all dates (what the older copy shows) and its account
  form says so and asks for the start date. The history stays stored until then; nothing is lost.
- If it switches interest off, `interest` is removed and nothing accrues; the history stays, and
  switching interest back on in a current copy resumes it.
- Its merge view names the field by words made from its name. A current copy shows each entry as
  "from <date>: 3%" or "from <date>: 3 balance bands".

### Known limits

- The crediting frequency isn't dated: a change to it applies to all dates, as before.
- A rate dated in the future is the account's `interest.ratePct` at once, so an older copy uses it
  for all dates straight away.
- Not covered: a broker that sets the rate by the total value of the account rather than its cash.
  The form's help text says so.

## 2026-12: A holding's cash account (new optional holding fields)

### Why

Buying shares through a broker took the money out of the broker's cash in real life, but the app
only knew it if the user also typed a matching entry on the account. Without one, the account kept
the money and net worth counted it twice; with one, the user typed every trade twice.

### What changed in stored data

- `Holding.cashAccountId?: ID`: the account the holding's money moves through.
- `Holding.cashLinkFrom?: string`: an ISO date. Only the holding's events on or after it move
  money, so a balance the user already corrected by hand for older trades isn't reduced twice.
  The form starts it at the day the link is made.
- Nothing is stored per trade. The movements are worked out when balances are, from the holding's
  own events (`cashMovements` in `domain/cash-link.ts`): a buy takes its cost and fee out, a sale
  puts its proceeds less the fee in, a dividend puts its amount in, a fixed deposit's opening takes
  its amount out. A sale tied to an entry (`txnId`) moves nothing, since that entry already put the
  money in.
- `HoldingEvent.cashElsewhere?: boolean`, on a sale or a buy: its money is already on record
  some other way, so it moves nothing in the linked account either. On a sale, only the repair of
  a settled linked deposit sets it, when the user says the payout is already in their records. On
  a buy, the buy form sets it when the user unticks "Take it out of" (the balance they typed
  already allows for that buy, or the money came from somewhere else), also on a holding with no
  link yet, so a link made later doesn't take that buy out.
- The buy form can also make the link: a ticked buy of an unlinked holding links it to the chosen
  account from that buy's day, in the same save as the buy.
- Only an asset account in the holding's own currency can be linked. A link that breaks later (the
  account deleted, turned into a card, or its currency changed) is ignored, not converted.
- A linked deposit settles without an "FD settled" entry: its sale is the credit. Renewed deposits
  are linked to the same account from the renewal day, and any rest simply stays there.

### Migration path

None. A holding without the fields moves nothing, as before. Removing the link (Not linked) takes
every movement away again; the entries the user typed are never touched.

### What an older copy of the app does with the new data

- It ignores both fields, so on that device the account shows its own entries only: the money a
  linked holding spent is still in it, the way it was before the link. Nothing is stored
  differently because of that.
- Its holding form saves `{ ...initial, ... }` (checked in HEAD's `Investments.tsx`), so editing a
  holding there keeps both fields.
- Its Settle FD records no sale for a linked deposit. Withdrawn, it writes an income entry whose
  note the user can change; renewed, it only archives the deposit, and the new one is added by
  hand, unlinked. A current copy then lists the deposit for repair. The repair ties the entry when
  it finds it by its "FD settled" note (a tied sale moves nothing). When it doesn't, the repair
  asks whether the money is already in the user's records: yes (the default) marks the sale
  `cashElsewhere`, so the account stays as it was; no lets the sale put the payout into the
  account. Either way the payout is counted once.
- It ignores the link, so on that device no buy moves the account, marked or not. Its
  transaction form rebuilds a buy from its fields, so editing a marked buy (`cashElsewhere` on a
  buy) there drops the mark, and a current copy then takes that buy's cost out. The buy itself is
  kept: edit it again on a current copy and untick it.
- Its transaction form rebuilds a sale from its fields and drops `closes`, `txnId` and
  `cashElsewhere`. Edited there, a repaired sale of a linked deposit moves money again on top of
  the entry. The current copy lists such a deposit for repair again (its sale no longer ends it).
  Marking the sale there restores `closes` and, for a sale with no entry while the link counts,
  asks the same question again: yes sets `cashElsewhere` back, no leaves it off. The default keeps
  the account as it stands, and the dialog says when the answer changes its balance.
- Its merge view names the fields by words made from their names. A current copy shows "cash
  account" (with the account's name) and "cash link start".

### Known limits

- Same currency only. A holding in USD bought from an INR account can't be linked yet.
- A settled or archived holding can't get a new link from the form (only keep or remove one it
  has), since its history is done and a new link could count money already entered by hand.
- The account's ledger and reports don't list the movements; the account row says how many it
  includes.
- Deleting a holding whose cash is linked takes its movements out of the account. The holding's
  Delete asks first and says by how much the balance changes; the store refuses it otherwise.
- An account a holding's cash is linked to can't be deleted until the link is removed. A link to
  an account deleted on an older copy shows as "An account that no longer exists" and must be
  changed before the holding can be saved.
- Turning a linked holding's fixed-deposit terms off or on changes the account's balance by its
  opening amount (only a deposit's opening counts as money out). The form says so.
- Two devices that both settle the same linked deposit, an older copy with an entry and a current
  one through the link, merge to an entry plus a sale with no conflict shown, and the payout is
  counted twice until one is removed.

## 2026-12: An edit time on people, accounts, categories, holdings and holding entries (new optional field)

### Why

Only transactions recorded when they were last edited (`updatedAt`). For every other kind of record
a merge could not tell which copy was newer, so it pre-selected this device's copy. When the other
device had made the edit, accepting the defaults reverted it: a settled deposit came back active
while its payout stayed, and a corrected opening balance went back (BUG-05 in docs/BUGS.md).

### What changed in stored data

- `editedAt?: string` (an ISO time) on `Person`, `Account`, `Category`, `Holding` and
  `HoldingEvent`. Every write this device makes through the store stamps the records of those
  kinds it puts: saves, deletes that rewrite other rows, settling a deposit, imports and their
  undo, price and wallet refreshes. A merge, a pull and a restore write records exactly as they
  arrived, so a stamp always means "edited on the device that wrote it, at that time".
- Transactions keep their own `updatedAt`, unchanged.
- The merge reads `editedAt` where a record has no `updatedAt`: with a stamp on both copies it
  pre-selects the newer one, otherwise this device's, as before. Changed on 2026-12-18 (BUG-71, no
  change to stored data): with a stamp on only one copy it pre-selects that copy. Changed on
  2026-12-19 (BUG-71, no change to stored data): when both copies have different stamps and either
  is more than a day past this device's clock, the stamps don't decide, and this device's copy is
  pre-selected with a note asking for a check. `editedAt` joins `updatedAt` and
  `author` as bookkeeping: a copy that differs only there is the same copy, in the merge and in
  the pull review (which now ignores all three).
- The pull review, since 2026-12-18 (no change to stored data): it counts the changed records whose
  copy on this device is the newer one by the merge's rule (`isNewerHere` in
  `src/lib/sync/merge.ts`), marks them "newer here" in its list, and when there are any warns that
  loading puts the older copies back and offers Merge, also on a device with nothing unsynced. It
  also treats `false` and a missing on/off field as the same, as the merge already did, so a record
  differing only that way no longer shows as changed, and no longer keeps the start-up check from
  loading a snapshot by itself. Both meanings are "off", so loading it changes nothing.

### Migration path

None. Records saved before have no stamp. Until 2026-12-18 they behaved as before until a current
copy saved them, which meant the merge pre-selected this device's copy even when only the other
copy had a stamp: the first edit made on a current copy to such a record was undone by the other
device's merge with the defaults (BUG-71). Since then a stamp on only one copy pre-selects that
copy, and the merge dialog says so on the row.

### What an older copy of the app does with the new data

- Its merge doesn't read `editedAt`, so it pre-selects its own copy, as it always did. This is why
  the field isn't named `updatedAt`: an older copy's holding and account forms save
  `{ ...initial, ... }` and so keep the stamp they loaded, and its merge would have read that
  stale time as the time of its own later edit.
- Between one current copy and one older copy, a stale stamp is never later than the older
  copy's edit, so the current copy never pre-selects the older copy's version wrongly. It also
  never pre-selects it rightly: an edit made on the older copy keeps the stamp it found, so both
  copies carry the same time and the current copy falls back to its own. A deposit settled on the
  older copy (`archived: true` under the current copy's stamp) is undone that way if the current
  copy merges with the defaults, and counted twice beside its payout. The merge view says so for
  every such tie ("Same edit time on both: an older version of the app changed one of them",
  found by the two-device check on 2026-12-14) and asks the person to check it. Updating every
  device closes it. With three or more devices see Known limits.
- Its transaction form rebuilds a holding entry from its fields, so editing one there drops the
  stamp: that entry then has no time to compare, as before.
- An edit it makes to a record with no stamp leaves the record without one (its holding entry form
  also drops a stamp the entry had). Since 2026-12-18 a current copy's merge pre-selects a stamped
  copy over such an edit (BUG-71). While the older copy stays old and has its own storage, that
  changes nothing: the current copy's own stamped copy was already pre-selected, and the older copy
  merges by its own rule. It does change the default in these cases, where the merging device now
  pre-selects the other device's stamped copy even if that edit is older:
  - the device that made the unstamped edit is updated before it merges;
  - an old tab and a current tab share one device's storage, and the current tab merges;
  - with three devices, current device B holds the older copy's unstamped edit and current device
    A has a stamped edit of its own from before.
  The merge dialog says, in its summary and on the row, that a copy without a stamp may hold an
  edit made with an older version of the app, even on a device updated since, and asks for a
  check. Updating every device before editing closes it.
- It doesn't count `editedAt` as bookkeeping. Two copies that differ only in it (saved without a
  change on a current copy) show there as one conflict on "edited at", and as a changed record in
  its pull review. Either choice keeps the same content.
- Its pull review doesn't look at edit times: on a device with nothing unsynced it offers only to
  load, as before, even when its own copy is the newer one.
- An edit it makes without a stamp (above) reaches a current device with nothing unsynced as a
  record whose copy there looks newer, when that device's copy has a stamp. Since 2026-12-18 the
  current device's pull review then warns and offers Merge, which pre-selects its own copy, where
  before it offered only to load. The warning names this case (a change made with an older version
  of the app) and says the snapshot's copy is then the right one.

### Known limits

- The stamp is the device's own clock. A device whose clock is wrong can win or lose the
  pre-selection wrongly, as with transactions.
- One stamp covers the whole record: two devices that edit different fields of one record still
  get one conflict, pre-selected to the newer whole copy. The merge dialog shows both and the
  user can choose.
- A record last edited on an older copy carries the time of its last save on a current copy.
  With three devices, a current copy's edit made between those two times can be pre-selected
  over the older copy's later edit. The dialog still shows both copies.
- A value written by a price or wallet refresh carries no stamp. Against another such value a
  conflict starts on this device's copy, as before; since 2026-12-18, against a value corrected by
  hand (stamped) the hand-corrected value is pre-selected on both devices.
- The one-time upgrade of a folder's older encrypted files (format v1) merges each unread one
  without a dialog, taking every default (`applyChoices(planMerge(...), {})` in the baseline step
  of `sync-controller.ts`). Since 2026-12-18 that includes the one-stamp rule: a copy with a stamp
  is kept over one without, where before this device's copy was kept.
- A record brought back over a deletion (by a restore, or kept in a merge) gets a stamp of the
  moment it came back, which is not an edit of its content (`revived` in `src/lib/sync/merge.ts`).
  Since 2026-12-18 that stamp wins the default over another device's unstamped copy, so after
  restoring an old backup the restored content is pre-selected over a different copy that device
  changed before edit times were recorded. That is what the restore asked for, but the other
  device's change is not pre-selected; the dialog shows both.

## 2026-12: Card auto-payments, once recorded, are kept (no stored-data change)

### Why

BUG-11: the reconcile rebuilt every auto-pay transfer from the card's current settings, so
turning auto-pay off or archiving the card deleted every past payment, and a new paying account
or due day rewrote them. The card then showed its whole lifetime spending as owed.

### What changed

- No field and no record format changed. The rows are the same `autopay:{cardId}:{closeDate}`
  transfers.
- What the reconcile wants changed: every recorded payment is kept with its paying account and
  date; its amount is still brought up to date from the card's real transactions, and it goes
  only when its statement owes nothing. New payments follow the settings in force, only for
  statements that close after the last recorded payment.
- Deleting an account that has recorded auto-payments is refused (the app's delete dialog
  already offered only Archive for it).

### Migration path

None. With unchanged settings the rows already stored are exactly what the new rule wants, so
the first reconcile on a current copy writes nothing (test "no churn on existing data").

### What an older copy of the app does

- It still rebuilds every payment from the current settings. If someone turns auto-pay off,
  archives the card or changes the paying account or days on an older copy, that copy deletes
  or rewrites the past payments and syncs it, as before this fix. A current copy keeps what it
  receives and does not bring deleted payments back. The user accepted this on 2026-12-14
  rather than adding a version guard: update every device right after deploying.
- A change made on a current copy (say a new paying account) reaches an older copy as settings
  only; when it reconciles, it rewrites the past payments to the new account and syncs that.
  Same remedy: reload every device onto the new version.

### Known limits

- After a statement day change, statements are counted on the new day after the last recorded
  payment, and a new payment never falls on or before that payment's date. So the first new
  payment can fall a few days before the change (at most one cycle), when the new days put a
  statement between the last payment and the change. The running total keeps the money right:
  nothing is paid twice or left unpaid.
- Cards whose auto-pay was switched off before this fix have already lost those payments. No
  repair is offered (the user has none).
- A charge entered later, or a refund deleted later, that falls in a past statement with no
  recorded payment adds its amount to the next recorded payment rather than creating one for that
  statement. The totals are the same. (Since "Card auto-pay and imported files" below it gets its
  own payment, when the recorded ones next to it were made under the settings of today.)
- A payment recorded from the wrong account stays on it, and that account can't be deleted while
  it has one (Archive works). To move it, pay that statement by hand from the right account, dated
  on or before its closing date: the automatic payment then owes nothing and goes. The auto-pay
  help text says so.

## 2026-12: Deletions remembered, and carried in snapshots (new optional settings and snapshot field)

### Why

BUG-03 and BUG-04: a merge kept every record either device had, because "deleted on that device"
and "not seen there yet" looked the same. A device with unsynced work that merged brought back
what another device had deleted, including everything a backup restore had removed, and the device
that deleted it then loaded it back at start-up without asking, as a plain addition.

### What changed in stored data

- `settings.deletions` (device-local, like the rest of settings): the records this device deleted,
  or removed by restoring a backup, and the ones it learned other devices deleted, each as
  `{ collection, id, at }`. Newest first, at most 3,000, and never a record that exists here
  (putting one back, same id, takes it off). Not recorded: a card's automatic payment (every
  device's reconcile rebuilds those) and anything in a device-local collection. Emptied when the
  device moves to another folder (but for what says nothing to a merge, see the last entry below),
  since it describes that folder's data. A list learned from another device's snapshot is taken only
  for those same collections.
- A snapshot this device publishes carries that list as `deletions`, next to `incorporated`, left
  out when empty. Backups don't carry it and a restore never reads it (but for the rows of files
  deleted by hand, see the last entry below).
- A holding's first opening, made by "Set quantity held", gets the id `opening-{holdingId}`
  instead of a random one (a random one if a record already has that id). Two devices that each
  set the first quantity then write one record in two versions.
- No schema version change: both are optional fields on existing records.

### What the app does with it

- A merge lists every record one device has and the other deleted ("Deleted on one device:
  delete or keep"), suggesting delete unless:
  - the record was edited after it was deleted;
  - the deletion is dated more than a day ahead of this device's clock (it can't be compared);
  - this is the device's first merge in this folder, for what the other device deleted there (a
    device joining a folder may never have had its rows there);
  - a record that stays in the merge points at it: an expense's account or category, a transfer's
    destination, a split's people, a holding's owner, account or cash account, a trade's
    investment, a card's payer, a subcategory's parent. That one is kept whatever is chosen, and
    the row says how many records keep it, so a merge never leaves a record pointing at nothing
    (the app's own deletes refuse to do that). A deposit sale's account entry is not counted: the
    app lets that entry go while the sale stays;
  - it is a trade deleted together with an investment that stays: it is suggested kept with it,
    so the investment comes back with all its trades and the right units. A trade deleted on its
    own earlier stays suggested for deletion.
- A record kept although it was deleted and not changed since gets an edit time just after the
  deletion (the current time, or one millisecond past the deletion when the deleting device's
  clock ran ahead), so a merge on the device that deleted it suggests keeping it. That device still
  asks before it loads it (BUG-108).
- The same goes for a record that a restore or a confirmed load brings back over this device's own
  deletion: bringing it back is the later decision, so the next merge suggests keeping it instead
  of deleting it again.
- Start-up no longer loads by itself a snapshot that brings back a record this device deleted: it
  asks. When nobody changed it since, the review says how many and offers Merge, which suggests
  keeping them deleted. For one that was kept, edited or brought back since, see BUG-108.
- Loading another device's snapshot, or merging it, adds its list to this device's, so this
  device's next snapshot passes it on.

### Migration path

None. The list starts empty on every device: deletions made before this version aren't known,
and those records can still come back in a merge, as before.

### What an older copy of the app does with the new data

- It ignores `deletions` in a snapshot and leaves the field out of the ones it writes. It keeps
  `settings.deletions` as it is (its settings writes start from the stored row) without adding to
  it or taking from it.
- Its merge keeps every record either device has, as before, so it brings back what a current
  copy deleted. The current copy that deleted them then asks at start-up instead of loading them,
  and its merge suggests deleting them again. The restore confirmation says so.
- What it deletes is not recorded, so a current copy's merge keeps those records, as before.
- Updating every device closes both.

### Known limits

- Whether a record was edited after its deletion is judged on two devices' clocks; a clock that
  is off by less than a day can flip the suggestion. The merge always shows the choice.
- A record kept because another record uses it stays even if that record is deleted later; delete
  it again then if it isn't wanted.
- A device counts as joining a folder only until its first merge there. When the folder holds
  several devices' unread snapshots, the later merges suggest deleting what those devices deleted
  there, the device's own rows included. The dialog shows each one.
- More than 3,000 deletions (an import of thousands of rows undone at once) keeps the newest, but the
  rows of an undone import only fill the room the others leave (since "What an import can undo"
  below). Since the entry "Deletions past the 3,000 limit" below, the time up to which a device forgot is
  kept, and the records that may be forgotten deletions are named instead of coming back silently.
- A backup from an unrelated set of data, restored and synced, lists every record it replaced as
  deleted: another device that merges is offered to delete all of them, with Keep all one tap
  away. Loading, not merging, is the right choice there.
- A value a price refresh writes, deleted by hand and written again by a refresh, has no edit
  time: a device that learned the deletion asks once before loading it.
- A deletion only travels through snapshots: a device that deletes a record and never syncs
  again leaves the other devices unaware of it.

## 2026-12: A dividend can say its credit is already an entry (an existing field on one more kind of record)

### Why

A dividend (or a deposit's interest payout) on a holding linked to an account always put its
amount into that account. When the user's bank statement import had already brought the same
credit in as an entry, the money counted twice, and the app could only warn about it. A buy
already had a way out ("Take it out of", unticked); a dividend had none.

### What changed in stored data

- No new field. `HoldingEvent.cashElsewhere?: boolean`, so far set on a buy or a sale, can now
  also be set on a dividend: the dividend form's "Put it into" box, unticked. A marked dividend
  moves nothing in the linked account (`cashEffect` in `domain/cash-link.ts`); it still counts in
  the holding's return, as before.
- The box shows only when the holding's cash link counts on the dividend's day. A dividend with no
  link that day keeps whatever mark it has when edited, unless the user ticked or unticked the box
  in that form before a date change hid it: then that choice is saved (`dividendMarked`).

### Migration path

None. No stored dividend has the mark, so every account balance stays as it was until the user
unticks the box on one.

### What an older copy of the app does with the new data

- A copy from before the cash link (the live site before this release, which other devices may
  still run during the rollout) ignores the link and the mark alike: no dividend moves an account
  there. But its transaction form rebuilds an edited event from its fields (checked in
  `921e3a0`'s `Investments.tsx`), so editing a marked dividend there drops the mark, and a current
  copy then puts that dividend into the account again, counting the money twice next to the
  bank's entry. The dividend itself is kept: edit it again on a current copy and untick the box.
  Reloading every device onto the new version right after the push closes this, as for a marked
  buy.
- A copy from f0c9f00, the release that added the cash link, reads the mark on a buy or sale only,
  and its form drops it the same way. It is meant to ship in the same push as this change, so no
  device should run it alone.
- Its merge view names the field by words made from its name, as for a buy.

### Known limits

- The mark says the credit is on record somewhere; the app doesn't check that the entry exists.
  The double-count check in Correct the balance and on Home no longer sees that dividend as a
  movement, so it can't warn about it either.

## 2026-12: Deletions past the 3,000 limit are remembered as a time (new optional settings and snapshot field)

### Why

A device keeps its newest 3,000 deletions (see "Deletions remembered" above, and "What an import
can undo" below for which ones stay since then). Undoing a large
import, or restoring a backup that removes more rows than that, cut the oldest ones off silently.
Those records then came back with any merge on another device, and the device that deleted them
loaded them again at start-up without asking, as plain additions. At 20,000 transactions a year,
one year's statements undone at once is enough.

### What changed in stored data

- `settings.deletionsForgottenBefore` (ISO time, device-local like the rest of settings): set when
  the list goes past 3,000, to the time of the newest deletion it cut off. It only moves later.
  Emptied when the device moves to another folder, with the list.
- A snapshot this device publishes carries it next to `deletions` when it is set. Loading or
  merging another device's snapshot takes the later of the two times. Backups don't carry it.
- A time that is not a readable date, or is more than a day past this device's clock, is ignored,
  both when it is kept and when it is used.
- No schema version change, and no existing field changes meaning.

### What the app does with it

- A merge names records one device has and the other does not list as deleted, when the other
  device's list was cut and the record was last changed at or before its time (or has no edit
  time): "may be ones deleted before then, here or on another device" for what the other device
  brings, "may have been deleted elsewhere" for what only this device has, with a list shown 50
  at a time. A device that learned the time can't tell which device made such a deletion, so the
  wording names neither.
- A record with no edit time is judged by when it was created, when it says: a value a price
  refresh writes carries no edit time on purpose, and one created after the time is not named,
  so a daily refresh on another device doesn't stop start-up.
- The merge keeps them, exactly as before, and says to check them and delete any that aren't
  wanted. On a device's first merge in a folder, its own records are not named (they were never
  there).
- The pull review tags the same records "may have been deleted" and says loading brings them back.
- Start-up no longer loads by itself a snapshot that adds such records: it asks.
- Only records whose deletions are remembered at all are named: not exchange rates, and not a
  card's automatic payments.

### Migration path

None. The time starts absent on every device, so a list that was already cut before this version
leaves no trace, and those records can still come back unnamed, as before.

### What an older copy of the app does with the new data

- It ignores the field in a snapshot and leaves it out of the ones it writes. A current copy that
  merges such a snapshot then names nothing on the older copy's side, as before.
- It keeps `settings.deletionsForgottenBefore` as it is (its settings writes start from the stored
  row), without moving it. A copy that remembers deletions but predates this field cuts its list
  with no time, as before. Its folder move empties the list but not this field, so a device that
  runs this version, then an older one, moves folder and is updated again, names records in the
  new folder that it shouldn't: extra notes, nothing removed.
- It saves people, accounts, categories and investments with no edit time and no creation time.
  On a device that holds a time, each one it adds is named as "may have been deleted", and that
  device's start-up stops to ask instead of loading it by itself. Its holding entries carry a
  creation time, so those are named only when created before the time. Updating every device
  ends this.

### Known limits

- It only warns. The records still come back, and deleting them again is up to the person.
- One time covers the whole list, so a record last changed before it is named whether or not it
  was deleted, and so is every record with neither an edit time nor a creation time (data saved
  before edit times existed, or a person, account, category or investment an older copy adds).
  The note says "may", and start-up stops to ask about such a snapshot.
- Edit times and the cut time come from two devices' clocks; a clock off by less than a day can
  name a record that wasn't deleted, or miss one that was. A clock far behind stores a time that
  is too early, so records changed since are not named and come back as before this change. A
  time more than a day ahead of the reading device's clock is ignored until that clock is right.
- Once a device holds a time it keeps it (until it moves folder), so a record of the kinds above
  with no time at all is named in every later merge or load that adds one.
- A value a price refresh writes is judged by when it was written. If today's value was deleted
  by hand, the deletion was then cut off the list the same day, and another device's refresh
  writes today's value again, it is not named: it comes back as a fresh price, which this
  device's own next refresh would write anyway.
- The limit stays 3,000 (about 300 KiB in each snapshot once full). Raising it would shrink the
  window but makes every upload bigger.

## 2026-12: A card payment's amount is not a merge choice (no stored-data change)

### Why

BUG-82: two devices that each recorded the same statement payment, knowing different charges on
the card, were asked by the merge which amount to keep. Auto-pay writes the amount again from the
merged charges a moment later, so the answer made no difference.

### What changed

- Nothing stored. The payments are the same `autopay:{cardId}:{closeDate}` transfers.
- The merge leaves the amount and the currency out of the comparison when both copies are payments
  auto-pay manages (`recomputedFields` in `src/features/portfolio/state/store.ts`). Copies that
  differ only there are kept as the same record, the newer one winning, and the merge dialog says
  how many there were. The day and the paying account are still compared: they are history.
- The pull review doesn't count such a payment as a newer edit on this device.

### What an older copy of the app does

It still asks about the amount, as before. Its auto-pay also brings a recorded payment's amount up
to date from the card's charges (it did so before BUG-11's change too), so whichever amount it keeps
is written again on its next pass.

### Known limits

- None left for the amount. At first, until auto-pay's pass ran (about a third of a second after
  the merge), the payment showed the kept copy's amount, and when that differed from the worked-out
  one the pass was a change that ended the Undo merge offer. Since BUG-81 the merge writes the
  worked-out amount itself, in its own write (`withDuePayments`), so the pass finds nothing to change
  and Undo merge stays on offer.

## 2026-12: Card auto-pay waits while a review of another device's data is open (no stored-data change)

### Why

BUG-81: a device recorded a card payment that fell due from its own copy of the card's settings,
before the review that showed another device had turned the card's auto-pay off or moved it to
another paying account. The payment was then history and synced everywhere.

### What changed

- Nothing stored. The hold lives in the tab's memory.
- While a review of another device's data is open, or the look at the folder has just asked for
  one, auto-pay records nothing. The review lets go when its dialogs close. A look's hold that no
  review takes over runs out after a minute. A review that fails to open (the folder couldn't be
  read) gives the look's hold back for another minute, for the next try.
- A Merge records a due payment in its own write, worked out from the merged card settings and
  charges. It is the same `autopay:{cardId}:{closeDate}` transfer auto-pay writes, with the time of
  the merge as its edit time and this device as its author. The success message counts it and
  says so.
- The review no longer records a due payment before it opens (BUG-80's fix did that).
- An Undo merge holds auto-pay the same way, for the review it sends the person back to.

### What an older copy of the app does

It records a due payment before the review, from its own card settings, as before. The payment has
the same fixed id on every copy, so two copies never record two payments for one statement. When
they record it from different paying accounts, the merge asks which to keep, as before.

## 2026-12: A tab catches up with another tab's writes (no stored-data change)

### Why

BUG-83: tabs share the database but not memory, so a tab went on showing data another tab had
changed, such as a merge that tab had undone.

### What changed

- Nothing stored. The check reads the existing `localVersion`, `lastSyncedVersion` and `dataSeq`
  of the settings row.
- When a tab is shown again or focused, it compares the stored `dataSeq` with the one of the data
  it holds (kept in memory only) and, if they differ, reloads everything as at start. When only
  the two versions moved, it takes them from the row.
- An upload is skipped when the stored marks say every stored version was already sent (by
  another tab of this device) and the folder has data in it; the tab catches up instead. An empty
  folder is still filled, as before.
- Only one tab syncs at a time, through a Web Lock named `portfolio-sync-run`. Nothing stored.
- After an upload, what counts as unsent is worked out from the stored version, not the tab's
  memory.
- After a reload, the tab recounts its last look at the folder against the stored sync record, so
  it stops counting a snapshot another tab's merge took in. No request to Google. Only the number
  changes; a notice from the last look stays, and nothing is recounted after a move to another
  folder.

### What an older copy of the app does

Nothing new: its tabs don't catch up, as before, and still write safely, because every write
works from what is stored. A newer tab next to an older tab catches up with the older tab's writes
too, since the older copy moves the same marks. An older tab doesn't take the sync lock, so it and
a newer tab of the same device can still upload together, as two tabs always could.

## 2026-12: Undo merge, from a copy kept on the device (new local database; no stored-data change)

### Why

A merge was final: the merge screen told you to download a backup first if you wanted a way back.
Settings now offers Undo merge, which puts this device back exactly as it was just before its last
merge.

### What changed in stored data

- Nothing in the app's own database (`portfolio`), its schema version, the snapshots or the backup
  files.
- A new browser database on each device, `pf-merge-undo` (version 1, one store `undo`, key `id`). It
  holds at most two rows per device id:
  - `copy:<deviceId>`: what the merge replaced, as one JSON text: the synced data, and the parts of
    the sync record a merge rewrites (`lastSyncedVersion`, `seenSnapshots`, `deletions`,
    `deletionsForgottenBefore`), with the device id and the folder it was on.
  - `mark:<deviceId>`: written only once the merge itself is written. A token naming its copy, when
    the merge was made, the data counter (`dataSeq`) the merge left, and the folder.
- Why a separate database: a new store in `portfolio` needs a version bump that an older copy of
  the app, open in another tab, can't open past; and an extra row in its settings store would be
  read as the settings by older copies, which read that store's first row.
- Size: one more copy of the synced data on the device, replaced by the next merge, and removed
  when it is used, when a merge is refused, or when the app opens and finds it can't be used any
  more.

### How it works

- The copy is read in the same lock as the fingerprint the merge checks, and kept only when the
  two match: it is exactly what the merge replaces.
- Undo is offered while the stored data counter is still the one the merge left and the device is
  on the same folder and stay. Sending the merged data doesn't end it (sending moves no data
  counter); any edit, an automatic card payment, a load, another merge, a restore, or a write in
  another tab does. The store checks both again in its write lock, and refuses, writing nothing,
  if either changed.
- Undo writes the copy back in one transaction, as a merge does: the synced data, the deletion
  list exactly as it was (nothing the merge brought in is recorded as deleted, and no record is
  stamped as edited), the seen list and the watermark. The version moves above everything this
  device wrote or sent; `deletionsForgottenBefore` keeps the later time.
- With the watermark and seen list back, the snapshot the merge took in is unread again: the next
  look offers it, and the push guard refuses to send until it is merged or loaded. So this device
  can't publish its pre-merge data over the other device's changes.
- Keeping the copy is best effort: if it can't be written (no room, private browsing), the merge
  still happens, and the result message says this merge can't be undone.
- No copy is kept when the folder holds a file with this device's id above its version, or when
  the merge can't list the folder to tell. Only another copy of the device (a copied browser
  profile) can write such a file, and it is unread only because it is above this device's
  version: an undo, which raises the version over everything published, would excuse it as this
  device's own and publish over its changes. For the same reason Undo merge is refused if such a
  file has appeared since the merge.
- A fresh baseline (a forgotten-password reset, the upgrade to the encrypted format) ends the
  offer and removes the copy: it declares the folder's files superseded, and an undo would make
  the merged file unread again under a key the device may no longer hold, stopping its sync.
- An upload is recorded (`markSynced`) only if the data counter is still the one its post-upload
  check of the folder was made against, so an undo in another tab landing in between can't have
  the watermark raised over the snapshot it made unread again. When it isn't recorded, the next
  sync checks the folder again.

### Migration path

None. Nothing to undo exists until a device running this version merges.

### What an older copy of the app does

- It never opens `pf-merge-undo`, so it neither offers an undo nor keeps a copy.
- Every copy since July 2026 moves the data counter on any data write, so a write by an older copy
  in another tab ends the offer, as a write by this one does. A copy from before then writes the
  settings back from its own memory and leaves the counter as it was, so an edit made in a tab
  that old, open since before July 2026, would not end the offer, and an undo would replace it.
- Other devices are not changed by an undo here: one that already loaded the merged data keeps it.
  When this device merges again, records only on that device are kept, as in any merge.

### Known limits

- Only the last merge, and only on the device that made it. Pull latest's load, a backup restore,
  and the automatic load at start-up keep no copy (backlog B03).
- The offer ends with the first change after the merge, however small. There is no partial undo.
- A merge that fails before writing, for a reason other than a change of data (the device moved
  folder, the main database is full), has already removed the last merge's copy, so that merge
  can no longer be undone either. Nothing else is lost.
- A file a copied browser profile saves while the device can't list the folder is not looked for
  at the undo; the check runs when the folder can be listed. An edit on the device would excuse
  that file in the same way, so this adds nothing new; the copy brings its rows back the next time
  it merges.
- The copy is written between the review's check and the merge's write, so a background write in
  that time (an automatic card payment) refuses the merge as "your data changed". Nothing is lost;
  Merge again.
- A device that already loaded the merged data keeps it. Undo is not a way to take records back
  from other devices.
- The copy is as large as the data, and is written before the merge is. Measured on made-up data
  of 200,000 transactions: 45 MB of text, about 0.2 s to turn into text and 0.2 s to read back on
  a desktop, so expect a second or more of extra wait on Merge on a phone. The browser may refuse
  that much on a phone short of space; the merge then goes ahead without an undo. If the browser
  doesn't answer at all within 20 seconds (seen with a database left waiting on another tab), the
  merge also goes ahead without an undo, rather than waiting for good.
- A copy whose mark was never written (the browser gave up halfway) stays on the device until the
  next merge replaces or removes it. It is never offered, as the offer needs the mark.
- Two tabs of one device, one undoing while the other merges, within a few milliseconds of each
  other: the undo can remove the other tab's new copy, so that merge shows Undo merge but refuses
  it when tapped. Nothing is written or lost.

## 2026-12: Sync files record the app version that wrote them (new optional file property)

### Why

Releases are now tagged and numbered, starting at 1.0.0 (backlog B23). A device can then tell
which version of the app wrote a snapshot, for instance to say that another device still runs an
older version before a later data change depends on it. Nothing reads it for that yet.

### What changed in stored data

- Each snapshot file this app writes to Drive gets one more file property, `appVersion`: the
  version of the copy that wrote it ("1.0.0"), or "dev" for a development copy. Like `author`,
  `deviceId` and `savedAt`, it is a Drive file property, outside the encrypted data.
- A save into the session's own file sets it again, so it names the version that saved the file
  last. A session never outlives its page, and a page runs one version, so in practice that is
  the version that created the file.
- Read back only in the form this app writes: "dev", or three numbers of up to four digits each.
  Anything else (the property can be edited by anyone with the folder) reads as unknown.
- No change inside the encrypted snapshot, the keyring, the database or backups. No schema
  version change.

### Migration path

None. Files written before 1.0.0 have no `appVersion` and read as unknown, which they are.

### What an older copy of the app does with the new data

- It reads file properties by name and never asks for this one, so it lists, loads and merges
  these files exactly as before.
- It writes no `appVersion`. It only ever saves into a session file it created itself, so it never
  leaves a newer version's value on a file it changed.

### Also in this release, for open copies (no data change)

- From 1.0.0 an open copy is told when another release has taken over, and so is a copy the
  browser loads from its cache or offline, and offers Reload and Later at the top of the app
  (backlog B14). It never reloads by itself. This answers the
  "Web-app caveat" in the first entry, for copies from 1.0.0 on: copies from before 1.0.0 still
  get no prompt, so reload every device once after deploying 1.0.0.

### Known limits

- The value says which version wrote the file, not that the data follows that version's rules:
  anyone with the folder can edit file properties. Nothing may rely on it for data safety without
  checking the data itself.
- The version is readable by anyone with access to the folder, as the other file properties are.

## 2026-12: A maturity date on holdings that aren't fixed deposits (new optional holding field)

### Why

A bond or treasury bill entered with units and prices, or with a cost and a value, had no maturity
date: only "This is a fixed deposit" stored one, so the Dashboard's maturity reminder never listed
them (backlog B25).

### What changed in stored data

- `Holding.maturityDate?: string`: an ISO date, typed in or looked up from a US Treasury CUSIP.
  Only for a holding of the debt, gold or other class that isn't a fixed deposit. Nothing is
  calculated from it, unless its payout at maturity is switched on (`autoPayout`, the entry below
  on it).
- A fixed deposit keeps its date in `fd.maturityDate` and never reads this field. Saving a holding
  as a fixed deposit, or in a class that takes no date, leaves the field off.
- Nothing else is stored. The CUSIP typed for the lookup isn't kept.

### Migration path

None. A holding without the field has no date, as before.

### What an older copy of the app does with the new data

- It ignores the field: no date on the card, and the Dashboard doesn't list the holding.
- Its holding form saves `{ ...initial, ... }` (checked in a browser on the 1.0.0 build: renaming
  a holding there kept `maturityDate`), so editing a holding there keeps the date. If it changes
  the holding's class to one that takes no date, the date stays stored but is not read (the
  current copy reads it only for debt, gold and other) and goes the next time a current copy saves
  the holding from Edit details.
- Its merge view names the field "maturity date", from its name.

### Known limits

- The lookup knows US Treasury bills, notes and bonds only. No source a web page can read has
  Indian T-bills or G-secs (OpenFIGI answers only its own site; RBI publishes PDF lists), so
  those dates are typed in.
- The reminder ends with a sale on or after the maturity date (the payout), or, for a holding
  entered with a quantity, with all of it sold. A holding whose payout isn't recorded stays
  listed, and so does one entered without a quantity and sold before its date, until the date is
  cleared in Edit details.

## 2026-12: Pay a holding into its account at maturity (new optional holding field)

### Why

A treasury bill or a deposit linked to an account pays into that account by itself on its
maturity date. Until the payout was recorded by hand, the app kept the holding as held and left
the account short (backlog B26).

### What changed in stored data

- `Holding.autoPayout?: { amount?: number }`: present only when "Pay it into <account> at
  maturity" is ticked. `{}` for a fixed deposit (it pays its value on that day, worked out from
  its terms); `{ amount }` for anything else, what it pays in the holding's currency.
- Nothing is stored for the payout itself. It is worked out when the data is read, as a sale on
  the maturity date with the id `auto-payout:<holding id>`, and the store refuses to save an event
  with such an id.

### Migration path

None. A holding without the field is off, as before.

### What an older copy of the app does with the new data

- It ignores the field: the holding stays held at its last value and the linked account's
  balance doesn't include the payout, so a device on an older version shows a different net
  worth for it until the real payout is recorded (settling the deposit, or a sale on or after the
  maturity date), after which both agree.
- Its holding form saves `{ ...initial, ... }` (checked in a browser on the 1.0.0 build: renaming
  a holding there kept `autoPayout`), so editing a holding there keeps the setting.
- Its merge view names the field "auto payout" from its name and shows its value as pairs ("none"
  for a deposit's `{}`); the current copy says "pay out at maturity" and "on".

### Known limits

- If the credit is also entered or imported on the account, it counts twice; the form's ⓘ says so.
- A bond tracked in units and sold in part before maturity still pays the amount typed until it
  is changed. One entered without a quantity isn't paid out once a sale before maturity is on
  record (the app can't tell what is left).

## 2026-12: Money lent to people you know (new optional account and transaction fields)

### Why

Money lent to family or friends, repaid in parts, needed to count in net worth without counting
as cash on hand or as money to retire on (backlog B27).

### What changed in stored data

- `Account.lentTo?: string`: on a cash account, the name of who its money was lent to. Missing or
  blank, it is a plain cash account. Read only on a cash account. The form stores it trimmed; a
  name typed on a cash account is dropped if the type is changed before saving, but a name already
  stored stays shown and kept whatever the type until it is cleared.
- `Transaction.lentCash?: boolean`: `true` on money lent or repaid in cash the app doesn't track,
  recorded with the Record dialog. Such an entry is income or an expense on the lent account kept
  out of reports (`excludeFromReports`), the shape a balance correction had, and the mark says it
  isn't one, whatever its note and even once its account is no longer marked as money lent.
  Missing on every other entry. Nothing else reads it.
- Nothing else. Lending from and repayments into your accounts are ordinary transfers. Forgiving
  the rest is an ordinary expense in the category picked.

### Migration path

None. An account without the field is plain cash, as before.

### What an older copy of the app does with the new data

- It ignores the field: the account is plain cash there, so its allocation counts the money as
  cash and its retirement import counts it as savings. Net worth and every balance are the same on
  both.
- Its account form saves `{ ...initial, ... }` (checked in a browser on the 1.0.0 build: renaming
  a money-lent account there kept `lentTo`), so editing the account there keeps the name.
- It ignores `lentCash`. Its transaction form saves only the fields it knows, so editing such an
  entry there drops the mark (the entry and every figure stay). On a money-lent account the entry
  is still not taken for a correction, unless its note is Correct balance's own; it could be only
  if the account's "Lent to" is cleared, or its type changed, after that.
- Its merge view names the field "lent to" from its name, as the current copy does.

### Known limits

- Entries in cash the app doesn't track change net worth, as a balance correction does.

## 2026-12: Holding values read at their price, refreshes that save only changes (no new stored field)

### Why

Backlog B11 with BUG-20 and BUG-22: a late trade left a refresh's value at the old quantity, a
refresh could save a value that never showed, and every refresh saved a value for every holding.

### What changed in stored data

- Nothing changes shape. A refresh's value is the same "auto: live price" record with its price.
- How a value is read: a refresh's value is units held now times its saved price, when every buy,
  sale and opening has units; on a holding tracked in units, a typed value is not used once a buy
  or sale was recorded after it, nor a refresh's value whose units can't price it once a buy, sale
  or opening was. An opening leaves a typed value: correcting its cost, date or quantity saves it
  anew, in 1.0.0 too. One dated the value's own day and saved after it still drops it, as before.
  A deposit's worked-out value is never dropped this way.
- What a refresh writes: nothing for a holding whose value shown is already the amount; over a
  refresh's own value dated after today, keeping that record's id and date; nothing (with a reason)
  when today's value was edited by hand, or typed by hand and still counts, or a value typed by hand
  or a trade is dated after today.
- New, per device and not synced: `pf-price-checks-v1` in localStorage, with the day of the last
  automatic try, the time of the last refresh of every holding, the time each holding was last
  read, why and when a refresh last couldn't read one, and what the last automatic refresh did
  until it is dismissed. A missing or damaged record
  means nothing was checked; damaged entries are dropped.

### Migration path

None.

### What an older copy of the app does with the new data

- It shows a refresh's saved amount, and keeps a typed value after a late trade, so a holding with a
  trade recorded after its value can show a different value there until it is updated. Net worth on
  the two copies differs by the same amount.
- Its refresh saves under today's date as before, also when a value is dated later, and saves
  unchanged values again. The records are the same shape, so both copies read them.
- It ignores the localStorage record and never refreshes by itself.

### Known limits

- The 30 days are counted from each holding's newest refresh value's write time, which syncs, and
  this device's own checks and last full refresh. A refresh on another device that found a price
  unchanged saved nothing, so this device may refresh again; prices still unchanged then save
  nothing either.
- Two devices fall due at the same time. If one refreshes by itself and is closed before its
  upload, and the other refreshes the same day, both write today's value under the same record id
  with different write times, and the next sync asks about each such holding, even when the
  amounts match. Nothing is lost.

## 2026-12: Balance corrections as their own type (new entry type and optional field; snapshot version 4)

### Why

Correct balance recorded the difference from the bank's figure as income or an expense kept out of
reports. Money lent or repaid in cash (B27) and a deposit's payout have that same shape, so the
ledger could not tell them apart, or hide corrections without hiding those (backlog B28).

### What changed in stored data

- `Transaction.type` can be `"correction"`: it moves its account's balance and is never income or
  spending. `Transaction.lowersBalance?: boolean`: on a correction, `true` when it lowers the
  balance by `amount`; missing means it raises it. A correction keeps `excludeFromReports: true`,
  which older copies read.
- Converting (Settings, "Balance corrections", or by itself once the data is converted) rewrites
  only each old correction's type, adds `lowersBalance` to one that was an expense, and sets
  `updatedAt` and `author`. Account, date, amount, currency, note and the out-of-reports mark stay.
- What counts as an old correction (`isOldCorrection`): income or an expense marked
  `excludeFromReports`, not `excludeFromBalance`, not tied to a holding's sale (`txnId`), with a
  note that doesn't start with "FD settled:" or "FD renewed:", without the mark `lentCash` (money
  lent or repaid in cash), and on a money-lent account only with Correct balance's own note
  ("Balance correction"). Money lent or repaid in cash, deposit and sale payouts and
  reporting-only entries stay as they are.
- The data counts as converted once it holds one entry of type `"correction"`. Settings are per
  device and not synced, so there is no flag: converting on one device converts for all.
- A snapshot that holds a correction says `schemaVersion: 4` (`docSchemaVersion`); without one it
  says 3, as before. The IndexedDB version stays 3, so an older copy still opens its database on a
  device that ran a newer one. The Drive file's own `schemaVersion` property stays 3; nothing reads
  it.

### Migration path

- Nothing happens until someone taps Convert in Settings. With a sync folder, the app first lists
  the folder's files and takes each other device's latest one (the highest version, then the
  latest save; files from copies too old to record a device count as one device). It names every
  device whose latest file came from a version before v1.1.0, or from a development copy, with who,
  when and which version, and converts only when there is none, or when the owner confirms
  "Convert anyway". Without a folder it converts at once.
- After that, Correct balance writes the new type, and old corrections another device adds later
  (one that hadn't updated, or hadn't yet received the converted data) are converted by
  themselves, after the app's first look at the sync folder and not while a review of another
  device's data is open. A merge whose result is converted converts the old ones in it in the
  merge's own write (`mergeResult`), as it records card payments that fell due, so the merge can
  still be undone; its message says how many.
- Converting writes once, in one store write. A device that receives the converted entries sees
  them as changed records, so its next start offers a review instead of loading them by itself.

### What an older copy of the app does with the new data

Checked in a browser on the 1.0.0 build (main at 170c509) with a correction raising a bank account
by 300 and one lowering it by 250:
- It reads `"correction"` as money leaving the account, whatever the direction: that bank showed
  98,450 where a current copy shows 99,050. Reports are the same (both are kept out of them).
- Its list shows a "correction" badge and "not in reports", with no sign on the amount.
- Its edit form shows the type as "Expense" (it has no "correction" option) and offers a category
  and the other fields of an expense. Saving unchanged keeps type `"correction"` but drops
  `lowersBalance`, so a correction that lowered the balance raises it for current copies. Picking
  a type there stores income or an expense kept out of reports, which a current copy converts back
  (an expense lowering, income raising).
- Its start refuses to load a snapshot that says version 4 by itself and offers a review instead,
  where the owner can still load it. Its merges keep fields they don't know, so `lowersBalance`
  survives a merge there, but it writes the result as version 3.
- Its backup restore and merge undo don't look at the version.

### Known limits

- The device check is the guard: an older copy holding converted data counts every correction as
  money leaving, and an edit there can turn a lowering correction into a raising one. It names
  only devices that have written to the folder. A device writes there only when something changed
  on it, so an updated device stays listed until it has changed something and synced; the card
  says so. A device that doesn't sync, or a backup restored into an older copy, isn't covered.
  AGENTS.md lists v1.1.0 under "Never roll back past".
- Restoring a backup from before converting brings the old form back (a restore replaces the
  data): the Settings card offers to convert again.
- Deleting every correction makes the data unconverted again: Correct balance then writes the old
  form until Convert is tapped again (the card shows once there are old corrections to convert).
- A payout entry whose sale was later deleted (deleting a deposit deletes its sales) keeps its
  out-of-reports mark and loses its tie. With the app's note ("FD settled: ..." or "FD renewed:
  ...") it stays as it is; with a note typed in its place, or one linked as the payout from an
  entry already there, it converts as a correction. Its figures don't change, only its label.
- A correction that raises a balance is no longer offered as a deposit's payout, and is no longer
  counted by the check for interest entries. A correction that lowers a money-lent account still
  counts as that person's last repayment, as the old expense did.

## 2026-12: Money lent kept as a record only (new optional account field)

### Why

Some money lent may never come back, and shouldn't be counted as wealth, but who owes what should
still be listed (backlog B29).

### What changed in stored data

- `Account.lentRecordOnly?: boolean`: `true` on a money-lent account (`lentTo` on a cash account)
  leaves its balance out of net worth, the allocation, By account / broker and the total return.
  Stored only when ticked. Missing, or on any other account, it changes nothing. The form keeps it
  while it keeps the name, and drops both together.
- Nothing else. Lending, repayments and forgiving are stored as before, so ticking or unticking
  changes no entry and no balance.

### Migration path

None. An account without the field counts, as before.

### What an older copy of the app does with the new data

- It ignores the field and counts the account: 1.0.0 as plain cash. So its net worth is higher by
  what is owed on such accounts until it is updated.
- Its account form keeps the field (checked in a browser on the 1.0.0 build: renaming the account
  there kept it).
- Its merge view names the field "lent record only" from its stored name, with "yes" or "none".

## 2026-12: A card or loan in your favour, confirmed (new optional account field)

### Why

What is owed on a card or loan is an opening balance below 0. Typed as a plain number it counted as
money (BUG-01). The app now asks about each such account, and has to remember a "no".

### What changed in stored data

- `Account.openingInFavour?: boolean`: `true` when the owner has said that the opening balance above
  0 on this card or loan really is in their favour (overpaid, or refunded). It only stops the
  question: every figure still goes by the sign of `openingBalance`. Stored only with that answer,
  given to the question or picked in the account form. Dropped when the amount becomes a debt, 0 or
  empty, or the account something other than a card or loan, the next time it is saved in the form.
- An answer "I owe it" changes the sign of `openingBalance` and stores nothing else. On a card with
  auto-pay the payments then follow by the rule already there (BUG-11): added for past statements,
  or a recorded one's amount raised.

### Migration path

None by itself: nothing is changed without the owner's answer. An account with an opening balance
above 0 and no field is asked about.

### What an older copy of the app does with the new data

Checked in a browser on the 1.0.0 and 1.1.0 builds, with a loan and an auto-pay card answered "I owe
it" and a card answered "in my favour":
- Both read a repaired account as owed, with the same net worth, and leave the card's payments as
  they are: the auto-pay rule is the same.
- Both keep the field, and the sign and decimals of the amount, when they edit the account.
- Neither asks, and their forms still take a debt only with a minus. An amount typed there without
  one is asked about once a current copy has it.
- Their merge view names the field "opening in favour" from its stored name.

### Known limits

- If an older copy changes the amount of an account marked in your favour to another positive one,
  the mark stays and it isn't asked about again. Its balance still says "in your favour".
- A device that hasn't loaded the answer yet and edits the account makes a conflict of the whole
  account at the next merge. If its copy is kept, the amount is positive again, and is asked about.

## 2026-12: Imported rows the app knows again (new optional fields, ids made from content)

### Why

The same payment or trade could come in twice: typed by hand and in the file, from two files, after
a rename, under another account, or from a second device (BUG-14, BUG-16, BUG-86, BUG-87, BUG-102).
A card bill paid from the bank came in as spending and as income (BUG-17). A row deleted by hand
came back with the next import (BUG-70).

### What changed in stored data

- `Transaction.importedAs?: string[]` and `HoldingEvent.importedAs?: string[]`: ids of rows in files
  that this entry stands for, besides its own. Written after the answer "the same" or "one
  transfer", and when one of a double is deleted from the list in Settings. "Both are right" there
  takes the shared ids off one of the two again. When the other one is the row itself, its own id is
  written into its own `importedAs`: that means "another payment, asked and answered". Undoing an
  import does the same, without a new edit time, when it takes an id off an entry and the row with
  that id is an entry of its own. Typed entries,
  and the payments card auto-pay records, can have it too.
- `Holding.importSymbols?: string[]`: the names files use for the holding, upper case. Written when
  an import creates it, adds to it, or asked which holding it is. A name used in the files of another
  account than the holding's own has that account's id in front: `<account id>/ABC`.
- The ids of an account, category, person and holding that an import creates are a kind and a short
  hash of what the file says: `impacc-`, `impcat-`, `impper-` or `imphold-` and up to 11 letters and
  digits, with `-1`, `-2` behind it for another one on purpose. They were random. What goes in: name,
  currency and owner of an account; parent and name of a category; name of a person; account, owner,
  currency and symbol of a holding. The ids of rows are built as before, so rows of earlier imports
  are still recognised.
- `Deletion.rows?: string[]` (synced, in the list of deletions): the rows of files that went with a deleted
  entry, except those that another entry stands for. The next import knows the rows of an entry deleted by
  hand as deleted too. A merge suggests keeping an entry that stands for a row not listed here, when no other
  entry does: the device that deleted it didn't know of that row, and the row's money would be in no entry.
  The same when the row is listed, but the deleting device hadn't heard of the other device's import of it.
- The list of deletions can hold `{collection: "importedAs", id: <row>, at}` (synced): an import at that time
  made an entry stand for the row. Each import has its own, so there can be several for one row. An import
  writes it, and so does an undo or a backup that puts such an entry back. Ordinary saves don't. An undo sets
  `undone` on those that its device knows of. The mark is off when none without `undone` is left, so the undo
  of one device's import leaves the other device's. No times are compared. A device that loads a snapshot in
  which its own import is missing has that to send.
- The list keeps 3,000 deletions. Rows of undone imports are cut first, then the oldest deletions made by
  hand. The entries about marks have their own room: what is left of the 3,000, and at least 1,000. They never
  push out a deletion. When the entry of an import is cut, the `undone` ones of its row go too, and
  `{collection: "importedAs", id: "cut"}` says that some are missing. A mark can then wrongly stay, but never
  wrongly go.
- In a snapshot the time (`at`) of an entry about a mark is a number, not a text. 1.1.0 keeps the newest 3,000
  entries of what it reads, whatever they are, and would lose a deletion for each mark. One without a text
  there it skips.
- An import can write a transfer (type "transfer"), and a transfer can be for reporting only
  (`excludeFromBalance`): then it moves no balance. The form could already save both, not together.
- Units at no cost are a buy with `price: 0`. The entry form could already save one.
- `settings.importAliases` is written in the same step as the rows, with the id of an account the
  import created. Its shape is the same.
- In a merge, `importedAs`, `importSymbols` and `createdAt` are never a choice. Both copies get the marks
  of either, as long as they say the same money. A copy with another amount gets the mark only when that is
  the amount of the file's row. Both get the earlier `createdAt` when they say the same, or for a value that a
  refresh wrote the later one. They also get the later one when the holding's latest value was saved between the
  two times on the device with the later one: it is the value of the holding without the entry (BUG-127). Not when
  the other device saved that value again later, nor for a refresh's price when the entry has units. A load
  without a review goes by the same rules, and when that keeps this device's `createdAt`, the device then has a
  change to send. v1.1.0 keeps the time of the copy it takes, which is the later one when it suggests it, and
  reads either time as before. A mark that was taken off stays off until an import gives it again.
- `author` can be `app <time> <last edit>` on every kind of record: the app wrote it at that time (a row or a
  record from a file, a converted correction, what an undo puts back). Nothing reads or shows `author` except
  the merge, which then goes by the last edit (`writtenByApp`, `editTime` in `src/lib/sync/merge.ts`). It is
  there and not in a new field because v1.1.0 would ask about a new one on every record. A later save, also by
  v1.1.0, makes it an edit again.
- `ImportChange.edited`, on this device only: the edit time and author before an import changed an entry.
- On this device only: `ImportBatch.changedTransactions`, `changedEvents`, `changedHoldings` and
  `removedTransactions`, what undo takes back. Outside the data, in `localStorage`:
  `portfolio-import-layouts` (how a file's columns were read, at most 30) and
  `portfolio-import-not-doubles` (pairs marked "Both are right").

### Migration path

None. Nothing stored is changed until an import runs or a double is deleted. Entries without the
fields are matched by account, date, amount and direction, holdings by ticker, name and rows, and
asked about.

### What an older copy of the app does with the new data

Read in the code of 1.1.0, not tried in a browser:

- It ignores `importedAs`, and its two entry forms drop it when the entry is edited there. The next
  import then asks about that row again. Its own import doesn't look at the field, so it can add such
  a row a second time. Its holding form keeps `importSymbols`.
- It drops `rows` when it rewrites the list of deletions. Those rows then read as new. It drops the
  `importedAs` entries too, so a mark that was taken off can come back.
- While a device still runs 1.1.0, an undo on one device can also take away a mark that another device's
  later import made. The card payment then follows the charges, and the bank's amount is in no entry. Import
  the file again.
- When it deletes a card's charge, or a typed entry that a file's row was matched to, a merge there suggests
  deleting the entry that stands for the row too, and the row goes with it. Importing the file again brings
  it back.
- It shows and counts transfers as before. Its form drops "reporting only" from a transfer that is
  edited there: the balances of both accounts then move.
- The new ids are plain text to it. An import there still makes accounts and holdings with random ids.
- Its merge compares `createdAt`. The same file imported on two devices then shows each entry as a
  choice between two equal ones. Either choice is right.
- It shows units at no cost as "150 × 0", with the same units and cost.
- Undo there removes what an import added, but leaves `importedAs` and `importSymbols` as they are.

### Known limits

- Records that an import created before this version keep their random ids. The same first import on
  two devices from before stays double.
- Two different names can in theory give one hash. With 1,000 records made by imports the chance is
  about 1 in 18 billion.
- Deleting one of a double puts its row on the entry that stays. If the import that brought that
  entry is undone later, the row of the other file goes with it.
- When the list is full and an import matched more than 1,000 entries, undoing it can leave the oldest marks
  in place after a sync (1,200 marks: 200 came back. 900: none).
- When a card's charges were changed on one device, and the other one imports the bank's payment as an entry,
  the payment auto-pay recorded and that entry can both be there. The list in Settings names the two. It
  doesn't when the payment was gone in between and a sync brought charges back, or when no import ever said
  that the two are one: the other device imported the bank's file before it heard of the charge.
- The same can happen when both devices import the bank's file and the card's file, and one undoes the card's
  file. The Dashboard and the list in Settings name the two then. Dropping the bank's row there leaves the
  payment at what the bank paid.
- When the import that said that a payment and a row are one is undone on one device, and the row is an entry
  on the other, both stay. Settings lists them as possible doubles, the Dashboard doesn't.
- The list on the device itself keeps the times about marks as text. A tab of 1.1.0 that is still open there,
  with a full list, can push out one deletion for each mark when it deletes something. It records that some
  were forgotten.
- When both devices import the same file and one undoes its import, the merge suggests deleting the rows that
  are entries of their own, as in 1.1.0. It lists them first. Importing the file again brings them back.
- An import that finds every row there already writes nothing, so a deletion or an undo on another device
  that hadn't heard of it still counts.
- Two devices that answer differently about one row can both keep an entry for it after a merge. The
  Dashboard and the list in Settings name such pairs. Nothing removes one by itself.

## 2026-12: What an import can undo (new optional fields, on this device and in the deletion list)

### Why

Undo went by the ids an import had added. It couldn't tell what a person changed since, what a later import also had, or whether the rows had ever left the device (B33).

### What changed in stored data

- `ImportBatch` (this device only): `createdRecords` (a copy of each record the import created), `version` (the version of the data it was written at, left out when its rows may have been in a snapshot before), `alreadyThere` (rows of the file that were stored already) and `previousAliases` (`from` and `to`, the remembered names before and after).
- An undo can add to a later import's record: rows, created records and changes that import shares. `counts` stays what the import itself wrote, so the history counts the lists.
- `AppSettings.sharedVersion` (this device only): the newest version put in a snapshot or backup, or taken from one.
- `Deletion.undone?: true` (synced, in the list of deletions): an undo deleted this one record. Written only when it is alone at its time.
- Up to 100 undo records are kept, was 25.
- Which deletions stay when the list is over 3,000: see BUG-100.

### Migration path

None. A record without the new fields is undone as the version that wrote it did, except that what was changed since stays, and its rows are listed as deleted. Without `sharedVersion`, only `lastSyncedVersion` counts until the first upload or backup.

### What an older copy of the app does with the new data

Read from the code, not run:
- Snapshots differ in one field, `undone`. An older copy ignores it, and drops it when it rewrites the list. The row then reads as deleted by hand: the next import of that file leaves it out and says so, and it can be ticked.
- An older tab open on the same device keeps the new settings field. It uploads without noting `sharedVersion`, but the finished upload moves `lastSyncedVersion`, which is checked too. It can't undo an import made by this version (see "Card auto-pay and imported files"), and cuts the undo records to its newest 25.

### Known limits

- An upload from an older tab that arrives but whose end is never recorded isn't known. Rows of an import undone after it aren't listed as deleted, so a merge can bring them back.
- An account that an import created stays when another import's entry still used it at the undo. The
  undo says so. Undoing that other import later doesn't remove the account, which is then empty.
- Card auto-pay records its payments again when undo changes a card's balance. After undoing every
  import, a payment can be dated a month later than before. The total is the same.
- An account, category, person or holding changed by a later version's own feature, not by a person, counts as changed and stays.

## 2026-12: Card auto-pay and imported files (undo records only)

### Why

BUG-93: card statements imported newest first gave one auto-payment for two months, so the bank's two
payments couldn't be matched with it and the bank paid twice. And undoing a card's file took out the
payment that the bank's file had been matched with.

### What changed

- Undo records, which stay on this device, have four new optional fields. `paidBy`: by entry, the payment
  it was taken out for and since when. `unpaidBefore`: payments that were already gone when the import
  was made. `addedPayments`: the payments for older statements that came with the import, which an undo
  works out again. `endedPayments`: the payments that the import ended, as with a refund, which an undo
  brings back under the settings that auto-pay has by then (BUG-124). Both hold ids. A record without
  `paidBy` puts its entries back. No other record changes. The payments are the same
  `autopay:{cardId}:{closeDate}` transfers. In rare cases an undo drops or moves such a payment (BUG-125).
- An undo record holds `kind` and `createdHoldingIds` inside `made`, no longer in the record itself
  (`toStored` and `fromStored` in `src/features/portfolio/domain/import/undo.ts`). Records of v1.1.0 are read as before.
- A closed statement before the last recorded payment gets a payment of its own when it owes something
  and has none, dated on its due date. Only when the recorded payments right before and after it have
  the paying account and the due date that auto-pay has now. By itself, as when the app opens, it is
  added only when that changes no total: every payment made since still has something to pay, all of
  them together pay the same, and no entry looks like that payment already (one of that amount, or
  transfers that come to it, until the first statement closed on or after the due date). An import that
  brings the statement's purchases, or has its payment, adds it as the bank paid it. The review shows
  the balances, and asks when an entry looks like that payment. When none of the payments made since has
  anything left to pay, the statement counts as a new one and no entry is looked for (BUG-28), as before.
- A payment with a row of a file of the account that pays in `importedAs` (`imptxn:<paying account>:`)
  keeps its amount and is never removed by auto-pay. A row of the card's own file doesn't do that.
- When you have a bank's row taken out because auto-pay records it, the payment gets that row in
  `importedAs`. An entry that an import takes out is marked `undone` in the deletion list, as it wasn't
  deleted by hand.
- The deletion list can hold auto-payments now (`transactions`, `autopay:...`), always with `undone` and,
  when it had any, `rows`. Only an undo writes one. It is used only for a copy that has a row of the paying
  account's file and whose rows were all undone too. Before, no auto-payment was ever listed.
- A row that only such a payment stood for is listed under its own id (`imptxn:...`, `undone`), though no
  entry had that id. A reader that finds no such entry ignores it.

### Migration path

None. On the first open, a charge that was entered late for an old statement can move out of the next
payment into one of its own. The amounts add up to the same total, so today's balances without estimated interest
stay the same. (Before its release this version also added a payment for an old statement that had been paid or
refunded by other money, which changed the bank's and the card's balance. Found by the review on 2026-12-25 and
fixed before the release.)
On an account with estimated interest the balance can change, mostly when its opening balance has no date:
interest then starts at the older payment. Giving the opening balance a date fixes the start. A small
difference can remain, as the money leaves earlier.

### What an older copy of the app does

- It keeps the added payments: it recognises them by their ids. It would not have added them itself.
- It writes the amount of a matched payment again from the card's charges, and that syncs. A current
  copy then keeps that amount. It can also remove such a payment. A current copy's merge puts it back and the
  older copy removes it again, and the amount of the next payment changes with it each time, until every
  device is updated. Loading the older copy's snapshot instead of merging loses the bank's row. Update every
  device. The import's first step names devices that last synced with a version before 1.2.0.
- It doesn't know that a listed auto-payment is only for some copies. Its merge can suggest deleting a
  payment that a file on that device still has, and shows it first. Its next look at the card adds the
  payment again when the card still owes it.
- v1.1.0 can't undo an import made by this version. Its undo needs `createdHoldingIds` in the record
  itself, stops before it writes anything and says that it couldn't. Its list shows a bank import as
  "0 investment transactions". Run with the v1.1.0 build in an open tab: records and data stay, and this
  version then undoes the import in full.

## 2026-12: Every backup and snapshot is checked before it is used (no format change)

### Why

A restore took any file that parsed. One without a version left the device unable to sync while it said
"synced" (BUG-29), and one with a damaged record could empty the database (BUG-19).

### What changed

- No format change. The files written are the same as before.
- From this release a copy refuses a backup or snapshot with a higher `schemaVersion`, a later format
  marker, or rows in a collection it doesn't know. So raising any of these stops older copies from
  loading the file until they are updated, where v1.1.0 loaded it and dropped what it didn't know.
- A stored `localVersion`, `lastSyncedVersion` or `joinedAtVersion` that can't be counted from is
  repaired when the settings are read, and stored with the next settings write. If one was lost,
  counting starts again at 1e15, above any number another device may remember having read. Devices
  whose versions are whole numbers, which is every device that never restored a file edited by hand,
  are left alone.

## 2026-12: The key kept in the browser carries its id (device-only)

### Why

The key and the password file that names it are written in two places. When only the first write went
through, the device took one key for another (BUG-62).

### What changed in stored data

- Database `pf-vault` (on this device only, never in a snapshot or backup), record `vault`: new optional
  field `dekId`, the id of the password file the key belongs to.
- Same database, a second record `name`: `{ print, dekId }`. It gives a key that was saved without an id
  its id later. `print` is the SHA-256 of the key, so the record says nothing about any other key.

### Migration path

None. A key without an id is still read. No file in the folder changes.

### What an older copy of the app does

- It reads the key and ignores the rest. When it saves a key, the id is left out again, and `name` doesn't
  fit the new key, so a current copy treats it as one without an id.

## 2026-12: Answers about wallet holdings (new optional fields)

Nothing is converted, and old data is read as before.

- New optional field `Holding.stoppedCountingOn` (a day), stored together with `archived: true`. Missing means it wasn't stopped for this reason.
- The answers "keep" and "gone" are ordinary values (`type: "valuation"`) with ids `keep-unread-<holding>-<day>`, `keep-unlisted-<holding>-<day>` and `gone-<holding>-<day>`, and a note that starts with `auto: wallet`, as a wallet refresh writes them.
- New optional field `HoldingEvent.readFrom` on values read from a wallet, and carried on by the answers: a short mark (a hash) of the wallet, never the address. It stays on the values when the address is removed from the account: the address can't be read from it, but someone who has the data and an address can check whether the two match. Missing means that it isn't known. The first refresh after the update writes each value once more, also when the amount is the same, to note it.
- New optional field `HoldingEvent.keptWith` on the answers "keep": the ids of the holdings that were shown beside it. Missing means none. A refresh takes the id of a holding it adds or counts again out of earlier answers.
- In a merge neither field is asked about (`MARKS` in `src/lib/sync/diff.ts`), and each copy keeps its own, so they are right for the copy that is kept (`alignWalletMarks`). Two cases say one thing in both copies. The same amount written on two devices: what the later one says, and when that one doesn't name the wallet, the wallet the other one names. One answer of which a device ended a pair since: it has ended.
- On the device only: `missing` in the record of price checks (first day not found, and when last).

What v1.1.0 does with it (run on data this version wrote): it shows the same values and leaves stopped holdings out, keeps the new field when it edits a holding, and takes the answers for values of a wallet refresh. It does not bring a stopped holding back by itself when the address is put back ("Track again" does). It still sets a position that isn't listed to 0 when it refreshes, and it still shows no value after a buy dated on or after the reading. So all devices should be updated.

More about a device that is still on v1.1.0:

- It reads wallets without noting which one, and drops both new fields when it edits a value. The app then says "it may be the same money" and asks once more.
- Its own merge doesn't know the two fields. When both devices read the same amount on the same day, it can ask about "readFrom" where it already asks about "createdAt". Either choice keeps the money.
- "Track again" and "Stop tracking" there leave `stoppedCountingOn` on the holding. One that was stopped by the question here, then tracked again and stopped by hand in v1.1.0, counts again here at the next refresh that finds it, with a line in the banner. There is no way to tell the two kinds of stopping apart in that case. Tap Stop tracking here once more, and it stays stopped.
- Its own merge suggests its own copy when only the times differ. When a holding was called gone here and found again on the same day, and v1.1.0 has its own earlier reading of that day, its merge can leave the holding at 0 until the next refresh. This version keeps the later reading.
- A holding that is tracked again there, or deleted and found again, isn't taken out of the answers that name it. Two holdings that were kept together before that aren't asked about again.

## 2026-12: Sales as an amount (no new field)

Nothing is converted, and there is no new field. Two existing ones are used in more places:

- `HoldingEvent.amount` on a sale, without `units` and `price`: what the sale brought in, before the fee. Settling a deposit and imports already wrote sales like that.
- `HoldingEvent.createdAt` of an entry saved in "Set quantity held" stays that of the entry, and of several the latest. Before, it was the time of the save. It is the time of the save for a first entry, and when a live price can't be worked out for a new quantity.
- Of two values with the same date and the same `createdAt`, the one edited last counts. Before, it was the one with the higher id.
- `HoldingEvent.closes` on a sale of any holding without a quantity, not only of a settled deposit: the owner said that everything was sold. Missing means a part, as before.
- The value of the rest after a part sale is an ordinary value (`type: "valuation"`). Its id names the sale: `rest-<uuid>:<sale id>`, with a new uuid for each value typed. When two equal sales are made into one, only the sale's part of the id changes, so two devices that do it write one record. That is how the app finds it when the sale is deleted or changed. A sale can have several, when the first went out of date and another was typed. Values saved before have other ids and belong to no sale.

What v1.1.0 does with it (its own code run on such data): the same figures. 100,000 put in and sold for 160,000 as everything: closed, a gain of 60,000, counted in the returns, 160,000 in the linked account. Sold in part for 60,000 with the rest at 55,000: worth 55,000, a gain of 15,000. Sold in part without a value for the rest: "needs value". Its form for editing a sale asks for units and a price, so a sale as an amount can be read and deleted there, but should be edited here. It keeps the ids as they are, so the two still belong together back here. Deleting such a sale there leaves the value of the rest: this version then says on the card that its sale is gone, and v1.1.0 says nothing.

## 2026-12: What was deleted, in another folder and in a backup (two new kinds of entry in the list of deletions)

### Why

An import leaves out a row that was deleted by hand by looking at the list of deletions. The list was emptied by a move and left out of a backup, so the next import added the row again. A device also loaded by itself what it had deleted before the move, once another device brought it into the new folder (BUG-70).

### What changed in stored data

- The list of deletions can hold `{collection: "deletedRow", id: <row>, at}` (synced): this row of a file was deleted by hand. It is no deletion of a record. Imports read it, and so does a device before it loads a snapshot by itself. A merge looks records up by their collection and finds nothing for it.
- A move to another folder turns the entries that were deleted by hand into these, as far as they are rows of files (`imptxn:`, `import:`), with the rows they stood for (`Deletion.rows`). Deletions made as a group (an import undone, a holding with its trades) are not turned into these.
- A backup has an optional `deletions` with only these entries. It is left out when there are none, so other backups are as before. A restore takes them with the time of the restore, as what it brings back is the state of the backup. Of other entries in such a list it takes only the rows deleted by hand.
- One goes out of the list when a record is that row or stands for it (`importedAs`), and when something later is known of the row: deleted again, an import undone, a mark taken off.
- They have 3,000 places of their own, the newest first. They push out no deletion, and cutting one doesn't move `deletionsForgottenBefore`.
- In a snapshot and a backup their time is a number, as for the marks (`importedAs`), so that 1.1.0 skips them.
- The single row that a restore takes out is marked `undone`, as one that an undo takes out is. So is the last one left of several that went at one time when it is an entry with `rows`, not only when it is a row itself. In a full list such an entry is not cut before others for that.
- The list can also hold `{collection: "deletedBefore", id: "<collection>:<id>", at, rows?}` (synced): this record was deleted before the device changed folders. A move makes one of every deletion on the list, whatever it was, and keeps those of earlier moves. The deletions themselves leave the list, as before.
- Only the look before a snapshot is loaded by itself reads them (and an undo of an import, to know that other devices can still have its rows). A merge and an import don't. One goes out of the list when the record exists again.
- They have 3,000 places of their own, the newest first, and push out no deletion, mark or row. `{collection: "deletedBefore", id: "cut", at}` says up to when some may be missing: the newest one that found no place, or the `deletionsForgottenBefore` of the folder before. That field itself is still cleared by a move, so merges in the new folder don't go by it.
- They go to the other devices of the new folder: one that joined it from the old one would otherwise load such a record without a word. A full 3,000 of them make a snapshot 320 to 470 kB larger. They don't go into a backup, which is about the data, and only an import needs the rows.
- In a snapshot their time is a number too.
- A merge can put a deletion on the list again with the time of the merge: when "Delete it" was chosen for a record written after the deletion (BUG-108). Deletions of one time still get one time, so what was deleted as a group doesn't read as deleted by hand.
- No schema version change.

### Migration path

None. What a move or a backup forgot before this version stays forgotten.

### What an older copy of the app does with the new data

Its own code was run on it, with devices of both versions in three pretend folders:

- 1.1.0 skips these entries in a snapshot and ignores the list in a backup. Its merge plans are the same with and without them.
- Opened on a device that has them, it keeps them until its next load, merge, restore or move, and sends them on. While they are there they count towards its 3,000, so with a full list it can cut deletions of the folder. It then remembers up to when it cut, and both versions ask about such a record instead of loading it. After its next load, merge, restore or move they are gone there: the rows read as new on that device, and it no longer asks about records deleted before a move. The other devices keep theirs.

## 2026-12: Ids made from the deposit for its payout and renewal (no new field)

### Why

Two devices that both recorded the end of one deposit before they synced wrote two sales and two bank entries with random ids. A merge goes by ids, so it kept both, and the money counted twice (BUG-130). Openings have had such ids since BUG-03.

### What changed in stored data

- New records only, in fields that are there already:
  - the closing sale of a deposit: `settled-<deposit>`, also for the sale added to a deposit that was settled before sales were recorded
  - the bank entry of a payout, and the entry for the rest of a renewal: `payout-<deposit>`
  - the new deposits of a renewal: `renewed-<hash of the old deposit's id>-1`, `-2` and so on, in the order they were typed. A hash, as the id itself would get longer with every renewal.
  - their first entries: `opening-<new deposit>` and, for a deposit that pays its interest out, `value-<new deposit>`
- When a record has that id already, or the deletion list has it at a time that this device's clock hasn't reached, the new record gets a random id, as before.
- A payout linked to an entry that is there already, or to an imported row, leaves that entry's id as it is.
- Balance corrections go on having random ids: two people can each have a reason for one.
- The deletion list works as before. Recording a payout again after it was deleted takes its id off the list.
- No schema version change.

### Migration path

None. Records that are there keep their ids, and a payout that is stored twice stays so until one is deleted.

### What an older copy of the app does with the new data

The code of v1.1.0 and v1.2.0 was run on data that this version wrote:

- They load it, find the closing sale of a paid out and of a renewed deposit, and show the same balances and values.
- They go on making random ids. When such a device records the same payout too, its merge keeps both without a word. A merge on this version keeps both as well, but says so.
- For a deleted payout their merge suggests the same as this version's.

### Known limits

- After a payout was deleted, recorded again and synced, a device that knows of the deletion asks before it loads it, as for any deleted record that comes back.
- Two devices each recorded a payout, and one deleted its own before they synced: the merge suggests to delete the other one's as well (see BUG-130, "Left").
- A new deposit that only one device has is kept when the other device's payout is chosen, or its renewal into another number of deposits, and so are two corrections of one account and day. The merge says so while its choices leave the money there twice.

## 2026-12: Values after a payment, rates of a wrong date, and open forms (no format change)

None of the three converts anything, and no account balance changes. Old and new code gave the same movements and payouts in 4.3 million comparisons on random records.

Exchange rates (BUG-136), on this device only: with a date that is behind, rates that come by themselves don't replace the row of the day the device believes, and aren't added before a row of a later day. With the right date they are stored as before. The rows look as before, and an older version reads them. A device that has a row of a day after today, from a date that was ahead once, stops using it at the update: totals in other currencies change there at once, to the rates of the newest day up to today (a row of tomorrow goes on counting while there is none of today). Entries keep the rate they were saved with.

A dividend after a value (BUG-131): such a holding shows its value again, so at the update the net worth of somebody who has one goes up by it. No record changes. 1.1.0 and 1.2.0 go on showing such a holding without a value, so net worth differs between a device on this version and one on an older version until both are updated. A price refresh on this version also saves a price where an older one skipped the holding, because of a payment dated later. A price refresh on an older device can still write a price over a value typed the same day when a dividend came after it, and that price then syncs.

The yearly return of an investment (BUG-176) goes up to today, and not to the day of its last value. So at the update it changes for an investment whose value is old. 1.1.0 and 1.2.0 go on showing the old figure from the same records, or a dash when a payment came in after the value or when the only value is from the day of the purchase. It is a dash with fewer than 30 days between the purchase and today (or the last payment, once it is sold), and above 1,000% a year, and so is the blended return, where 1.1.0 and 1.2.0 can show a figure. The order of the list by return follows it. Nothing else goes by it: the value, the gain and net worth are the same.

The offline copy (BUG-142): the cache has the same name and the same addresses, so a rollback to 1.1.0 or 1.2.0 works with what this version kept, and this version with what they kept. Tried in a browser in both directions.

An open form (BUG-137) and cleared data (BUG-140):

- BUG-137: in a tab or on a device with an older version, an open form still saves its old copy over a newer change. The new version notices such a change like any other: older copies count their writes the same way, and the comparison goes by what the record holds, not by its edit time.
- BUG-140: an older copy still tells the person to reload when its data was cleared. A backup made from memory by the new version is an ordinary backup file, which older copies restore.

A note that this browser had data (BUG-150), on this device only and never in a backup or in Drive: `pf-had-data-v1` in `localStorage`, for example `{"drive":1,"lost":0}`. `drive` says whether a folder is connected. `lost` is 1 from a start that found no database until there is data again. Nothing is converted, and the database is as it was. A missing note, or one that isn't JSON, means that nothing was lost. Other damage, for example `1` or `[]`, still counts as a note, without a folder. Each is written anew at the next start with data.

- 1.1.0 and 1.2.0 write no note and ignore it. After an update from them the note is there from the first start on, and nothing is said to be lost.
- An older copy that starts after the browser lost the database says nothing, as before, and makes a new one. An update after that can't tell that something was lost, and the note goes.
- After a rollback the older copy shows its usual empty app where this version said that the data is lost. Data that comes back there, or is typed there, puts the note right at the next start of this version.

## 2026-12: Amounts that the app works out once from a rate (no new field)

### Why

Exchange rates belong to the device. A figure that each device works out with its own differs from one to the other, and where the app saved the result, two devices corrected each other without end (BUG-162). So where a rate decides an amount that is stored, one device works it out, saves it, and the others take it over.

### What changed in stored data

- A transfer from an account in another currency into a card with automatic payments gets `transferToAmount` when it has none (BUG-162). Written with the card's payment, or by a merge. Only those transfers.
- It is marked as written by the app (`author`: "app", the time, and the time of the person's last edit), so it never wins over an edit made elsewhere. Two such copies of one transfer, or one beside the transfer it was made from, are no question in a merge: the one that says what arrived counts, and of two the one written later. When only the earlier one says it, the merge writes the amount into the later one, with a time one millisecond after it.
- A row of a file is marked as written by the app too, so two devices that imported one file have two such copies of each row. When they had its account in two currencies, the merge keeps the copy in the currency that the account has after it (BUG-154). The number is the same on both.

No other amount and no other currency is changed: an entry whose account got another currency on another device keeps both, as in 1.2.0, and is named.

### Migration path

Nothing is converted at the update. The transfers into a card get their amount at the first look at the card's payments, on the first device that has a rate. Balances: such a transfer brings the card what it did a moment before on that device, by the rate of its own day. The card's recorded payment was worked out by today's rate, so it can change once.

### What an older copy of the app does with the new data

1.1.0 and 1.2.0 have the field and count it the same way: tried with both, each in one folder with this version, both orders, and both devices writing at the same time. After that the records and the balances are the same on both, and nothing is sent again.

- When the older copy has the transfer as it was before, its merge asks about it, with the copy that says what arrived chosen.
- Two older copies go on correcting each other's card payment until one device with this version saved what arrived.
- With one device on this version and two older ones, a merge can ask about such a transfer again and again: when one on 1.2.0 edited it, the other older one deleted it after that, and this version saved what arrived after the deletion. Picking the other answer once ends it.

## 2026-12: A restore gives what it changes back a new edit time, and a typed value a note (no new field)

### Why

A restore put a record back as it was in the backup, with its edit time from then. The other device's copy was the newer one, so its merge took the restore back, but only for the records that were changed and not for those that were removed: a deposit's payout was gone and the deposit still ended (BUG-155).

### What changed in stored data

- Only at a restore from a backup, and only on records that are there with other content and an edit time that isn't earlier than the backup's: `updatedAt` on an entry, `editedAt` on the other kinds, is the time of the restore. When the copy that was there has a later time, by up to a day, it is a millisecond after that. A time further ahead counts as none.
- When only the app had changed the record since the backup, `author` says so in the form that is in use since 1.2.0 (`app <time> <last edit>`), so a person's later edit on another device still counts for more. Except on a value that gets the note below: that one reads as a person's edit. A value typed for what a sale left gets there, when an import took it out and undoing that import put it back after the backup: it then has the time just after that undo.
- When the content is the same and the copy that was there has a later time, by up to a day past this device's clock, that time stays. On a value that gets the note below it is a millisecond later, so that the copy with the note is the one that a merge keeps.
- Automatic card payments are as in the backup, and so are fetched prices and wallet values, unless a person typed over them since.
- New in `author`, on a value of a holding: `restored <new edit time> <edit time in the backup>`, without the second time when it had none. On every value that a restore gives another edit time than it had in the backup: one that it changes back or brings back, a fetched one included, and one that says the same but was saved again since. Not on one that was only fetched again. It takes 70 bytes, or 45 without the second time, as on a fetched price: some 49 kB before packing for an investment that comes back with three years of them, one a day. The figures of the holding go by the second time, as the value says nothing about a trade that was entered after it. The merge goes by the first, which is also in `editedAt`. The note counts only while it names the time that is in `editedAt`, so not once the value was saved again.
- No schema version change. Every balance and value after a restore is the one that the backup had. One changes with this: a typed value that was deleted after the backup, on an investment with a purchase entered after that value. It had no value in the backup and showed the typed one after a restore. Now it has none, as in the backup.

### Migration path

None. A deposit that lost its payout this way before is put right by hand, or by restoring the backup again.

### What an older copy of the app does with the new data

The merge code of v1.1.0 and v1.2.0 was run on data that this version restored: a payout, a renewal, an opening balance, an entry that both had changed, and one that only the app had changed. Both start on the restored copy, and suggest to delete what the restore removed, as this version does.

- v1.1.0 doesn't read what `author` says. It takes a restored record that only the app had changed for the newer one, also over an edit that it made itself before the restore. It asks.
- Neither reads the note on a typed value (`restored ...`), and both keep it. Their merge starts on the restored value, and takes it for one that was typed at its new edit time. So where this version says that the value no longer counts, they show it: 1,000 that was typed for 10 units, for the 15 that there are now. That is on the device with the old version only, until a value is typed again or the app is updated.
- A backup that is restored on a device with v1.1.0 or v1.2.0 has the old times, so the merge elsewhere starts on the other copy as before, on this version too.

## 2026-12: A price with nothing left to price, the undo of an import, and the columns of a file (no format change)

Nothing is converted, no field is new, and no account balance changes, with one exception: a fixed deposit that is paid out by itself at maturity and has a live price but no starting position or purchase any more. Its payout was worked out from that price and is no longer made. Net worth goes down at the update for those affected.

An investment whose last buy was taken out by hand or by an undo (BUG-160): the last live price stays in its history, but its amount doesn't count any more, as it was for units that are gone. The investment has no value until there is a buy, an opening or a typed value again. Old and new code gave the same figures for 900,000 random histories but for these. 1.1.0 and 1.2.0 go on counting the old amount, from the same records, so net worth differs between a device on this version and one on an older version until both are updated. In a merge none of this is a difference.

The undo of an import that two devices made (BUG-157) takes out the investments, accounts, people and categories that it created on either device. 1.1.0 and 1.2.0 leave them there when the undo is done on the device whose copies the merge didn't keep, and say that they were changed. Their deletion by this version reaches older copies like any other.

A bank file whose date column has a name that the app doesn't know (BUG-158): this version finds more of its columns than 1.1.0 and 1.2.0 do. The id of an imported row is made from its category and note too. So when the same file is imported on this version and on an older one, both offline, its rows can be there twice after the two are combined. Settings lists such pairs under "Doubles from imports", unless the older version took another column for the note or the amount. A device that has the rows already asks about them at the import, and one that remembers this bank's columns goes on using those.

## 2026-12: Recurring expenses and income (a new collection, once there is a rule)

### Why

Rent, salary and subscriptions were typed in again each time (B21, step 2). A rule says once what is paid, how often and from which account, and the app adds an ordinary entry for each due date.

### What changed in stored data

- New collection `recurring` (`RecurringRule` in `model/types.ts`), about 0.4 KB a rule and 0.2 KB more for each new price. It is in snapshots and backups like accounts are, with edit times and remembered deletions.
- On the device the database stays at version 3 and gets no new object store. The rules are rows of the object store `settings`, beside the row `app`. Their ids start with `recurring:`, so they sort after it. The storage layer shows the two as separate collections (`CollectionSpec.within`).
- A snapshot or backup with a rule says `schemaVersion` 5. Without one it has no key `recurring`, and is what 1.3.0 writes: the same keys and the same `schemaVersion`.
- An entry that the app adds for a rule has the id `<id of the rule>:<due date>`, so two devices that add one payment have one entry. It is written as the app's own (`author`: "app", the time), and so is each change to it that follows from the rule. A person's edit wins over it.
- `RecurringRule.settled`: by due date, what is known of a payment: the id of the entry that is this payment already, "" for one that was deleted, or the id of the payment itself when a person said that a similar entry is another one. The app doesn't ask about it again then, on any device.
- `RecurringRule.resettled`: by due date, how often `settled` was said, from the second time on. A second "No, keep both", about an entry that came later, counts too, though `settled` stays as it is. So two of them on one device count for more than one "Yes, the same" on another. It can be there for a day that `settled` says nothing of: then the last word was taken back, by the undo of an import that had taken the payment out, or by a restored backup from before the answer. Nobody has answered then, so the app asks again when a similar entry is there.
- A merge joins both devices' `settled` without a question. "" counts for more than an entry, then what was said later (`resettled`), then the other entry when it is there, as the payment itself was taken out for it.
- `Deletion.undone` is also on a payment that a restore took away. Nobody deleted that one by itself, so it is added again when a rule has it due again, as after a merge that brings the rule back. A payment that the restored rule has due anyway isn't noted at all. It is also on a payment that went because another entry is that payment: the person kept the payment and deleted nothing, so it is due again once the other entry goes with the undo of its import or with a restore. When a person had changed it, the restore writes it as the rule has it, so another device with the changed one asks, and starts on the restored one. An entry of the person's own that a rule names as its payment gets it too when a restore takes it away, so that payment is due again.
- A payment that comes back with a restore, and that no person had changed or deleted by itself, stays the app's: a new price or a stop still reaches it.
- A backup or snapshot with a damaged rule is refused like one with other damaged records, and each field of a rule is checked (`model/rule-shape.ts`): one damaged field would stop every screen. In the browser's own storage such a rule isn't shown. It stays where it is, also after a merge, a loaded snapshot, a restored backup and Undo merge, and nothing on the screen says so. This version leaves it out of what it sends and out of backups (BUG-192). It goes when it was deleted on another device after its last change, or when the incoming data has the same rule with a later change. A backup's own rule always takes its place.
- The copy for Undo merge (`pf-merge-undo`) always has the key `recurring`, an empty list when there was no rule. A copy without the key was kept by 1.3.0 or an older version (BUG-185).
- What a deletion of a payment means in a merge goes by the rule and not by the times of the two, as long as nobody edited the copy that is left: a device with a wrong date writes too early payments with a wrong time as well. It holds when the payment was due when it was deleted, or isn't due by both copies of the rule. Otherwise the payment is another one than what was deleted, and stays without a question.

### Migration path

Nothing is converted. The first rule that is saved writes the first row, and the next snapshot has it. The other devices need this version by then.

### What an older copy of the app does with the new data

Run with the code of 1.1.0, 1.2.0 and 1.3.0, on data that this version wrote.

- **1.2.0 and 1.3.0, a snapshot or backup with a rule:** refused with "made by a newer version of the app ... update the app on this device first". Nothing is loaded, and nothing is sent over it. Until then such a device keeps its own data and can't sync.
- **A `settled` that names the payment itself, and a `resettled` for a day without `settled`,** change nothing for any of them: 1.2.0 and 1.3.0 refuse the snapshot all the same, 1.1.0 and 1.3.0 show both entries. When the payment is deleted there, this version notes it as deleted and asks nothing.
- **1.1.0, a snapshot with a rule:** never loaded by itself, as its version is higher. When the person loads or merges it, the entries come in and the rule doesn't. What it sends has no rules.
- **This version, after such a snapshot:** it lacks a rule that is here and that nobody deleted, so it isn't loaded by itself either. The merge keeps the rule, asks nothing about it, and the next snapshot has it again. A payment that was deleted there stays deleted, and the rule notes it.
- **1.3.0 in the same browser, after a rule was saved here** (a second tab, or going back a version): it opens, reads its settings and shows the payments as ordinary entries. It adds no new ones. An edit, a delete, a backup, a restore of a backup without rules, a sync, a merge and Undo merge work. The rules stay in their place through all of these. Its backups and snapshots have no rules.
- **1.3.0 merges and this version undoes it, in the same browser:** the entries and the list of deletions go back to before the merge, and the rules stay as they are (BUG-185). None of them can be newer than that merge: a rule that is saved here while the review is open there stops the merge, and one saved after it ends the offer to undo. The same for 1.1.0 and 1.2.0.
- **This version merges and 1.3.0 undoes it, in the same browser:** the entries and the list of deletions go back, but the rules stay as the merge left them, with their answers. A rule that the merge brought in or changed stays so, and one that it deleted stays deleted. The merge is offered again, and after it all is as the merge had it the first time. Until then this version adds or corrects the payments by those rules, and asks about a payment that is back and was deleted or answered with "Yes, the same" on the other device.
- **This version again after that:** the rule is as it was. A payment that was deleted there isn't added again. What fell due meanwhile is added. After a restore there, the payments that it took out count as deleted. When 1.3.0 syncs before the answer "Yes, the same" was sent, the other device doesn't hear of it: it has both entries meanwhile, and doesn't ask when the rule has a new price by then. Once this version syncs in that browser again, the answer counts on both.

### Known limits

- 1.3.0 in the same browser doesn't know that a rule uses an account, a person or a category. When it deletes an account that only a rule uses, this version names the rule and says that the account is gone, and adds nothing until the rule has another one.
- Of two devices that both change one rule, the merge asks for the whole rule and not for each price.
- A merge can keep a rule that another device removed by a restore, when the app noted a deleted payment in it since. The dialog says that nobody changed it by hand, and offers Delete.
- A device whose date is ahead adds payments too early. They are dated right, and the other devices ask about them. A payment that a person deletes while the date is weeks ahead, and not by the question about it, is taken for deleted, and isn't added when it is due. Answered through the question once the date is right, it is added on its day. Otherwise it is added by hand.
- After a price rise the bank's file has another amount than the payment that the app added, so the import can't tell that the two are one. Its review names each payment that the file should have and doesn't, with a row that has its name or its amount when there is one, and what to do first. It is only said: nothing is stored or blocked, and with the import done all the same both count until a person says under Transactions that they are one. Not named: a payment due in the last 4 days of the file unless a row has its name, one that a file confirmed before, and one that a person said is a payment of its own unless a new row has its name.
- The payments that a file should have start where the last imported file of that account ended, less 4 days, and at most 31 days before the file's first row. After a gap of more than a month between two files the older ones aren't named, and neither are those of the last 4 days when no further file comes.
- The import asks whether a row is a payment when the amount is the same and the two are up to 10 days apart, before or after, with the rule's name or without it. For a rule of every week it is 4 days before and 6 after. A row further off, or with another amount and not the name, is a new entry and counts beside the payment. One of the same amount up to 15 days away is named in the review when the payment is there by then and was due more than 4 days before the file's last row, and, in the first file of an account, not before its first row. Left out there, it counts as the payment, and nothing more is said of it, also when it was something else. When the payment is only added after the import, nothing is said of such a row.
- When a person said that an entry typed by hand is the payment, a file's row is compared with the day of that entry and not with the due date: up to 10 days away, and for a rule of every week 4 days before and 6 after. Further off, both count. When another device had read the file before the two were combined, or the file was read while the question about the two was still open, both count as well and nobody is asked: "Doubles from imports" in Settings lists the two when they are up to 4 days apart.
- Two rules of one amount, and rows without their names: the import can ask about each row with the other rule's payment. "The same" for both is right for the money. "Different" for both leaves both rows beside both payments, and the review names them. The same can happen when the row of the first one came with last month's file.
- An entry typed by hand in words that don't have the rule's name is asked about up to 4 days from the due date (3 for a rule of every week). Further off, or with another amount, also after a new price, the payment is added beside it without a question.
- After a payment was deleted on one device and changed on another, and a merge kept it, "No, keep both" for it is asked again after each sync (BUG-184). Both count, as was said.
- A weekly payment that was typed a day or two early, and that the bank then books 6 days late, can count twice when the days of its neighbours are off as well.
- Of two entries that look like one payment only one is asked about. After "No, keep both", or "a different payment" in an import, the other one isn't, and both count. One that a person types after that answer is asked about since BUG-187 was fixed, until the rule is changed or another question about it is answered under Transactions. And while Transactions still asks about one entry, "a different payment" about a row in an import isn't stored: when the app is closed before that is answered, it can ask about the row once more.
- In the import's review a row that isn't the entry it was compared with is compared with one more, since BUG-181 and BUG-188 were fixed, and not with a third. With three or more entries and rows of one amount within some days, a truthful answer can still leave one that counts twice.
- An entry typed by hand with another amount than the bank took, and said to be the payment that a file had confirmed, stays with its own amount, as the question says. Nothing says that the bank took the other amount (BUG-183).
- Two devices that settle one double in opposite ways before they sync: with "Yes, the same" on one and the other entry deleted on the other, both go, and the merge lists both. With "the same" in the review of a file on one and "different" on the other, both count.
- An answer given on one device while another one restores a backup from before it is asked for once more. When the backup is from before the other entry as well, "Yes, the same" took the payment out and the restore took the other entry out. Both go then, and the merge lists both.
- A payment that a person had corrected, and that went for a file's row, comes back with the undo of that import as the rule has it, not with the corrected amount. When the same file is read again, its row comes in beside it, and Transactions asks about the two.
- A payment that a person had deleted or changed, and that a restore brings back, counts as that person's from then on, so a new price or a stop doesn't change it. The restore has to win over another device's copy.
- A payment that was deleted with a clock that was ahead of the right time comes back when only the list of deletions knows of it and not the rule, as the time noted there is still to come: after a deletion in 1.3.0, or when a restore took the rule away and a merge brings it back. The same goes for a merge on a device whose clock is behind.
- The form asks when a payment that it adds or changes was due by the day the account's balance was last corrected, or changes what auto-pay took by then from the account that pays a card (BUG-186). Nothing asks about a new price for payments from before the opening balance of the account they are on, or about moving them away from it, nor when a correction and a payment come together in a merge: a balance that was corrected on one device, and a payment from before that day that was added or changed on another.
- Two recurring payments of one amount can ask about the same entry. "Yes, the same" for one then adds the other at once. When the account's balance was corrected after both days, that payment counts twice, and the answer doesn't say so.
- With a folder in Drive the app adds what fell due once it has looked there: at most half a minute after it was opened, and not while a review of another device's data is open or, for a minute at most, about to be. "Correct the balance" waits for the account's recurring payments that were due by its date (BUG-186). It doesn't wait for a card's automatic payment, and neither did earlier releases. When only that is still to come, the account that pays the card shows its balance without it, and a correction recorded in that time counts it twice. The same goes for a correction of the card itself.
- An entry "for reporting only" is never compared with a payment, as it moves no money. Both are in the reports then, and spending has it twice. The balance is right (BUG-189).
- A rule that can't be added at the moment still counts in the total "a month" (BUG-190).
- A file that somebody changed by hand can have a rule with a first day as early as 1970. A weekly one adds 2,974 entries (BUG-191). A rule with an id that the storage can't hold stops a restore with a general message, and nothing is changed (BUG-193).
- Two categories that are merged in a tab that hasn't heard yet of a rule which another tab just added: the rule can keep the category that is gone. An entry that was just added can too, in earlier releases as well (BUG-194).
- After an import is undone, a row of which was called another payment than the app's, the rule still says so. The next import asks again, Transactions doesn't.

## 2026-12: What a merge keeps is marked as written by the app (no new field)

### Why

A merge gave a record that it kept against a deletion the time of the merge, as if a person had edited it then. An older name could win over a newer one with that (BUG-148). And it left the time alone when it kept the copy that was written earlier, so three devices could go round without end (BUG-174).

### What changed in stored data

- `author` can be `app <time> <last edit>`, the form in use since 1.2.0, on two more kinds of record: one that a merge or a loaded snapshot kept against a deletion (but for the typed ones below), with a time after that deletion, and one that a merge or a restore kept though the other copy was written later, with the time a millisecond after that copy's, or of the restore when that is later. `updatedAt` or `editedAt` is that time. About 65 bytes on a record that had no `author`, and 78 on one that had no edit time either. Without the last edit when there was none.
- `<last edit>` on such a record also says when it had been written before it was kept, as its later time must not count for more than what the app made of the same edit, like the undo of an import. After the three digits of the milliseconds comes a `0`. Nothing more on a person's own save, and the time is a millisecond early: `10:00:00.000Z` becomes `09:59:59.9990Z`. Five more digits on one that the app had made, with the exact time. They say how long after the edit that was, in milliseconds: how many digits were cut off at the end, and the four that are left. `10:00:00.000033600Z` is 3,600,000 of them, an hour. More than nine digits in all would make Chrome read another time. What writes the record again writes the exact time with three digits. That is one byte of the 65, or 6 more on a record that had an `app` note already.
- A third time can follow, only on a value of a holding that a restore had given a note (`restored ...`): the time that the value had in the backup, or `-` when it had none. The figures go by it. About 20 bytes more than that note.
- An entry of a person's own that is kept only for a row of a file is still written as `app <time> <the same time>`, as since 1.2.0. That text is how 1.2.0 to 1.5.0 know it, and delete it once the row is an entry itself. It keeps that time when a merge keeps it over a copy that was written later, and a copy that a person picks over it keeps its own. An imported row that is kept for its file has the last edit in it, as the others.
- An entry or a trade that a person typed, and a payment of a recurring rule, gets only a new `updatedAt` or `editedAt` when a merge or a loaded snapshot keeps it, and its `author` stays, so it counts as edited then. As before. A typed value of an investment is written as the first point says.
- `author` goes when a person saves an account, a person, a category, a recurring payment, an investment or one of its entries. It named an earlier time, so it had no meaning any more.
- No schema version change, and nothing is converted.

### Migration path

None.

### What an older copy of the app does with the new data

- 1.2.0 to 1.5.0 read `app <time> <last edit>` in a merge, whatever the number of digits. The millisecond makes them take what the app made of the same edit for the newer one, as this version does. What they make of a kept record themselves has the earlier time. This version takes two copies whose edits are exactly a millisecond apart for two of one edit. With a third time they take it for an edit made at the time that is in `editedAt`.
- For the figures of an investment, 1.2.0 to 1.5.0 take a typed value as typed at the time in `editedAt`. So they can show a value where this version shows a dash: when a purchase or sale was entered before the merge wrote the value again. That is on the device with the old version only, until it is updated.
- Two copies that say the same, of which a merge kept one: 1.2.0 to 1.5.0 take the one without the note, as its edit is a millisecond later. So the later time is gone again there, and with it what it was for, until that device is updated. A name, an account, an investment, a recurring rule, a typed value or a row of a file that somebody chose to keep can then be suggested for deletion once more.
- A kept copy that the app had made has the exact time of the edit. When the app made something else of the same edit after that, 1.2.0 to 1.5.0 go by the later time and take the kept one. This version takes the other one.
- Two copies of a transfer whose arrived amounts differ, as each device worked them out, and of which a merge here kept one: 1.5.0 can take the amount of the kept one, or ask. This version takes the one that was worked out last, and asks nothing.
- 1.1.0 doesn't read `author`, and goes by the later time: what a merge here kept wins there over an edit made meanwhile, as before. It asks.
- An older version writes what it keeps as before. Where it does the merge, both bugs can still show, and so can an undone import that comes back.
