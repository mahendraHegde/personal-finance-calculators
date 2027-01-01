// Tests for the service layer added in phases 5–6: crypto vault + codec, FX
// parsing/rebase, and the generic sync engine (with an in-memory provider).

import {
  decryptBytes,
  deriveKey,
  encryptBytes,
  encryptJson,
  decryptJson,
  generateDek,
  newSalt,
  unwrapDek,
  wrapDek,
} from "../src/lib/crypto/vault";
import {
  createDekCodec,
  createEncryptedCodec,
  createPlainCodec,
  encodeBackup,
  encryptedFormat,
  isEncryptedFile,
  readEmbeddedKeyring,
} from "../src/lib/crypto/codec";
import {
  encodeKeyring,
  isKeyringFile,
  KEYRING_FORMAT,
  parseKeyring,
  validateKeyring,
} from "../src/lib/crypto/keyring";
import { parseErApi, withOverrides } from "../src/lib/fx/fx-service";
import { rebase } from "../src/lib/money/currency";
import { SyncEngine, snapshotName } from "../src/lib/sync/engine";
import { latestSnapshot, type SnapshotMeta, type SyncProvider } from "../src/lib/sync/types";
import { done, eq, near, ok, section } from "./_harness";
import { timeoutSignal } from "../src/lib/util/timeout-signal";
import { FETCH_TIMEOUT_MS } from "../src/lib/util/http";
import { createPacer } from "../src/lib/util/pacer";
import { createSerial } from "../src/lib/util/serial";
import { createLatestOnly } from "../src/lib/util/latest";
import {
  clusterPairs,
  fetchMissingRates,
  mergeCaches,
  loadRateCache,
  isPaused,
  MAX_REQUESTS,
  nextRetryAt,
  pickRates,
  planFetchStart,
  rateCount,
  REQUEST_GAP_MS,
  RETRY_FAILED_MS,
  saveRateCache,
  stillWanted,
  whenNoOtherTabFetches,
  type FetchLocks,
  type RateHistoryCache,
} from "../src/features/portfolio/services/fx-history-service";

// ---------------------------------------------------------------------------
section("[vault] encrypt → decrypt round trip");
{
  const kdf = newSalt();
  const key = await deriveKey("correct horse battery staple", kdf);
  const blob = await encryptJson(key, { secret: 42, name: "priya" });
  const back = await decryptJson<{ secret: number; name: string }>(key, blob);
  eq(back.secret, 42, "decrypts number");
  eq(back.name, "priya", "decrypts string");
  ok(blob.ciphertext.length > 0 && blob.iv.length > 0, "produces iv + ciphertext");
}

section("[vault] wrong passphrase fails to decrypt");
{
  const kdf = newSalt();
  const key = await deriveKey("right", kdf);
  const wrong = await deriveKey("wrong", kdf);
  const blob = await encryptJson(key, { x: 1 });
  let threw = false;
  try {
    await decryptJson(wrong, blob);
  } catch {
    threw = true;
  }
  ok(threw, "wrong key cannot decrypt");
}

// ---------------------------------------------------------------------------
section("[codec] encrypted .pfdb round trip + tamper/salt checks");
{
  const kdf = newSalt();
  const key = await deriveKey("pass", kdf);
  const codec = createEncryptedCodec<{ v: number }>(key, kdf);
  const bytes = await codec.encode({ v: 7 });
  ok(isEncryptedFile(bytes), "isEncryptedFile detects encrypted file");
  const back = await codec.decode(bytes);
  eq(back.v, 7, "decodes value");

  const otherKdf = newSalt();
  const otherCodec = createEncryptedCodec<{ v: number }>(await deriveKey("pass", otherKdf), otherKdf);
  let threw = false;
  try {
    await otherCodec.decode(bytes);
  } catch {
    threw = true;
  }
  ok(threw, "different salt rejects the file");
}

section("[codec] plain codec round trip");
{
  const codec = createPlainCodec<{ a: string }>();
  const bytes = await codec.encode({ a: "hi" });
  ok(!isEncryptedFile(bytes), "plain file not flagged encrypted");
  eq((await codec.decode(bytes)).a, "hi", "plain decode");
}

// ---------------------------------------------------------------------------
section("[fx] parse + overrides + rebase");
{
  const fx = parseErApi({ result: "success", base_code: "USD", rates: { USD: 1, INR: 80, CLP: 950 } });
  eq(fx.base, "USD", "base USD");
  eq(fx.rates.INR, 80, "INR rate parsed");
  eq(parseErApi({ result: "success", time_last_update_unix: 1797292952, rates: { USD: 1 } }).madeAt, 1797292952, "and the time the service made them");
  const madeAt = ["1797292952", null, 0, {}, undefined].map((time_last_update_unix) => parseErApi({ result: "success", time_last_update_unix, rates: { USD: 1 } }).madeAt);
  ok(madeAt.every((t) => t === undefined), "a time that is none counts as not given");

  let threw = false;
  try {
    parseErApi({ result: "error" });
  } catch {
    threw = true;
  }
  ok(threw, "error payload throws");

  // BUG-147. JSON has no Infinity, but 1e999 is read as one.
  const odd = JSON.parse('{"result":"success","rates":{"USD":1,"INR":80,"EUR":0,"GBP":-0.5,"SGD":null,"THB":"33","CLP":1e999,"AED":{}}}');
  eq(JSON.stringify(parseErApi(odd).rates), '{"USD":1,"INR":80}', "only a finite number above 0 is a rate");
  const refused = (json: unknown): boolean => {
    try {
      parseErApi(json);
      return false;
    } catch {
      return true;
    }
  };
  const ok1 = { result: "success", base_code: "USD" };
  ok(refused({ ...ok1, rates: {} }) && refused({ ...ok1, rates: { INR: 0 } }) && refused({ ...ok1, rates: [] }) && refused({ ...ok1, rates: "none" }) && refused(null), "an answer without any rate is refused as a whole");
  ok(refused({ ...ok1, base_code: "EUR", rates: { EUR: 1, INR: 96 } }), "and one for another currency than the dollar");
  ok(refused({ ...ok1, rates: { USD: 1.17, EUR: 1, INR: 96 } }), "and one that says dollar, where a dollar isn't 1 dollar: every rate in it is off");
  ok(!refused({ ...ok1, rates: { INR: 80 } }), "the dollar itself may be left out");

  const over = withOverrides(fx, { INR: 83 });
  eq(over.rates.INR, 83, "override applied");
  eq(over.rates.CLP, 950, "non-overridden kept");

  const inInr = rebase(fx, "INR");
  eq(inInr.base, "INR", "rebased to INR");
  near(inInr.rates.USD, 1 / 80, 1e-9, "USD per INR = 1/80");
  near(inInr.rates.CLP, 950 / 80, 1e-9, "CLP per INR = 950/80");
}

// ---------------------------------------------------------------------------
section("[sync] latestSnapshot picks highest version");
{
  const metas: SnapshotMeta[] = [
    { id: "a", name: "pf-1", version: 3, author: "", deviceId: "", savedAt: "", schemaVersion: 1 },
    { id: "b", name: "pf-2", version: 9, author: "", deviceId: "", savedAt: "", schemaVersion: 1 },
    { id: "c", name: "pf-3", version: 5, author: "", deviceId: "", savedAt: "", schemaVersion: 1 },
  ];
  eq(latestSnapshot(metas)?.id, "b", "v9 wins");
  eq(snapshotName("2026-06-28T10:30:00.000Z"), "pf-2026-06-28T10-30-00-000Z.pfdb", "neutral name");
}

section("[sync] latestSnapshot tiebreaks equal versions by savedAt then id");
{
  const m = (id: string, version: number, savedAt: string): SnapshotMeta => ({
    id,
    name: "",
    version,
    author: "",
    deviceId: "",
    savedAt,
    schemaVersion: 1,
  });
  eq(
    latestSnapshot([m("a", 5, "2026-01-01T00:00:00Z"), m("b", 5, "2026-02-01T00:00:00Z"), m("c", 3, "")])?.id,
    "b",
    "equal version → later savedAt wins (deterministic)",
  );
}

section("[sync] engine: create-once-then-update per session, load latest");
{
  // Minimal in-memory provider.
  const files = new Map<string, { meta: SnapshotMeta; bytes: Uint8Array }>();
  let seq = 0;
  const provider: SyncProvider = {
    async list() {
      return [...files.values()].map((f) => f.meta);
    },
    async download(id) {
      return files.get(id)!.bytes;
    },
    async create(meta, data) {
      const id = `f${++seq}`;
      const full = { ...meta, id };
      files.set(id, { meta: full, bytes: data });
      return full;
    },
    async update(id, meta, data) {
      const cur = files.get(id)!;
      files.set(id, { meta: { ...cur.meta, ...meta }, bytes: data });
    },
    async remove(id) {
      files.delete(id);
    },
  };

  interface Doc {
    version: number;
    data: Record<string, never>;
  }
  const engine = new SyncEngine<Doc>({
    provider,
    codec: createPlainCodec<Doc>(),
    versionOf: (d) => d.version,
    author: "me",
    deviceId: "dev1",
    schemaVersion: 1,
  });

  await engine.push({ version: 1, data: {} }, "2026-06-28T00:00:00.000Z", "2026-06-28T00:00:01.000Z");
  await engine.push({ version: 2, data: {} }, "2026-06-28T00:00:00.000Z", "2026-06-28T00:00:05.000Z");
  eq(files.size, 1, "one file per session (updated, not duplicated)");

  const loaded = await engine.loadLatest();
  eq(loaded?.doc.version, 2, "loadLatest returns the updated version");
  eq(loaded?.meta.version, 2, "meta version is 2");
}

section("[engine] prune keeps the newest N and protects the session file");
{
  const files = new Map<string, { meta: SnapshotMeta; bytes: Uint8Array }>();
  let seq = 0;
  const provider: SyncProvider = {
    async list() {
      return [...files.values()].map((f) => f.meta);
    },
    async download(id) {
      return files.get(id)!.bytes;
    },
    async create(meta, data) {
      const id = `f${++seq}`;
      files.set(id, { meta: { ...meta, id }, bytes: data });
      return { ...meta, id };
    },
    async update(id, meta, data) {
      const cur = files.get(id)!;
      files.set(id, { meta: { ...cur.meta, ...meta }, bytes: data });
    },
    async remove(id) {
      files.delete(id);
    },
  };
  // Seed 5 older snapshots (versions 1..5) from prior sessions.
  for (let v = 1; v <= 5; v++) {
    await provider.create(
      { name: `pf-v${v}.pfdb`, version: v, author: "me", deviceId: "dev1", savedAt: `t${v}`, schemaVersion: 1 },
      new Uint8Array(),
    );
  }
  interface Doc {
    version: number;
    data: Record<string, never>;
  }
  const engine = new SyncEngine<Doc>({
    provider,
    codec: createPlainCodec<Doc>(),
    versionOf: (d) => d.version,
    author: "me",
    deviceId: "dev1",
    schemaVersion: 1,
  });
  // This session pushes v6 (its own file).
  await engine.push({ version: 6, data: {} }, "2026-06-28T01:00:00.000Z", "2026-06-28T01:00:00.000Z");
  eq(files.size, 6, "6 files before prune");
  const removed = await engine.prune(3);
  eq(removed, 3, "removed the 3 oldest");
  eq(files.size, 3, "kept 3");
  const versions = [...files.values()].map((f) => f.meta.version).sort((a, b) => a - b);
  eq(versions.join(","), "4,5,6", "kept the newest 3 by version");

  // The current session file is never deleted, even when keep is tiny.
  const removed2 = await engine.prune(1);
  ok(
    [...files.values()].some((f) => f.meta.version === 6),
    "session file (v6) survives an aggressive prune",
  );
  ok(removed2 >= 1, "still prunes the others");

  // With onlyDeviceId set, a FOREIGN device's file is never deleted (it may hold
  // unmerged edits — older version ≠ contained in a kept file).
  await provider.create(
    { name: "pf-foreign.pfdb", version: 2, author: "x", deviceId: "devX", savedAt: "t0", schemaVersion: 1 },
    new Uint8Array(),
  );
  const before = files.size;
  const removed3 = await engine.prune(1, undefined, "dev1"); // keep top-1, own-only
  ok(
    [...files.values()].some((f) => f.meta.deviceId === "devX"),
    "foreign device's file is preserved",
  );
  ok(before - files.size === removed3, "removed count matches deletions");
}

// ---------------------------------------------------------------------------
// Envelope encryption (DEK wrapped by a passphrase-derived KEK in a keyring).
// See docs/MIGRATION_HISTORY.md. These cover the security-critical invariant:
// changing the password re-wraps the SAME DEK, so old files stay readable.
// ---------------------------------------------------------------------------
section("[envelope] DEK wrap → unwrap round trip");
{
  const kdf = newSalt();
  const kek = await deriveKey("family-pass", kdf);
  const dek = await generateDek();
  const wrapped = await wrapDek(kek, dek);
  const dek2 = await unwrapDek(kek, wrapped);
  const blob = await encryptBytes(dek, new TextEncoder().encode("hello"));
  const plain = new TextDecoder().decode(await decryptBytes(dek2, blob));
  eq(plain, "hello", "unwrapped DEK decrypts what the original DEK sealed");
}

section("[envelope] wrong passphrase can't unwrap the DEK");
{
  const kdf = newSalt();
  const dek = await generateDek();
  const wrapped = await wrapDek(await deriveKey("right", kdf), dek);
  let threw = false;
  try {
    await unwrapDek(await deriveKey("wrong", kdf), wrapped);
  } catch {
    threw = true;
  }
  ok(threw, "wrong KEK fails to unwrap (AES-GCM auth = the passphrase check)");
}

section("[envelope] pfdb-v2 codec round trip + format detection");
{
  const dek = await generateDek();
  const codec = createDekCodec<{ v: number }>(dek);
  const bytes = await codec.encode({ v: 11 });
  ok(isEncryptedFile(bytes), "isEncryptedFile detects a v2 file");
  eq(encryptedFormat(bytes), "pfdb-v2", "encryptedFormat reports v2");
  eq((await codec.decode(bytes)).v, 11, "decodes the value");
}

section("[envelope] CHANGING the password keeps old snapshots readable");
{
  const dek = await generateDek();
  const snapshot = await createDekCodec<{ v: number }>(dek).encode({ v: 42 });
  // keyring v1 under password A, then "change password" = re-wrap the SAME DEK
  // under password B with a fresh salt.
  const kdfA = newSalt();
  const wrappedA = await wrapDek(await deriveKey("passA", kdfA), dek);
  const kdfB = newSalt();
  const wrappedB = await wrapDek(await deriveKey("passB", kdfB), dek);
  const dekB = await unwrapDek(await deriveKey("passB", kdfB), wrappedB);
  eq(
    (await createDekCodec<{ v: number }>(dekB).decode(snapshot)).v,
    42,
    "snapshot written before the change is still readable after it",
  );
  let threw = false;
  try {
    await unwrapDek(await deriveKey("passA", kdfB), wrappedB);
  } catch {
    threw = true;
  }
  ok(threw, "old password can't unwrap the new keyring");
  const dekA = await unwrapDek(await deriveKey("passA", kdfA), wrappedA);
  eq(
    (await createDekCodec<{ v: number }>(dekA).decode(snapshot)).v,
    42,
    "the original (immutable) keyring still opens the same DEK",
  );
}

section("[envelope] concurrent re-key: two keyrings wrap the SAME DEK → both open it");
{
  const dek = await generateDek();
  const snapshot = await createDekCodec<{ v: number }>(dek).encode({ v: 7 });
  const kdf1 = newSalt();
  const kdf2 = newSalt();
  const kr1 = await wrapDek(await deriveKey("newpass", kdf1), dek); // device 1's re-key
  const kr2 = await wrapDek(await deriveKey("newpass", kdf2), dek); // device 2's re-key (same pass)
  const d1 = await unwrapDek(await deriveKey("newpass", kdf1), kr1);
  const d2 = await unwrapDek(await deriveKey("newpass", kdf2), kr2);
  eq((await createDekCodec<{ v: number }>(d1).decode(snapshot)).v, 7, "device 1's keyring opens the data");
  eq((await createDekCodec<{ v: number }>(d2).decode(snapshot)).v, 7, "device 2's keyring opens the same data");
}

section("[keyring] validate / parse / encode round trip + rejects malformed");
{
  const kdf = newSalt();
  const dek = await generateDek();
  const wrappedDEK = await wrapDek(await deriveKey("p", kdf), dek);
  const good = { format: KEYRING_FORMAT, version: 3, dekId: "dek-abc", kdf, wrappedDEK };
  const bytes = encodeKeyring(validateKeyring(good));
  ok(isKeyringFile(bytes), "isKeyringFile detects a keyring");
  const back = parseKeyring(bytes);
  eq(back.version, 3, "version round-trips");
  eq(back.dekId, "dek-abc", "dekId round-trips");
  const bad: [string, unknown][] = [
    ["bad format", { ...good, format: "nope" }],
    ["non-finite version", { ...good, version: Number.NaN }],
    ["empty dekId", { ...good, dekId: "" }],
    ["missing wrappedDEK", { ...good, wrappedDEK: undefined }],
    ["missing kdf", { ...good, kdf: undefined }],
    // Hardened checks (a structurally-valid but corrupt keyring must NOT pass, or
    // it later throws an uncaught error in deriveKey/decrypt → cryptic lockout):
    ["zero iterations", { ...good, kdf: { ...kdf, iterations: 0 } }],
    ["fractional iterations", { ...good, kdf: { ...kdf, iterations: 1.5 } }],
    ["non-base64 salt", { ...good, kdf: { ...kdf, salt: "@@@@" } }],
    ["non-base64 wrappedDEK", { ...good, wrappedDEK: { iv: "!!", ciphertext: "!!" } }],
  ];
  for (const [label, b] of bad) {
    let threw = false;
    try {
      validateKeyring(b);
    } catch {
      threw = true;
    }
    ok(threw, `rejects ${label}`);
  }
}

section("[backup] self-contained v2 backup: a fresh device restores with just the passphrase");
{
  const dek = await generateDek();
  const kdf = newSalt();
  const wrappedDEK = await wrapDek(await deriveKey("backup-pass", kdf), dek);
  const bytes = await encodeBackup(dek, { v: 99 }, { dekId: "dek-xyz", kdf, wrappedDEK });
  ok(isEncryptedFile(bytes), "backup is an encrypted file");
  eq(encryptedFormat(bytes), "pfdb-v2", "backup is v2");
  const embedded = readEmbeddedKeyring(bytes);
  ok(embedded !== null, "backup embeds its keyring");
  eq(embedded!.dekId, "dek-xyz", "backup preserves the DEK identity (no spurious rotation on restore)");
  const dek2 = await unwrapDek(await deriveKey("backup-pass", embedded!.kdf), embedded!.wrappedDEK);
  eq(
    (await createDekCodec<{ v: number }>(dek2).decode(bytes)).v,
    99,
    "restored on a fresh device with only the passphrase",
  );
  eq(
    readEmbeddedKeyring(await createDekCodec<{ v: number }>(dek).encode({ v: 99 })),
    null,
    "a plain folder snapshot embeds no keyring",
  );
  // A corrupt embedded keyring (missing iterations) must read as null, not crash
  // downstream on embedded.kdf.
  const corrupt = new TextEncoder().encode(
    JSON.stringify({ format: "pfdb-v2", iv: "AA==", ciphertext: "AA==", keyring: { kdf: { salt: "AA==" }, wrappedDEK: { iv: "AA==", ciphertext: "AA==" } } }),
  );
  eq(readEmbeddedKeyring(corrupt), null, "malformed embedded keyring → null (no crash)");
}

section("[compat] v2 reader still reads legacy pfdb-v1");
{
  const kdf = newSalt();
  const key = await deriveKey("legacy", kdf);
  const v1 = await createEncryptedCodec<{ v: number }>(key, kdf).encode({ v: 5 });
  ok(isEncryptedFile(v1), "v1 detected as encrypted");
  eq(encryptedFormat(v1), "pfdb-v1", "encryptedFormat reports v1");
  eq((await createEncryptedCodec<{ v: number }>(key, kdf).decode(v1)).v, 5, "v1 still decodes");
}

section("[fx-history] fetching past rates: exact pairs, batched, never asked twice, resilient to failures");
{
  const P = (date: string, currency = "INR") => ({ date, currency });
  // The source's answer: one row per (day, currency), rates per 1 USD.
  const v2 = (days: Record<string, Record<string, unknown>>): unknown[] =>
    Object.entries(days).flatMap(([date, r]) => Object.entries(r).map(([quote, rate]) => ({ date, base: "USD", quote, rate })));
  // Weekend/holiday: a wanted Saturday takes Friday's rate; nothing within 6 days → no rate.
  const json = v2({ "2020-01-17": { INR: 71.08, EUR: 0.9 }, "2020-01-10": { INR: 71.2 } });
  const got = pickRates(json, [P("2020-01-18"), P("2020-01-17", "EUR"), P("2020-01-30")]);
  eq(got["2020-01-18"]?.INR, 71.08, "a Saturday uses Friday's rate");
  eq(got["2020-01-17"]?.EUR, 0.9, "the day's own rate when published");
  eq(got["2020-01-30"], undefined, "13 days after the last published day is too far: no rate");
  eq(got["2020-01-18"]?.EUR, undefined, "only the wanted pairs are picked, not every currency in the answer");
  eq(pickRates(v2({ "2020-01-20": { INR: 72 }, "2020-01-01": { INR: 71 } }), [P("2020-01-18")])["2020-01-18"], undefined, "a rate from AFTER the wanted day never stands in for it");
  eq(pickRates(v2({ "2020-01-15": { INR: 2e6 }, "2020-01-01": { INR: 71 } }), [P("2020-01-15")])["2020-01-15"], undefined, "an absurdly large rate is ignored (and the usable day before is too far to stand in)");
  // EUR is published on the 10th only: a wanted EUR on the 13th takes the 10th, not INR's 17th.
  eq(pickRates(v2({ "2020-01-10": { EUR: 0.89 }, "2020-01-12": { INR: 71 } }), [P("2020-01-13", "EUR")])["2020-01-13"]?.EUR, 0.89,
    "the nearest earlier day is found per currency, not across currencies");
  eq(pickRates(v2({ "2020-01-01": { EUR: 0.9 }, "2020-01-12": { INR: 71 } }), [P("2020-01-13", "EUR")])["2020-01-13"], undefined, "another currency's day never stands in");
  const rowsOrder = [...json].reverse();
  eq(pickRates(rowsOrder, [P("2020-01-18")])["2020-01-18"]?.INR, 71.08, "rows in any order are read the same");
  const junk = pickRates(v2({ "2020-01-15": { INR: "71", EUR: 0, GBP: -1, SGD: 1e-300, THB: Infinity }, "2020-01-01": { INR: 71 } }),
    ["INR", "EUR", "GBP", "SGD", "THB"].map((c) => P("2020-01-15", c)));
  eq(Object.keys(junk).length, 0, "strings, zero, negative, absurdly small and infinite rates are all ignored");
  const far = { date: "2020-01-01", base: "USD", quote: "INR", rate: 71 };
  eq(Object.keys(pickRates([{ date: "2020-01-15", base: "EUR", quote: "INR", rate: 80 }, far], [P("2020-01-15")])).length, 0,
    "a row priced in another base is ignored");
  eq(Object.keys(pickRates([1, null, "x", { date: "2020-01-15", base: "USD", rate: 71 }, far], [P("2020-01-15")])).length, 0,
    "junk rows (and a row with no currency) are skipped, without throwing");
  const throws = (body: unknown, wanted = [P("2020-01-15")]): boolean => {
    try {
      pickRates(body, wanted);
      return false;
    } catch {
      return true;
    }
  };
  eq([null, { rates: { "2020-01-15": { INR: 71 } } }, "[]", 42].filter((b) => throws(b)).length, 4, "a body that isn't a list (an error page, the old v1 shape) is a failure, not 'no rate'");
  // A list with nothing usable in it is a changed or broken format: a failure (retried within the
  // hour), never "no rate exists" (which would block the pair for a month).
  ok(throws([]), "an empty list is a failure");
  ok(throws([{ date: "2020-01-15", base: "USD", symbol: "INR", value: 71 }]), "rows in another shape ({symbol, value}) are a failure");
  ok(throws([{ date: "2020-01-15", base: "EUR", quote: "INR", rate: 80 }]), "rows only in another base (the base ignored) are a failure");
  ok(throws(v2({ "2020-01-15": { INR: "71.2" } })), "rates only as strings are a failure");
  ok(throws(v2({ "2020-01-15": { EUR: 0.9 } })), "rows only for a currency not asked for are a failure");
  ok(!throws(v2({ "2020-01-01": { INR: 71 } })), "one usable row for an asked currency makes it a real answer (a pair it doesn't cover is then 'no rate')");
  // An answer that ignored the range (today's rates only) has nothing usable for a past pair.
  ok(throws(v2({ "2026-12-04": { INR: 84.1 } })), "only rows AFTER the range asked for: a failure, not 'no rate' for a month");
  eq(pickRates([...v2({ "2026-12-04": { INR: 84.1 } }), ...v2({ "2020-01-14": { INR: 71.3 } })], [P("2020-01-15")])["2020-01-15"]?.INR, 71.3,
    "rows after the range are ignored; the rows inside it still read");
  // The weekend/holiday reach, at its edge (the same 6 days as a live snapshot's).
  eq(pickRates(v2({ "2020-01-10": { INR: 71 } }), [P("2020-01-16")])["2020-01-16"]?.INR, 71, "6 days after the last published day still uses it");
  eq(pickRates(v2({ "2020-01-10": { INR: 71 } }), [P("2020-01-17")])["2020-01-17"], undefined, "7 days after is too far");

  eq(clusterPairs([P("2020-01-01"), P("2020-04-01"), P("2020-10-01"), P("2021-01-01")]).length, 1, "a year of quarterly dates is one request (2020-01-01 → 2021-01-01 is 366 days)");
  eq(clusterPairs([P("2020-01-01"), P("2021-01-02")]).length, 2, "367 days from the range's first date starts a new request");
  eq(clusterPairs([P("2020-01-01"), P("2020-08-01"), P("2021-03-01")]).map((g) => g.length).join(","), "2,1",
    "measured from the range's FIRST date: seven-month steps can't chain one range past a year");
  eq(clusterPairs(Array.from({ length: 108 }, (_, i) => P(`${2000 + Math.floor(i / 4)}-${String(1 + 3 * (i % 4)).padStart(2, "0")}-15`))).length <= 28, true,
    "a quarterly dividend since 2000 (108 dates) needs at most 28 requests, not 108");
  // The bad date sorts BEFORE the wanted date, so it would be picked if it weren't rejected.
  eq(Object.keys(pickRates(v2({ "2020-12-32": { INR: 70 }, "2020-02-30": { INR: 71 }, "2020-01-01": { INR: 70 } }), [P("2021-01-02"), P("2020-03-01")])).length, 0,
    "impossible dates in a response (Dec 32, Feb 30) are ignored, not read as a nearby real day");
  eq(stillWanted({ rates: {}, empty: {}, failed: {}, pausedUntil: 0 }, [P("2020-02-30")], Date.now()).length, 0, "an impossible wanted date is never asked for");

  const blank: RateHistoryCache = { rates: {}, empty: {}, failed: {}, pausedUntil: 0 };
  const now = Date.parse("2026-12-05T10:00:00Z");
  const ok200 = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as unknown as Response;
  // A real answer that has nothing for the wanted dates (one row, decades earlier).
  const filler = v2({ "1990-01-02": { INR: 17.5 } });
  const noWait = async (): Promise<void> => {};
  const urls: string[] = [];
  const stub: typeof fetch = async (u) => {
    urls.push(String(u));
    return ok200(v2({ "2020-01-15": { INR: 71.4, EUR: 0.9 }, "2020-02-10": { INR: 71.3, EUR: 0.91 } }));
  };
  const next = await fetchMissingRates(blank, [P("2020-01-15"), P("2020-02-10")], now, stub, noWait);
  eq(urls.length, 1, "two close dates → one request");
  eq(urls[0], "https://api.frankfurter.dev/v2/rates?from=2020-01-08&to=2020-02-10&base=USD&quotes=INR", "starts a week early and asks only for the wanted currency");
  eq(JSON.stringify(next.rates), JSON.stringify({ "2020-01-15": { INR: 71.4 }, "2020-02-10": { INR: 71.3 } }), "only the wanted pairs are stored (no EUR, no other days)");
  eq(blank.rates["2020-01-15"], undefined, "the input cache isn't mutated");
  const merged = await fetchMissingRates({ ...blank, rates: { "2020-01-15": { GBP: 0.77 } } }, [P("2020-01-15")], now, stub, noWait);
  eq(JSON.stringify(merged.rates["2020-01-15"]), JSON.stringify({ GBP: 0.77, INR: 71.4 }), "a new rate joins the ones already held for that day");

  // Each currency is asked for from the day the source has it, and never a currency it doesn't
  // list (it would reject the whole request).
  const old: string[] = [];
  await fetchMissingRates(blank, [P("1973-01-02"), P("1982-08-09", "CLP")], now, async (u) => { old.push(String(u)); return ok200([]); }, noWait);
  eq(old.length, 2, "INR from 1973 and CLP from 1982 are both fetchable");
  ok(old.some((u) => u.includes("from=1972-12-26&to=1973-01-02") && u.endsWith("quotes=INR")), `a range may start before the source's first day (${old.join(" ")})`);
  eq(JSON.stringify(stillWanted(blank, [P("1972-12-29"), P("1973-01-02"), P("1982-08-06", "CLP"), P("1982-08-09", "CLP"), P("2020-01-15", "USD"), P("2020-01-15", "XYZ"), P("2020-01-15", "BGN")], now)),
    JSON.stringify([P("1973-01-02"), P("1982-08-09", "CLP")]),
    "before a currency's first day, USD itself, and unlisted currencies are never asked for");
  const mixed2: string[] = [];
  await fetchMissingRates(blank, [P("2021-03-01", "EUR"), P("2021-03-01", "XYZ"), P("2021-03-01")], now, async (u) => { mixed2.push(String(u)); return ok200([]); }, noWait);
  ok(mixed2.length === 1 && mixed2[0]!.endsWith("quotes=EUR,INR"), `an unlisted currency is left out of the request, not sent (${mixed2[0]})`);

  // A body that isn't the expected list is a failed request: retried soon, not remembered as "no rate".
  const v1Body = await fetchMissingRates(blank, [P("2021-03-01")], now, async () => ok200({ rates: { "2021-03-01": { INR: 73.5 } } }), noWait);
  ok(v1Body.failed["2021-03-01|INR"] === now && v1Body.empty["2021-03-01|INR"] === undefined && v1Body.rates["2021-03-01"] === undefined,
    "an unexpected body counts as a failure");

  // An answer with no rows at all, for dates the source covers, is the service misbehaving: a
  // failure (retried soon), never "no rate exists" (not asked again for a month).
  const blankAnswer = await fetchMissingRates(blank, [P("2001-01-02")], now, async () => ok200([]), noWait);
  ok(blankAnswer.failed["2001-01-02|INR"] === now && blankAnswer.empty["2001-01-02|INR"] === undefined, "an empty answer counts as a failure");
  // The source changes its row format: every pair is a failure, retried within the hour, and once
  // the answers read again the rates arrive (never blocked for a month as "no rate").
  const reshaped = await fetchMissingRates(blank, [P("2001-01-02"), P("2001-03-01", "EUR")], now, async () => ok200([{ date: "2001-01-02", base: "USD", symbol: "INR", value: 47 }, { date: "2001-03-01", base: "USD", symbol: "EUR", value: 1.07 }]), noWait);
  ok(reshaped.failed["2001-01-02|INR"] === now && reshaped.failed["2001-03-01|EUR"] === now && Object.keys(reshaped.empty).length === 0,
    "an answer in a shape it can't read marks both pairs failed, neither 'no rate'");
  const recovered = await fetchMissingRates(reshaped, [P("2001-01-02"), P("2001-03-01", "EUR")], now + RETRY_FAILED_MS + 1, async () => ok200(v2({ "2001-01-02": { INR: 47 }, "2001-03-01": { EUR: 1.07 } })), noWait);
  ok(recovered.rates["2001-01-02"]?.INR === 47 && recovered.rates["2001-03-01"]?.EUR === 1.07, "and once answers read again, half an hour later, the rates arrive");
  const halfThere = await fetchMissingRates(blank, [P("2001-01-02"), P("2001-01-03", "EUR")], now, async () => ok200(v2({ "2001-01-02": { INR: 47 } })), noWait);
  ok(halfThere.rates["2001-01-02"]?.INR === 47 && halfThere.empty["2001-01-03|EUR"] === now && halfThere.failed["2001-01-03|EUR"] === undefined,
    "an answer with usable rows that lacks one pair: that pair alone is 'no rate'");
  const err500 = await fetchMissingRates(blank, [P("2001-01-02")], now, async () => ({ ok: false, status: 500, json: async () => v2({ "2001-01-02": { INR: 47 } }) }) as unknown as Response, noWait);
  ok(err500.failed["2001-01-02|INR"] === now && err500.rates["2001-01-02"] === undefined, "an error status is a failure even when its body looks like rates");
  // No rate for a pair in a real answer (its nearest row is 7 days earlier): remembered, not asked
  // again for a month.
  const none: typeof fetch = async () => ok200(v2({ "2000-12-26": { INR: 46.8 } }));
  const empty = await fetchMissingRates(blank, [P("2001-01-02")], now, none, noWait);
  ok(empty.empty["2001-01-02|INR"] === now, "an empty answer is remembered");
  eq(stillWanted(empty, [P("2001-01-02")], now + 29 * 86_400_000).length, 0, "…so it isn't asked again for a month");
  eq(stillWanted(empty, [P("2001-01-02")], now + 31 * 86_400_000).length, 1, "…and is retried after that");
  eq(stillWanted(next, [P("2020-01-15")], now).length, 0, "a held rate is never asked again");
  eq(stillWanted({ ...blank, rates: { "2020-01-15": { INR: 0 } } }, [P("2020-01-15")], now).length, 1, "an implausible stored rate is asked for again");

  // One failing range doesn't block the others; two failures in a row pause everything.
  const seen: string[] = [];
  const firstFails: typeof fetch = async (u) => {
    seen.push(String(u));
    if (seen.length === 1) return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    return ok200(v2({ "2010-06-01": { INR: 45.5 } }));
  };
  const partial = await fetchMissingRates(blank, [P("2010-06-01"), P("2023-06-01")], now, firstFails, noWait);
  ok(seen[0]!.includes("2023-06-01") && seen[1]!.includes("2010-06-01"), "the newest range goes first");
  eq(partial.rates["2010-06-01"]?.INR, 45.5, "a failed range doesn't stop the next one");
  ok(partial.failed["2023-06-01|INR"] === now && partial.pausedUntil === 0, "the failed range alone waits; nothing is paused");
  const retried = await fetchMissingRates(partial, [P("2023-06-01")], now + RETRY_FAILED_MS + 1, async () => ok200(v2({ "2023-06-01": { INR: 82.6 } })), noWait);
  ok(retried.rates["2023-06-01"]?.INR === 82.6 && retried.failed["2023-06-01|INR"] === undefined, "a later success clears the failure");
  eq(Object.keys(partial.empty).length, 0, "a failure isn't mistaken for 'no rate exists'");
  eq(stillWanted(partial, [P("2023-06-01")], now + 60_000).length, 0, "the failed pair waits 30 minutes…");
  eq(stillWanted(partial, [P("2023-06-01")], now + RETRY_FAILED_MS + 1).length, 1, "…then is retried");

  let calls = 0;
  const down: typeof fetch = async () => {
    calls++;
    throw new TypeError("Failed to fetch");
  };
  const paused = await fetchMissingRates(blank, [P("2000-06-01"), P("2005-06-01"), P("2010-06-01"), P("2015-06-01")], now, down, noWait);
  eq(calls, 2, "two failures in a row (offline, or refused) stop the run");
  eq(paused.pausedUntil, now + RETRY_FAILED_MS, "and pause requests for 30 minutes");
  await fetchMissingRates(paused, [P("2020-06-01")], now + 60_000, down, noWait);
  eq(calls, 2, "nothing is sent while paused");

  // Many scattered dates: capped per run, the rest wait for the next run. A fake clock that the
  // waits move forward stands in for real time.
  let n = 0;
  let waits = 0;
  let clockMs = 1_000_000;
  const pace = createPacer(REQUEST_GAP_MS, () => clockMs);
  const tick = async (ms: number): Promise<void> => {
    waits++;
    clockMs += ms;
  };
  const counting: typeof fetch = async () => {
    n++;
    return ok200(filler);
  };
  let gapsOk = true;
  await fetchMissingRates(blank, Array.from({ length: 14 }, (_, i) => P(`${1999 + 2 * i}-06-01`)), now, counting, async (ms) => {
    if (ms !== REQUEST_GAP_MS) gapsOk = false;
    await tick(ms);
  }, pace);
  eq(n, 12, "at most 12 requests in one run (14 dates two years apart = 14 ranges)");
  eq(MAX_REQUESTS, 12, "the cap is 12");
  eq(waits, MAX_REQUESTS - 1, "a pause between every two requests, none before the first");
  ok(gapsOk, "each pause is the configured gap");
  // The next run starts right away (the hook re-runs as soon as one ends): its first request
  // still waits out the gap after the previous run's last one.
  const gapsSeen: number[] = [];
  await fetchMissingRates(blank, [P("2001-06-01")], now, counting, async (ms) => { gapsSeen.push(ms); await tick(ms); }, pace);
  eq(JSON.stringify(gapsSeen), JSON.stringify([REQUEST_GAP_MS]), "the gap also holds between runs");
  clockMs += 400;
  gapsSeen.length = 0;
  await fetchMissingRates(blank, [P("2003-06-01")], now, counting, async (ms) => { gapsSeen.push(ms); await tick(ms); }, pace);
  eq(JSON.stringify(gapsSeen), JSON.stringify([REQUEST_GAP_MS - 400]), "only the rest of the gap is waited");
  clockMs += 5_000;
  gapsSeen.length = 0;
  await fetchMissingRates(blank, [P("2005-06-01")], now, counting, async (ms) => { gapsSeen.push(ms); await tick(ms); }, pace);
  eq(gapsSeen.length, 0, "no wait once the gap has passed");
  pace.last = clockMs + 3_600_000; // a clock set back an hour
  gapsSeen.length = 0;
  await fetchMissingRates(blank, [P("2007-06-01")], now, counting, async (ms) => { gapsSeen.push(ms); await tick(ms); }, pace);
  eq(JSON.stringify(gapsSeen), JSON.stringify([REQUEST_GAP_MS]), "a clock set back never stalls for more than one gap");

  // Every request carries a timeout, so a stalled connection fails instead of hanging.
  let gotSignal = false;
  await fetchMissingRates(blank, [P("2009-06-01")], now, async (_u, init) => {
    gotSignal = init?.signal instanceof AbortSignal;
    return ok200(filler);
  }, noWait);
  ok(gotSignal, "the request is sent with an abort signal");

  // A range that failed before goes last, so it can't keep holding the others back.
  const order: string[] = [];
  const failedEarlier: RateHistoryCache = { ...blank, failed: { "2024-06-01|INR": now - RETRY_FAILED_MS - 1 } };
  await fetchMissingRates(failedEarlier, [P("2024-06-01"), P("2010-06-01")], now, async (u) => {
    order.push(String(u));
    return ok200(filler);
  }, noWait);
  ok(order[0]!.includes("2010-06-01") && order[1]!.includes("2024-06-01"), "the range that failed earlier is retried after the others");

  // The failure streak resets after a success: fail, succeed, fail is not two in a row.
  let k = 0;
  const flaky: typeof fetch = async () => {
    k++;
    if (k === 2) return ok200(filler);
    throw new TypeError("blip");
  };
  const mixed = await fetchMissingRates(blank, [P("2000-06-01"), P("2005-06-01"), P("2010-06-01")], now, flaky, noWait);
  eq(k, 3, "all three ranges were tried");
  eq(mixed.pausedUntil, 0, "a success in between means no pause");

  // Stamps from the future (a wrong clock, a corrupted cache) are treated as expired.
  const skewed: RateHistoryCache = { rates: {}, empty: { "2020-01-15|INR": now + 365 * 86_400_000 }, failed: { "2021-01-15|INR": now + 86_400_000 }, pausedUntil: 1e20 };
  eq(isPaused(skewed, now), false, "a pause far beyond the 30-minute maximum is ignored");
  eq(isPaused({ ...blank, pausedUntil: now + 60_000 }, now), true, "a normal pause still holds");
  eq(stillWanted(skewed, [P("2020-01-15"), P("2021-01-15")], now).length, 2, "future 'empty' and 'failed' stamps don't block a pair");
  // …and are dropped when caches are merged, so they can't outrank what a fresh run found.
  const ahead: RateHistoryCache = { ...blank, empty: { "2020-01-15|INR": now + 86_400_000 }, failed: { "2021-01-15|INR": now + 3_600_000 } };
  const freshRun: RateHistoryCache = { ...blank, failed: { "2020-01-15|INR": now }, empty: { "2021-01-15|INR": now } };
  for (const [x, y, side] of [[ahead, freshRun, "stored first"], [freshRun, ahead, "stored second"]] as const) {
    const mf = mergeCaches(x, y, now);
    ok(mf.failed["2020-01-15|INR"] === now && mf.empty["2020-01-15|INR"] === undefined, `a fresh failure beats a 'no rate' stamp from the future (${side})`);
    ok(mf.empty["2021-01-15|INR"] === now && mf.failed["2021-01-15|INR"] === undefined, `a fresh 'no rate' beats a failure stamp from the future (${side})`);
  }
  eq(JSON.stringify(mergeCaches(ahead, blank, now)), JSON.stringify(blank), "future stamps alone merge to nothing");
  eq(Object.keys(mergeCaches({ ...blank, failed: { a: NaN, b: Infinity } as Record<string, number> }, blank, now).failed).length, 0, "nor do stamps that aren't times");
  // The loop this prevents: a failure stamped an hour ahead, a source that keeps failing. The run
  // records a fresh failure, and the saved result must hold the pair back, not ask again at once.
  const storedAhead: RateHistoryCache = { ...blank, failed: { "2021-01-15|INR": now + 3_600_000 } };
  const wantAhead = [P("2021-01-15")];
  const start0 = planFetchStart(blank, storedAhead, wantAhead, now, true);
  ok(start0.kind === "fetch", "the future stamp doesn't block the first try");
  const keepsFailing: typeof fetch = async () => {
    throw new TypeError("down");
  };
  const ranAhead = await fetchMissingRates(start0.kind === "fetch" ? start0.start : blank, wantAhead, now, keepsFailing, noWait);
  const savedAhead = mergeCaches(storedAhead, ranAhead, now);
  eq(planFetchStart(savedAhead, savedAhead, wantAhead, now + 1_000, true).kind, "wait", "after it fails, the fresh failure holds: no request again a second later");

  // Two tabs fetching at once: saving one must not throw away what the other found.
  const tabA: RateHistoryCache = { rates: { "2020-01-15": { INR: 71.4 } }, empty: { "2001-01-02|INR": 5 }, failed: { "2010-06-01|INR": 7 }, pausedUntil: 0 };
  const tabB: RateHistoryCache = { rates: { "2020-01-15": { GBP: 0.77 }, "2010-06-01": { INR: 45.5 } }, empty: { "2001-01-02|INR": 9, "2002-01-02|INR": 3 }, failed: { "2015-06-01|INR": 4 }, pausedUntil: now + 60_000 };
  const m = mergeCaches(tabA, tabB, now);
  eq(JSON.stringify(m.rates["2020-01-15"]), JSON.stringify({ INR: 71.4, GBP: 0.77 }), "rates from both tabs are kept for the same day");
  eq(m.rates["2010-06-01"]?.INR, 45.5, "a rate found by either tab is kept");
  eq(m.failed["2010-06-01|INR"], undefined, "a failure the other tab has since fetched is dropped");
  eq(m.failed["2015-06-01|INR"], 4, "a failure nobody resolved is kept");
  eq(m.empty["2001-01-02|INR"], 9, "of two 'no rate' stamps, the later one is kept");
  eq(m.empty["2002-01-02|INR"], 3, "a 'no rate' from either tab is kept");
  eq(m.pausedUntil, now + 60_000, "a pause in force is kept");
  eq(mergeCaches(tabB, tabA, now).empty["2001-01-02|INR"], 9, "the later stamp wins whichever side it comes from");
  eq(JSON.stringify(mergeCaches(blank, tabA, now)), JSON.stringify(tabA), "merging into an empty cache changes nothing");
  const P1 = (pausedUntil: number): RateHistoryCache => ({ ...blank, pausedUntil });
  eq(mergeCaches(P1(now + 5_000), blank, now).pausedUntil, now + 5_000, "a pause from either side is kept (first side)");
  eq(mergeCaches(P1(now + 5_000), P1(now + 9_000), now).pausedUntil, now + 9_000, "of two pauses in force, the later");
  eq(mergeCaches(P1(1e20), P1(now + 9_000), now).pausedUntil, now + 9_000, "an impossibly far pause doesn't hide a real one");
  ok(isPaused(mergeCaches(P1(now + 9_000), P1(1e20), now), now), "…from either side, so requests really stay paused");
  eq(mergeCaches(P1(now - 1), P1(11), now).pausedUntil, 0, "pauses that are over are dropped");
  const impl = mergeCaches({ ...blank, rates: { "2010-06-01": { INR: 0 } } }, { ...blank, empty: { "2010-06-01|INR": 8 } }, now);
  eq(impl.empty["2010-06-01|INR"], 8, "an implausible stored rate doesn't settle its pair");
  const settled = mergeCaches(
    { ...blank, rates: { "2010-06-01": { INR: 45.5 } }, failed: { "2003-01-02|INR": 4, "2004-01-02|INR": 9 } },
    { ...blank, empty: { "2010-06-01|INR": 8, "2003-01-02|INR": 9, "2004-01-02|INR": 4 } },
    now,
  );
  eq(settled.empty["2010-06-01|INR"], undefined, "a 'no rate' stamp for a rate the other tab holds is dropped");
  eq(settled.failed["2003-01-02|INR"], undefined, "a failure followed by a later 'no rate' answer is dropped");
  eq(settled.failed["2004-01-02|INR"], 9, "a failure later than the 'no rate' answer is kept");

  // A stored day that isn't a plain object (corrupted, or written by something else on this
  // site) is dropped on load and on merge, never handed to code that lists its currencies.
  const junkDays = loadRateCache({ getItem: () => JSON.stringify({ rates: { "1999-01-04": null, "2000-01-03": [1, 2], "2001-01-02": "x", "2020-01-15": { INR: 71.4 } } }) });
  eq(JSON.stringify(junkDays.rates), JSON.stringify({ "2020-01-15": { INR: 71.4 } }), "null, list and string days are dropped on load");
  const junkMerge = mergeCaches({ ...blank, rates: { "1999-01-04": null } as unknown as RateHistoryCache["rates"] }, { ...blank, rates: { "2000-01-03": "x" } as unknown as RateHistoryCache["rates"] }, now);
  eq(JSON.stringify(junkMerge.rates), "{}", "…and on merge");
  eq(rateCount(junkDays), 1, "so counting the rates works");

  // Deciding whether to fetch: storage first, then pause, connection, and what is still wanted.
  const mine: RateHistoryCache = { ...blank, rates: { "2020-01-15": { INR: 71.4 } } };
  const want = [P("2020-01-15"), P("2021-01-15")];
  const pub = planFetchStart(mine, { ...blank, rates: { "2021-01-15": { INR: 73 } } }, want, now, true);
  ok(pub.kind === "publish" && pub.cache.rates["2021-01-15"]?.INR === 73 && pub.cache.rates["2020-01-15"]?.INR === 71.4, "rates another tab saved are shown first, not fetched again");
  const after = pub.kind === "publish" ? pub.cache : blank;
  eq(planFetchStart(after, { ...blank, rates: { "2021-01-15": { INR: 73 } } }, want, now, true).kind, "wait", "and once shown, nothing is left to fetch (no loop)");
  const go = planFetchStart(mine, blank, want, now, true);
  ok(go.kind === "fetch" && go.start.rates["2020-01-15"]?.INR === 71.4, "something missing, online, not paused: fetch");
  eq(planFetchStart(mine, blank, want, now, false).kind, "wait", "offline: wait");
  const pausedThere = planFetchStart(mine, { ...blank, pausedUntil: now + 60_000 }, want, now, true);
  ok(pausedThere.kind === "wait" && pausedThere.retryAt === now + 60_000, "another tab's pause holds here too, and says when it ends");
  // When a wait ends on its own.
  const failedAgo = (ms: number): RateHistoryCache => ({ ...blank, failed: { "2021-01-15|INR": now - ms } });
  eq(nextRetryAt(failedAgo(60_000), want, now), now - 60_000 + RETRY_FAILED_MS, "a recent failure: when its 30 minutes are up");
  eq(nextRetryAt({ ...failedAgo(60_000), pausedUntil: now + RETRY_FAILED_MS }, want, now), now + RETRY_FAILED_MS, "never before a pause ends");
  eq(nextRetryAt(failedAgo(RETRY_FAILED_MS + 1), want, now), null, "an old failure holds nothing back");
  eq(nextRetryAt({ ...failedAgo(60_000), rates: { "2021-01-15": { INR: 73 } } }, want, now), null, "nor a failure since fetched");
  eq(nextRetryAt(blank, want, now), null, "nothing failed: no wake needed");

  // Browser storage: missing, blocked or garbled never breaks anything.
  eq(JSON.stringify(loadRateCache(null)), JSON.stringify(blank), "no storage: an empty cache");
  eq(JSON.stringify(loadRateCache({ getItem: () => { throw new Error("blocked"); } })), JSON.stringify(blank), "blocked storage: an empty cache");
  eq(JSON.stringify(loadRateCache({ getItem: () => "{not json" })), JSON.stringify(blank), "garbled storage: an empty cache");
  const typed = loadRateCache({ getItem: () => JSON.stringify({ rates: [1], empty: "x", pausedUntil: "soon" }) });
  eq(JSON.stringify(typed), JSON.stringify(blank), "wrong shapes are replaced with empty defaults");
  let saved = "";
  saveRateCache(partial, { setItem: (_k, v) => { saved = v; } });
  const back = loadRateCache({ getItem: () => saved });
  eq(JSON.stringify(back.rates) + JSON.stringify(back.failed), JSON.stringify(partial.rates) + JSON.stringify(partial.failed), "a saved cache loads back, its failures included");
  // Every part survives a reload: the month-long "no rate" hold and a pause (which is also how
  // another tab's pause reaches this one) as well as rates and failures.
  const full: RateHistoryCache = { rates: { "2020-01-15": { INR: 71.4 } }, empty: { "2001-01-02|INR": 5 }, failed: { "2010-06-01|INR": 7 }, pausedUntil: now + 60_000 };
  let savedFull = "";
  saveRateCache(full, { setItem: (_k, v) => { savedFull = v; } });
  eq(JSON.stringify(loadRateCache({ getItem: () => savedFull })), JSON.stringify(full), "rates, 'no rate' stamps, failures and the pause all load back");
  saveRateCache(next, { setItem: () => { throw new Error("full"); } });
  ok(true, "a full or blocked storage doesn't throw on save");
  // Some browsers throw on merely reading `localStorage` when storage is blocked for the site.
  const desc = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", { configurable: true, get: () => { throw new Error("SecurityError"); } });
  try {
    eq(JSON.stringify(loadRateCache()), JSON.stringify(blank), "storage that throws when touched: an empty cache");
    saveRateCache(next);
    ok(true, "…and saving doesn't throw either");
  } finally {
    if (desc) Object.defineProperty(globalThis, "localStorage", desc);
    else delete (globalThis as { localStorage?: unknown }).localStorage;
  }
}

section("[fx-history] each request times out; one tab fetches at a time");
{
  const P = (date: string, currency = "INR") => ({ date, currency });
  const blank: RateHistoryCache = { rates: {}, empty: {}, failed: {}, pausedUntil: 0 };
  const now = Date.parse("2026-12-05T10:00:00Z");
  let signal: unknown;
  const answer = [{ date: "2019-06-01", base: "USD", quote: "INR", rate: 69.6 }];
  await fetchMissingRates(blank, [P("2019-06-01")], now, async (_url, init) => {
    signal = init?.signal;
    return { ok: true, status: 200, json: async () => answer } as unknown as Response;
  }, async () => {});
  ok(signal instanceof AbortSignal, "every request carries a signal that can cut it off");
  eq(FETCH_TIMEOUT_MS, 15_000, "a request that hasn't answered in 15 s counts as failed");
  const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
  const native = timeoutSignal(5)!;
  await sleep(40);
  ok(native.aborted, "the timeout signal aborts after its time");
  // Browsers without AbortSignal.timeout (Safari before 16) get the same behaviour.
  const builtIn = AbortSignal.timeout;
  try {
    (AbortSignal as { timeout?: unknown }).timeout = undefined;
    const fallback = timeoutSignal(5)!;
    ok(fallback instanceof AbortSignal && !fallback.aborted, "without AbortSignal.timeout: a signal, not yet aborted");
    await sleep(40);
    ok(fallback.aborted, "…that still aborts after its time");
  } finally {
    AbortSignal.timeout = builtIn;
  }

  // Two tabs: the one that gets the lock fetches; the other skips (it picks the rates up when
  // the first saves).
  let runs = 0;
  let asked: { name: string; ifAvailable: boolean } | null = null;
  let busy = false;
  const locks: FetchLocks = {
    request: async (name, options, cb) => {
      asked = { name, ifAvailable: options.ifAvailable };
      if (busy) return cb(null);
      busy = true;
      try {
        return await cb({});
      } finally {
        busy = false;
      }
    },
  };
  let release!: () => void;
  const first = whenNoOtherTabFetches(() => new Promise<void>((r) => { runs++; release = r; }), locks);
  await sleep(0);
  const second = await whenNoOtherTabFetches(async () => { runs++; }, locks);
  eq(second, false, "while one tab fetches, another doesn't");
  eq(runs, 1, "…so nothing is asked twice");
  ok(asked !== null && (asked as { ifAvailable: boolean }).ifAvailable, "it asks for the lock only if free (never queues behind the other tab)");
  release();
  eq(await first, true, "the tab with the lock ran its fetch");
  eq(await whenNoOtherTabFetches(async () => { runs++; }, locks), true, "once it's done, the next fetch can run");
  eq(runs, 2, "and did");
  eq(await whenNoOtherTabFetches(async () => { runs++; }, {} as unknown as FetchLocks), true, "no Web Locks (older browsers): it just runs");
  eq(runs, 3, "and did");
}

section("[serial] one job at a time, in order; a failed job doesn't hold up the next");
{
  const run = createSerial();
  const log: string[] = [];
  let release = (): void => {};
  const gate = new Promise<void>((r) => (release = r));
  const a = run(async () => {
    log.push("a start");
    await gate;
    log.push("a end");
    return 1;
  });
  const b = run(async () => {
    log.push("b start");
    throw new Error("b broke");
  });
  const c = run(async () => {
    log.push("c start");
    return 3;
  });
  await new Promise((r) => setTimeout(r, 0));
  eq(log.join(), "a start", "the later jobs wait while the first is still running");
  release();
  eq(await a, 1, "each caller gets its own job's result");
  const bErr = await b.then(() => "", (e: unknown) => String(e));
  ok(bErr.includes("b broke"), "a failed job's error reaches its own caller");
  eq(await c, 3, "the job after a failed one still runs");
  eq(log.join(), "a start,a end,b start,c start", "jobs ran one after another, in the order given");
  // A job added once the queue is idle starts at once (nothing left to wait for).
  let started = false;
  const d = run(async () => {
    started = true;
  });
  await new Promise((r) => setTimeout(r, 0));
  ok(started, "an idle queue starts the next job straight away");
  await d;
}

section("[latest] of several jobs that overlap, only the newest gets to say how it went");
{
  // The screen has ONE place for "how the last wallet check went". A slow check that finishes
  // after a newer one started would otherwise put its out-of-date news there.
  const shown: Array<string | null> = [];
  const desk = createLatestOnly<string>((v) => shown.push(v));
  const first = desk.begin();
  eq(JSON.stringify(shown), "[null]", "starting a job clears what the last one said");
  first("first done");
  eq(shown.at(-1), "first done", "a job with nothing newer behind it reports");
  const slow = desk.begin();
  const quick = desk.begin();
  slow("slow done");
  eq(shown.at(-1), null, "a job overtaken by a newer one says nothing");
  quick("quick done");
  eq(shown.at(-1), "quick done", "the newest one reports");
  slow("slow, again");
  eq(shown.at(-1), "quick done", "…and stays, however late the older one speaks up");
  eq(shown.filter((v) => v !== null).join("|"), "first done|quick done", "nothing out of date was ever shown");
}

done();
