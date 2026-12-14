/**
 * COUNTS THAT CAN ALWAYS BE GIVEN BACK.
 *
 * A wallet's pilot places (lib/pilot.ts), the day's dollars (lib/caps.ts) and the day's numbers of
 * things (lib/day-count.ts) are counted before the thing they count has happened, and given back when
 * it did not. Two lost answers used to break that. When the answer to the count itself was lost, the
 * store had counted and the caller could only refuse, with nothing to give back by: five such moments
 * held all five places of a wallet that had sent nothing. And when the answer to the give-back was
 * lost, it could not be sent again, because it might count twice.
 *
 * So every reservation leaves a receipt: a key of its own, written LAST in the same request. The
 * give-back is one script that removes the receipt and moves the counters, and acts only while the
 * receipt is there. It runs once however often it is sent, and it does nothing for a count that never
 * happened. A reservation whose answer is lost is given back on the spot, and its caller is told that
 * it holds nothing.
 *
 * The counters stay plain numbers under their own keys, so everything that reads them reads what it
 * read before. A count the store carries out only after its give-back (a request that was held up for
 * longer than the store's deadline) still stays, on the safe side: it counts too much, never too little.
 */
import { storeCommands, takeBackInStore, type StoreConn } from "./store-command.js";
import { StoreTimeoutError } from "./store-fetch.js";

export interface Reservation {
  /** Each counter's total with this reservation in it, in the order asked. */
  totals: bigint[];
  /** Give all of it back. Safe to call more than once; never throws. */
  giveBack: () => Promise<void>;
}

/** Longer than any request of this service runs, so a give-back always finds its receipt. */
const RECEIPT_SECONDS = 600;
const HELD = "held";

/** KEYS[1] the receipt, then the counters; ARGV[1] what a receipt holds, ARGV[2] the amount, negative. */
const GIVE_BACK_ONE =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[1]); redis.call('incrby', KEYS[2], ARGV[2]); return 1 else return 0 end";
const GIVE_BACK_TWO =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[1]); redis.call('incrby', KEYS[2], ARGV[2]); redis.call('incrby', KEYS[3], ARGV[2]); return 1 else return 0 end";

/** A total as the store writes it, a number or digits in a string. Anything else is no count. */
function totalIn(answer: unknown, store: string): bigint {
  if (typeof answer === "number" ? Number.isInteger(answer) : typeof answer === "string" && /^-?\d+$/.test(answer)) return BigInt(answer as number | string);
  throw new Error(`${store} error: the store answered without a count`);
}

/**
 * Add `amount` to one counter, or to two that move together, in one request. Throws when the store did
 * not say that it did, and then nothing stays counted.
 */
export async function reserve(
  kv: StoreConn,
  counters: [string] | [string, string],
  amount: bigint,
  opts: {
    /** What the store is called in an error ("pilot store"). */
    store: string;
    /** How long a counter is kept after its last move; without it, for good. */
    keepSeconds?: number;
  },
): Promise<Reservation> {
  const receipt = `receipt:${crypto.randomUUID()}`;
  const script = counters.length === 1 ? GIVE_BACK_ONE : GIVE_BACK_TWO;
  const giveBack = (again?: boolean) => takeBackInStore(kv, ["EVAL", script, 1 + counters.length, receipt, ...counters, HELD, String(-amount)], opts.store, again);

  const expire = (key: string) => (opts.keepSeconds === undefined ? [] : [["EXPIRE", key, opts.keepSeconds]]);
  const moves = counters.map((key) => [["INCRBY", key, String(amount)], ...expire(key)]);
  try {
    const answers = await storeCommands(kv, [...moves.flat(), ["SET", receipt, HELD, "EX", RECEIPT_SECONDS]], opts.store);
    return { totals: counters.map((_, i) => totalIn(answers[i * moves[0]!.length], opts.store)), giveBack: () => giveBack() };
  } catch (e) {
    // The caller is waiting to refuse: a store that already let its whole deadline pass is given one more, not two.
    await giveBack(!(e instanceof StoreTimeoutError));
    throw e;
  }
}
