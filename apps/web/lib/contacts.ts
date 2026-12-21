import { netKey } from "./scoped-store";
import { clampAskName } from "./request";
import { baseAccountOf } from "./strkey";
import { copiedFrom, disputedWith, heldIn, keptCopies, keptDisputes } from "./lookalike-memory";
import { baseOf, type KnownAddress } from "./lookalike";
import type { AccountKind } from "./keystore";
/**
 * Contacts — derived entirely from YOUR OWN local history, never a server address book. When you
 * pay someone's request straight to their account (/send with a `to` address), we keep their name +
 * address locally in `lumenia.sent`; this reads those back, deduped by address, so you can pay or ask
 * the same person again without retyping anything.
 *
 * This is deliberately client-only and thin (it knows only the people YOU have paid this way, on THIS
 * device) — that is the product's whole privacy posture: no server holds a graph of who you know.
 * No name and no record leaves the browser; the accounts are only looked up on the public ledger, to
 * know when they were opened (lib/lookalike-memory.ts).
 */
export interface Contact {
  name: string;
  address: string;
  lastAmount: string;
  lastAt: string; // ISO
  /** The first time this device paid the account (ISO). Not what tells an account from its copy: the ledger is (lib/lookalike.ts). */
  firstAt: string;
  count: number;
}

interface SentRecord {
  amount: string;
  at: string;
  toName?: string;
  toAddress?: string;
  phase?: string;
  /** The money came back to the sender (lib/taken-back.ts): nobody was paid. */
  tookBackUsd?: string;
}

/** People you've paid via their request, most-recent first, one row per person. */
export function loadContacts(): Contact[] {
  let all: Record<string, SentRecord>;
  try {
    all = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as Record<string, SentRecord>;
  } catch {
    return [];
  }
  const byAddress = new Map<string, Contact>();
  for (const rec of Object.values(all)) {
    if (!rec.toAddress || !rec.toName) continue; // only direct pays carry a person + address
    if (rec.phase === "submitted") continue; // not known to have gone through: nobody was paid yet
    if (rec.tookBackUsd) continue; // the money came back: nobody was paid, and nobody became known
    // A record keeps the name as its link wrote it, from before names were cleaned on the way in.
    const name = clampAskName(rec.toName);
    if (!name) continue;
    const existing = byAddress.get(rec.toAddress);
    if (!existing) {
      byAddress.set(rec.toAddress, {
        name,
        address: rec.toAddress,
        lastAmount: rec.amount,
        lastAt: rec.at,
        firstAt: rec.at,
        count: 1,
      });
    } else {
      existing.count += 1;
      if (rec.at < existing.firstAt) existing.firstAt = rec.at;
      if (rec.at > existing.lastAt) {
        existing.lastAt = rec.at;
        existing.lastAmount = rec.amount;
        existing.name = name; // freshest name wins
      }
    }
  }
  return Array.from(byAddress.values()).sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/**
 * Where /send-out keeps the last address a cash-out went to that the ledger accepted
 * (app/(app)/send-out/page.tsx writes it). Local only; never sent anywhere.
 */
export const SAVED_DESTINATION_KEY = () => netKey("lumenia.sendout.destination");

/** The part of that record this file reads. */
export interface SavedSlice {
  address?: string;
  /** The last cash-out that went there (ISO). */
  at?: string;
  /** The first one (ISO). Absent on a record written before 2026-12-20. */
  firstAt?: string;
}

/** The saved cash-out address, or null when there is none or storage is blocked. */
export function readSavedDestination(): SavedSlice | null {
  try {
    const saved = JSON.parse(localStorage.getItem(SAVED_DESTINATION_KEY()) ?? "null") as SavedSlice | null;
    return saved && typeof saved.address === "string" && saved.address ? saved : null;
  } catch {
    return null;
  }
}

/**
 * Why /send-out no longer offers the saved address ("Use this again"), or null when it does: found to
 * be a copy of another address, or one of a pair of lookalikes this phone could not order
 * (lib/lookalike-memory.ts). Either way it is not known any more (knownAddresses).
 */
export function savedHeldBack(saved: SavedSlice | null): "copy" | "disputed" | null {
  if (!saved?.address) return null;
  if (copiedFrom(saved.address).length > 0) return "copy";
  return disputedWith(saved.address).length > 0 ? "disputed" : null;
}

/**
 * When this phone first sent money out to `address`, for the record about to be written at `now`:
 * kept while the account stays the same (another reference tag on it included), `now` when it
 * changes. A record from before `firstAt` has only its last use, the earliest date this phone still
 * knows for it.
 */
export function firstUseOf(previous: SavedSlice | null, address: string, now: string): string {
  const account = (a: string) => baseAccountOf(a) ?? a; // an M... address pays the account inside it
  if (previous?.address && account(previous.address) === account(address)) return previous.firstAt ?? previous.at ?? now;
  return now;
}

/**
 * The saved cash-out address as lib/lookalike.ts counts it: the address itself; or, once a check found
 * it to be a copy, each older address it copies in its place (never sent to, so said as entered, not as
 * sent to: KnownAddress.insteadOf). The copy itself is then held back (knownAddresses).
 */
function savedKnown(saved: SavedSlice | null, originals: (address: string) => string[]): KnownAddress[] {
  if (!saved?.address) return [];
  const copied = originals(saved.address);
  if (copied.length > 0) return copied.map((address): KnownAddress => ({ address, kind: "saved", insteadOf: saved.address }));
  return [{ address: saved.address, kind: "saved", since: saved.firstAt ?? saved.at }];
}

/**
 * Every account this device has a reason to trust, for lib/lookalike.ts, and every one it holds back:
 * its own accounts, the ones it paid before, the address it last sent money out to, and the accounts it
 * found to be a copy or could not order against a lookalike. Read at the moment of asking, never kept,
 * so a payment made a second ago is in it.
 *
 * OWN MEANS KIND "user" (lib/keystore.ts): an account somebody created or restored here on purpose.
 * A "throwaway" is the per-link account a claim produced, and whoever made the link holds its key
 * too, so it is neither own nor known: one practice link would otherwise make any account "yours",
 * and every real account that resembles it a copy.
 *
 * AN ACCOUNT FOUND TO BE A COPY, or one of a pair this phone could not order (lib/lookalike-memory.ts),
 * carries that (KnownAddress.copyOf, disputedWith) wherever it is on record, and is held back even when
 * it is on no record any more: a payment to it taken back, the saved cash-out address forgotten. The older
 * account it copies counts in its place (KnownAddress.insteadOf), so another copy of that one is compared
 * with it and refused, without being called an account this phone paid: it was only asked for, or entered
 * on /send-out. Own accounts are never in doubt.
 */
export function knownAddresses(accounts: readonly { address: string; kind: AccountKind }[]): KnownAddress[] {
  const pairs = keptDisputes();
  const copies = keptCopies();
  const marked = (k: KnownAddress): KnownAddress => {
    const [of] = copiedFrom(k.address, copies);
    const others = disputedWith(k.address, pairs);
    return { ...k, ...(of ? { copyOf: of } : {}), ...(others.length > 0 ? { disputedWith: others } : {}) };
  };
  const own = accounts.filter((a) => a.kind === "user").map((a): KnownAddress => ({ address: a.address, kind: "own" }));
  const paid = loadContacts().map((c): KnownAddress => marked({ address: c.address, kind: "paid", name: c.name, since: c.firstAt }));
  const saved = savedKnown(readSavedDestination(), (address) => copiedFrom(address, copies)).map(marked);
  const all = [...own, ...paid, ...saved];
  const listed = new Set(all.map((k) => baseOf(k.address)));
  const add = (k: KnownAddress) => {
    if (listed.has(k.address)) return; // on record already, or listed once for another copy
    listed.add(k.address);
    all.push(marked(k));
  };
  for (const k of paid) for (const address of copiedFrom(k.address, copies)) add({ address, kind: "paid", insteadOf: k.address });
  for (const address of [...copies.map(([copy]) => copy), ...pairs.flatMap(heldIn)]) add({ address, kind: "held" });
  return all;
}
