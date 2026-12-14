/**
 * Browser keystore — where the account seed lives at rest (FRONTEND_PLAN §2).
 * The seed NEVER leaves this module + lib/signer.ts as plaintext; pages only ever
 * see a public key. A `formatVersion` field lets v2 (passkey/PRF/server-blob
 * recovery) slot in without touching pages.
 *
 *  - Phase 1 ("not locked"): seed wrapped by a NON-EXTRACTABLE WebCrypto AES-GCM key
 *    stored (as a CryptoKey object) in IndexedDB. Not password-grade — anyone with
 *    the device can decrypt. Honest label in the UI.
 *  - Phase 2 ("locked to you"): KEK = Argon2id(password, salt) → AES-256-GCM(seed).
 *    Only {ciphertext, iv, salt, argon params, pubkey} are stored — never the key.
 *
 * MULTI-ACCOUNT (RECOVERY_ARCHITECTURE §3.1/§4.1): a claim link carries its OWN
 * bearer key, so each claim creates a DISTINCT Stellar account. The old single
 * "primary" record OVERWROTE the previous account on every claim → the earlier
 * account (and its balance) became unreachable = fund loss (live-test bug).
 * We now store ONE record PER account, keyed by its pubkey, plus a separate
 * home-pointer record ("__home__") naming the ONE persistent home account.
 * savePhase1/2 APPEND (never overwrite a different account); /home sweeps every
 * non-home account into home and then removeAccount()s it. The first account seen
 * becomes home. Browser storage is a fast-path cache, never the source of truth.
 *
 * ACCOUNT KIND (docs/IDENTITY_AND_ACCOUNTS.md §4.2). Multi-account came from claim links, so the
 * consolidation above treats every non-active account as disposable — it sweeps it and CLOSES it
 * with accountMerge. That is right for a per-link throwaway and fatal for an account somebody
 * created on purpose. So a record carries a `kind`:
 *
 *   "user"      — created or restored deliberately. Never swept, never merged, never auto-removed.
 *   "throwaway" — the per-link account a claim produced. Swept into the active account and closed,
 *                 and never made home (adoptsHome): a v1 link's key is also its account's key.
 *
 * Records written before this existed have no `kind`, and are read as: the active account is a
 * user account, everything else is a throwaway — which is exactly the old behaviour, so the
 * migration changes nothing for an existing device.
 *
 * All crypto is WebCrypto (AES-GCM) + hash-wasm (Argon2id). No seed is ever logged
 * or sent anywhere.
 */
import type { ArgonParams } from "./argon";

// Argon2id (hash-wasm) is imported DYNAMICALLY inside the Phase-2 functions only,
// so the claim route (which uses Phase 1 = WebCrypto only) never bundles the WASM.
async function deriveKek(password: string, salt: Uint8Array, p: ArgonParams): Promise<Uint8Array> {
  const argon = await import("./argon");
  return argon.deriveKek(password, salt, p);
}

// WebCrypto's BufferSource type (lib.dom, TS 5.7+) is narrower than
// Uint8Array<ArrayBufferLike>; our arrays are always ArrayBuffer-backed at
// runtime, so coerce for the type-checker only.
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

const DB_NAME = "lumenia";
const DB_VERSION = 2;
const STORE = "keys";
// Reserved id for the home-pointer record (a `G...` pubkey can never collide with it).
const HOME_ID = "__home__";
// Reserved id for the published-addresses record (see markPublished).
const PUBLISHED_ID = "__published__";
/** Reserved ids are NOT accounts. Anything added here must also stay out of listAccounts(). */
const RESERVED = new Set<string>([HOME_ID, PUBLISHED_ID]);
// The legacy single-account record id (pre-multi-account); migrated away in v2.
const LEGACY_ID = "primary";

export type Phase = 1 | 2;

/** Why this account exists — and therefore whether the sweep may close it. See the header. */
export type AccountKind = "user" | "throwaway";

export interface AccountMeta {
  pubkey: string;
  phase: Phase;
  kind: AccountKind;
}

export interface KeyRecord {
  /** For an account record this is the account pubkey (`G...`); one record per account. */
  id: string;
  formatVersion: 1;
  pubkey: string;
  phase: Phase;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  wrapKey?: CryptoKey; // phase 1 (non-extractable, structured-clone into IDB)
  salt?: Uint8Array; // phase 2
  argon?: ArgonParams; // phase 2
  /** Absent on records written before account kinds existed; resolved on read (see kindOf). */
  kind?: AccountKind;
}

/** The single home-pointer record — names the ONE persistent home account. */
interface HomePointer {
  id: typeof HOME_ID;
  pubkey: string;
}

/** The addresses the user has handed to somebody else (see markPublished). */
interface PublishedRecord {
  id: typeof PUBLISHED_ID;
  pubkeys: string[];
}

type StoredRecord = KeyRecord | HomePointer | PublishedRecord;

function isAccountRecord(r: StoredRecord): r is KeyRecord {
  return !RESERVED.has(r.id);
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
      // MIGRATION (v1 → v2): re-key the legacy single "primary" record to id=<pubkey>
      // and point home at it. No data loss, no user action. Runs inside the
      // versionchange transaction. A fresh DB (no legacy record) is a no-op.
      const tx = req.transaction;
      if (!tx) return;
      const store = tx.objectStore(STORE);
      const getLegacy = store.get(LEGACY_ID);
      getLegacy.onsuccess = () => {
        const legacy = getLegacy.result as KeyRecord | undefined;
        if (legacy && legacy.pubkey) {
          store.delete(LEGACY_ID);
          store.put({ ...legacy, id: legacy.pubkey });
          store.put({ id: HOME_ID, pubkey: legacy.pubkey } satisfies HomePointer);
        }
      };
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbPut(record: StoredRecord): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).put(record);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

async function idbGet(id: string): Promise<StoredRecord | null> {
  const db = await openDb();
  const record = await new Promise<StoredRecord | null>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).get(id);
    req.onsuccess = () => resolve((req.result as StoredRecord) ?? null);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return record;
}

async function idbGetAll(): Promise<StoredRecord[]> {
  const db = await openDb();
  const records = await new Promise<StoredRecord[]>((resolve, reject) => {
    const tx = db.transaction(STORE, "readonly");
    const req = tx.objectStore(STORE).getAll();
    req.onsuccess = () => resolve((req.result as StoredRecord[]) ?? []);
    req.onerror = () => reject(req.error);
  });
  db.close();
  return records;
}

async function idbDelete(id: string): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).delete(id);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/** The home-pointer record, or null if no account has been adopted as home yet. */
async function getHomePointer(): Promise<HomePointer | null> {
  const r = await idbGet(HOME_ID);
  return r && r.id === HOME_ID ? (r as HomePointer) : null;
}

/** Read one account record by pubkey, or null. */
async function getAccountRecord(pubkey: string): Promise<KeyRecord | null> {
  const r = await idbGet(pubkey);
  return r && isAccountRecord(r) ? r : null;
}

/**
 * Does this device hold a key for `pubkey`? The claim screen asks before it resumes a claim into
 * the account its latch names (lib/lumendrop.ts claimV2ToSponsoredAccount): the latch lives in
 * localStorage and outlives "Leave this device", which clears only this store, and resuming into an
 * account whose key is gone pays money to nobody. Blocked or unreadable storage answers false, which
 * is the honest answer: a key this device cannot read is not one it holds.
 */
export async function hasAccountKey(pubkey: string): Promise<boolean> {
  try {
    return (await getAccountRecord(pubkey)) !== null;
  } catch {
    return false;
  }
}

/**
 * Can the keystore be opened at all? Asked BEFORE a claim mints a sponsored account: a browser that
 * blocks IndexedDB (a private window on some browsers, a locked-down webview) can never keep the
 * key, and finding that out after the account exists costs the sponsor a reserve per tap. An open,
 * not a write: a quota that refuses the write is caught by savePhase1 itself, and the claim refuses
 * there too (lib/claim-key.ts).
 */
export async function keystoreReady(): Promise<boolean> {
  try {
    if (typeof indexedDB === "undefined") return false;
    const db = await openDb();
    db.close();
    return true;
  } catch {
    return false;
  }
}

export async function clearKeystore(): Promise<void> {
  const db = await openDb();
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(STORE, "readwrite");
    tx.objectStore(STORE).clear();
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  db.close();
}

/* ----------------------------- Multi-account API ---------------------------- */

/**
 * Resolve a record's kind, including for records written before kinds existed: the ACTIVE account
 * is a user account, anything else is a throwaway. That is precisely how the app behaved before,
 * so an existing device migrates without noticing.
 */
function kindOf(rec: KeyRecord, activePubkey: string | undefined): AccountKind {
  return rec.kind ?? (rec.pubkey === activePubkey ? "user" : "throwaway");
}

/** The ACTIVE account — the one the app *is*: shown, sent from, and named by the handle. */
export async function getActive(): Promise<AccountMeta | null> {
  const ptr = await getHomePointer();
  if (!ptr) return null;
  const rec = await getAccountRecord(ptr.pubkey);
  return rec ? { pubkey: rec.pubkey, phase: rec.phase, kind: kindOf(rec, ptr.pubkey) } : null;
}

/**
 * Backward-compatible alias. "Home" and "active" were the same thing while there could only be one
 * user account; they still are — sweeps land in the active account. Kept so existing callers do
 * not all have to change on the same day.
 */
export async function getHome(): Promise<AccountMeta | null> {
  return getActive();
}

/** Every stored account (EXCLUDING the reserved records) — the active one plus anything else held. */
export async function listAccounts(): Promise<AccountMeta[]> {
  const [all, ptr] = await Promise.all([idbGetAll(), getHomePointer()]);
  return all
    .filter(isAccountRecord)
    .map((r) => ({ pubkey: r.pubkey, phase: r.phase, kind: kindOf(r, ptr?.pubkey) }));
}

/** Only the accounts the person meant to have. What a switcher lists, and what a sweep may not touch. */
export async function listUserAccounts(): Promise<AccountMeta[]> {
  return (await listAccounts()).filter((a) => a.kind === "user");
}

/** Make `pubkey` the active account. */
export async function setActive(pubkey: string): Promise<void> {
  await idbPut({ id: HOME_ID, pubkey } satisfies HomePointer);
}

/** Backward-compatible alias for setActive. */
export async function setHome(pubkey: string): Promise<void> {
  await setActive(pubkey);
}

/**
 * Mark an account as deliberate (or not). Writing "user" is what protects it from the sweep, so
 * this is called at exactly two moments: creating an account, and restoring one.
 */
export async function setAccountKind(pubkey: string, kind: AccountKind): Promise<void> {
  const rec = await getAccountRecord(pubkey);
  if (!rec) return;
  await idbPut({ ...rec, kind });
}

/**
 * Write `kind` onto a record that has none, and leave a record that has one alone. Returns whether
 * it wrote. A kindless record is "user" only while it is the active one (kindOf), so the moment
 * another account became active the old home read as a throwaway and /home swept and CLOSED it:
 * this is what pins it first (lib/account-add.ts pinActiveAsUser).
 */
export async function pinKindIfMissing(pubkey: string, kind: AccountKind): Promise<boolean> {
  const rec = await getAccountRecord(pubkey);
  if (!rec || rec.kind) return false;
  await idbPut({ ...rec, kind });
  return true;
}

/* ------------------------- Published addresses ------------------------------
 * An address becomes PUBLISHED the moment the user hands it to somebody else: pasted into an
 * exchange's withdrawal screen, shown as a QR, written down. That changes what the app is allowed
 * to do with it.
 *
 * Why this exists: /home consolidates every NON-home account into home, and that sweep ends in
 * `accountMerge` — it CLOSES the account on-chain. Restoring a backup repoints home. So a user who
 * published their address, then restored on a new phone, would have the published account merged
 * away underneath them, and the withdrawal they were waiting for would bounce off an account that
 * no longer exists. A published address is therefore never swept and never silently demoted.
 * ---------------------------------------------------------------------------- */

async function getPublishedRecord(): Promise<PublishedRecord | null> {
  const all = await idbGetAll();
  const rec = all.find((r) => r.id === PUBLISHED_ID);
  return (rec as PublishedRecord | undefined) ?? null;
}

/** Remember that this address has been handed to somebody. Idempotent. */
export async function markPublished(pubkey: string): Promise<void> {
  const rec = await getPublishedRecord();
  const pubkeys = new Set(rec?.pubkeys ?? []);
  if (pubkeys.has(pubkey)) return;
  pubkeys.add(pubkey);
  await idbPut({ id: PUBLISHED_ID, pubkeys: [...pubkeys] } satisfies PublishedRecord);
}

/** Has this address been handed to somebody? (Consulted before any sweep.) */
export async function isPublished(pubkey: string): Promise<boolean> {
  const rec = await getPublishedRecord();
  return (rec?.pubkeys ?? []).includes(pubkey);
}

/** Every address the user has handed out. */
export async function listPublished(): Promise<string[]> {
  return (await getPublishedRecord())?.pubkeys ?? [];
}

/**
 * Delete one account record — used AFTER a successful sweep merges it away.
 *
 * Refuses the ACTIVE account, so the app can never be left pointing at nothing. Also refuses a
 * "user" account unless `force` is set: the sweep loop calls this in a catch-all fashion, and a
 * deliberate account must never disappear as a side effect of housekeeping. Forgetting one is an
 * explicit action with its own confirmation (see the settings screen).
 */
export async function removeAccount(pubkey: string, force = false): Promise<void> {
  const ptr = await getHomePointer();
  if (ptr?.pubkey === pubkey) return; // never remove the active account
  if (!force) {
    const rec = await getAccountRecord(pubkey);
    if (rec && kindOf(rec, ptr?.pubkey) === "user") return;
  }
  await idbDelete(pubkey);
}

/**
 * Take back the record of an account that was never opened (lib/new-account.ts): its key was written
 * first, and then the sponsor refused before anything was sent. Unlike removeAccount this does drop the
 * active record, pointer first: an active account that is not on the ledger is exactly what is being
 * taken back, and with no account left the app is at its beginning again.
 */
export async function dropNeverOpened(pubkey: string): Promise<void> {
  const ptr = await getHomePointer();
  if (ptr?.pubkey === pubkey) await idbDelete(HOME_ID);
  await idbDelete(pubkey);
}

/**
 * Backward-compat: returns the HOME account's meta (the WalletProvider reads this).
 * Same shape as before the multi-account change; callers are unaffected.
 */
export async function getRecordMeta(): Promise<AccountMeta | null> {
  return getActive();
}

/**
 * Whether saving an account of this kind may make it the home account. A throwaway never may: it is
 * the account a claim link produced, and a v1 link's key is also its account's key, which the link's
 * sender, and for a practice link our server, already holds (lib/claim-home.ts). Everything else
 * (a "user" account, or a record written before kinds existed) is adopted when no home exists yet.
 */
export function adoptsHome(kind: AccountKind | undefined): boolean {
  return kind !== "throwaway";
}

/** If nothing is active yet, adopt `pubkey` (first-seen = active). */
async function adoptHomeIfUnset(pubkey: string): Promise<void> {
  const ptr = await getHomePointer();
  if (!ptr) await setActive(pubkey);
}

type StorageAsker = { userAgent?: string; storage?: { persist?: () => Promise<boolean>; persisted?: () => Promise<boolean> } };

/**
 * Ask the browser to KEEP this site's storage. Until an account is backed up its only key is here, and
 * storage a site never asked to keep may be cleared when the device runs short (DoS.11 in
 * security/THREAT_MODEL.md, review P1-21). Called whenever a key is saved.
 *
 * Chrome and Safari decide by themselves and ask nobody. Firefox puts a permission question on the
 * screen, which has no place in the middle of a claim, so it is not asked there. A "no", a browser
 * without the call, and an error all leave everything as it was: nothing waits for the answer.
 */
export function askToKeepStorage(nav: StorageAsker | undefined = typeof navigator === "undefined" ? undefined : (navigator as StorageAsker)): void {
  try {
    const storage = nav?.storage;
    if (!storage?.persist || /\bFirefox\//.test(nav?.userAgent ?? "")) return;
    void (async () => {
      if (await storage.persisted?.()) return;
      await storage.persist?.();
    })().catch(() => undefined);
  } catch {
    /* a browser that refuses even to be asked: the key is saved either way */
  }
}

/* --------------------------- Phase 1 (device key) --------------------------- */

export async function savePhase1(pubkey: string, seed: Uint8Array, kind?: AccountKind): Promise<void> {
  const wrapKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
    "encrypt",
    "decrypt",
  ]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(iv) }, wrapKey, bs(seed)),
  );
  // APPEND: the record id IS the pubkey, so this only ever overwrites the SAME
  // account (re-claiming the same key) — never a different account.
  const previous = await getAccountRecord(pubkey);
  const resolvedKind = kind ?? previous?.kind;
  await idbPut({
    id: pubkey,
    formatVersion: 1,
    pubkey,
    phase: 1,
    iv,
    ciphertext,
    wrapKey,
    ...(resolvedKind ? { kind: resolvedKind } : {}),
  });
  if (adoptsHome(resolvedKind)) await adoptHomeIfUnset(pubkey);
  askToKeepStorage();
}

export async function unlockPhase1(pubkey?: string): Promise<Uint8Array> {
  const target = pubkey ?? (await getHomePointer())?.pubkey;
  if (!target) throw new Error("no phase-1 key on this device");
  const r = await getAccountRecord(target);
  if (!r || r.phase !== 1 || !r.wrapKey) throw new Error("no phase-1 key on this device");
  const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(r.iv) }, r.wrapKey, bs(r.ciphertext));
  return new Uint8Array(pt);
}

/* ------------------------- Phase 2 (locked to you) -------------------------- */

export async function savePhase2(
  pubkey: string,
  seed: Uint8Array,
  password: string,
  params: ArgonParams,
  kind?: AccountKind,
): Promise<{ deriveMs: number }> {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const t0 = performance.now();
  const kekBytes = await deriveKek(password, salt, params);
  const deriveMs = performance.now() - t0;
  const iv = crypto.getRandomValues(new Uint8Array(12));
  let ciphertext: Uint8Array;
  try {
    const kek = await crypto.subtle.importKey("raw", bs(kekBytes), { name: "AES-GCM" }, false, [
      "encrypt",
    ]);
    ciphertext = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(iv) }, kek, bs(seed)),
    );
  } finally {
    // On every path, not only after a successful encrypt (lib/recovery.ts does the same).
    kekBytes.fill(0);
  }
  // APPEND (id = pubkey): only overwrites the SAME account (e.g. locking home from
  // phase 1 → phase 2), never a different account.
  const previous = await getAccountRecord(pubkey);
  const resolvedKind = kind ?? previous?.kind;
  await idbPut({
    id: pubkey,
    formatVersion: 1,
    pubkey,
    phase: 2,
    iv,
    ciphertext,
    salt,
    argon: params,
    ...(resolvedKind ? { kind: resolvedKind } : {}),
  });
  if (adoptsHome(resolvedKind)) await adoptHomeIfUnset(pubkey);
  askToKeepStorage();
  return { deriveMs };
}

export async function unlockPhase2(
  password: string,
  pubkey?: string,
): Promise<{ seed: Uint8Array; deriveMs: number }> {
  const target = pubkey ?? (await getHomePointer())?.pubkey;
  if (!target) throw new Error("no phase-2 key on this device");
  const r = await getAccountRecord(target);
  if (!r || r.phase !== 2 || !r.salt || !r.argon) throw new Error("no phase-2 key on this device");
  const t0 = performance.now();
  const kekBytes = await deriveKek(password, r.salt, r.argon);
  const deriveMs = performance.now() - t0;
  let pt: ArrayBuffer;
  try {
    const kek = await crypto.subtle.importKey("raw", bs(kekBytes), { name: "AES-GCM" }, false, ["decrypt"]);
    pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(r.iv) }, kek, bs(r.ciphertext));
  } finally {
    // A wrong password throws out of decrypt; the KEK is zeroed on that path too.
    kekBytes.fill(0);
  }
  return { seed: new Uint8Array(pt), deriveMs };
}
