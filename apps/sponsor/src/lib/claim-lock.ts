/**
 * One sponsor-paid claim at a time for one link.
 *
 * /v2-claim calls for one link that run together all pass simulation, because none of them has landed
 * yet. One lands, the others fail on the ledger, and a transaction that fails there has still cost
 * the sponsor its fee. So a claim takes a short lock in the shared store before it simulates, and
 * holds it until its outcome is known. A single link is one lock. A group link is one lock per
 * payout: many people claiming a share at once is correct, and only the same payout twice is a
 * duplicate.
 *
 * Only a call the link key really signed may take the lock, which is checked here without the
 * network. Link ids are public on the ledger, so otherwise anybody could keep a link's lock busy with
 * junk signatures and hold its recipient out. A call that does not verify goes on without a lock, and
 * the simulation refuses it before any fee.
 *
 * The lock saves fees and decides nothing. Without a store, or when the store fails, a claim goes on
 * without one and the escrow decides.
 *
 * AND WHAT BECAME OF THE SAME CLAIM BEFORE. A browser repeats a POST by itself when its connection died
 * before the answer came (seen with Chromium 160, more than two minutes later), and the page only sees
 * the second answer. The escrow had paid the first one, so it refused the second: "already claimed", or
 * on a pot's last share "nothing left", told to the very person who had the money. So the
 * transactions a claim went out in are remembered beside the lock, under the link and its payout, and a
 * refusal of the same claim is answered with the one that paid it. More than one is kept, because a
 * second post can reach the ledger too, through a server that has not seen the first one land: it fails
 * there, and remembered alone it took the place of the transaction that had paid.
 *
 * A copy that comes while the first post is still being made waits for that one's transaction. "Busy,
 * try again" was true of the copy, and the page that read it had its money three seconds later.
 */
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { claimMessageBytes } from "./claim-message.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import { storeCommands, type StoreCommand } from "./store-command.js";

const STORE = "claim store";
/**
 * When a lock nobody released lapses. It starts again when the claim is sent, so it outlives the
 * claim's 60 s time bound (checked where that bound is set, lib/soroban-relay.ts).
 */
export const CLAIM_LOCK_SECONDS = 90;

/** A day: long enough for a phone that lost its signal and opens the link again in the evening. */
export const CLAIM_MEMORY_SECONDS = 86_400;
/** How many of one claim's transactions are remembered: a person's own tries and the browser's repeats of them. */
const CLAIM_POSTS = 4;
/**
 * How long a copy waits for the transaction of the post before it: leasing, simulating and signing take a
 * second or three, and a claim that waits for a new link takes six more (checked in lib/soroban-relay.ts).
 */
export const CLAIM_WAIT = { stepMs: 1_000, steps: 12 } as const;

/** Both act only while the lock still holds the value this claim wrote, never on a successor's. */
const FENCED_SET =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2]); redis.call('expire', KEYS[1], ARGV[3]); return 1 else return 0 end";
const FENCED_DEL = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

export interface ClaimCall {
  network: string;
  passphrase: string;
  /** The escrow that holds the link. */
  contract: string;
  /** "claim" (one-to-one) or "claim_share" (group). */
  method: string;
  link: Buffer;
  payout: string;
  sig: Buffer;
}

export interface ClaimTurn {
  /** Set when another call holds the lock: its payout, and its transaction's hash ("" before it was sent). */
  heldBy?: { payout: string; hash: string };
  /** The claim may be on the network now: keep its hash for a repeat of the same call. Never throws. */
  sent(hash: string): Promise<void>;
  /** The transactions this claim, to this payout, went out in, the newest first. Empty when there are none, or nobody can say. */
  sentBefore(): Promise<string[]>;
  /** The outcome is known, or nothing was sent. Never throws: a lock that stays lapses by itself. */
  release(): Promise<void>;
}

const noLock: ClaimTurn = { sent: async () => {}, sentBefore: async () => [], release: async () => {} };

export async function takeClaimTurn(call: ClaimCall, wait: { stepMs: number; steps: number } = CLAIM_WAIT): Promise<ClaimTurn> {
  const kv = kvConfigFromEnv();
  if (!kv || !signedByLinkKey(call)) return noLock;
  const link = `${call.network}:${call.contract}:${call.link.toString("hex")}`;
  const key = `v2claim:${link}${call.method === "claim_share" ? `:${call.payout}` : ""}`;
  const memory = `v2claimed:${link}:${call.payout}`;
  const token = crypto.randomUUID();
  // What the lock holds: whose it is, which payout it claims for, and the hash once there is one.
  let held = `${token}|${call.payout}|`;

  const ask = (commands: StoreCommand[]) => storeCommands(kv, commands, STORE);
  const remember = (hash: string): StoreCommand[] => [
    ["LPUSH", memory, hash],
    ["LTRIM", memory, 0, CLAIM_POSTS - 1],
    ["EXPIRE", memory, CLAIM_MEMORY_SECONDS],
  ];
  const notKept = (e: Error) => console.warn(`[claim-lock] the hash was not kept: ${e.message}`);
  /** No lock, but the memory all the same: a store that takes no writes can still say what paid this claim. */
  const unlocked: ClaimTurn = {
    sent: (hash) => ask(remember(hash)).then(() => undefined, notKept),
    sentBefore: async () => {
      const [kept] = await ask([["LRANGE", memory, 0, CLAIM_POSTS - 1]]).catch(() => [null]);
      return (Array.isArray(kept) ? kept.map(String) : []).filter((hash) => /^[0-9a-f]{64}$/.test(hash));
    },
    release: async () => {},
  };

  for (let waited = 0; ; waited++) {
    let heldBy: { payout: string; hash: string };
    try {
      const [took, current] = await ask([
        ["SET", key, held, "NX", "EX", CLAIM_LOCK_SECONDS],
        ["GET", key],
      ]);
      if (took === "OK") break;
      const [, payout = "", hash = ""] = String(current ?? "").split("|");
      heldBy = { payout, hash };
    } catch (e) {
      console.warn(`[claim-lock] no lock for this claim: ${(e as Error).message}`);
      return unlocked;
    }
    // This very claim, not sent yet: its transaction is a moment away, or it was refused and the lock is free.
    if (heldBy.hash || heldBy.payout !== call.payout || waited >= wait.steps) return { ...unlocked, heldBy };
    await new Promise((r) => setTimeout(r, wait.stepMs));
  }

  return {
    ...unlocked,
    async sent(hash) {
      const next = `${token}|${call.payout}|${hash}`;
      await ask([["EVAL", FENCED_SET, 1, key, held, next, CLAIM_LOCK_SECONDS], ...remember(hash)]).then(() => void (held = next), notKept);
    },
    async release() {
      await ask([["EVAL", FENCED_DEL, 1, key, held]]).catch((e: Error) => console.warn(`[claim-lock] the lock is left to lapse: ${e.message}`));
    },
  };
}

/** Did this link's key sign exactly this claim, for this payout, on this escrow and network? */
export function signedByLinkKey(call: ClaimCall): boolean {
  try {
    const message = claimMessageBytes({ group: call.method === "claim_share", passphrase: call.passphrase, contract: call.contract, linkPublicKey: call.link, payout: call.payout });
    return Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(call.link)).verify(message, call.sig);
  } catch {
    return false;
  }
}
