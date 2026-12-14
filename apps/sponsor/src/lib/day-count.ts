/**
 * ONE COUNT A DAY, FOR ONE OR TWO LIMITS AT ONCE.
 *
 * Several budgets of this service count THINGS in one UTC day, not dollars: sponsored balances
 * (lib/send-budget.ts), practice money (lib/faucet-budget.ts), new contacts (lib/waitlist.ts), and how
 * many exits one account may ask the sponsor to pay for (lib/exit-budget.ts). They all count the same
 * way, so the counting is here and each budget says only what it counts, how many, and how a refusal
 * reads.
 *
 * Every limit of one call moves by one in one request (lib/reservation.ts) and is checked on the new
 * total, so two requests cannot both pass a read-then-write gap. The first limit that is over gives all
 * of them back and answers its own sentence. `release` gives them back later, for something that turned
 * out not to have happened. A count whose answer was lost keeps no place either.
 *
 * With a `name` a call counts a THING, not itself: the day keeps a set of names, and asking again for
 * one that is already in it adds nothing. One whose answer was lost may stay in the set, where it counts
 * its own thing once.
 *
 * A store that cannot be read: a budget that fails CLOSED refuses, and one that fails OPEN counts in
 * this isolate instead, so its bound gets weaker and never disappears.
 */
import { kvConfigFromEnv } from "./rate-limit.js";
import { reserve } from "./reservation.js";
import { storeCommands, takeBackInStore, type StoreConn } from "./store-command.js";

export interface DayLimit {
  key: string;
  /** How many fit in the day. */
  max: number;
  /** What the caller is told when this limit is the one that is over. */
  refusal: string;
}
/** What a call counts against: what one request can move together. */
export type DayLimits = [DayLimit] | [DayLimit, DayLimit];

export interface DayCountVerdict {
  ok: boolean;
  reason?: string;
  /** Call this when the counted thing definitely did not happen, to give the day's places back. */
  release?: () => Promise<void>;
}

export interface DayCountOptions {
  /** What the counter is called in a log line and in a fail-closed refusal ("the day's send counter"). */
  counter: string;
  /** Set for a budget that fails closed: what then does not happen ("no sponsored send is made"). */
  failClosed?: string;
  /** Which thing is counted, when the same one can be asked for twice. Without it every call counts. */
  name?: string;
  now?: number;
}

/** 48h so a bucket outlives its day even with clock skew, then self-cleans (as lib/caps.ts). */
const DAY_KEY_SECONDS = 172_800;
const STORE = "day count store";

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** `<what>:<network>:day:<YYYY-MM-DD>`, and one name's share of that day with `who`. */
export function dayCountKey(what: string, now: number, who?: string, network = process.env.STELLAR_NETWORK ?? "testnet"): string {
  return `${what}:${network}:day:${utcDay(now)}${who ? `:${who}` : ""}`;
}

/** One call, counted: what each limit stands at now, and how to undo it. Undoing twice undoes once. */
interface Counted {
  totals: number[];
  giveBack: () => Promise<void>;
}

const keysOf = (limits: DayLimits) => limits.map((l) => l.key) as [string] | [string, string];

async function countInStore(kv: StoreConn, keys: [string] | [string, string], name: string | undefined): Promise<Counted> {
  if (name !== undefined) return nameInStore(kv, keys, name);
  const { totals, giveBack } = await reserve(kv, keys, 1n, { store: STORE, keepSeconds: DAY_KEY_SECONDS });
  return { totals: totals.map(Number), giveBack };
}

/** A set of names instead of a number: adding or removing one twice is adding or removing it once. */
async function nameInStore(kv: StoreConn, keys: string[], name: string): Promise<Counted> {
  const answers = await storeCommands(kv, keys.flatMap((key) => [["SADD", key, name], ["EXPIRE", key, DAY_KEY_SECONDS], ["SCARD", key]]), STORE);
  // An answer that is not a count must never read as "under the limit".
  const count = (i: number): number => {
    const n = Number(answers[i] ?? Number.NaN);
    if (!Number.isInteger(n)) throw new Error(`${STORE} error: the store answered without a count`);
    return n;
  };
  // Only what this call added is ever given back: a name that was there before belongs to the call that added it.
  const added = keys.filter((_, i) => count(i * 3) === 1);
  return {
    totals: keys.map((_, i) => count(i * 3 + 2)),
    giveBack: async () => void (await Promise.all(added.splice(0).map((key) => takeBackInStore(kv, ["SREM", key, name], STORE)))),
  };
}

/* The per-isolate counts: the fallback where a budget is not meant to fail closed. */
let localDay = "";
const local = new Map<string, number>();
const localNames = new Set<string>();

function startIsolateDay(day: string): void {
  localDay = day;
  local.clear();
  localNames.clear();
}

/** Tests only: forget the per-isolate counts. */
export function __resetDayCountsForTests(): void {
  startIsolateDay("");
}

function countInIsolate(keys: string[], name: string | undefined, day: string): Counted {
  if (day !== localDay) startIsolateDay(day);
  const entry = (key: string) => `${key} ${name}`;
  const added = keys.filter((key) => name === undefined || !localNames.has(entry(key)));
  for (const key of added) {
    local.set(key, (local.get(key) ?? 0) + 1);
    if (name !== undefined) localNames.add(entry(key));
  }
  return {
    totals: keys.map((key) => local.get(key) ?? 0),
    giveBack: async () => {
      // A day that is over has been forgotten, and with it what this call added.
      for (const key of day === localDay ? added.splice(0) : []) {
        local.set(key, local.get(key)! - 1);
        localNames.delete(entry(key));
      }
    },
  };
}

/** Count one thing against every limit today. On `ok: false` nothing stays counted. */
export async function countToday(limits: DayLimits, opts: DayCountOptions): Promise<DayCountVerdict> {
  const kv = kvConfigFromEnv();
  const inIsolate = () => countInIsolate(keysOf(limits), opts.name, utcDay(opts.now ?? Date.now()));

  let counted: Counted;
  if (!kv) {
    if (opts.failClosed) return { ok: false, reason: `${opts.counter} is not configured, so ${opts.failClosed} (fail-closed)` };
    counted = inIsolate();
  } else {
    try {
      counted = await countInStore(kv, keysOf(limits), opts.name);
    } catch (e) {
      if (opts.failClosed) return { ok: false, reason: `${opts.counter} is unavailable, so ${opts.failClosed} (fail-closed): ${(e as Error).message}` };
      console.warn(`[day-count] ${opts.counter} is unavailable, counting in this isolate: ${(e as Error).message}`);
      counted = inIsolate();
    }
  }

  const over = limits.find((l, i) => counted.totals[i]! > l.max);
  if (over) {
    await counted.giveBack();
    return { ok: false, reason: over.refusal };
  }
  return { ok: true, release: counted.giveBack };
}
