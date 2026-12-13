/**
 * Signing latency, recorded (SOW 3 D1: the KMS cutover runs on testnet for 48 hours "with signing
 * latency recorded" before mainnet follows).
 *
 * `recordSignLatency(signer, recorder)` wraps any SponsorSigner. Every `sign` is timed and counted
 * in memory; nothing is written while a request is being served, so signing is exactly as fast as
 * before. The Worker flushes the counts to the shared store after the response
 * (`ctx.waitUntil(flushSignLatency(...))`), as one pipeline of HINCRBY commands into a daily hash:
 *
 *   sponsor:signlat:<network>:<kind>:<YYYY-MM-DD>   n, ok, fail, sum_ms, le5 ... le2500, gt2500,
 *                                                   h00_n ... h23_n, h00_sum ... h23_sum
 *
 * so a day reads back as a distribution (`summarizeSignLatency`: count, failures, mean, the bucket
 * that holds the 50th and 95th percentile) with an hourly series beside it. `kind` is the signer
 * kind `/health` already reports ("env" or "kms"), so the hot-key baseline and the KMS days sit side
 * by side.
 *
 * The clock is `performance.now()`. On Cloudflare Workers it advances only across I/O, never during
 * pure computation, so a KMS signature (one HTTPS call) is measured end to end while the env
 * hot-key reads 0 ms: an honest baseline, not a fast one. A failed signature still throws: the
 * recorder counts it in `fail` and rethrows, so the KMS signer's fail-closed posture is unchanged.
 *
 * Memory is bounded: at most MAX_PENDING samples wait for a flush; past that the oldest are dropped
 * and counted in `dropped`. A flush that fails drops its batch (counted the same way) rather than
 * growing the queue: a lost latency sample costs a number in a report, never a request.
 */
import type { FeeBumpTransaction, Transaction } from "@stellar/stellar-sdk";
import type { SponsorSigner } from "./signer.js";
import { storeFetch } from "./store-fetch.js";

/** Upper bounds (ms) of the latency buckets; anything slower lands in `gt2500`. */
export const LATENCY_BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500] as const;
/** How long a day's hash is kept: long enough to write the report after a 48-hour run. */
export const LATENCY_TTL_SECONDS = 30 * 24 * 60 * 60;
/** Samples kept in memory between flushes, per isolate. */
export const MAX_PENDING = 512;

export type SignerKind = "env" | "kms";

export interface LatencySample {
  /** Milliseconds the signature took, as `performance.now()` saw it. */
  ms: number;
  /** False when the signer threw. */
  ok: boolean;
  /** Wall-clock time of the sample (ms since the epoch), for the day and hour it is filed under. */
  at: number;
}

/** The bucket field a duration is counted in. */
export function bucketOf(ms: number): string {
  for (const b of LATENCY_BUCKETS_MS) if (ms <= b) return `le${b}`;
  return `gt${LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1]}`;
}

/** Every bucket field, fastest first. */
export function bucketFields(): string[] {
  return [...LATENCY_BUCKETS_MS.map((b) => `le${b}`), `gt${LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1]}`];
}

/** `YYYY-MM-DD` (UTC) of an epoch-ms time. */
export function utcDay(at: number): string {
  return new Date(at).toISOString().slice(0, 10);
}

/** The store key a day's counts live under. */
export function latencyKey(network: string, kind: SignerKind, day: string): string {
  return `sponsor:signlat:${network}:${kind}:${day}`;
}

/** Collects samples in memory until they are flushed. One per isolate and signer. */
export class SignLatencyRecorder {
  readonly network: string;
  readonly kind: SignerKind;
  private queue: LatencySample[] = [];
  /** Samples lost to the memory bound or to a failed flush, since the isolate started. */
  dropped = 0;

  /** Called with every sample as it is observed (the Worker tells its SignerProbe the outcome). */
  private readonly listener?: (sample: LatencySample) => void;

  constructor(network: string, kind: SignerKind, listener?: (sample: LatencySample) => void) {
    this.network = network;
    this.kind = kind;
    this.listener = listener;
  }

  observe(sample: LatencySample): void {
    try {
      this.listener?.(sample);
    } catch {
      /* a listener's failure is never a signing failure */
    }
    this.queue.push(sample);
    if (this.queue.length > MAX_PENDING) {
      const over = this.queue.length - MAX_PENDING;
      this.queue.splice(0, over);
      this.dropped += over;
    }
  }

  /** How many samples wait for a flush. */
  get pending(): number {
    return this.queue.length;
  }

  /** Take every waiting sample (the caller owns them now). */
  take(): LatencySample[] {
    const out = this.queue;
    this.queue = [];
    return out;
  }
}

export interface LatencyClock {
  /** Monotonic milliseconds, for the duration. */
  mono(): number;
  /** Epoch milliseconds, for the day and hour. */
  wall(): number;
}

const defaultClock: LatencyClock = { mono: () => performance.now(), wall: () => Date.now() };

/**
 * `signer`, timed. The wrapper keeps the signer's own shape: a sync signer stays sync (the
 * signature is on the transaction before `sign` returns), an async one stays async, and a throw is
 * counted and rethrown.
 */
export function recordSignLatency(
  signer: SponsorSigner,
  recorder: SignLatencyRecorder,
  clock: LatencyClock = defaultClock,
): SponsorSigner {
  return {
    publicKey: () => signer.publicKey(),
    sign(tx: Transaction | FeeBumpTransaction): void | Promise<void> {
      const start = clock.mono();
      const done = (ok: boolean) =>
        recorder.observe({ ms: Math.max(0, clock.mono() - start), ok, at: clock.wall() });
      let result: void | Promise<void>;
      try {
        result = signer.sign(tx);
      } catch (e) {
        done(false);
        throw e;
      }
      if (result && typeof (result as Promise<void>).then === "function") {
        return (result as Promise<void>).then(
          () => done(true),
          (e: unknown) => {
            done(false);
            throw e;
          },
        );
      }
      done(true);
    },
  };
}

/** The Upstash pipeline commands that add `samples` to their days' hashes (pure, for the tests). */
export function latencyCommands(network: string, kind: SignerKind, samples: LatencySample[]): string[][] {
  const byKey = new Map<string, Map<string, number>>();
  for (const s of samples) {
    const key = latencyKey(network, kind, utcDay(s.at));
    const f = byKey.get(key) ?? new Map<string, number>();
    const add = (field: string, by: number) => f.set(field, (f.get(field) ?? 0) + by);
    const ms = Math.round(s.ms);
    const hour = new Date(s.at).toISOString().slice(11, 13);
    add("n", 1);
    add(s.ok ? "ok" : "fail", 1);
    add("sum_ms", ms);
    add(bucketOf(s.ms), 1);
    add(`h${hour}_n`, 1);
    add(`h${hour}_sum`, ms);
    byKey.set(key, f);
  }
  const out: string[][] = [];
  for (const [key, fields] of byKey) {
    for (const [field, by] of fields) out.push(["HINCRBY", key, field, String(by)]);
    out.push(["EXPIRE", key, String(LATENCY_TTL_SECONDS)]);
  }
  return out;
}

export interface StoreAccess {
  url: string;
  token: string;
}

type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

/**
 * Write what the recorder holds. Resolves true when the store took it (or there was nothing to
 * write) and false when it did not, in which case the batch is dropped and counted. Never throws:
 * it runs after the response, where an error has nobody to answer to.
 */
export async function flushSignLatency(
  recorder: SignLatencyRecorder,
  store: StoreAccess | null,
  fetchImpl: FetchLike = storeFetch,
): Promise<boolean> {
  const samples = recorder.take();
  if (samples.length === 0) return true;
  if (!store) {
    recorder.dropped += samples.length;
    return false;
  }
  try {
    const res = await fetchImpl(`${store.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${store.token}`, "content-type": "application/json" },
      body: JSON.stringify(latencyCommands(recorder.network, recorder.kind, samples)),
    });
    if (!res.ok) throw new Error(`store answered ${res.status}`);
    const body = (await res.json()) as Array<{ error?: string }>;
    if (!Array.isArray(body) || body.some((r) => r && typeof r === "object" && r.error)) {
      throw new Error("store refused a command");
    }
    return true;
  } catch {
    recorder.dropped += samples.length;
    return false;
  }
}

export interface LatencySummary {
  n: number;
  ok: number;
  fail: number;
  /** Mean duration, ms, rounded to one decimal; null with no samples. */
  meanMs: number | null;
  /** Upper bound (ms) of the bucket holding the median; Infinity when it is the overflow bucket. */
  p50LeMs: number | null;
  /** The same for the 95th percentile. */
  p95LeMs: number | null;
  /** Count per bucket field, fastest first. */
  buckets: Array<[string, number]>;
  /** Hours (UTC "00".."23") with samples: count and mean ms. */
  hours: Array<{ hour: string; n: number; meanMs: number }>;
}

/** The upper bound a bucket field stands for. */
function bucketBound(field: string): number {
  return field.startsWith("gt") ? Number.POSITIVE_INFINITY : Number(field.slice(2));
}

/** A day's hash, read back as a distribution (pure). Unknown fields are ignored. */
export function summarizeSignLatency(fields: Record<string, string>): LatencySummary {
  const num = (k: string) => {
    const v = Number(fields[k] ?? 0);
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0;
  };
  const buckets = bucketFields().map((f) => [f, num(f)] as [string, number]);
  const total = buckets.reduce((a, [, c]) => a + c, 0);
  const quantile = (q: number): number | null => {
    if (total === 0) return null;
    const rank = Math.ceil(q * total);
    let seen = 0;
    for (const [f, c] of buckets) {
      seen += c;
      if (seen >= rank) return bucketBound(f);
    }
    return Number.POSITIVE_INFINITY;
  };
  const n = num("n");
  const hours: LatencySummary["hours"] = [];
  for (let h = 0; h < 24; h++) {
    const hh = String(h).padStart(2, "0");
    const hn = num(`h${hh}_n`);
    if (hn > 0) hours.push({ hour: hh, n: hn, meanMs: Math.round((num(`h${hh}_sum`) / hn) * 10) / 10 });
  }
  return {
    n,
    ok: num("ok"),
    fail: num("fail"),
    meanMs: n > 0 ? Math.round((num("sum_ms") / n) * 10) / 10 : null,
    p50LeMs: quantile(0.5),
    p95LeMs: quantile(0.95),
    buckets,
    hours,
  };
}

/** Read one day back from the store; null when the store did not answer. */
export async function readSignLatency(
  store: StoreAccess,
  network: string,
  kind: SignerKind,
  day: string,
  fetchImpl: FetchLike = storeFetch,
): Promise<LatencySummary | null> {
  try {
    const res = await fetchImpl(`${store.url}/hgetall/${encodeURIComponent(latencyKey(network, kind, day))}`, {
      headers: { authorization: `Bearer ${store.token}` },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { result?: unknown };
    const flat = Array.isArray(body.result) ? (body.result as unknown[]).map(String) : [];
    const fields: Record<string, string> = {};
    for (let i = 0; i + 1 < flat.length; i += 2) fields[flat[i]] = flat[i + 1];
    return summarizeSignLatency(fields);
  } catch {
    return null;
  }
}

/** "<= 50 ms", "> 2500 ms" or "n/a", for reports. */
export function formatBound(ms: number | null): string {
  if (ms === null) return "n/a";
  if (!Number.isFinite(ms)) return `> ${LATENCY_BUCKETS_MS[LATENCY_BUCKETS_MS.length - 1]} ms`;
  return `<= ${ms} ms`;
}
