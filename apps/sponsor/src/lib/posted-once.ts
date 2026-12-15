/**
 * ONE SIGNED TRANSACTION IS TAKEN ONCE.
 *
 * What the sponsor does with a signed transaction it does in that account's name, before the network
 * has judged it: one of the pilot's few places (lib/pilot.ts), a share of the day's dollars
 * (lib/caps.ts), a sponsored balance (lib/send-budget.ts), a bid from the day's fee budget, and a
 * signature. The signature check (lib/client-signed.ts) keeps a stranger from naming somebody else's
 * account. It does not stop a copy: a transaction is public from the moment it is on the network, and
 * until its time window closes anybody can post it here again. The ledger runs it once, but Horizon
 * answers the copy with the first one's success (measured 2026-12-14), so every copy was taken as a
 * new send.
 *
 * So the first post leaves a mark under the transaction's hash, and a copy reserves nothing and is
 * signed by nobody. It is answered "undecided", with the hash, which every client settles by asking
 * the ledger.
 *
 * NEVER WITH A REFUSAL. A browser repeats a POST by itself when its connection died before the answer
 * came (seen with Chromium 160, more than two minutes later), and the page only sees the second
 * answer. By then the time window may have closed, the sponsor may be halted, or the limiter may be
 * full. Each of those is true of the copy, and each reads as "your money has not moved" for money
 * that has. So the Worker asks `postedBefore` before it lets any refusal out of these routes.
 *
 * The mark is this post's own: it holds a random value, and only the post that wrote it takes it back,
 * when the transaction never got as far as a ledger. It can then be posted again. One that a ledger
 * included and failed keeps its mark: it can never land, and each copy of it was one more submission
 * with a bid of its own, until the day's fee budget refused somebody else's cash-out. A store that
 * cannot be read lets a transaction through: the places themselves refuse there, on mainnet, and a way
 * out is never closed by a store. But then nobody knows whether this is a first post, so when it is
 * refused the store is asked once more before the refusal goes out.
 */
import { TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { PublicRefusal } from "./caps.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import { SubmitUnconfirmedError, isFailedOnLedger, isSubmitUnconfirmed } from "./stellar.js";
import { storeCommand, takeBackInStore, type StoreConn } from "./store-command.js";

const STORE = "posted-transaction store";
/** Two days: longer than a device keeps a request it could not finish. Our own clients' transactions end within three minutes. */
export const REMEMBER_SECONDS = 172_800;

export const TOO_LONG = "that transaction stays valid for too long; check this device's date and time, then build and sign it again";

/**
 * Refuse a transaction that could still be taken after its mark is gone: one with no end, or with an
 * end further away than a mark is kept. For the two routes that hold something in the sender's name
 * (worker.ts, `sentOnce`). A way out is never asked this: nobody is refused their own money, and a
 * copy of an endless one costs the sponsor one bid in two days.
 */
export function refuseLongLived(tx: Transaction, now = Date.now()): void {
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (maxTime === 0 || maxTime * 1000 > now + (REMEMBER_SECONDS - 60) * 1000) throw new PublicRefusal(TOO_LONG);
}

/** Takes the mark back while it still holds this post's value. */
const FORGET = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

const markKey = (network: string, hash: string): string => `posted:${network}:${hash}`;

/** Whose post this is, by the mark: the first one, a copy of an earlier one, or nobody can say. */
type Post = "first" | "copy" | "unknown";

async function whose(kv: StoreConn, key: string, value: string): Promise<Post> {
  const held = await storeCommand(kv, ["GET", key], STORE).catch(() => null);
  return held === null ? "unknown" : held === value ? "first" : "copy";
}

/**
 * Leave the mark, and say whose post this is.
 *
 * A lost answer does not say whether the mark was left, so it is left once more, and what is there
 * after that says whose it is. Only that read is believed, never the second SET's own answer: when the
 * first one was slow and not lost, it may arrive just before the second, which then finds a mark there
 * and would call this post a copy of itself. The read is a request of its own, because a store can
 * serve reads and refuse writes, and one refused command in a request hides the others' answers.
 */
async function mark(kv: StoreConn, key: string, value: string): Promise<Post> {
  const leave = ["SET", key, value, "NX", "EX", REMEMBER_SECONDS];
  try {
    return (await storeCommand(kv, leave, STORE)) === "OK" ? "first" : "copy";
  } catch (e) {
    console.warn(`[posted-once] the mark was not answered: ${(e as Error).message}`);
  }
  await storeCommand(kv, leave, STORE).catch(() => null);
  return whose(kv, key, value);
}

/** A copy of a transaction that was posted here before: undecided, by the hash its own account signed. */
export class PostedBeforeError extends SubmitUnconfirmedError {
  constructor(hash: string) {
    super("this transaction was posted here before", hash);
  }
}

export async function postedOnce<T>(tx: Transaction, network: string, run: () => Promise<T>): Promise<T> {
  const kv = kvConfigFromEnv();
  if (!kv) return run();
  const hash = tx.hash().toString("hex");
  const key = markKey(network, hash);
  const value = crypto.randomUUID();
  const post = await mark(kv, key, value);
  if (post === "copy") throw new PostedBeforeError(hash);

  /** Nothing was submitted: the mark goes, and the transaction can be posted again. */
  const refused = async () => {
    if (post === "unknown" && (await whose(kv, key, value)) === "copy") throw new PostedBeforeError(hash);
    await takeBackInStore(kv, ["EVAL", FORGET, 1, key, value], STORE);
  };
  let out: T;
  try {
    out = await run();
  } catch (e) {
    if (!isSubmitUnconfirmed(e) && !isFailedOnLedger(e)) await refused();
    throw e;
  }
  // An answer with an `error` in it is a refusal from before anything was submitted.
  if (out && typeof out === "object" && "error" in out) await refused();
  return out;
}

/**
 * The hash of `envelope` when it was posted here before; null when it was not, when it is not a
 * transaction, and when the store does not say. `mayRead` is asked only about a body that names a
 * transaction, so junk does not use up the reads of whoever shares its address. Reads only, never throws.
 */
export async function postedBefore(envelope: unknown, networkPassphrase: string, network: string, mayRead: () => boolean = () => true): Promise<string | null> {
  const kv = kvConfigFromEnv();
  if (!kv || typeof envelope !== "string") return null;
  try {
    const hash = TransactionBuilder.fromXDR(envelope, networkPassphrase).hash().toString("hex");
    if (!mayRead()) return null;
    return (await storeCommand(kv, ["GET", markKey(network, hash)], STORE)) === null ? null : hash;
  } catch {
    return null;
  }
}
