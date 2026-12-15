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
snapshots contain the same data). The primary control remains **preventing XSS** (strict CSP,
React escaping, no `dangerouslySetInnerHTML`, minimal dependencies); key storage is
secondary defense-in-depth. Given the intended use (a family's own shared folder, no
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
  pre-selects the newer one, otherwise this device's, as before. `editedAt` joins `updatedAt` and
  `author` as bookkeeping: a copy that differs only there is the same copy, in the merge and in
  the pull review (which now ignores all three).

### Migration path

None. Records saved before have no stamp and behave as before until a current copy saves them.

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
- It doesn't count `editedAt` as bookkeeping. Two copies that differ only in it (saved without a
  change on a current copy) show there as one conflict on "edited at", and as a changed record in
  its pull review. Either choice keeps the same content.

### Known limits

- The stamp is the device's own clock. A device whose clock is wrong can win or lose the
  pre-selection wrongly, as with transactions.
- One stamp covers the whole record: two devices that edit different fields of one record still
  get one conflict, pre-selected to the newer whole copy. The merge dialog shows both and the
  user can choose.
- A record last edited on an older copy carries the time of its last save on a current copy.
  With three devices, a current copy's edit made between those two times can be pre-selected
  over the older copy's later edit. The dialog still shows both copies.
- A value written by a price or wallet refresh carries no stamp, so a conflict over it starts on
  this device's copy, as before.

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
  statement. The totals are the same.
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
  device moves to another folder, since it describes that folder's data. A list learned from
  another device's snapshot is taken only for those same collections.
- A snapshot this device publishes carries that list as `deletions`, next to `incorporated`, left
  out when empty. Backups don't carry it and a restore never reads it.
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
  clock ran ahead), so the device that deleted it loads it back without asking again.
- The same goes for a record that a restore or a confirmed load brings back over this device's own
  deletion: bringing it back is the later decision, so the next merge suggests keeping it instead
  of deleting it again.
- Start-up no longer loads by itself a snapshot that brings back a record this device deleted and
  nobody changed since: it asks. The review says how many and offers Merge, which suggests keeping
  them deleted.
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
- More than 3,000 deletions (an import of thousands of rows undone at once) keeps only the newest.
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
