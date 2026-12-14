/**
 * ONE COUNT A DAY, FOR A FEW NAMES AT ONCE.
 *
 * Several budgets of this service count THINGS in one UTC day, not dollars: sponsored balances
 * (lib/send-budget.ts), practice money (lib/faucet-budget.ts), and how many exits one account may
 * ask the sponsor to pay for (lib/exit-budget.ts). They all count the same way, so the counting is
 * here and each budget says only what it counts, how many, and how a refusal reads.
 *
 * Every limit of one call moves by one in ONE pipeline (INCR and its EXPIRE, as the limiter and the
 * pilot slots move theirs) and is checked on the new total, so two requests cannot both pass a
 * read-then-write gap. The first limit that is over gives all of them back and answers its own
 * sentence. `release` gives them back later, for something that turned out not to have happened.
 *
 * A store that cannot be read: a budget that fails CLOSED refuses, and one that fails OPEN counts in
 * this isolate instead, so its bound gets weaker and never disappears.
 */
import { kvConfigFromEnv } from "./rate-limit.js";
import { storeFetch } from "./store-fetch.js";

export interface DayLimit {
  key: string;
  /** How many fit in the day. */
  max: number;
  /** What the caller is told when this limit is the one that is over. */
  refusal: string;
}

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
  now?: number;
}

/** 48h so a bucket outlives its day even with clock skew, then self-cleans (as lib/caps.ts). */
const DAY_KEY_TTL_SECONDS = "172800";

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** `<what>:<network>:day:<YYYY-MM-DD>`, and one name's share of that day with `who`. */
export function dayCountKey(what: string, now: number, who?: string, network = process.env.STELLAR_NETWORK ?? "testnet"): string {
  return `${what}:${network}:day:${utcDay(now)}${who ? `:${who}` : ""}`;
}

type KvConn = { url: string; token: string };
type KvReply = { result?: unknown; error?: string };

/** Move every key by one in one pipeline through `storeFetch` and its deadline; the new totals, in order. */
async function addToDays(kv: KvConn, keys: string[], delta: 1 | -1, counter: string): Promise<number[]> {
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify(keys.flatMap((key) => [[delta > 0 ? "INCR" : "DECR", key], ["EXPIRE", key, DAY_KEY_TTL_SECONDS]])),
  });
  if (!res.ok) throw new Error(`${counter}: the store returned ${res.status}`);
  const replies = (await res.json()) as KvReply[];
  return keys.map((_, i) => {
    const moved = replies[i * 2];
    const total = Number(moved?.result ?? Number.NaN);
    // An answer that is not a count must never read as "under the limit".
    if (!moved || moved.error || !Number.isFinite(total)) throw new Error(`${counter}: the store answered ${moved?.error ?? "no count"}`);
    return total;
  });
}

/* The per-isolate counts: the fallback where a budget is not meant to fail closed. */
let localDay = "";
const local = new Map<string, number>();

function addToLocalDays(keys: string[], delta: number, day: string): number[] {
  if (day !== localDay) {
    localDay = day;
    local.clear();
  }
  return keys.map((key) => {
    const next = (local.get(key) ?? 0) + delta;
    local.set(key, next);
    return next;
  });
}

/** Tests only: forget the per-isolate counts. */
export function __resetDayCountsForTests(): void {
  localDay = "";
  local.clear();
}

/** Count one thing against every limit today. On `ok: false` nothing stays counted. */
export async function countToday(limits: DayLimit[], opts: DayCountOptions): Promise<DayCountVerdict> {
  const day = utcDay(opts.now ?? Date.now());
  const keys = limits.map((l) => l.key);
  const kv = kvConfigFromEnv();
  const inIsolate = () => ({
    totals: addToLocalDays(keys, 1, day),
    giveBack: async () => void addToLocalDays(keys, -1, day),
  });

  let counted: { totals: number[]; giveBack: () => Promise<void> };
  if (!kv) {
    if (opts.failClosed) return { ok: false, reason: `${opts.counter} is not configured, so ${opts.failClosed} (fail-closed)` };
    counted = inIsolate();
  } else {
    try {
      counted = {
        totals: await addToDays(kv, keys, 1, opts.counter),
        giveBack: async () => void (await addToDays(kv, keys, -1, opts.counter).catch(() => {})),
      };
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
