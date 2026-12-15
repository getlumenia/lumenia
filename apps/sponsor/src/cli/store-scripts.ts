/**
 * THE STORE'S SCRIPTS AGAINST THE REAL STORE.
 *
 * Every move that must happen once (a mint's record, a channel lease, a backup code, an onboarding
 * slot, a return's turn) is one Lua script the service sends to its Upstash store over REST. The
 * offline suites run those scripts in cli/fake-kv.ts, an interpreter of ours, so a suite can only say
 * that the two of us agree. This tool asks the store itself. It takes every script literal out of
 * src/lib/*.ts, the same way the fake store's self-test does, and runs each one over the same
 * /pipeline route the service uses:
 *
 *   - with the wrong token: it must answer 0 and change nothing;
 *   - with the right token, TEN REQUESTS AT ONCE: exactly one may act, and every counter the script
 *     moves must have moved once.
 *
 * The two scripts that hold no token, the channel lease and a reservation, are asked by themselves.
 *
 * It writes only keys under `scratch:scripts:<random>:`, each with a two-minute expiry, and deletes
 * them at the end. The store's address and token are never printed.
 *
 *   pnpm -C apps/sponsor store-scripts --store .dev.vars
 */
import { randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { ACQUIRE_ANY_SCRIPT } from "../lib/channels.js";
import { GIVE_BACK_TWO, RESERVE_SCRIPT } from "../lib/reservation.js";
import { loadStoreEnv, storeFileArg, storeFromEnv } from "./store-env.js";

const TTL = "120";
const AT_ONCE = 10;
type Reply = { result?: unknown; error?: string };

async function main(): Promise<void> {
  loadStoreEnv(storeFileArg());
  const store = storeFromEnv();
  if (!store) throw new Error("no store: pass --store with the file that names it");
  const root = `scratch:scripts:${randomBytes(6).toString("hex")}`;
  const used = new Set<string>();
  const k = (name: string): string => {
    const key = `${root}:${name}`;
    used.add(key);
    return key;
  };
  async function run(cmds: Array<Array<string | number>>): Promise<Reply[]> {
    const res = await fetch(`${store!.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${store!.token}`, "content-type": "application/json" },
      body: JSON.stringify(cmds.map((c) => c.map(String))),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`the store answered HTTP ${res.status}`);
    return (await res.json()) as Reply[];
  }
  const get = async (...keys: string[]): Promise<unknown[]> => (await run(keys.map((x) => ["GET", x]))).map((r) => r.result ?? null);

  let passed = 0;
  let failed = 0;
  const check = (name: string, ok: boolean, detail = ""): void => {
    if (ok) passed++;
    else failed++;
    console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : ` (${detail})`}`);
  };

  console.log("every script in src/lib, on the real store");
  const libDir = new URL("../lib/", import.meta.url);
  let n = 0;
  for (const file of readdirSync(libDir).filter((f) => f.endsWith(".ts")).sort()) {
    const src = readFileSync(new URL(file, libDir), "utf8");
    const scripts = [...src.matchAll(/"(\s*(?:if|return|local)\b(?:[^"\\\n]|\\.)*redis\.call\((?:[^"\\\n]|\\.)*)"/g)].map((m) => m[1]!.replace(/\\(["'\\])/g, "$1"));
    for (const [i, script] of scripts.entries()) {
      n++;
      const label = scripts.length > 1 ? `${file} (script ${i + 1} of ${scripts.length})` : file;
      const nKeys = Math.max(1, ...[...script.matchAll(/KEYS\[(\d+)\]/g)].map((m) => Number(m[1])));
      const nArgs = Math.max(1, ...[...script.matchAll(/ARGV\[(\d+)\]/g)].map((m) => Number(m[1])));
      const keys = Array.from({ length: nKeys }, (_, j) => k(`${n}:k${j + 1}`));
      // ARGV[1] is the fence. Any further argument (a new value, an amount, an expiry) is "60": valid as each.
      const more = Array.from({ length: nArgs - 1 }, () => "60");
      const setsRecord = /redis\.call\(\s*['"]set['"]\s*,\s*KEYS\[1\]/i.test(script);
      // What one run does to each counter, read off the script: incrby KEYS[j], <a number or ARGV[n] = 60>.
      const moves = keys.map((_, j) =>
        [...script.matchAll(new RegExp(`redis\\.call\\(\\s*'incrby'\\s*,\\s*KEYS\\[${j + 1}\\]\\s*,\\s*(-?\\d+|ARGV\\[\\d+\\])`, "gi"))].reduce((sum, m) => sum + (m[1]!.startsWith("ARGV") ? 60 : Number(m[1])), 0),
      );
      await run(keys.map((key, j) => ["SET", key, j === 0 ? "tok" : "7", "EX", TTL]));
      const [closed] = await run([["EVAL", script, nKeys, ...keys, "other", ...more]]);
      const untouched = await get(...keys);
      check(`${label}: a wrong token answers 0 and changes nothing`, closed?.result === 0 && untouched.every((v, j) => String(v) === (j === 0 ? "tok" : "7")), JSON.stringify({ closed, untouched }));
      const answers = await Promise.all(Array.from({ length: AT_ONCE }, () => run([["EVAL", script, nKeys, ...keys, "tok", ...more]])));
      const acted = answers.filter(([a]) => Number(a?.result) > 0).length;
      const errors = answers.filter(([a]) => a?.error).length;
      const after = await get(...keys);
      const recordOk = setsRecord ? String(after[0]) === "60" : after[0] === null;
      const countersOk = after.slice(1).every((v, j) => Number(v) === 7 + moves[j + 1]!);
      check(`${label}: ${AT_ONCE} at once with the right token, one acts${nKeys > 1 ? " and each counter moves once" : ""}`, acted === 1 && errors === 0 && recordOk && countersOk, JSON.stringify({ acted, errors, after, moves }));
    }
  }

  console.log("the channel lease");
  const chans = [k("chan:a"), k("chan:b"), k("chan:c")];
  const leases = await Promise.all(Array.from({ length: AT_ONCE }, (_, i) => run([["EVAL", ACQUIRE_ANY_SCRIPT, chans.length, ...chans, `tok${i}`, TTL]])));
  const got = leases.map(([a]) => Number(a?.result)).filter((x) => x > 0).sort();
  check(`${AT_ONCE} leases at once on three channels: three are given, each channel once`, got.join() === "1,2,3", got.join());

  console.log("a reservation (lib/reservation.ts)");
  const [day, share] = [k("day"), k("share")];
  const receipts = Array.from({ length: AT_ONCE }, (_, i) => k(`receipt:${i}`));
  const reserve = (receipt: string) => run([["EVAL", RESERVE_SCRIPT, 3, receipt, day, share, "held", TTL, "7", TTL]]);
  const taken = (await Promise.all(receipts.map(reserve))).map(([a]) => a?.result as number[]);
  const ladder = Array.from({ length: AT_ONCE }, (_, i) => (i + 1) * 7).join();
  const totalsOf = (counter: number) => taken.map((t) => Number(t?.[counter])).sort((a, b) => a - b).join();
  check(`${AT_ONCE} reservations at once: each is told both totals with itself in them`, totalsOf(0) === ladder && totalsOf(1) === ladder, JSON.stringify(taken));
  const expiries = (await run([day, share, receipts[0]!].map((key) => ["TTL", key]))).map((a) => Number(a.result));
  check("...and its receipt and both counters carry their expiry", expiries.every((left) => left > 0 && left <= Number(TTL)), expiries.join());
  await Promise.all(receipts.flatMap((receipt) => [0, 1].map(() => run([["EVAL", GIVE_BACK_TWO, 3, receipt, day, share, "held", "-7"]]))));
  const backAtNought = await get(day, share);
  check("...and all of them given back, each one twice, leave both counters at 0", backAtNought.join() === "0,0", backAtNought.join());
  // The one way a script stops half way: the second counter holds no number. What it moved must come back with its receipt.
  await run([["SET", share, "a word", "EX", TTL]]);
  const [halfWay] = await reserve(receipts[0]!);
  await run([["EVAL", GIVE_BACK_TWO, 3, receipts[0]!, day, share, "held", "-7"]]);
  const afterHalf = await get(day, share, receipts[0]!);
  check("a counter that holds no number refuses the whole, and its give-back leaves the other one where it stood", Boolean(halfWay?.error) && JSON.stringify(afterHalf) === JSON.stringify(["0", "a word", null]), JSON.stringify({ halfWay, afterHalf }));

  console.log("the shapes the mint on Base relies on");
  const lock = k("lock");
  const locks = await Promise.all(Array.from({ length: AT_ONCE }, (_, i) => run([["SET", lock, `o${i}`, "NX", "EX", TTL]])));
  check(`${AT_ONCE} SET NX EX at once: one takes the lock`, locks.filter(([a]) => a?.result === "OK").length === 1);
  const [, ttl] = await run([["GET", lock], ["TTL", lock]]);
  check("...and the lock carries its expiry", Number(ttl?.result) > 0 && Number(ttl?.result) <= Number(TTL), String(ttl?.result));
  const wei = k("wei");
  const [big] = await run([["INCRBY", wei, "50000000000000001"], ["EXPIRE", wei, TTL]]);
  check("a day's worth of wei (0.05 ETH and one) comes back as a whole number", /^5000000000000000[01]$/.test(String(big?.result)), String(big?.result));
  const [mixedOk, mixedBad, mixedAfter] = await run([["SET", k("mix"), "1", "EX", TTL], ["INCRBY", lock, "1"], ["GET", k("mix")]]);
  check("one command's error in a pipeline leaves the others standing, and says so in its own row", mixedOk?.result === "OK" && Boolean(mixedBad?.error) && mixedAfter?.result === "1", JSON.stringify([mixedOk, mixedBad, mixedAfter]));

  await run([["DEL", ...used]]);
  const left = await get(...[...used].slice(0, 40));
  check("the scratch keys are gone", left.every((v) => v === null));
  console.log(`\n${failed === 0 ? "PASS" : "FAIL"}: ${passed} passed, ${failed} failed (${n} scripts)`);
  if (failed) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAIL: ${(e as Error).message}`);
  process.exitCode = 1;
});
