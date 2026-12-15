/**
 * THE SERVICE'S LUA SCRIPTS WITHOUT LUA, for the stores that stand in for Upstash: cli/fake-kv.ts and
 * the suites' own.
 *
 * Nothing here runs Lua. One family of scripts is read and interpreted, a fenced update
 * `if redis.call('get', KEYS[1]) == ARGV[1] then <calls> else return 0 end`: it acts only while KEYS[1]
 * still holds the caller's token. The channel pool's release (lib/channels.ts) returns its DEL's count;
 * the onboarding slot's release (lib/caps.ts) deletes its marker and gives one back on KEYS[2] and
 * KEYS[3]; the mint on Base (lib/cctp-base-mint.ts) SETs KEYS[1] to its next state. Beside that family
 * stand two scripts recognised whole: the pool's one-round-trip lease, and a reservation
 * (lib/reservation.ts). Any other script is UNSUPPORTED.
 *
 * Whether the real store reads the same scripts the same way is asked of it by cli/store-scripts.ts.
 */
import { ACQUIRE_ANY_SCRIPT } from "../lib/channels.js";
import { RESERVE_SCRIPT } from "../lib/reservation.js";

export type Reply = { result: unknown } | { error: string };

/** The store a script works on: one value read as a string, and one command run. */
export interface ScriptStore {
  get: (key: string) => string | null;
  run: (cmd: string[]) => Reply;
}

const FENCED = /^if\s+redis\.call\(\s*['"](?:get|GET)['"]\s*,\s*KEYS\[1\]\s*\)\s*==\s*ARGV\[1\]\s+then\s+([\s\S]+?)\s+else\s+return\s+0\s+end$/;
const CALL = /^redis\.call\(\s*['"]([A-Za-z]+)['"]\s*((?:,\s*(?:KEYS\[\d+\]|ARGV\[\d+\]|-?\d+)\s*)*)\)$/;
/**
 * The commands a fenced script may make; anything else in a script is UNSUPPORTED. SET is here for
 * the Worker's mint on Base, whose record moves from one state to the next inside the fence: a plain
 * `SET key value`, its expiry set by the EXPIRE that follows it.
 */
const SCRIPT_COMMANDS = new Set(["DEL", "SET", "INCRBY", "DECRBY", "INCR", "DECR", "EXPIRE", "PEXPIRE"]);

/**
 * Every statement is parsed before any runs, so a script with one statement this does not know changes
 * nothing and answers UNSUPPORTED, instead of half running.
 */
function evalFenced(script: string, keys: string[], argv: string[], store: ScriptStore): Reply {
  const unsupported: Reply = { error: `UNSUPPORTED EVAL ${script.slice(0, 60)}` };
  const m = FENCED.exec(script.trim());
  if (!m) return unsupported;
  type Step = { run: string[]; returns: boolean } | { value: number };
  const steps: Step[] = [];
  // Lua separates statements with ";" or a line break; either is accepted.
  const statements = m[1]!
    .split(/;|\n/)
    .map((s) => s.trim())
    .filter(Boolean);
  for (const [i, raw] of statements.entries()) {
    const isReturn = raw.startsWith("return ");
    const body = isReturn ? raw.slice("return ".length).trim() : raw;
    if (isReturn && i !== statements.length - 1) return unsupported; // nothing may follow a return
    if (isReturn && /^-?\d+$/.test(body)) {
      steps.push({ value: Number(body) });
      continue;
    }
    const c = CALL.exec(body);
    if (!c || !SCRIPT_COMMANDS.has(c[1]!.toUpperCase())) return unsupported;
    const operands: string[] = [];
    for (const a of c[2]!.split(",").map((s) => s.trim()).filter(Boolean)) {
      const ref = /^(KEYS|ARGV)\[(\d+)\]$/.exec(a);
      const v = ref ? (ref[1] === "KEYS" ? keys : argv)[Number(ref[2]) - 1] : a;
      if (v === undefined) return { error: `ERR ${a} is not set (${keys.length} keys, ${argv.length} args)` };
      operands.push(v);
    }
    steps.push({ run: [c[1]!.toUpperCase(), ...operands], returns: isReturn });
  }
  if (keys[0] === undefined || argv[0] === undefined) return { error: "ERR the fence needs KEYS[1] and ARGV[1]" };
  if (store.get(keys[0]) !== argv[0]) return { result: 0 };
  let result: unknown = null; // a script that falls off its end returns nil
  for (const s of steps) {
    if ("value" in s) {
      result = s.value;
      break;
    }
    const r = store.run(s.run);
    if ("error" in r) return r;
    if (s.returns) {
      result = r.result;
      break;
    }
  }
  return { result };
}

/** The channel pool's one-round-trip lease: SET NX EX on each key in order, the first that takes it wins. */
function leaseFirstFree(keys: string[], argv: string[], store: ScriptStore): Reply {
  if (argv.length < 2) return { error: "ERR the lease script needs ARGV[1] and ARGV[2]" };
  for (const [i, key] of keys.entries()) {
    const set = store.run(["SET", key, argv[0]!, "NX", "EX", argv[1]!]);
    if ("error" in set) return set;
    if (set.result === "OK") return { result: i + 1 };
  }
  return { result: 0 };
}

/** A reservation: its receipt, then each counter's move and expiry. An error ends it and undoes nothing, as in Redis. */
function reserveAll(keys: string[], argv: string[], store: ScriptStore): Reply {
  const [held, receiptSeconds, amount, keepSeconds] = argv;
  if (keys.length === 0 || held === undefined || receiptSeconds === undefined || amount === undefined) return { error: "ERR a reservation needs its receipt and ARGV[1] to ARGV[3]" };
  const receipt = store.run(["SET", keys[0]!, held, "EX", receiptSeconds]);
  if ("error" in receipt) return receipt;
  const totals: unknown[] = [];
  for (const key of keys.slice(1)) {
    const moved = store.run(["INCRBY", key, amount]);
    if ("error" in moved) return moved;
    totals.push(moved.result);
    const kept = keepSeconds === undefined ? null : store.run(["EXPIRE", key, keepSeconds]);
    if (kept && "error" in kept) return kept;
  }
  return { result: totals };
}

/** The scripts that are not of the fenced family, each by its whole text. */
const WHOLE = new Map([
  [ACQUIRE_ANY_SCRIPT, leaseFirstFree],
  [RESERVE_SCRIPT, reserveAll],
]);

/** What follows EVAL in a command: the script, how many keys, the keys, the arguments. */
export function answerEval(args: string[], store: ScriptStore): Reply {
  const [script = "", count] = args;
  const numkeys = Number(count);
  if (!Number.isInteger(numkeys) || numkeys < 0 || numkeys > args.length - 2) {
    return { error: "ERR Number of keys can't be greater than number of args" };
  }
  const keys = args.slice(2, 2 + numkeys);
  const argv = args.slice(2 + numkeys);
  const whole = WHOLE.get(script);
  return whole ? whole(keys, argv, store) : evalFenced(script, keys, argv, store);
}
