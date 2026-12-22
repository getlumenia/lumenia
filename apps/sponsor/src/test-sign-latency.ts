/** Signing latency (lib/sign-latency.ts), offline: the wrapper, the recorder, the store commands, the read-back. */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Account, Keypair, Networks, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import { loadStoreEnv, localStoreNote, storeFileArg, storeFromEnv } from "./cli/store-env.js";
import type { SponsorSigner } from "./lib/signer.js";
import { EnvKeypairSigner } from "./lib/signer.js";
import {
  LATENCY_TTL_SECONDS,
  MAX_PENDING,
  SignLatencyRecorder,
  bucketFields,
  bucketOf,
  flushSignLatency,
  formatBound,
  latencyCommands,
  latencyKey,
  readSignLatency,
  recordSignLatency,
  summarizeSignLatency,
  utcDay,
  type LatencyClock,
} from "./lib/sign-latency.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass += 1;
  else fail += 1;
}

function tx(): Transaction {
  const src = Keypair.random();
  return new TransactionBuilder(new Account(src.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "5" }))
    .setTimeout(30)
    .build();
}

/** A clock the test moves by hand: mono() returns the current value, wall() a fixed instant. */
function manualClock(wallAt: number): LatencyClock & { advance(ms: number): void } {
  let t = 1000;
  return { mono: () => t, wall: () => wallAt, advance: (ms: number) => void (t += ms) };
}

const T0 = Date.UTC(2026, 11, 11, 21, 30, 0); // 2026-12-11 21:30 UTC

async function main(): Promise<void> {
  console.log("[1] buckets and keys");
  check("0 ms is the fastest bucket", bucketOf(0) === "le5");
  check("5 ms is still le5 (bounds are inclusive)", bucketOf(5) === "le5");
  check("5.01 ms is le10", bucketOf(5.01) === "le10");
  check("2500 ms is le2500", bucketOf(2500) === "le2500");
  check("2500.5 ms overflows", bucketOf(2500.5) === "gt2500");
  check("ten bucket fields, fastest first", bucketFields().length === 10 && bucketFields()[0] === "le5" && bucketFields()[9] === "gt2500");
  check("the day is UTC", utcDay(Date.UTC(2026, 11, 11, 23, 59, 59)) === "2026-12-11" && utcDay(Date.UTC(2026, 11, 12, 0, 0, 0)) === "2026-12-12");
  check("the key names network, kind and day", latencyKey("testnet", "kms", "2026-12-11") === "sponsor:signlat:testnet:kms:2026-12-11");

  console.log("[2] the wrapper keeps the signer's shape");
  const kp = Keypair.random();
  const envSigner = new EnvKeypairSigner(kp.secret());
  const rec = new SignLatencyRecorder("testnet", "env");
  const clock = manualClock(T0);
  const timedEnv = recordSignLatency(envSigner, rec, clock);
  check("the public key passes through", timedEnv.publicKey() === kp.publicKey());
  const t1 = tx();
  const r1 = timedEnv.sign(t1);
  check("a sync signer stays sync (returns nothing)", r1 === undefined);
  check("the signature is on the transaction when sign returns", t1.signatures.length === 1 && kp.verify(t1.hash(), t1.signatures[0].signature()));
  check("one sample, ok, 0 ms on a clock that did not move", rec.pending === 1);
  const s1 = rec.take()[0];
  check("the sample says ok with 0 ms and the wall time", s1.ok && s1.ms === 0 && s1.at === T0);

  let release: () => void = () => {};
  const asyncSigner: SponsorSigner = {
    publicKey: () => kp.publicKey(),
    sign: (t) =>
      new Promise<void>((resolve) => {
        release = () => {
          t.sign(kp);
          resolve();
        };
      }),
  };
  const clock2 = manualClock(T0);
  const timedAsync = recordSignLatency(asyncSigner, rec, clock2);
  const t2 = tx();
  const p2 = timedAsync.sign(t2);
  check("an async signer stays async", p2 instanceof Promise);
  check("nothing is counted before it settles", rec.pending === 0);
  clock2.advance(42);
  release();
  await p2;
  const s2 = rec.take();
  check("the duration is the time across the await (42 ms)", s2.length === 1 && s2[0].ms === 42 && s2[0].ok);
  check("and the signature landed", t2.signatures.length === 1);

  const outage: SponsorSigner = {
    publicKey: () => kp.publicKey(),
    sign: async () => {
      throw new Error("KMS DisabledException");
    },
  };
  const timedOutage = recordSignLatency(outage, rec, manualClock(T0));
  let threw = "";
  try {
    await timedOutage.sign(tx());
  } catch (e) {
    threw = (e as Error).message;
  }
  check("a KMS failure still throws (fail closed is unchanged)", threw === "KMS DisabledException");
  const s3 = rec.take();
  check("and is counted as a failure", s3.length === 1 && s3[0].ok === false);

  const syncThrow: SponsorSigner = {
    publicKey: () => kp.publicKey(),
    sign: () => {
      throw new Error("bad key");
    },
  };
  let threw2 = false;
  try {
    recordSignLatency(syncThrow, rec, manualClock(T0)).sign(tx());
  } catch {
    threw2 = true;
  }
  check("a sync throw is rethrown and counted", threw2 && rec.take()[0]?.ok === false);

  console.log("[3] the recorder is bounded");
  const big = new SignLatencyRecorder("testnet", "kms");
  for (let i = 0; i < MAX_PENDING + 7; i++) big.observe({ ms: i, ok: true, at: T0 });
  check(`at most ${MAX_PENDING} samples wait`, big.pending === MAX_PENDING);
  check("the overflow is counted as dropped", big.dropped === 7);
  check("the oldest went first", big.take()[0].ms === 7);
  check("take empties the queue", big.pending === 0);

  console.log("[4] the store commands");
  const day2 = Date.UTC(2026, 11, 12, 0, 5, 0);
  const cmds = latencyCommands("testnet", "kms", [
    { ms: 40.4, ok: true, at: T0 },
    { ms: 120, ok: true, at: T0 },
    { ms: 3000, ok: false, at: T0 },
    { ms: 8, ok: true, at: day2 },
  ]);
  const k1 = latencyKey("testnet", "kms", "2026-12-11");
  const k2 = latencyKey("testnet", "kms", "2026-12-12");
  const incr = (key: string, field: string) => cmds.find((c) => c[0] === "HINCRBY" && c[1] === key && c[2] === field)?.[3];
  check("samples are filed under their UTC day", incr(k1, "n") === "3" && incr(k2, "n") === "1");
  check("ok and fail are counted apart", incr(k1, "ok") === "2" && incr(k1, "fail") === "1");
  check("the sum is in whole ms (40.4 rounds to 40)", incr(k1, "sum_ms") === String(40 + 120 + 3000));
  check("each sample lands in its bucket", incr(k1, "le50") === "1" && incr(k1, "le250") === "1" && incr(k1, "gt2500") === "1" && incr(k2, "le10") === "1");
  check("the hourly series is kept", incr(k1, "h21_n") === "3" && incr(k1, "h21_sum") === "3160" && incr(k2, "h00_n") === "1");
  check("every day's hash expires", cmds.filter((c) => c[0] === "EXPIRE").length === 2 && cmds.some((c) => c[0] === "EXPIRE" && c[1] === k1 && c[2] === String(LATENCY_TTL_SECONDS)));
  check("only HINCRBY and EXPIRE are sent", cmds.every((c) => c[0] === "HINCRBY" || c[0] === "EXPIRE"));

  console.log("[5] the flush");
  const seen: Array<{ url: string; body: unknown; auth: string }> = [];
  const okStore = (async (url: string, init?: RequestInit) => {
    seen.push({ url, body: JSON.parse(String(init?.body)), auth: String((init?.headers as Record<string, string>)?.authorization) });
    return new Response(JSON.stringify([{ result: 1 }]), { status: 200 });
  }) as unknown as typeof fetch;
  const fr = new SignLatencyRecorder("testnet", "kms");
  check("nothing to write is a success with no request", (await flushSignLatency(fr, { url: "https://kv", token: "t" }, okStore)) && seen.length === 0);
  fr.observe({ ms: 30, ok: true, at: T0 });
  const flushed = await flushSignLatency(fr, { url: "https://kv", token: "t" }, okStore);
  check("a flush posts one pipeline", flushed && seen.length === 1 && seen[0].url === "https://kv/pipeline");
  check("with the store token", seen[0].auth === "Bearer t");
  check("the queue is empty after it", fr.pending === 0 && fr.dropped === 0);
  fr.observe({ ms: 30, ok: true, at: T0 });
  const down = (async () => {
    throw new Error("store down");
  }) as unknown as typeof fetch;
  check("a store outage is false, not a throw", (await flushSignLatency(fr, { url: "https://kv", token: "t" }, down)) === false);
  check("and its batch is counted as dropped, not kept", fr.pending === 0 && fr.dropped === 1);
  fr.observe({ ms: 30, ok: true, at: T0 });
  const refused = (async () => new Response(JSON.stringify([{ error: "WRONGTYPE" }]), { status: 200 })) as unknown as typeof fetch;
  check("a refused command counts as a failed flush", (await flushSignLatency(fr, { url: "https://kv", token: "t" }, refused)) === false && fr.dropped === 2);
  fr.observe({ ms: 30, ok: true, at: T0 });
  check("no store configured drops the batch", (await flushSignLatency(fr, null, okStore)) === false && fr.dropped === 3);

  console.log("[6] the read-back");
  const fields: Record<string, string> = { n: "20", ok: "19", fail: "1", sum_ms: "1300", le25: "2", le50: "10", le100: "6", le250: "1", gt2500: "1", h21_n: "12", h21_sum: "600", h22_n: "8", h22_sum: "700", junk: "x" };
  const sum = summarizeSignLatency(fields);
  check("count, ok, fail", sum.n === 20 && sum.ok === 19 && sum.fail === 1);
  check("the mean", sum.meanMs === 65);
  check("the median is in the le50 bucket", sum.p50LeMs === 50);
  check("the 95th percentile is in the le250 bucket", sum.p95LeMs === 250);
  check("the hours, with their means", sum.hours.length === 2 && sum.hours[0].hour === "21" && sum.hours[0].meanMs === 50 && sum.hours[1].meanMs === 87.5);
  const empty = summarizeSignLatency({});
  check("an empty day has no mean and no percentiles", empty.n === 0 && empty.meanMs === null && empty.p50LeMs === null && empty.hours.length === 0);
  const slow = summarizeSignLatency({ n: "2", gt2500: "2", sum_ms: "9000" });
  check("an all-overflow day reports the overflow", slow.p95LeMs === Number.POSITIVE_INFINITY && formatBound(slow.p95LeMs) === "> 2500 ms");
  check("bounds format for reports", formatBound(50) === "<= 50 ms" && formatBound(null) === "n/a");
  const hget = (async (url: string) => {
    check("the read asks for the day's hash", url === `https://kv/hgetall/${encodeURIComponent(k1)}`);
    return new Response(JSON.stringify({ result: ["n", "2", "ok", "2", "sum_ms", "60", "le50", "2"] }), { status: 200 });
  }) as unknown as typeof fetch;
  const read = await readSignLatency({ url: "https://kv", token: "t" }, "testnet", "kms", "2026-12-11", hget);
  check("a day reads back as a summary", read !== null && read.n === 2 && read.p50LeMs === 50 && read.meanMs === 30);
  check("a store outage reads as null", (await readSignLatency({ url: "https://kv", token: "t" }, "testnet", "kms", "2026-12-11", down)) === null);

  console.log("\n[7] the store file an operator names (cli/store-env.ts)");
  check("--store names the file, wherever it stands", storeFileArg(["node", "x.ts", "--network", "testnet", "--store", "a.env"]) === "a.env");
  check("the older --env-file still does, and --store wins over it", storeFileArg(["x", "--env-file", "b.env"]) === "b.env" && storeFileArg(["x", "--env-file", "b.env", "--store", "a.env"]) === "a.env");
  check("no file named, none loaded", storeFileArg(["x", "--network", "testnet"]) === undefined);
  const dir = mkdtempSync(join(tmpdir(), "lumenia-store-"));
  const file = join(dir, "store.env");
  const names = ["KV_REST_API_URL", "KV_REST_API_TOKEN", "SPONSOR_SECRET_FOR_THIS_TEST"] as const;
  const before = names.map((n) => process.env[n]);
  for (const n of names) delete process.env[n];
  writeFileSync(file, 'KV_REST_API_URL="https://kv.example/"\nKV_REST_API_TOKEN=t0ken\nSPONSOR_SECRET_FOR_THIS_TEST=never\n');
  loadStoreEnv(file);
  const loaded = storeFromEnv();
  check("its address and token are taken", loaded?.url === "https://kv.example" && loaded.token === "t0ken");
  check("and nothing else in it, a signing key least of all", process.env.SPONSOR_SECRET_FOR_THIS_TEST === undefined);
  names.forEach((n, i) => (before[i] === undefined ? delete process.env[n] : (process.env[n] = before[i])));
  rmSync(file);
  const local = ["http://127.0.0.1:8767", "http://localhost/", "HTTPS://[::1]:443/x"].every((u) => localStoreNote("a.env", u)?.startsWith("note: a.env names a store on this machine"));
  const hosted = ["https://kv.example", "https://localhost.example", "https://127.example/", ""].every((u) => localStoreNote("a.env", u) === null);
  check("a stand-in on this machine is named as one, and nothing else is", local && hosted);

  console.log(fail === 0 ? `\n SIGN LATENCY TESTS PASS (${pass}/${pass})` : `\n SIGN LATENCY TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
