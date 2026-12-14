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
 * A limit with a `name` counts THINGS, not requests: the day keeps a set of names, and asking again
 * for one that is already in it adds nothing.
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
  /** Which thing is counted, when the same one can be asked for twice. Without it every call counts. */
  name?: string;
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

/** One limit after a move: the day's total, and whether this call is what added to it. */
interface Moved {
  total: number;
  added: boolean;
}

/** A plain limit moves a number by one; a named one enters the day's set, or leaves it. */
function commandsFor({ key, name }: DayLimit, delta: 1 | -1): string[][] {
  const expire = ["EXPIRE", key, DAY_KEY_TTL_SECONDS];
  if (name === undefined) return [[delta > 0 ? "INCR" : "DECR", key], expire];
  return [[delta > 0 ? "SADD" : "SREM", key, name], expire, ["SCARD", key]];
}

/** An answer that is not a count must never read as "under the limit". */
function countIn(reply: KvReply | undefined, counter: string): number {
  const n = Number(reply?.result ?? Number.NaN);
  if (!reply || reply.error || !Number.isFinite(n)) throw new Error(`${counter}: the store answered ${reply?.error ?? "no count"}`);
  return n;
}

/** Move every limit by one in one pipeline through `storeFetch` and its deadline, in order. */
async function moveInStore(kv: KvConn, limits: DayLimit[], delta: 1 | -1, counter: string): Promise<Moved[]> {
  if (limits.length === 0) return [];
  const commands = limits.map((limit) => commandsFor(limit, delta));
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify(commands.flat()),
  });
  if (!res.ok) throw new Error(`${counter}: the store returned ${res.status}`);
  const replies = (await res.json()) as KvReply[];
  let next = 0;
  return limits.map(({ name }, i) => {
    const mine = replies.slice(next, (next += commands[i]!.length));
    const first = countIn(mine[0], counter);
    return name === undefined ? { total: first, added: true } : { total: countIn(mine[2], counter), added: first === 1 };
  });
}

/* The per-isolate counts: the fallback where a budget is not meant to fail closed. */
let localDay = "";
const local = new Map<string, number>();
const localNames = new Set<string>();

function forgetIsolateCounts(): void {
  local.clear();
  localNames.clear();
}

function moveInIsolate(limits: DayLimit[], delta: 1 | -1, day: string): Moved[] {
  if (day !== localDay) {
    localDay = day;
    forgetIsolateCounts();
  }
  return limits.map(({ key, name }) => {
    const entry = name === undefined ? undefined : `${key} ${name}`;
    const added = delta < 0 || entry === undefined || !localNames.has(entry);
    const total = (local.get(key) ?? 0) + (added ? delta : 0);
    local.set(key, total);
    if (entry !== undefined && delta > 0) localNames.add(entry);
    if (entry !== undefined && delta < 0) localNames.delete(entry);
    return { total, added };
  });
}

/** Tests only: forget the per-isolate counts. */
export function __resetDayCountsForTests(): void {
  localDay = "";
  forgetIsolateCounts();
}

/** Count one thing against every limit today. On `ok: false` nothing stays counted. */
export async function countToday(limits: DayLimit[], opts: DayCountOptions): Promise<DayCountVerdict> {
  const day = utcDay(opts.now ?? Date.now());
  const kv = kvConfigFromEnv();
  // Only what this call added is ever given back: a name that was there before belongs to the call that added it.
  const addedBy = (moved: Moved[]) => limits.filter((_, i) => moved[i]!.added);
  const inIsolate = () => {
    const moved = moveInIsolate(limits, 1, day);
    return { moved, giveBack: async () => void moveInIsolate(addedBy(moved), -1, day) };
  };

  let counted: { moved: Moved[]; giveBack: () => Promise<void> };
  if (!kv) {
    if (opts.failClosed) return { ok: false, reason: `${opts.counter} is not configured, so ${opts.failClosed} (fail-closed)` };
    counted = inIsolate();
  } else {
    try {
      const moved = await moveInStore(kv, limits, 1, opts.counter);
      counted = { moved, giveBack: async () => void (await moveInStore(kv, addedBy(moved), -1, opts.counter).catch(() => {})) };
    } catch (e) {
      if (opts.failClosed) return { ok: false, reason: `${opts.counter} is unavailable, so ${opts.failClosed} (fail-closed): ${(e as Error).message}` };
      console.warn(`[day-count] ${opts.counter} is unavailable, counting in this isolate: ${(e as Error).message}`);
      counted = inIsolate();
    }
  }

  const over = limits.find((l, i) => counted.moved[i]!.total > l.max);
  if (over) {
    await counted.giveBack();
    return { ok: false, reason: over.refusal };
  }
  return { ok: true, release: counted.giveBack };
}
