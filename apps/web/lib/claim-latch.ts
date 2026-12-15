"use client";

/**
 * What this phone has already asked for on a claim link, and where that money went.
 *
 * Its own file because two very different callers need it: lib/lumendrop.ts, which claims, and the
 * "leave this device" button, which is in the account menu on every screen and must not bring the
 * payment library with it. Only localStorage is touched here. lib/lumendrop.ts re-exports it, so
 * every existing import keeps working.
 */
import type { V2LinkKind } from "./lumendrop";

/* --------------------------- the device latch (one claim per link) ---------------------------
 * What this phone already asked for, per link. It is the only record that survives a lost response,
 * and a pool is where losing one costs somebody else their share: the relayer gives up watching
 * after ~60s while the transaction stays includable, so an attempt that really landed can come back
 * as a failure. A retry that minted a FRESH payout would present an address the contract's per-payout
 * dedupe has never seen, and the pool would pay this person twice and starve the last claimant.
 *
 * `attempted` is written before the claim is relayed and asserts NOTHING about where the money is.
 * `taken` is written only after a confirmed hash. The difference is the whole point: a screen may
 * say "it's yours" off `taken`, and must go and look before saying anything off `attempted`.
 *
 * NOT netKey(): a first-time claimant's device flag says practice until a mainnet claim lands and
 * flips it, so a network-scoped key would move under the latch on the very next render. A link id is
 * a 32-byte public key and is already unique across networks.
 */
const latchKey = (linkHex: string): string => `lumenia.v2claim.${linkHex.toLowerCase()}`;

export interface ClaimLatch {
  /** `attempted`: we asked and never saw the answer. `taken`: we saw the money land. */
  state: "attempted" | "taken";
  /** the payout account this device already asked the escrow to pay - the contract's dedupe key */
  payout: string;
  /** the account /home has since gathered that money into; absent while it is where the escrow paid it */
  movedTo?: string;
  /** which escrow answered, so a resume signs the same tag it signed the first time */
  link: V2LinkKind;
  /** unix ms */
  at: number;
}

/** What this device already asked for on this link, or null. Blocked storage answers null. */
export function readClaimLatch(linkHex: string): ClaimLatch | null {
  try {
    const raw = localStorage.getItem(latchKey(linkHex));
    if (!raw) return null;
    const l = JSON.parse(raw) as ClaimLatch;
    if (typeof l?.payout !== "string" || (l.state !== "attempted" && l.state !== "taken")) return null;
    // Anything but an explicit "group" reads as a single link: the group branch is the one that
    // changes what gets signed, and it may only be taken on a record that actually says so.
    return { ...l, link: l.link === "group" ? "group" : "single" };
  } catch {
    /* blocked storage or a record we can't read - never a reason to refuse a claim */
    return null;
  }
}

export function writeClaimLatch(linkHex: string, latch: ClaimLatch): void {
  try {
    localStorage.setItem(latchKey(linkHex), JSON.stringify(latch));
  } catch {
    /* private mode, a locked-down webview. The claim still runs; it just loses its guard. */
  }
}

/** The account the money of a claim is in now: the one the escrow paid, or the one it was gathered into. */
export function holderOf(latch: ClaimLatch): string {
  return latch.movedTo ?? latch.payout;
}

const LATCH_PREFIX = "lumenia.v2claim.";

/** Every latch on this device with its storage key; null for a record that cannot be read. */
function everyLatch(): [string, ClaimLatch | null][] {
  const keys: string[] = [];
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i);
    if (key?.startsWith(LATCH_PREFIX)) keys.push(key);
  }
  return keys.map((key) => {
    try {
      return [key, JSON.parse(localStorage.getItem(key) ?? "null") as ClaimLatch | null];
    } catch {
      return [key, null];
    }
  });
}

/** A relayed claim can land for a minute, and a browser's own repeat of one comes two minutes after it. */
const UNDER_WAY_MS = 10 * 60_000;

/**
 * The accounts a claim was asked into a short while ago with no answer yet: they may be empty now and
 * hold the money a moment later. A latch dated ahead of this clock counts too.
 */
export function claimsUnderWay(now = Date.now()): string[] {
  try {
    return everyLatch().flatMap(([, l]) => (l?.state === "attempted" && typeof l.payout === "string" && now - Number(l.at) < UNDER_WAY_MS ? [l.payout] : []));
  } catch {
    return [];
  }
}

/**
 * /home has moved the money of a link's account into this phone's own one, closed it and let its key go.
 * A link that paid it is told as in the account it went to: opened again, such a link used to say that its
 * money was in an account that had been removed from this phone, and to ask for a backup of it. Money was
 * there to move, so a claim whose answer was lost is known to have landed too.
 */
export function claimGatheredInto(from: string, into: string): void {
  try {
    for (const [key, l] of everyLatch()) {
      if (l && typeof l.payout === "string" && holderOf(l) === from) localStorage.setItem(key, JSON.stringify({ ...l, state: "taken", movedTo: into } satisfies ClaimLatch));
    }
  } catch {
    /* storage blocked: the link's screen stays as careful as it was */
  }
}

/**
 * Drop every ATTEMPTED latch on this device. "Leave this device" calls it next to the keystore wipe
 * (components/brand/DisconnectButton.tsx): an attempted latch names a payout this device will no
 * longer hold the key for, and the one thing it could still do is resume a claim into it (review
 * P0-8). `taken` latches stay: they record that money LANDED in a named account, which a backup can
 * bring back, and a reopened link then says so (`held: false`) rather than paying a second share.
 * A record that cannot be read is dropped too: nothing can resume from it. Returns how many went;
 * blocked storage drops nothing and answers 0.
 */
export function forgetAttemptedClaims(): number {
  try {
    const doomed = everyLatch().filter(([, l]) => l?.state !== "taken");
    for (const [key] of doomed) localStorage.removeItem(key);
    return doomed.length;
  } catch {
    return 0;
  }
}
