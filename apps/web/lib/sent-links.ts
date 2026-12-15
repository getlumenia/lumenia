import { netKey } from "./scoped-store";
/**
 * Where a sent money link is kept so the sender can copy it again.
 *
 * The link's #fragment is a bearer key: whoever reads it can take the money. It used to sit in
 * `localStorage` as plain text next to the amount, which made every unclaimed link readable by
 * anything that can read storage — a malicious extension, a shared or forensically imaged device,
 * or any script that gets into the page. A list of "here is unclaimed money, and here is the key
 * to it" is the single most valuable thing this app could leave lying around.
 *
 * So the link is encrypted here under a NON-EXTRACTABLE AES-GCM key that lives only in IndexedDB,
 * the same shape `keystore.ts` uses for the Phase-1 device key. `crypto.subtle` will hand that key
 * to this origin's code and never hand out its bytes, so dumping storage yields ciphertext.
 *
 * Being honest about the limit: this defeats reading storage, not running code in the page. An
 * attacker who achieves script execution here can call `recallLink` like we do. It raises the
 * floor from "copy the file" to "own the origin", which is the same bar the seed itself sits behind.
 *
 * A separate database from `keystore.ts` on purpose: this is convenience data with its own
 * lifecycle, and it must never share a versionchange migration with the key material.
 *
 * The second half of this file is the RECORD store (`lumenia.sent`, plain localStorage under the
 * network key): the metadata every surface lists a send by, which never holds the link. See the
 * divider below for why a link's record is written before its deposit is posted.
 */
import type { PreparedDeposit } from "./lumendrop";
import type { PreparedPayment } from "./send";
import type { SignedFacts } from "./unconfirmed";

const DB_NAME = "lumenia-links";
const DB_VERSION = 1;
const STORE = "links";

interface WrappedLink {
  id: string;
  iv: Uint8Array;
  ciphertext: Uint8Array;
  wrapKey: CryptoKey;
}

/** WebCrypto wants a plain ArrayBuffer view; Uint8Array from IndexedDB satisfies BufferSource. */
const bs = (u: Uint8Array): BufferSource => u as unknown as BufferSource;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: "id" });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/**
 * Keep a link for later re-copying. True once it is on disk.
 *
 * False when this browser cannot keep it (storage blocked or full). The money is not affected, but the
 * copy the caller holds is then the only one: a screen has to say so, and nothing may delete another
 * copy on the strength of this call (review P2-1; it used to answer nothing at all).
 */
export async function rememberLink(id: string, link: string): Promise<boolean> {
  try {
    const wrapKey = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const ciphertext = new Uint8Array(
      await crypto.subtle.encrypt({ name: "AES-GCM", iv: bs(iv) }, wrapKey, new TextEncoder().encode(link)),
    );
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.objectStore(STORE).put({ id, iv, ciphertext, wrapKey } satisfies WrappedLink);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
    db.close();
    return true;
  } catch {
    return false;
  }
}

/** The link for a sent id, or null when this device never had it (or storage is blocked). */
export async function recallLink(id: string): Promise<string | null> {
  try {
    const db = await openDb();
    const rec = await new Promise<WrappedLink | null>((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(id);
      req.onsuccess = () => resolve((req.result as WrappedLink | undefined) ?? null);
      req.onerror = () => reject(req.error);
    });
    db.close();
    if (!rec) return null;
    const pt = await crypto.subtle.decrypt({ name: "AES-GCM", iv: bs(rec.iv) }, rec.wrapKey, bs(rec.ciphertext));
    return new TextDecoder().decode(pt);
  } catch {
    return null;
  }
}

/**
 * Move any link still sitting in plaintext `localStorage` into the encrypted store, then strip it.
 *
 * Fixing the write path only helps people who send their NEXT link. Anyone who has used the app
 * already has bearer keys to unclaimed money sitting in `lumenia.sent` right now, and those links
 * stay claimable for seven days. Idempotent and cheap, so it can run on every mount.
 *
 * A link is stripped only once its encrypted copy is on disk: where the store refuses it, the plain
 * text is the only copy there is, and it stays for the next visit to move (review P2-1).
 */
export async function migrateLegacySentLinks(): Promise<void> {
  let all: Record<string, { link?: string; hasLink?: boolean }>;
  try {
    all = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as typeof all;
  } catch {
    return;
  }
  const stale = Object.entries(all).filter(([, rec]) => typeof rec?.link === "string");
  if (stale.length === 0) return;

  for (const [id, { link }] of stale) {
    // An empty `link` was the old marker for a pay-to-address send: nothing to keep, just drop it.
    if (link && !(await rememberLink(id, link))) continue;
    try {
      // Read again: another screen may have written a record while this one was being stored.
      const now = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as typeof all;
      if (!now[id]) continue;
      const { link: _moved, ...rest } = now[id];
      now[id] = { ...rest, hasLink: Boolean(link) };
      localStorage.setItem(netKey("lumenia.sent"), JSON.stringify(now));
    } catch {
      /* storage blocked: nothing was removed, and nothing was made worse */
    }
  }
}

/**
 * Drop every stored link. "Leave this device" calls it next to the keystore wipe: a link is cash to
 * whoever opens it, and the next person to use this browser could open every one of them from /sent
 * (review P1-5). The RECORDS stay. They hold no key, and they are how the account, once it is brought
 * back here, finds what it can take back; taking money back needs the account, never the link.
 */
export async function forgetAllLinks(): Promise<void> {
  try {
    await new Promise<void>((resolve, reject) => {
      const req = indexedDB.deleteDatabase(DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
      req.onblocked = () => resolve();
    });
  } catch {
    /* nothing to drop */
  }
}

/* ------------------------------- the record half: `lumenia.sent` -------------------------------
 * The metadata half of every send, in plain localStorage under the network key (lib/scoped-store.ts),
 * one entry per record id: the last eight characters of the drop id, of a classic link's claimable
 * balance id, or of what was signed for a payment to a person (`payIdOf`).
 * /send and /group write it; /sent/[id], /notifications, lib/contacts.ts, lib/notifications.ts,
 * loadReclaimableV2 and the forget-this-device warning read it. None of them holds the link itself:
 * that is the encrypted store above, keyed by the same id, and `hasLink` is the record's only word
 * about it.
 *
 * A link's record is written TWICE. First in the deposit's `onPrepared` hook, BEFORE the POST, as
 * `phase: "submitted"`; then as `phase: "confirmed"` once the sponsor's 200 or the escrow says the
 * money is there. The first write is what survives a tab killed between the POST and the reply:
 * without it a deposit that landed later had no record at all, so it was listed nowhere, nothing
 * ever offered it back, and the only copy of its link had died with the tab. The same record is
 * what refuses a second send while the first is undecided (`openSend`): the refusal used to live in
 * React state, and the Send pill, "See my activity" and a reload all came back to a blank form with
 * a second deposit of the same money one tap away. A record without a phase was written before the
 * distinction existed and is a confirmed one.
 *
 * A DIRECT PAY's record is written twice too, since 2026-12-15, for the same reason: its undecided
 * state lived in React alone, so the back button or a second tap on the request link showed the form
 * again, with the same amount, and paying it signed a second payment.
 *
 * What settles an undecided record is the transaction itself (lib/open-send.ts), so it carries what was
 * `signed` until it is confirmed.
 */

export type SentPhase = "submitted" | "confirmed";

export interface SentRecord {
  /** The v2 drop id (the 64-hex link key), or a classic claimable balance id (72 hex). */
  balanceId: string;
  /** true when a bearer link was stored (encrypted); false for a pay-to-address send. */
  hasLink: boolean;
  /** Dollars as sent: the whole amount of a one-to-one link or a direct pay, the WHOLE POT of a group link. */
  amount: string;
  /** The NAME the sender typed, "" when none. Never an account: that is `fromAddress`. */
  from: string;
  /**
   * The account that funded the send: the only account a return, a take-back or a classic reclaim
   * pays. Written from the signed deposit since 2026-12-12. Absent on a record written before that,
   * until lib/sent-senders.ts has asked the ledger who funded it; "" once the ledger has said that
   * nothing of this send can come back to any account.
   */
  fromAddress?: string;
  /** ISO time the record was first written. */
  at: string;
  /** who was paid, when this send answered a request straight to their account. */
  toName?: string;
  /** their account address (direct pays only); lets /contacts offer "pay again". */
  toAddress?: string;
  /** How many equal shares the pot holds, present only on a group link: what makes every reader ask get_pool. */
  slots?: number;
  /** Group only: what one share is. */
  perShare?: string;
  /** Set by /notifications when the sender took the leftover back on THIS device. */
  tookBackUsd?: string;
  /** "submitted": signed and handed to the sponsor, not yet seen in the escrow. "confirmed", or absent: it is there. */
  phase?: SentPhase;
  /** Submitted only: unix ms after which the signed deposit can no longer land, so an empty escrow means nothing moved. */
  retrySafeAfter?: number;
  /** Unix seconds the sender's take-back opens at (a group link also stops paying out then). */
  expiry?: number;
  /** The recipient needs a password (or the group's word) before the money moves. */
  locked?: boolean;
  /** Submitted only: what this device signed, so the ledger can be asked what became of it. Absent on a link written before 2026-12-15. */
  signed?: SignedFacts;
  /** Submitted only: the request it answers, which counts as paid when it is found, and whose screen may show it as its own. */
  nonce?: string;
}

/**
 * The sends this device recorded as funded from `address`. The account a link was sent from is the
 * ONLY place that money can come back to: a v2 link's return and its take-back pay the stored
 * sender, and a classic balance's reclaim claimant is that account. So /home's sweep must never
 * close it, because the sweep ends in accountMerge. On 2026-09-19 it closed a throwaway eight
 * minutes after that throwaway had sent a v2 link (testnet GDCN2HFJ..., link 2ec39dd2...), and that
 * dollar can never go back to its sender; LumenDrop 0.4.0 also stops a single link paying out at
 * its expiry, so a link like it would have no exit left at all.
 *
 * Matched on `fromAddress`, the funding account. Until 2026-12-12 this compared `from`, which is
 * the NAME the sender typed, so it never matched and the guard built on it protected nothing. A
 * record without `fromAddress` is not listed here: it is one of `sendersUnknown`, and the sweep
 * closes nothing while any of those is left (lib/sent-senders.ts).
 *
 * Whether each send has settled is deliberately not asked: keeping an account open costs nothing
 * (its balance still counts in the total), closing one is irreversible.
 */
export function sentFrom(address: string, records: Record<string, SentRecord> = readSentRecords()): SentRecord[] {
  if (!address) return [];
  return Object.values(records).filter((r) => r !== null && typeof r === "object" && r.fromAddress === address);
}

/**
 * The records that do not say which account funded them (written before 2026-12-12), by record id.
 * Until the ledger has been asked about each (lib/sent-senders.ts), any account on this device
 * could be the one a return has to pay.
 */
export function sendersUnknown(records: Record<string, SentRecord> = readSentRecords()): [string, SentRecord][] {
  return Object.entries(records).filter(([, r]) => r !== null && typeof r === "object" && typeof r.fromAddress !== "string");
}

/**
 * The account to ask the escrow from about one send: the one that paid for it, which the ledger knows
 * for certain. This device's own account (`own`) may not be open yet when an outside wallet paid, and
 * a read made from an account the ledger does not know fails every time.
 */
export function askFrom(rec: Pick<SentRecord, "fromAddress"> | null, own: string): string {
  return rec?.fromAddress || own;
}

/**
 * Write what the ledger said about who funded one record: the account, or "" when nothing of the
 * send can come back to anyone. Read, changed and written in one step, so a record another screen
 * updated meanwhile keeps that update; a record that already names its funding account is left alone.
 */
export function setSender(id: string, fromAddress: string): void {
  try {
    const all = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as Record<string, SentRecord>;
    const rec = all[id];
    if (!rec || typeof rec !== "object" || typeof rec.fromAddress === "string") return;
    all[id] = { ...rec, fromAddress };
    localStorage.setItem(netKey("lumenia.sent"), JSON.stringify(all));
  } catch {
    /* localStorage blocked: the record stays unknown, and the sweep keeps closing nothing */
  }
}

/** The record id of a link: the last eight characters of its drop id (the same for a classic balance id). */
export function sentIdOf(balanceId: string): string {
  return balanceId.slice(-8);
}

/**
 * The record id of a payment straight to somebody's account: the last eight characters of what was
 * SIGNED, never of the balance the payment makes. A claimable balance's id is made from the payer and
 * its sequence number, and a payment signed before the one in front of it has been seen carries the
 * same number: kept under the balance's id, the second record took the first one's place and left with
 * it when the ledger refused the second, so a payment that had gone through was known to nobody.
 */
export function payIdOf(signed: Pick<SignedFacts, "innerHash">): string {
  return signed.innerHash.slice(-8);
}

/** Every record on this network, or none when storage is blocked or holds something else. */
export function readSentRecords(): Record<string, SentRecord> {
  try {
    const all = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as unknown;
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Record<string, SentRecord>) : {};
  } catch {
    return {};
  }
}

/** Write one record. Storage failures are non-fatal: the link still works, there is just no local tracking. */
export function saveSent(id: string, rec: SentRecord): void {
  try {
    const all = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as Record<string, SentRecord>;
    all[id] = rec;
    localStorage.setItem(netKey("lumenia.sent"), JSON.stringify(all));
  } catch {
    /* localStorage blocked */
  }
}

/** What the ledger is asked by about a deposit, from what createV2Link and createV2GroupLink hand over. */
export function depositFacts(p: Pick<PreparedDeposit, "innerHash" | "sender" | "sequence" | "retrySafeAfter">): SignedFacts {
  return { innerHash: p.innerHash, source: p.sender, sequence: p.sequence, maxTime: Number.isFinite(p.retrySafeAfter) ? Math.floor(p.retrySafeAfter / 1000) : 0 };
}

/**
 * The record written in a deposit's `onPrepared` hook: signed, about to be posted, not yet seen.
 * Never the link. A deposit without an upper time bound stores no deadline at all (JSON would turn
 * Infinity into null, and a null must not read as "provably failed at time zero"); createV2Link
 * always sets one, so this is a guard, not a path.
 */
export function pendingSentRecord(
  p: PreparedDeposit,
  ctx: { from: string; locked: boolean; now: number; /** What rememberLink answered for this link. */ stored?: boolean; nonce?: string },
): SentRecord {
  return {
    balanceId: p.linkHex,
    hasLink: ctx.stored !== false,
    amount: p.group ? (p.total ?? p.amount) : p.amount,
    from: ctx.from,
    fromAddress: p.sender,
    at: new Date(ctx.now).toISOString(),
    ...(p.group ? { slots: p.slots, perShare: p.amount } : {}),
    phase: "submitted",
    signed: depositFacts(p),
    ...(Number.isFinite(p.retrySafeAfter) ? { retrySafeAfter: p.retrySafeAfter } : {}),
    expiry: p.expiry,
    locked: ctx.locked,
    ...(ctx.nonce ? { nonce: ctx.nonce } : {}),
  };
}

/** A direct pay's record, written in `payToAddress`'s hook: signed, about to be posted, not yet seen. */
export function pendingPayRecord(
  p: PreparedPayment,
  ctx: { amount: string; toName: string; toAddress: string; nonce: string; now: number },
): SentRecord {
  return {
    balanceId: p.balanceId,
    hasLink: false, // there is no link: the money is the other person's to collect
    amount: ctx.amount,
    from: "",
    // The account that funded it: the balance's take-back claimant, which /home must never close.
    fromAddress: p.signed.source,
    at: new Date(ctx.now).toISOString(),
    toName: ctx.toName,
    toAddress: ctx.toAddress,
    phase: "submitted",
    signed: p.signed,
    ...(ctx.nonce ? { nonce: ctx.nonce } : {}),
  };
}

/** The same record once the sponsor's 200, or the ledger, has said the money is there. */
export function confirmedSentRecord(rec: SentRecord): SentRecord {
  const { retrySafeAfter: _deadline, signed: _signed, nonce: _nonce, ...rest } = rec;
  return { ...rest, phase: "confirmed" };
}

/**
 * Remove a record whose send provably never moved: refused before submission, or ruled out by the ledger
 * (lib/open-send.ts). Only an undecided one: a verdict on a send must never take away what is known to
 * have gone through.
 */
export function forgetSent(id: string): void {
  try {
    const all = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as Record<string, SentRecord>;
    if (all[id]?.phase !== "submitted") return;
    delete all[id];
    localStorage.setItem(netKey("lumenia.sent"), JSON.stringify(all));
  } catch {
    /* localStorage blocked: nothing was written, so there is nothing to remove */
  }
}

/** What /sent/[id] shows for a record, given what the ledger reader answered. */
export type ShownStatus = "pending" | "settled" | "unknown" | "unconfirmed";

/**
 * A record still in phase "submitted" was signed and handed to the sponsor and never confirmed.
 * For it, an empty escrow is NOT settlement: the deposit may never have reached the ledger, so the
 * page says "not confirmed yet" and leaves the re-check to Send. A drop that IS there proves the
 * deposit landed, and the caller then marks the record confirmed. A confirmed record (or one
 * written before phases existed) keeps the reader's answer as it is.
 */
export function shownStatus(
  rec: Pick<SentRecord, "phase">,
  read: "pending" | "settled" | "unknown",
): { status: ShownStatus; landed: boolean } {
  if (rec.phase !== "submitted") return { status: read, landed: false };
  if (read === "pending") return { status: "pending", landed: true };
  if (read === "settled") return { status: "unconfirmed", landed: false };
  return { status: "unknown", landed: false };
}

/** How long a submitted, unconfirmed send keeps refusing another one. The extension uses the same six hours. */
export const UNCONFIRMED_SEND_WINDOW_MS = 6 * 60 * 60_000;

/**
 * A send on this network that was handed to the sponsor and is not settled yet: the newest
 * submitted record younger than the window. While there is one, another send needs the person's
 * explicit "start a new one anyway", as the extension requires it (background/send.ts): if the
 * first went through, a second escrows the money twice. Read from storage rather than from React
 * state, so it holds across a navigation, a reload and a tab the Send pill opens fresh.
 */
export function openSend(all: Record<string, SentRecord>, now: number): { id: string; rec: SentRecord } | null {
  return newestOpen(all, now, (rec) => !rec.toAddress);
}

/**
 * The same for a payment straight to somebody's account. Apart from the links, because what settles
 * it is its transaction and not the escrow, and because only paying again is the danger: an undecided
 * payment to a person is no reason to refuse a pot.
 */
export function openPay(all: Record<string, SentRecord>, now: number): { id: string; rec: SentRecord & { signed: SignedFacts } } | null {
  return newestOpen(all, now, (rec) => Boolean(rec.toAddress && rec.signed)) as ReturnType<typeof openPay>;
}

function newestOpen(all: Record<string, SentRecord>, now: number, wanted: (rec: SentRecord) => boolean): { id: string; rec: SentRecord } | null {
  let open: { id: string; rec: SentRecord; at: number } | null = null;
  for (const [id, rec] of Object.entries(all)) {
    if (!rec || rec.phase !== "submitted" || !wanted(rec)) continue;
    const at = Date.parse(rec.at);
    if (!Number.isFinite(at) || now - at >= UNCONFIRMED_SEND_WINDOW_MS) continue;
    if (!open || at > open.at) open = { id, rec, at };
  }
  return open ? { id: open.id, rec: open.rec } : null;
}
