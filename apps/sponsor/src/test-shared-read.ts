/**
 * SHARED READS BETWEEN REQUESTS (lib/shared-read.ts), offline, and the rule that keeps them there.
 *
 * [1] the read: one for a burst, kept for its window, a failure shared and not kept.
 * [2] the request that started it is gone: the two shapes the Workers runtime gives that (a promise
 *     it refuses, a promise that never settles), and what the requests that were waiting get.
 * [3] an answer this isolate wrote itself beats a read that was still out.
 *
 * The same thing in the real runtime, with a request that is really cancelled: test-cancelled-request.ts.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:shared-read
 */
import { JOIN_MS, SharedRead, SharedReads } from "./lib/shared-read.js";
import { STORE_TIMEOUT_MS } from "./lib/store-fetch.js";

let pass = 0,
  fail = 0;
const check = (n: string, ok: boolean, d = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${n}${d ? `  (${d})` : ""}`);
  ok ? pass++ : fail++;
};
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const never = <T>() => new Promise<T>(() => {});
const errorOf = (p: Promise<unknown>) => p.then(() => "no error", (e: unknown) => (e as Error).message);
const T0 = 1_800_000_000_000;

console.log("[1] the read itself");
{
  let reads = 0;
  const r = new SharedRead<number>(5_000);
  const slow = async () => {
    reads++;
    await wait(20);
    return reads;
  };
  const burst = await Promise.all(Array.from({ length: 50 }, () => r.get(slow, T0)));
  check("50 requests at once cost one read and get one answer", reads === 1 && burst.every((v) => v === 1), `${reads} reads`);
  check("inside the window the answer is kept", (await r.get(slow, T0 + 4_999)) === 1 && reads === 1);
  check("a request that looked at its clock just before the answer was written still uses it", (await r.get(slow, T0 - 3)) === 1 && reads === 1);
  check("at the end of the window it is read again", (await r.get(slow, T0 + 5_000)) === 2 && reads === 2);
  check("a clock that jumped back by more than the window is not trusted", (await r.get(slow, T0 - 60_000)) === 3 && reads === 3);

  let tries = 0;
  const f = new SharedRead<string>(5_000);
  const broken = async () => {
    tries++;
    await wait(10);
    if (tries === 1) throw new Error("the store is down");
    return "up";
  };
  const errors = await Promise.all([errorOf(f.get(broken, T0)), errorOf(f.get(broken, T0)), errorOf(f.get(broken, T0))]);
  check("a failed read fails everybody who waited for it, with its own error", tries === 1 && errors.every((e) => e === "the store is down"), errors.join(", "));
  check("and it is not kept: the next request reads again", (await f.get(broken, T0 + 1)) === "up" && tries === 2);
  check(
    "a read that throws before its first await is an ordinary failure",
    (await errorOf(
      f.get(() => {
        throw new Error("bad config");
      }, T0 + 9_000),
    )) === "bad config" && (await f.get(broken, T0 + 9_001)) === "up",
  );

  let shares = 0;
  const none = new SharedRead<number>(0);
  const quick = async () => {
    shares++;
    await wait(5);
    return shares;
  };
  const both = await Promise.all([none.get(quick), none.get(quick)]);
  check("a window of 0 shares the read in flight and keeps nothing", both[0] === 1 && both[1] === 1 && (await none.get(quick)) === 2);
}

console.log("\n[2] the request that started the read is gone");
{
  // What the runtime does to everybody who awaits a promise of a cancelled request.
  const refused = () => Promise.reject(new Error("This promise was created by a request that has since ended, so it can never settle."));
  /** Puts a dead read where a live one would be, the way a cancelled request leaves it. */
  const leaveDead = (r: SharedRead<string>, dead: Promise<never>) => {
    dead.catch(() => {});
    (r as unknown as { running: Promise<unknown> }).running = dead;
  };

  let reads = 0;
  const read = async () => {
    reads++;
    await wait(15);
    return "fresh";
  };
  const a = new SharedRead<string>(5_000);
  leaveDead(a, refused());
  const t0 = Date.now();
  check("the next request reads for itself, at once", (await a.get(read, T0)) === "fresh" && reads === 1 && Date.now() - t0 < 500, `${Date.now() - t0} ms`);
  check("and from then on the isolate is as it was", (await a.get(read, T0 + 1)) === "fresh" && reads === 1);

  reads = 0;
  const b = new SharedRead<string>(5_000);
  leaveDead(b, refused());
  const many = await Promise.all(Array.from({ length: 30 }, () => b.get(read, T0)));
  check("30 requests that find it dead together cost ONE new read", reads === 1 && many.every((v) => v === "fresh"), `${reads} reads`);

  reads = 0;
  const c = new SharedRead<string>(5_000, 60);
  leaveDead(c, never<never>());
  const t1 = Date.now();
  const waited = await Promise.all([c.get(read, T0), c.get(read, T0), c.get(read, T0)]);
  const took = Date.now() - t1;
  check("a promise that just never settles is given up on after joinMs, again for ONE new read", reads === 1 && waited.every((v) => v === "fresh") && took >= 55 && took < 1_000, `${took} ms, ${reads} reads`);
  check("every deadline a shared read can have is shorter than the wait for it", JOIN_MS > STORE_TIMEOUT_MS * 2, `${JOIN_MS} > 2 x ${STORE_TIMEOUT_MS}`);
}

console.log("\n[3] what this isolate has just written");
{
  const r = new SharedRead<string>(5_000);
  const slow = async () => {
    await wait(20);
    return "not halted";
  };
  const out = r.get(slow, T0);
  r.put("halted", T0);
  check("the request that was reading gets what it read", (await out) === "not halted");
  check("a read that was out does not overwrite the written answer", (await r.get(slow, T0 + 1)) === "halted");
  const out2 = r.get(slow, T0 + 6_000);
  r.forget();
  await out2;
  let reads = 0;
  await r.get(async () => {
    reads++;
    return "again";
  }, T0 + 6_001);
  check("after forget, a read that was out is not kept either", reads === 1);
}

console.log("\n[4] one per key");
{
  const reads: string[] = [];
  const k = new SharedReads<string>(5_000, 3);
  const of = (key: string) =>
    k.get(key, async () => {
      reads.push(key);
      await wait(2);
      return key.toUpperCase();
    }, T0);
  const got = await Promise.all([of("a"), of("b"), of("a"), of("b")]);
  check("two keys, two reads, each its own answer", reads.join() === "a,b" && got.join() === "A,B,A,B", reads.join());
  await of("c");
  await of("d"); // the fourth key: starts over
  await of("a");
  check("at maxKeys it starts over instead of growing", reads.join() === "a,b,c,d,a", reads.join());
  k.clear();
  await of("a");
  check("clear forgets every key", reads.at(-1) === "a" && reads.length === 6);
}

console.log(`\n${fail === 0 ? "✅" : "❌"} SHARED READ SELF-TEST ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
