/**
 * ONE SIGNED TRANSACTION TAKES ITS PLACES ONCE.
 *
 * A send takes places in its sender's name before the network has judged it: one of the pilot's few
 * transactions (lib/pilot.ts), a share of the day's escrow (lib/caps.ts), a sponsored balance
 * (lib/send-budget.ts). The signature check (lib/client-signed.ts) keeps a stranger from naming
 * somebody else's account. It does not stop a copy: a transaction is public from the moment it is
 * on the network, and until its time window closes anybody can post it here again. The ledger runs
 * it once, but Horizon answers the copy with the first one's success (measured 2026-12-14), so
 * every copy kept a second set of the sender's places.
 *
 * So the first post leaves the transaction's hash in the store, and a copy reserves nothing and is
 * signed by nobody. It is answered "undecided", with the hash, which every client settles by asking
 * the ledger. Never with a refusal: a browser can repeat a request by itself, and a refusal would
 * read as "your money has not moved" for money that has.
 *
 * A transaction that definitely did not happen takes its mark back, so it can be posted again. A
 * store that cannot be read lets it through: the places themselves refuse there, on mainnet.
 */
import type { Transaction } from "@stellar/stellar-sdk";
import { kvConfigFromEnv } from "./rate-limit.js";
import { SubmitUnconfirmedError, isSubmitUnconfirmed } from "./stellar.js";
import { storeCommand } from "./store-command.js";

const STORE = "posted-transaction store";
/** How long a transaction without an end is remembered. Our own clients' end within three minutes. */
const LONGEST_SECONDS = 172_800;

/** Until a copy would be refused as expired anyway, and a minute more for the clocks in between. */
export function rememberForSeconds(tx: Transaction, now = Date.now()): number {
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (maxTime === 0) return LONGEST_SECONDS;
  return Math.min(LONGEST_SECONDS, Math.max(0, Math.ceil(maxTime - now / 1000)) + 60);
}

export async function postedOnce<T>(tx: Transaction, network: string, run: () => Promise<T>): Promise<T> {
  const kv = kvConfigFromEnv();
  if (!kv) return run();
  const hash = tx.hash().toString("hex");
  const key = `posted:${network}:${hash}`;

  let first: boolean;
  try {
    first = (await storeCommand(kv, ["SET", key, "1", "NX", "EX", rememberForSeconds(tx)], STORE)) === "OK";
  } catch (e) {
    console.warn(`[posted-once] taking a transaction without its mark: ${(e as Error).message}`);
    return run();
  }
  if (!first) throw new SubmitUnconfirmedError("this transaction was posted here before", hash);

  const forget = () => storeCommand(kv, ["DEL", key], STORE).catch(() => undefined);
  try {
    const out = await run();
    // An answer with an `error` in it is a refusal from before anything was submitted.
    if (out && typeof out === "object" && "error" in out) await forget();
    return out;
  } catch (e) {
    if (!isSubmitUnconfirmed(e)) await forget();
    throw e;
  }
}
