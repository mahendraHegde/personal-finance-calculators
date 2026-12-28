// Central place for tunable app constants — keep "magic numbers" here rather
// than scattered across the code so they're easy to find and adjust.

/** Drive sync */
export const SYNC = {
  /** Max snapshot files to retain per shared folder. After a successful push we
   *  prune older ones (by version) beyond this, so the folder doesn't grow
   *  unbounded over many sessions. The current session file is always kept. */
  SNAPSHOT_KEEP: 1000,
  /** Max keyring files (envelope encryption) to retain per folder. Keyrings are
   *  tiny (~300 B) and only a password change writes a new one. We keep MANY so a
   *  device that's been offline across several password changes and holds no DEK
   *  can still find a keyring it can unwrap (an older keyring wraps the same
   *  invariant DEK) — i.e. it bounds the "straggler lockout" window to this many
   *  password changes. The latest keyring is never pruned. */
  KEYRING_KEEP: 20,
  /** Debounce between an edit and the autosave push. */
  AUTOSAVE_DEBOUNCE_MS: 4000,
  /** Backoff before retrying a push that failed transiently. */
  AUTOSAVE_RETRY_MS: 30_000,
  /** The longest wait between two tries while the person's Google Drive is full. Each wait is twice
   *  the one before, as a try sends the whole file and only the person can make room. */
  FULL_RETRY_MAX_MS: 5 * 60_000,
  /** How long the app has to be out of sight (another app or tab in front, or the screen off)
   *  before it looks at the shared folder again when it comes back, as it does on start. */
  RETURN_LOOK_AFTER_MS: 10 * 60 * 1000,
} as const;

/** FX rates */
export const FX = {
  /** Refresh live FX at most this often (lazy, on load + hourly while open). */
  REFRESH_INTERVAL_MS: 60 * 60 * 1000,
} as const;

/** UI */
export const UI = {
  /** Max rows rendered per section in the snapshot diff (keeps the DOM bounded
   *  on very large diffs; the rest show as "+N more"). */
  DIFF_ROW_CAP: 50,
  /** A fixed deposit maturing within this many days is flagged "maturing soon"
   *  (the "· in N days" note on its card + the Dashboard banner). */
  FD_MATURITY_SOON_DAYS: 30,
} as const;

/** Prices and values of holdings (B11) */
export const PRICES = {
  /** The app refreshes prices by itself when it opens and no refresh, on any device, has run for
   *  this many days. The Refresh prices button works as before. */
  AUTO_REFRESH_DAYS: 30,
  /** A value from a live price or a wallet is marked old after this many days. */
  LIVE_OLD_DAYS: 7,
  /** A value typed by hand is marked old after this many days. */
  TYPED_OLD_DAYS: 90,
} as const;
