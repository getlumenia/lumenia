/**
 * Rate limiting — per-IP and per-account (SOW D1 hardening).
 *
 * Two backends, picked per request:
 *  - DURABLE (cross-instance): a fixed-window counter in Upstash Redis / Vercel KV
 *    over its REST API, enabled when `KV_REST_API_URL`/`KV_REST_API_TOKEN` (or the
 *    `UPSTASH_REDIS_REST_*` pair) are set. This is what makes a concurrent burst
 *    against serverless reliably 429.
 *  - IN-MEMORY fallback: per-instance token buckets — used when no store is
 *    configured (local dev, integration test) or if the store errors mid-request.
 *
 * Fee-abuse is also bounded structurally: the fee cap in /feebump means each
 * accepted request costs the sponsor a fixed, tiny maximum. Full abuse-at-scale
 * handling stays out of SOW scope (mainnet upgrade).
 */

import { storeFetch } from "./store-fetch.js";

interface Bucket {
  tokens: number;
  ts: number;
}

/** The most buckets one isolate keeps: about 2 MB. One IPv6 block alone can send from 65,536 addresses. */
export const MAX_BUCKETS = 10_000;

/** A token-bucket keyed store: `true` = this request is over the limit. */
export function makeBucketStore() {
  const buckets = new Map<string, Bucket>();
  /** A key that was quiet for a whole window has a full bucket, which is what no bucket means. Then the oldest go. */
  const makeRoom = (windowMs: number, now: number) => {
    for (const [key, b] of buckets) if (now - b.ts >= windowMs) buckets.delete(key);
    for (const key of buckets.keys()) {
      if (buckets.size <= MAX_BUCKETS * 0.9) return;
      buckets.delete(key);
    }
  };
  return function limited(key: string, cap: number, windowMs: number, now: number): boolean {
    if (buckets.size >= MAX_BUCKETS && !buckets.has(key)) makeRoom(windowMs, now);
    const b = buckets.get(key) ?? { tokens: cap, ts: now };
    const refill = ((now - b.ts) / windowMs) * cap;
    b.tokens = Math.min(cap, b.tokens + refill);
    b.ts = now;
    if (b.tokens < 1) {
      buckets.set(key, b);
      return true;
    }
    b.tokens -= 1;
    buckets.set(key, b);
    return false;
  };
}

const ipStore = makeBucketStore();
const accountStore = makeBucketStore();

export interface RateLimitConfig {
  ipCap: number;
  ipWindowMs: number;
  accountCap: number;
  accountWindowMs: number;
}

export function rateLimitConfigFromEnv(): RateLimitConfig {
  const int = (name: string, fallback: number) => {
    const v = process.env[name];
    const n = v ? Number.parseInt(v, 10) : NaN;
    return Number.isFinite(n) ? n : fallback;
  };
  return {
    ipCap: int("RATE_CAP", 30),
    ipWindowMs: int("RATE_WINDOW_MS", 60_000),
    accountCap: int("ACCOUNT_RATE_CAP", 5),
    accountWindowMs: int("ACCOUNT_RATE_WINDOW_MS", 60_000),
  };
}

export interface RateLimitVerdict {
  limited: boolean;
  reason?: string;
}

/**
 * Which buckets a request is counted in. A route that must never spend (or be spent by) the
 * value routes' windows names its own prefixes: `/pilot-status` is `ps:`, `/pilot-request` is `pr:`,
 * the signed recovery reads are `rc:`, and the older routes keep theirs (`rec:`, `recpk:`, `handle:`,
 * `idlink:`, `pilot:`, `fb:`, `ev:`) on the IP side only, as do `/waitlist` (`wl:`), `/demo-link`
 * (`demo:`), `/cctp-relay` (`cctpin:`) and `GET /events/summary` (`evsum:`).
 *
 * The prefix goes AFTER `ipBucket`, never into the address it is given. Prepended to the address,
 * `rec:2a02:db8:1234:5678::1` parsed as nine groups with `rec` as the first, so the "/64" it kept
 * was really a /48 and a whole provider block shared one bucket.
 *
 * The account bucket counts the PAIR of caller address and account. The account is a body field
 * nobody has signed for at this point, so it never bounded more than one client looping, and that
 * comes from one address; counted alone, it let anybody who knew a public key answer 429 to its
 * owner. That holds for `/recovery-check` and `/recovery-release` too, which check the signature only
 * after the limiter. `accountWide` counts it from every address together, for two routes:
 *   - `/near/relay`: the key's own signature is checked before the limiter, so nobody else can spend it;
 *   - `/v2-return`: the second key is a link, not a person. It bounds how often one expired link can
 *     be tried from many addresses, and a link whose window is spent still goes home on the sweep.
 */
export interface RateLimitKeyOptions {
  ipPrefix?: string;
  accountPrefix?: string;
  accountWide?: boolean;
}

/**
 * The two bucket names for a request: `ip:<ipPrefix><ipBucket(ip)>` and
 * `acct:<accountPrefix><ipBucket(ip)>:<account>` (without the address when `accountWide`).
 */
export function rateLimitKeys(
  ip: string,
  account: string | undefined,
  opts: RateLimitKeyOptions = {},
): { ip: string; account?: string } {
  const from = ipBucket(ip);
  return {
    ip: `ip:${opts.ipPrefix ?? ""}${from}`,
    ...(account ? { account: `acct:${opts.accountPrefix ?? ""}${opts.accountWide ? "" : `${from}:`}${account}` } : {}),
  };
}

/** Enforce per-IP then per-account limits. `account` is the recipient pubkey (if known). */
export function checkRateLimit(
  ip: string,
  account: string | undefined,
  cfg: RateLimitConfig,
  now: number,
  opts: RateLimitKeyOptions = {},
): RateLimitVerdict {
  const keys = rateLimitKeys(ip, account, opts);
  if (ipStore(keys.ip, cfg.ipCap, cfg.ipWindowMs, now)) {
    return { limited: true, reason: "per-IP rate limit exceeded" };
  }
  if (keys.account && accountStore(keys.account, cfg.accountCap, cfg.accountWindowMs, now)) {
    return { limited: true, reason: "per-account rate limit exceeded" };
  }
  return { limited: false };
}

/* ---------- durable (cross-instance) backend: Upstash Redis / Vercel KV REST ---------- */

interface KvConfig {
  url: string;
  token: string;
}

/**
 * Collapse an address to the unit an operator actually controls, so "per-IP" means something.
 *
 * A single residential IPv6 allocation is a /64 — 18 quintillion addresses. Keying the full
 * address let one attacker present a fresh "IP" per request, which quietly turned every per-IP cap
 * in this service into no cap at all (and that is what made the OTP and free-account limits worth
 * attacking). IPv4 is already one address per host, so it passes through unchanged.
 *
 * A provider may give one customer more than a /64: a /56 or a /48 is the advice (RIPE-690). A count
 * that a few neighbours can share without harm asks for the /48.
 */
export function ipBucket(ip: string, prefix: 48 | 64 = 64): string {
  if (!ip.includes(":")) return ip; // IPv4, or "unknown"
  const addr = ip.split("%")[0]!.toLowerCase(); // drop any zone index
  const [head, tail] = addr.includes("::") ? addr.split("::") : [addr, undefined];
  const headGroups = head ? head.split(":").filter(Boolean) : [];
  const tailGroups = tail ? tail.split(":").filter(Boolean) : [];
  const missing = 8 - headGroups.length - tailGroups.length;
  const full = [...headGroups, ...Array(Math.max(0, missing)).fill("0"), ...tailGroups];
  return `${full.slice(0, prefix / 16).join(":")}::/${prefix}`;
}

/** Vercel KV exposes the Upstash REST pair under KV_*; plain Upstash under UPSTASH_*. */
export function kvConfigFromEnv(): KvConfig | null {
  const url = process.env.KV_REST_API_URL ?? process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.KV_REST_API_TOKEN ?? process.env.UPSTASH_REDIS_REST_TOKEN;
  return url && token ? { url, token } : null;
}

/**
 * Fixed-window counter in the shared store: `true` = this request is over the limit. Bounded by
 * the store deadline (lib/store-fetch.ts): a stalled store is a store error, and the caller drops
 * to the in-memory buckets instead of holding the request. The key names the network, so two
 * Workers on one store do not spend each other's windows.
 */
async function kvLimited(kv: KvConfig, key: string, cap: number, windowMs: number, now: number): Promise<boolean> {
  const windowKey = `rl:${process.env.STELLAR_NETWORK ?? "testnet"}:${key}:${Math.floor(now / windowMs)}`;
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify([
      ["INCR", windowKey],
      ["PEXPIRE", windowKey, String(windowMs)],
    ]),
  });
  if (!res.ok) throw new Error(`KV rate-limit store returned ${res.status}`);
  const [first] = (await res.json()) as Array<{ result?: unknown; error?: string }>;
  if (!first || first.error) throw new Error(`KV rate-limit store error: ${first?.error}`);
  return Number(first.result) > cap;
}

/**
 * Durable per-IP + per-account limits when a KV store is configured; otherwise the
 * in-memory buckets. A store failure degrades to in-memory (never blocks a claim
 * on the limiter's own infrastructure).
 */
export async function checkRateLimitDurable(
  ip: string,
  account: string | undefined,
  cfg: RateLimitConfig,
  now: number,
  opts: RateLimitKeyOptions = {},
): Promise<RateLimitVerdict> {
  const kv = kvConfigFromEnv();
  if (!kv) return checkRateLimit(ip, account, cfg, now, opts);
  const keys = rateLimitKeys(ip, account, opts);
  try {
    if (await kvLimited(kv, keys.ip, cfg.ipCap, cfg.ipWindowMs, now)) {
      return { limited: true, reason: "per-IP rate limit exceeded" };
    }
    if (keys.account && (await kvLimited(kv, keys.account, cfg.accountCap, cfg.accountWindowMs, now))) {
      return { limited: true, reason: "per-account rate limit exceeded" };
    }
    return { limited: false };
  } catch (e) {
    console.warn(`rate-limit store unavailable, falling back to in-memory: ${(e as Error).message}`);
    return checkRateLimit(ip, account, cfg, now, opts);
  }
}
