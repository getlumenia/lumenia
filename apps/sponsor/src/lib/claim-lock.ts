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
 * on a pot's last share "nothing left", told to the very person who had the money. So the transaction a
 * claim went out in is remembered beside the lock, under the link and its payout, and a refusal of the
 * same claim is answered with that transaction, which the claim screen settles on the ledger.
 */
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { claimMessageBytes } from "./claim-message.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import { storeFetch } from "./store-fetch.js";

/**
 * When a lock nobody released lapses. It starts again when the claim is sent, so it outlives the
 * claim's 60 s time bound (checked where that bound is set, lib/soroban-relay.ts).
 */
export const CLAIM_LOCK_SECONDS = 90;

/** A day: long enough for a phone that lost its signal and opens the link again in the evening. */
export const CLAIM_MEMORY_SECONDS = 86_400;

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
  /** The transaction an earlier post of this claim, to this payout, went out in. Null when there was none, or nobody can say. */
  sentBefore(): Promise<string | null>;
  /** The outcome is known, or nothing was sent. Never throws: a lock that stays lapses by itself. */
  release(): Promise<void>;
}

const noLock: ClaimTurn = { sent: async () => {}, sentBefore: async () => null, release: async () => {} };

export async function takeClaimTurn(call: ClaimCall): Promise<ClaimTurn> {
  const kv = kvConfigFromEnv();
  if (!kv || !signedByLinkKey(call)) return noLock;
  const link = `${call.network}:${call.contract}:${call.link.toString("hex")}`;
  const key = `v2claim:${link}${call.method === "claim_share" ? `:${call.payout}` : ""}`;
  const memory = `v2claimed:${link}:${call.payout}`;
  const token = crypto.randomUUID();
  // What the lock holds: whose it is, which payout it claims for, and the hash once there is one.
  let held = `${token}|${call.payout}|`;

  const pipeline = async (cmds: string[][]): Promise<unknown[]> => {
    const res = await storeFetch(`${kv.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
      body: JSON.stringify(cmds),
    });
    if (!res.ok) throw new Error(`the store returned ${res.status}`);
    const rows = (await res.json()) as Array<{ result?: unknown; error?: string }>;
    return cmds.map((_, i) => {
      if (!rows[i] || rows[i]!.error) throw new Error(`store error: ${rows[i]?.error ?? "no reply"}`);
      return rows[i]!.result;
    });
  };

  try {
    const [took, current] = await pipeline([
      ["SET", key, held, "NX", "EX", String(CLAIM_LOCK_SECONDS)],
      ["GET", key],
    ]);
    if (took !== "OK") {
      const [, payout = "", hash = ""] = String(current ?? "").split("|");
      return { ...noLock, heldBy: { payout, hash } };
    }
  } catch (e) {
    console.warn(`[claim-lock] no lock for this claim: ${(e as Error).message}`);
    return noLock;
  }

  return {
    async sent(hash) {
      const next = `${token}|${call.payout}|${hash}`;
      try {
        await pipeline([
          ["EVAL", FENCED_SET, "1", key, held, next, String(CLAIM_LOCK_SECONDS)],
          ["SET", memory, hash, "EX", String(CLAIM_MEMORY_SECONDS)],
        ]);
        held = next;
      } catch (e) {
        console.warn(`[claim-lock] the hash was not kept: ${(e as Error).message}`);
      }
    },
    async sentBefore() {
      const before = await pipeline([["GET", memory]]).then(([value]) => String(value ?? ""), () => "");
      return /^[0-9a-f]{64}$/.test(before) ? before : null;
    },
    async release() {
      await pipeline([["EVAL", FENCED_DEL, "1", key, held]]).catch((e: Error) => console.warn(`[claim-lock] the lock is left to lapse: ${e.message}`));
    },
  };
}

/** Did this link's key sign exactly this claim, for this payout, on this escrow and network? */
function signedByLinkKey(call: ClaimCall): boolean {
  try {
    const message = claimMessageBytes({ group: call.method === "claim_share", passphrase: call.passphrase, contract: call.contract, linkPublicKey: call.link, payout: call.payout });
    return Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(call.link)).verify(message, call.sig);
  } catch {
    return false;
  }
}
