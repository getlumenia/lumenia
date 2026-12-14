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
 * So every reservation leaves a receipt: a key of its own, written FIRST by the one script that moves
 * the counters. The give-back is one script that removes the receipt and moves them back, and acts only
 * while the receipt is there. It runs once however often it is sent, and it does nothing for a count
 * that never happened. A reservation whose answer is lost is given back on the spot, and its caller is
 * told that it holds nothing.
 *
 * One script and not a list of commands, because the store answers every command of a list by itself.
 * It could refuse the count and still take the receipt (a replica that became the master in between):
 * giving that back let a wallet send a sixth time, and $55 go out under a cap of $50. Or it took the
 * count and refused the receipt, and the place was gone for good. A script is refused at its first
 * write, when nothing has happened yet, or it runs. Only a counter that holds no number stops it half
 * way, and the give-back walks the counters in the same order, so it undoes exactly those that moved.
 *
 * The counters stay plain numbers under their own keys, so everything that reads them reads what it
 * read before. A count the store carries out only after its give-back (a request that was held up for
 * longer than the store's deadline) still stays, on the safe side: it counts too much, never too little.
 */
import { storeCommand, takeBackInStore, type StoreConn } from "./store-command.js";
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

/**
 * KEYS[1] the receipt, then the counters; ARGV[1] what a receipt holds, ARGV[2] how long it is kept,
 * ARGV[3] the amount, ARGV[4] how long a counter is kept after this move (left out: for good). Answers
 * each counter's new total. cli/fenced-script.ts answers this exact script, so keep the two in step.
 */
export const RESERVE_SCRIPT =
  "redis.call('set', KEYS[1], ARGV[1], 'EX', ARGV[2]) local totals = {} for i = 2, #KEYS do totals[i - 1] = redis.call('incrby', KEYS[i], ARGV[3]) if ARGV[4] then redis.call('expire', KEYS[i], ARGV[4]) end end return totals";

/** KEYS[1] the receipt, then the counters; ARGV[1] what a receipt holds, ARGV[2] the amount, negative. */
const GIVE_BACK_ONE =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[1]); redis.call('incrby', KEYS[2], ARGV[2]); return 1 else return 0 end";
export const GIVE_BACK_TWO =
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
  const keys = [`receipt:${crypto.randomUUID()}`, ...counters];
  const undo = counters.length === 1 ? GIVE_BACK_ONE : GIVE_BACK_TWO;
  const giveBack = (again?: boolean) => takeBackInStore(kv, ["EVAL", undo, keys.length, ...keys, HELD, String(-amount)], opts.store, again);
  const kept = opts.keepSeconds === undefined ? [] : [opts.keepSeconds];

  try {
    const answer = await storeCommand(kv, ["EVAL", RESERVE_SCRIPT, keys.length, ...keys, HELD, RECEIPT_SECONDS, String(amount), ...kept], opts.store);
    return { totals: counters.map((_, i) => totalIn(Array.isArray(answer) ? answer[i] : null, opts.store)), giveBack: () => giveBack() };
  } catch (e) {
    // The caller is waiting to refuse: a store that already let its whole deadline pass is given one more, not two.
    await giveBack(!(e instanceof StoreTimeoutError));
    throw e;
  }
}
