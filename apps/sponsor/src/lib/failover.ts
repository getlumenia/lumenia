/**
 * A second Horizon and a second Soroban RPC behind the primary ones, with automatic failover; and,
 * for the Worker alone, two more endpoints behind Base's own (see BASE below).
 *
 * SOW 3: "A second RPC and Horizon provider with automatic failover in the Worker and the web
 * client, proven by a test that takes the primary away." This is the Worker's half; the web
 * client's half is apps/web/lib/failover.ts and follows the same rules. The proof is
 * src/test-failover.ts (offline, in CI: a local primary that is down, answers 503 or 429, or never
 * answers, and a local secondary that answers) and src/live-failover-check.ts (not in CI: the
 * primary pointed at an unreachable host, the real networks read through the second provider).
 *
 * THE SECOND PROVIDERS. Chosen on 2026-12-11 from the official lists
 * (developers.stellar.org/docs/data/apis/rpc/providers and .../horizon/providers). Every one is
 * keyless, and every one was checked live with curl that day between 19:00 and 19:15 UTC:
 *
 *   testnet RPC      https://rpc.ankr.com/stellar_testnet_soroban (Ankr)
 *                    getHealth "healthy", latestLedger 6198565, ledgerRetentionWindow 120960;
 *                    getLatestLedger protocolVersion 30; getNetwork "Test SDF Network ; September
 *                    2015"; getVersionInfo 30.0.1 (captive core 30.0.0); getFeeStats answered.
 *   mainnet RPC      https://soroban-rpc.mainnet.stellar.gateway.fm (Gateway)
 *                    getHealth "healthy" at the same latestLedger as the primary (65944942);
 *                    getLatestLedger protocolVersion 30; getNetwork "Public Global Stellar Network
 *                    ; September 2015"; getVersionInfo 30.0.1; about 30 requests a second per IP
 *                    (its x-ratelimit-remaining-ip header).
 *   testnet Horizon  https://rpc.ankr.com/http/stellar_testnet_horizon (Ankr)
 *                    root: the testnet passphrase, horizon 30.0.1, core 30.0.0, history at the
 *                    core's ledger; /ledgers?order=desc&limit=1 answered 200 (ledger 6198566,
 *                    protocol 30); its own database (history_elder_ledger 192); a POST
 *                    /transactions with a malformed envelope answered 400 transaction_malformed,
 *                    so a submit reaches it.
 *   mainnet Horizon  https://horizon.stellar.lobstr.co (LOBSTR)
 *                    root: the public passphrase, horizon 30.0.1, core 30.0.0, history at the
 *                    core's ledger; /ledgers?order=desc&limit=1 answered 200 (ledger 65945041,
 *                    protocol 30); a malformed POST /transactions answered 400
 *                    transaction_malformed. It keeps about a month of history
 *                    (history_elder_ledger 65391841), so an older read answers 404 there while the
 *                    primary is down.
 *
 *   All four answer a browser's preflight for the SDK's X-Client-Name and X-Client-Version
 *   headers, so the web client uses the same list. Not chosen: Gateway's testnet RPC (healthy, but
 *   no Access-Control-Allow-Origin on that preflight), Nodies (needs an application id),
 *   OnFinality's public endpoint (429, "apply an OnFinality API key"), Liquify's testnet RPC (timed
 *   out), rpc.lightsail.network (the operator of the mainnet primary mainnet.sorobanrpc.com, so not
 *   a second provider). Ankr's mainnet RPC and Horizon also answered and are the next choice.
 *
 * BASE. The Worker also reads Base (has this burn been minted?) and sends its own mint there
 * (lib/cctp-outbound.ts, lib/cctp-base-mint.ts). Base calls its public endpoints "free, rate limited,
 * and best effort" and "not suitable for production apps" (docs.base.org, "Connecting to Base", read
 * 2026-12-14). The limit is 25 requests a second PER ADDRESS, and a Worker's requests leave from an
 * address it shares with other people's Workers, so the endpoint turns this one away for traffic that
 * is not its own. A laptop never sees that. Measured on 2026-12-14 from Cloudflare's network
 * (Frankfurt), the mint's own batch of eight calls, answered in full:
 *
 *   Base Sepolia   https://sepolia.base.org                    58 of 69 (the others HTTP 429)
 *                  https://base-sepolia-rpc.publicnode.com     29 of 29
 *                  https://base-sepolia-public.nodies.app      23 of 23
 *   Base           https://mainnet.base.org                    2 of 30 (the others HTTP 429)
 *                  https://base-mainnet.g.alchemy.com/public   23 of 23
 *                  https://base-public.nodies.app              23 of 23
 *
 *   Not every refusal is an HTTP 429: the limit counts calls, so a batch that crosses it comes back as
 *   HTTP 200 with some calls served and the others refused (code -32007, "25/second request limit
 *   reached"). Of 120 batches of five to sepolia.base.org the same day, 74 were served whole, 31 ended
 *   in a 429 and 15 in such a half answer. failoverFetch's `turnedAway` is how its caller says so.
 *
 *   BASE_FALLBACKS holds them. All are keyless and serve eth_sendRawTransaction. Not chosen, same
 *   measurement: PublicNode on Base mainnet (3 of 11), Tenderly's gateway (8 of 11), thirdweb (2 of 5 on
 *   mainnet), dRPC (a batch of three at most), BlastAPI (its Sepolia service is gone) and 1RPC, LlamaRPC,
 *   Lava, ZAN, MeowRPC, BlockPI, OnFinality and therpc, which did not serve the batch at all. These are
 *   still public endpoints: for real money an operator sets CCTP_BASE_RPC_URL to an endpoint of their
 *   own, and may name these behind it in CCTP_BASE_RPC_FALLBACK_URL.
 *
 * CONFIGURATION. HORIZON_URL and SOROBAN_RPC_URL still pick the primary. HORIZON_FALLBACK_URL and
 * SOROBAN_RPC_FALLBACK_URL pick the endpoints behind it (comma-separated, tried in order; "none"
 * turns failover off), and CCTP_BASE_RPC_URL and CCTP_BASE_RPC_FALLBACK_URL do the same for Base.
 * Unset, a DEFAULT primary gets the endpoints above and any other primary gets none, so a suite or an
 * operator who points the primary somewhere on purpose is never failed over to a public network
 * behind their back. An endpoint is an https origin plus an optional path (http only on loopback, no
 * query string). A provider key belongs in that path, in a Worker secret, never in this file; the log
 * lines name hosts, never paths.
 *
 * THE RULES
 *  1. One ordered list per primary, primary first. A call goes to the endpoints that are not
 *     cooling down, in order. When every one is, it makes exactly one attempt, at the endpoint
 *     whose cooldown ends first, so an outage of everything never doubles the calls.
 *  2. A failure is: no HTTP answer at all (unreachable, reset, TLS), HTTP 5xx, HTTP 429, a
 *     second provider that refuses us (HTTP 401 or 403: one that starts asking for a key is not
 *     answering), or a READ whose whole answer, body included, has not arrived within
 *     ATTEMPT_TIMEOUT_MS while another endpoint is there to try. Any other
 *     answer from the primary, a 4xx or a JSON-RPC error inside a 200 included, comes back as it is,
 *     unless the caller of failoverFetch knows the body for a refusal (`turnedAway`): that is a 429.
 *  3. A failed endpoint cools down: for STICKY_MS, or for RATE_LIMIT_COOL_MS after a 429 (it is
 *     up, it only said "slow down"). Calls skip it, and once that has passed the primary is tried
 *     first again. An answer from an endpoint ends its cooldown.
 *  4. A READ (GET or HEAD, or a JSON-RPC POST whose every method is in READ_METHODS) that fails
 *     moves on to the next endpoint, at most once per endpoint per call. A batch goes whole to one
 *     endpoint, so its answers are one node's view. A read that still has no
 *     answer and never asked the primary, because the primary was cooling down, asks it once
 *     before giving up: one slow answer must not hand every read to a second provider's failures.
 *  5. A SEND (sendTransaction, Horizon's POST /transactions or /transactions_async, Base's
 *     eth_sendRawTransaction, any POST not known to be a read) moves on ONLY after a refusal before anything was done: a 429, or a
 *     second provider's 401 or 403. A send that failed any other way may have reached the
 *     network: it is rethrown unchanged, so payAndSubmit (lib/soroban-relay.ts) and submit
 *     (lib/stellar.ts) keep calling it undecided (SubmitUnconfirmedError, 202 with the hash), and
 *     it is never resent. Its endpoint still cools down, so the polls that settle it, and the next
 *     send, go to an endpoint that answers.
 *  6. A caller's own abort is rethrown and cools nothing down. So is the runtime refusing to make
 *     the call at all (an invalid url, the Worker's subrequest limit): that says nothing about the endpoint.
 *  7. A SECOND PROVIDER SAYS WHAT IS THERE, NEVER WHAT IS NOT. Its HTTP 404 or 410 to a read is
 *     not taken as an answer. A provider with a shorter history (LOBSTR keeps about a month) or
 *     one a few ledgers behind says "not found" about things that exist, and the callers read a
 *     404 as a fact: a link that is gone, a payment that never happened. The call goes on to the
 *     next endpoint and then to the primary; when none of them answers, the primary's own failure
 *     comes back, or FailoverUnansweredError when the primary could not be asked.
 *  8. A LIST OF HISTORY COMES FROM THE PRIMARY ALONE (isHistoryList): an account's, a pool's or a
 *     balance's operations, payments, effects, transactions or trades, and the network-wide lists
 *     other than the newest ledgers. A provider with a shorter history answers 200 with a shorter
 *     list, and nothing in the answer says so. Such a read makes one attempt, at the primary,
 *     cooling down or not, within PRIMARY_ONLY_TIMEOUT_MS.
 *  9. "NOTHING HAPPENED" IS THE PRIMARY'S TO SAY. A caller that reads it off an answer that is not
 *     a 404 (a sequence number that has not moved, a balance that has not grown, an escrow view
 *     that is empty) asks the primary alone: failoverFetch's primaryOnly, primaryRpc,
 *     primaryHorizon.
 * 10. A further endpoint is tried only while more than FAILOVER_RESERVE subrequests remain in the
 *     request's budget (lib/subrequests.ts; unlimited outside a metered request). A caller keeps at
 *     most four for what must follow a poll, so a failover never spends that reserve.
 */
import { Horizon, rpc } from "@stellar/stellar-sdk";
import { subrequestsLeft } from "./subrequests.js";

/** How long an endpoint that failed is skipped before it is tried again. */
export const STICKY_MS = 60_000;

/** The longest a READ waits on one endpoint while another endpoint is there to try. */
export const ATTEMPT_TIMEOUT_MS = 6_000;

/** How long an endpoint that answered 429 is skipped: it is up, it only said "slow down". */
export const RATE_LIMIT_COOL_MS = 10_000;

/** The longest a read asked of the primary alone waits (rules 8 and 9), unless the caller bounds it. */
export const PRIMARY_ONLY_TIMEOUT_MS = 15_000;

/** A further endpoint is tried only while more than this many subrequests remain. */
export const FAILOVER_RESERVE = 5;

/**
 * The researched second provider behind each DEFAULT primary (config.ts defaultHorizon and
 * defaultSorobanRpc), keyed by the primary. See the header for the live check of each.
 */
export const DEFAULT_FALLBACKS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "https://horizon-testnet.stellar.org": ["https://rpc.ankr.com/http/stellar_testnet_horizon"],
  "https://horizon.stellar.org": ["https://horizon.stellar.lobstr.co"],
  "https://soroban-testnet.stellar.org": ["https://rpc.ankr.com/stellar_testnet_soroban"],
  "https://mainnet.sorobanrpc.com": ["https://soroban-rpc.mainnet.stellar.gateway.fm"],
});

/**
 * The endpoints behind Base's own public ones (lib/cctp-outbound.ts CCTP_OUT_PINS `base.rpcUrl`),
 * keyed by the primary. The header has the measurement they were chosen on. The Worker's alone: the
 * web client asks the sponsor about Base and never reads Base itself.
 */
export const BASE_FALLBACKS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  "https://sepolia.base.org": ["https://base-sepolia-rpc.publicnode.com", "https://base-sepolia-public.nodies.app"],
  "https://mainnet.base.org": ["https://base-mainnet.g.alchemy.com/public", "https://base-public.nodies.app"],
});

/** The endpoints behind a default primary, Stellar's or Base's, by its base (origin and path). */
const behindDefault = (base: string): readonly string[] => DEFAULT_FALLBACKS[base] ?? BASE_FALLBACKS[base] ?? [];
const DEFAULT_PRIMARIES: readonly string[] = [...Object.keys(DEFAULT_FALLBACKS), ...Object.keys(BASE_FALLBACKS)];

/**
 * The JSON-RPC methods that only read: the Stellar RPC's, then the ones this service asks Base for.
 * Every other method is a send, sendTransaction and eth_sendRawTransaction above all.
 */
export const READ_METHODS: ReadonlySet<string> = new Set([
  "getHealth",
  "getNetwork",
  "getLatestLedger",
  "getLedgers",
  "getLedgerEntries",
  "getTransaction",
  "getTransactions",
  "getEvents",
  "getFeeStats",
  "getVersionInfo",
  "simulateTransaction",
  "eth_chainId",
  "eth_getBlockByNumber",
  "eth_maxPriorityFeePerGas",
  "eth_getTransactionCount",
  "eth_getBalance",
  "eth_call",
  "eth_estimateGas",
  "eth_getTransactionReceipt",
]);

interface Endpoint {
  /** Lower-case origin, e.g. https://rpc.ankr.com */
  origin: string;
  /** Path without trailing slashes, "" at the root, e.g. /stellar_testnet_soroban */
  path: string;
  /** origin + path: the key of the cooldown map. */
  base: string;
  /** The url as configured, for a request to the endpoint's root. */
  root: string;
}

const LOOPBACK = /^(localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i;

function parseEndpoint(raw: string, primary: boolean): Endpoint | null {
  const text = raw.trim();
  if (!text) return null;
  let u: URL;
  try {
    u = new URL(text);
  } catch {
    return null;
  }
  if (u.search || u.hash || u.username || u.password) return null;
  const secure = u.protocol === "https:";
  const loopbackHttp = u.protocol === "http:" && LOOPBACK.test(u.hostname);
  // The primary is the operator's choice (the SDK enforces https on it); a fallback must be https.
  if (!secure && !loopbackHttp && !(primary && u.protocol === "http:")) return null;
  const path = u.pathname.replace(/\/+$/, "");
  return { origin: u.origin, path, base: `${u.origin}${path}`, root: u.toString() };
}

function hostOf(e: Endpoint): string {
  return new URL(e.origin).host;
}

/** True for http://localhost, http://127.x.x.x and http://[::1] (the suites' local providers). */
export function isLoopbackUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === "http:" && LOOPBACK.test(u.hostname);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ state ------------------ */

const registry = new Map<string, Endpoint[]>();
const coolUntil = new Map<string, number>();
const timing = {
  stickyMs: STICKY_MS,
  attemptTimeoutMs: ATTEMPT_TIMEOUT_MS,
  rateLimitCoolMs: RATE_LIMIT_COOL_MS,
  primaryOnlyTimeoutMs: PRIMARY_ONLY_TIMEOUT_MS,
  now: () => Date.now(),
};
let log: (line: string) => void = (line) => console.warn(line);

/**
 * The fallback endpoints for a primary. `configured` is the raw env value: unset or blank gives the
 * researched default when the primary is a default one (none otherwise), "none" gives none, and
 * anything else is a comma-separated list. An entry that is not https (or http on loopback) is
 * dropped with a log line that names its host only.
 */
export function fallbacksFor(primary: string, configured?: string): string[] {
  const text = configured?.trim() ?? "";
  if (text.toLowerCase() === "none") return [];
  if (text === "") {
    const head = parseEndpoint(primary, true);
    return head ? [...behindDefault(head.base)] : [];
  }
  const out: string[] = [];
  for (const item of text.split(/[\s,]+/)) {
    if (!item) continue;
    const e = parseEndpoint(item, false);
    if (e) {
      out.push(e.root);
      continue;
    }
    let host = "an unparseable value";
    try {
      host = new URL(item).host;
    } catch {
      /* keep the generic name: the value may hold a key */
    }
    log(`[failover] ignored a fallback endpoint (${host}): it must be https (http only on loopback), with no query string`);
  }
  return out;
}

/**
 * Record the endpoints behind a primary (config.ts makeConfig calls this for Horizon and the RPC,
 * lib/cctp-outbound.ts baseRpcUrlFromEnv for Base). Every client built for that primary afterwards,
 * and every failoverFetch under it, uses this list. Returns the list's fallbacks as kept
 * (deduplicated, invalid entries dropped).
 */
export function registerEndpoints(primary: string, fallbacks: readonly string[]): string[] {
  const head = parseEndpoint(primary, true);
  if (!head) return [];
  const list: Endpoint[] = [head];
  for (const f of fallbacks) {
    const e = parseEndpoint(f, false);
    if (e && !list.some((x) => x.base === e.base)) list.push(e);
  }
  registry.set(head.base, list);
  return list.slice(1).map((e) => e.root);
}

/** The ordered endpoint list for a primary: registered, else the primary and its default fallbacks. */
export function endpointsFor(url: string): string[] {
  return listFor(url).map((e) => e.root);
}

function listFor(url: string): Endpoint[] {
  const head = parseEndpoint(url, true);
  if (!head) return [];
  const known = registry.get(head.base);
  if (known) return known;
  const list: Endpoint[] = [head];
  for (const d of behindDefault(head.base)) {
    const e = parseEndpoint(d, false);
    if (e) list.push(e);
  }
  return list;
}

/** The part of `url` under endpoint `e` (path, query, fragment), or null when it is not under it. */
function suffixUnder(url: string, e: Endpoint): string | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.origin !== e.origin) return null;
  if (e.path !== "" && u.pathname !== e.path && !u.pathname.startsWith(`${e.path}/`)) return null;
  return `${u.pathname.slice(e.path.length)}${u.search}${u.hash}`;
}

/** The same request at endpoint `e`. */
function targetUrl(e: Endpoint, suffix: string): string {
  const cut = suffix.search(/[?#]/);
  const path = cut === -1 ? suffix : suffix.slice(0, cut);
  const rest = cut === -1 ? "" : suffix.slice(cut);
  if (path === "" || path === "/") return `${e.root}${rest}`;
  return `${e.base}${suffix}`;
}

/** The registered (or default) list whose PRIMARY a request url falls under; the longest wins. */
function listForRequest(url: string): { list: Endpoint[]; suffix: string } | null {
  const lists = [...registry.values()];
  for (const primary of DEFAULT_PRIMARIES) {
    const head = parseEndpoint(primary, true);
    if (head && !registry.has(head.base)) lists.push(listFor(primary));
  }
  let best: { list: Endpoint[]; suffix: string } | null = null;
  for (const list of lists) {
    const suffix = list.length > 0 ? suffixUnder(url, list[0]) : null;
    if (suffix !== null && (best === null || list[0].base.length > best.list[0].base.length)) best = { list, suffix };
  }
  return best;
}

/** The endpoints to try, in order: those not cooling down or, when every one is, the one whose cooldown ends first. */
function candidates(list: Endpoint[]): { open: Endpoint[]; allCooling: boolean } {
  const now = timing.now();
  const open = list.filter((e) => (coolUntil.get(e.base) ?? 0) <= now);
  if (open.length > 0) return { open, allCooling: false };
  let pick = list[0];
  for (const e of list) if ((coolUntil.get(e.base) ?? 0) < (coolUntil.get(pick.base) ?? 0)) pick = e;
  return { open: [pick], allCooling: true };
}

/** The hosts cooling down right now (host only: a path may hold a provider key). */
export function coolingEndpoints(): string[] {
  const now = timing.now();
  const out: string[] = [];
  for (const [base, until] of coolUntil) if (until > now) out.push(new URL(base).host);
  return out;
}

/* ------------------------------------------------------------------ the loop --------------- */

/** A read gave no answer in time while another endpoint was there to try. */
export class FailoverTimeoutError extends Error {
  constructor(ms: number) {
    super(`no answer within ${ms} ms`);
    this.name = "FailoverTimeoutError";
  }
}

/**
 * A second provider said "not found" and the primary could not be asked in this call. That is not
 * an answer, so the call ends in this error and never in the second provider's 404.
 */
export class FailoverUnansweredError extends Error {
  constructor() {
    super("a second provider does not have it and the primary could not be asked");
    this.name = "FailoverUnansweredError";
  }
}

const HISTORY_LISTS: ReadonlySet<string> = new Set(["transactions", "operations", "payments", "effects", "trades", "ledgers", "trade_aggregations"]);
/** One record of these carries its own lists whole on any provider that has the record at all. */
const WHOLE_UNDER: ReadonlySet<string> = new Set(["transactions", "operations", "ledgers"]);

/**
 * Does this request ask Horizon for a LIST of history? `suffix` is the part of the url under the
 * endpoint (path and query). True for an account's, a pool's, a balance's or an offer's
 * transactions, operations, payments, effects or trades, and for the network-wide lists. False for
 * one record by its id, for the lists under one transaction, operation or ledger (a provider has
 * that record with its whole list, or answers 404), and for the newest ledgers read from the top,
 * which every provider has.
 */
export function isHistoryList(suffix: string): boolean {
  const cut = suffix.search(/[?#]/);
  const path = cut === -1 ? suffix : suffix.slice(0, cut);
  const parts = path.split("/").filter(Boolean);
  const last = parts[parts.length - 1];
  if (last === undefined || !HISTORY_LISTS.has(last)) return false;
  if (parts.length === 3 && WHOLE_UNDER.has(parts[0])) return false;
  if (parts.length === 1 && last === "ledgers") {
    const query = new URLSearchParams(cut === -1 ? "" : suffix.slice(cut + 1).split("#", 1)[0]);
    if (query.get("order") === "desc" && !query.has("cursor")) return false;
  }
  return true;
}

/** Who was asked, and for what: a second provider's answer to a read is judged more strictly. */
interface Asked {
  fallback: boolean;
  read: boolean;
}

/** The answer said 200 and its body said "slow down" (failoverFetch's `turnedAway`). */
const refusedInside = (): Verdict => ({ kind: "failed", reason: "HTTP 200 with calls refused for the rate limit", refused: true, coolMs: Math.min(timing.rateLimitCoolMs, timing.stickyMs) });

type Verdict =
  | { kind: "answer" }
  | { kind: "failed"; reason: string; refused: boolean; coolMs: number }
  | { kind: "not-here"; reason: string }
  | { kind: "local" };
const ANSWER: Verdict = { kind: "answer" };

function judgeStatus(status: number, asked: Asked): Verdict {
  if (status === 429) return { kind: "failed", reason: "HTTP 429", refused: true, coolMs: Math.min(timing.rateLimitCoolMs, timing.stickyMs) };
  if (status >= 500) return { kind: "failed", reason: `HTTP ${status}`, refused: false, coolMs: timing.stickyMs };
  if (!asked.fallback) return ANSWER;
  // A second provider that starts asking for a key is not answering, and did nothing with the request.
  if (status === 401 || status === 403) return { kind: "failed", reason: `HTTP ${status}`, refused: true, coolMs: timing.stickyMs };
  if (asked.read && (status === 404 || status === 410)) return { kind: "not-here", reason: `HTTP ${status}` };
  return ANSWER;
}

/** The runtime refusing to make the call at all: it says nothing about the endpoint. */
function isLocalRefusal(error: unknown): boolean {
  const message = error instanceof Error ? error.message : "";
  return /too many subrequests|invalid url|failed to parse url/i.test(message);
}

/** An error from the SDK's HTTP client or from fetch: an HTTP status, our timeout, or no answer at all. */
function judgeError(error: unknown, asked: Asked): Verdict {
  if (error instanceof FailoverTimeoutError) return { kind: "failed", reason: "no answer in time", refused: false, coolMs: timing.stickyMs };
  const status = (error as { response?: { status?: unknown } } | null)?.response?.status;
  if (typeof status === "number") return judgeStatus(status, asked);
  if (isLocalRefusal(error)) return { kind: "local" };
  return { kind: "failed", reason: "unreachable", refused: false, coolMs: timing.stickyMs };
}

function withTimer<T>(run: Promise<T>, ms: number, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new FailoverTimeoutError(ms));
      onTimeout();
    }, ms);
    run.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/** An AbortController that follows the caller's signal, and the function that unhooks it. */
function linkedController(outer: AbortSignal | null | undefined): { controller: AbortController; unlink: () => void } {
  const controller = new AbortController();
  if (!outer) return { controller, unlink: () => {} };
  if (outer.aborted) {
    controller.abort(outer.reason);
    return { controller, unlink: () => {} };
  }
  const forward = () => controller.abort(outer.reason);
  outer.addEventListener("abort", forward, { once: true });
  return { controller, unlink: () => outer.removeEventListener("abort", forward) };
}

interface Plan<R> {
  list: Endpoint[];
  url: string;
  suffix: string;
  send: boolean;
  replayable: boolean;
  callerSignal?: AbortSignal | null;
  /** The caller's bound on every attempt, the last one included (failoverFetch's option). */
  attemptTimeoutMs?: number;
  /** Rule 9: the caller wants the primary's word alone. */
  primaryOnly?: boolean;
  attempt: (url: string, timeoutMs: number | undefined) => Promise<R>;
  judgeValue: (value: R, asked: Asked) => Verdict;
  /** Let go of a value the loop walks away from (a Response body). */
  release?: (value: R) => void;
}

type Outcome<R> = { ok: true; value: R } | { ok: false; error: unknown };

async function runFailover<R>(plan: Plan<R>): Promise<R> {
  const head = plan.list[0];
  const read = !plan.send;
  // Rules 8 and 9: asked of the primary alone, cooling down or not.
  const primaryAlone = plan.primaryOnly === true || (read && isHistoryList(plan.suffix));
  const { open, allCooling } = primaryAlone ? { open: [head], allCooling: false } : candidates(plan.list);
  const asked = new Set<string>();
  const held: R[] = [];
  let lastFailure: Outcome<R> | null = null;
  let primaryFailure: Outcome<R> | null = null;
  let sawNotHere = false;

  /** Where the call may go once the endpoint at `index` has failed or said "not here", if anywhere. */
  const nextAfter = (index: number, kind: "failed" | "not-here", aboutToSpend: 0 | 1): Endpoint | null => {
    if (primaryAlone || !plan.replayable) return null;
    // Rule 10: a further endpoint only while more than the reserve remains (this attempt's own call counted).
    if (subrequestsLeft() - aboutToSpend <= FAILOVER_RESERVE) return null;
    const inOrder = open[index + 1];
    if (inOrder) return inOrder;
    // Rule 4: a read that skipped a cooling primary asks it once before giving up. Not after a
    // failure while every endpoint was cooling (rule 1: an outage of everything stays one call).
    if (read && !asked.has(head.base) && (kind === "not-here" || !allCooling)) return head;
    return null;
  };
  const finish = (out: Outcome<R>): R => {
    for (const value of held) if (!(out.ok && out.value === value)) plan.release?.(value);
    if (out.ok) return out.value;
    throw out.error;
  };

  let index = 0;
  let e: Endpoint | undefined = open[0];
  while (e) {
    asked.add(e.base);
    const lastResort = index >= open.length;
    const onward = nextAfter(index, "failed", 1);
    // The caller's bound on every attempt. Else ours: on a read that has somewhere to go once it
    // fires, on the last resort, and on a read asked of the primary alone. Never on a send.
    const ours = !read ? undefined : onward || lastResort ? timing.attemptTimeoutMs : primaryAlone ? timing.primaryOnlyTimeoutMs : undefined;
    const timeoutMs = plan.attemptTimeoutMs ?? ours;
    const target = e.base === head.base ? plan.url : targetUrl(e, plan.suffix);
    const who: Asked = { fallback: e.base !== head.base, read };
    let outcome: Outcome<R>;
    let verdict: Verdict;
    try {
      const value = await plan.attempt(target, timeoutMs);
      held.push(value);
      outcome = { ok: true, value };
      verdict = plan.judgeValue(value, who);
    } catch (error) {
      if (plan.callerSignal?.aborted) throw error;
      outcome = { ok: false, error };
      verdict = judgeError(error, who);
    }
    if (verdict.kind === "local") return finish(outcome);
    if (verdict.kind === "answer") {
      coolUntil.delete(e.base);
      return finish(outcome);
    }
    let next: Endpoint | null;
    if (verdict.kind === "not-here") {
      // Rule 7. The endpoint is up (it answered), so its cooldown ends; its "not found" is not an answer.
      coolUntil.delete(e.base);
      sawNotHere = true;
      next = nextAfter(index, "not-here", 0);
      log(`[failover] ${hostOf(e)}: ${verdict.reason} from a second provider is not an answer; ${next ? `asking ${hostOf(next)}` : "nobody is left to ask"}`);
    } else {
      coolUntil.set(e.base, timing.now() + verdict.coolMs);
      lastFailure = outcome;
      if (!who.fallback) primaryFailure = outcome;
      const seconds = Math.round(verdict.coolMs / 1000);
      next = read || verdict.refused ? nextAfter(index, "failed", 0) : null;
      if (next) {
        log(`[failover] ${hostOf(e)}: ${verdict.reason}; trying ${hostOf(next)}, ${hostOf(e)} skipped for ${seconds} s`);
      } else {
        const why = plan.send && !verdict.refused ? "on a send, not resent" : !primaryAlone && plan.replayable && open[index + 1] !== undefined ? "and the subrequest budget is spent" : "and no other endpoint is left to try";
        log(`[failover] ${hostOf(e)}: ${verdict.reason} ${why}; skipped for ${seconds} s`);
      }
    }
    e = next ?? undefined;
    index += 1;
  }
  // No answer. A send comes back as its last attempt left it (that one may have reached the
  // network). A read comes back as the primary's own failure whenever the primary was asked: the
  // callers were written against those. A second provider's failure only when it was not, and its
  // "not found" never.
  const out: Outcome<R> | null = read ? (primaryFailure ?? (sawNotHere ? null : lastFailure)) : lastFailure;
  if (!out) return finish({ ok: false, error: new FailoverUnansweredError() });
  return finish(out);
}

function isRpcRead(body: unknown): boolean {
  let parsed = body;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return false;
    }
  }
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  return (
    calls.length > 0 &&
    calls.every((c) => {
      const method = (c as { method?: unknown } | null)?.method;
      return typeof method === "string" && READ_METHODS.has(method);
    })
  );
}

function isRead(method: string | undefined, body: unknown): boolean {
  const m = (method ?? "GET").toUpperCase();
  if (m === "GET" || m === "HEAD") return true;
  return m === "POST" && isRpcRead(body);
}

/* ------------------------------------------------------------------ SDK clients ------------ */

interface AdapterConfig {
  url?: string;
  method?: string;
  data?: unknown;
  signal?: AbortSignal;
  [key: string]: unknown;
}
type Adapter = (config: AdapterConfig) => Promise<unknown>;

function isReplayableBody(data: unknown): boolean {
  if (data === undefined || data === null || typeof data !== "object") return true;
  if (Array.isArray(data) || data instanceof URLSearchParams) return true;
  return Object.getPrototypeOf(data) === Object.prototype;
}

/**
 * Put failover under an SDK client (rpc.Server or Horizon.Server) built for `url`. It wraps the
 * client's own HTTP adapter and changes only the url of each attempt, so the SDK's encoding,
 * parsing and error shapes stay exactly what its callers already handle. A request to another
 * host (a friendbot) passes through untouched; a list of one endpoint leaves the client as it was.
 * `primaryOnly` makes a client that asks the primary alone (rule 9).
 */
export function withFailover<S extends { httpClient: unknown }>(server: S, url: string, opts: { primaryOnly?: boolean } = {}): S {
  const list = listFor(url);
  if (list.length < 2) return server;
  const client = server.httpClient as { defaults?: { adapter?: unknown } } | undefined;
  const original = client?.defaults?.adapter as Adapter | undefined;
  if (!client?.defaults || typeof original !== "function") return server;
  const head = list[0];
  const wrapped: Adapter = (config) => {
    const requestUrl = typeof config.url === "string" ? config.url : "";
    const suffix = suffixUnder(requestUrl, head);
    if (suffix === null) return original(config);
    return runFailover<unknown>({
      list,
      url: requestUrl,
      suffix,
      send: !isRead(config.method, config.data),
      replayable: isReplayableBody(config.data),
      callerSignal: config.signal,
      primaryOnly: opts.primaryOnly,
      attempt: (target, timeoutMs) => {
        if (timeoutMs === undefined) return original(target === requestUrl ? config : { ...config, url: target });
        const { controller, unlink } = linkedController(config.signal);
        const run = original({ ...config, url: target, signal: controller.signal });
        return withTimer(run, timeoutMs, () => controller.abort()).finally(unlink);
      },
      judgeValue: () => ANSWER,
    });
  };
  client.defaults.adapter = wrapped;
  return server;
}

/** A Soroban RPC client for `url` with failover to the endpoints registered behind it. */
export function failoverRpc(url: string): rpc.Server {
  return withFailover(new rpc.Server(url, isLoopbackUrl(url) ? { allowHttp: true } : undefined), url);
}

/** A Horizon client for `url` with failover to the endpoints registered behind it. */
export function failoverHorizon(url: string): Horizon.Server {
  return withFailover(new Horizon.Server(url, isLoopbackUrl(url) ? { allowHttp: true } : undefined), url);
}

/**
 * A Soroban RPC client that asks the primary alone (rule 9), for the read whose "nothing there"
 * decides something. It shares the cooldowns: a primary that fails here is skipped by the others.
 */
export function primaryRpc(url: string): rpc.Server {
  return withFailover(new rpc.Server(url, isLoopbackUrl(url) ? { allowHttp: true } : undefined), url, { primaryOnly: true });
}

/** A Horizon client that asks the primary alone (rule 9). */
export function primaryHorizon(url: string): Horizon.Server {
  return withFailover(new Horizon.Server(url, isLoopbackUrl(url) ? { allowHttp: true } : undefined), url, { primaryOnly: true });
}

/* ------------------------------------------------------------------ raw fetch -------------- */

export interface FailoverFetchOptions {
  /**
   * The longest any one attempt may wait, the last one included: the caller's own clock, for a
   * reader that has to answer inside a bound. Past it, a read moves on like
   * any other failure, and the last attempt throws FailoverTimeoutError. Unset, a read waits
   * ATTEMPT_TIMEOUT_MS only while another endpoint is left, and the last attempt as long as the
   * caller's own signal allows. A url under no primary gets the same bound on its one attempt.
   */
  attemptTimeoutMs?: number;
  /** Rule 9: ask the primary alone, cooling down or not, within PRIMARY_ONLY_TIMEOUT_MS unless bounded above. */
  primaryOnly?: boolean;
  /**
   * The caller's own reading of a 2xx body: true when the endpoint refused the request in there before
   * doing anything, which counts as a 429 (rule 2). The body is read before the attempt counts as
   * answered. When every endpoint refuses like this, the answer comes back as it is, its body unread.
   */
  turnedAway?: (body: string) => boolean;
}

/**
 * The whole answer inside the attempt: the body is read before a bounded attempt counts as
 * answered, so the bound covers the body, the caller's abort still reaches it, and a body that
 * stalls moves a read on like an endpoint that never answered. The copy keeps the status, the
 * status text, the headers and the url; content-encoding and content-length described the wire,
 * and the copy holds the decoded bytes, so those two are dropped.
 */
async function wholeAnswer(res: Response): Promise<Response> {
  if (res.body === null || res.status < 200 || res.status > 599) return res;
  const bytes = await res.arrayBuffer();
  const headers = new Headers(res.headers);
  headers.delete("content-encoding");
  headers.delete("content-length");
  const empty = res.status === 204 || res.status === 205 || res.status === 304;
  const copy = new Response(empty ? null : bytes, { status: res.status, statusText: res.statusText, headers });
  try {
    Object.defineProperty(copy, "url", { value: res.url, configurable: true });
  } catch {
    /* a runtime that will not let the url be set: the copy answers "" there */
  }
  return copy;
}

/**
 * fetch with failover, for the code that reads Horizon, the RPC or Base without the SDK (the watchdog,
 * the mint on Base).
 * A url under a registered or default primary follows the rules above. Any other url goes straight
 * to fetch, and so does a Request object: it is sent once to the url it names, whichever endpoint
 * that is, with no failover (nothing in this codebase passes one). A body that cannot be sent twice
 * gets one attempt, at the first endpoint that is not cooling down. When no endpoint answers, a
 * read gets the PRIMARY's own Response back, a 5xx included (rule 7: never a second provider's
 * "not found"), and a send gets the last one, so the caller's own handling of it is unchanged.
 */
export function failoverFetch(input: string | URL | Request, init?: RequestInit, opts: FailoverFetchOptions = {}): Promise<Response> {
  const bound = typeof opts.attemptTimeoutMs === "number" && opts.attemptTimeoutMs > 0 ? opts.attemptTimeoutMs : undefined;
  const { turnedAway } = opts;
  const refused = new WeakSet<Response>();
  const look = async (res: Response): Promise<Response> => {
    const whole = await wholeAnswer(res);
    if (turnedAway && whole.ok && turnedAway(await whole.clone().text())) refused.add(whole);
    return whole;
  };
  const once = (target: string | URL | Request, timeoutMs: number | undefined): Promise<Response> => {
    if (timeoutMs === undefined) return turnedAway ? globalThis.fetch(target, init).then(look) : globalThis.fetch(target, init);
    const { controller, unlink } = linkedController(init?.signal);
    const run = globalThis.fetch(target, { ...init, signal: controller.signal }).then(look);
    return withTimer(run, timeoutMs, () => controller.abort()).finally(unlink);
  };
  if (typeof Request !== "undefined" && input instanceof Request) return once(input, bound);
  const url = String(input);
  const match = listForRequest(url);
  if (!match || match.list.length < 2) return once(input, bound);
  const body = init?.body;
  const replayable = body === undefined || body === null || typeof body === "string";
  return runFailover<Response>({
    list: match.list,
    url,
    suffix: match.suffix,
    send: !isRead(init?.method, typeof body === "string" ? body : undefined),
    replayable,
    callerSignal: init?.signal ?? null,
    attemptTimeoutMs: bound,
    primaryOnly: opts.primaryOnly,
    attempt: once,
    judgeValue: (res, asked) => (refused.has(res) ? refusedInside() : judgeStatus(res.status, asked)),
    release: (res) => {
      void res.body?.cancel().catch(() => {});
    },
  });
}

/* ------------------------------------------------------------------ test seams ------------- */

/** Test seam: shorter timings, a fake clock, a log to read. Omitted fields keep their value. */
export function __setFailoverForTests(opts: {
  stickyMs?: number;
  attemptTimeoutMs?: number;
  rateLimitCoolMs?: number;
  primaryOnlyTimeoutMs?: number;
  now?: () => number;
  log?: (line: string) => void;
}): void {
  if (opts.stickyMs !== undefined) timing.stickyMs = opts.stickyMs;
  if (opts.attemptTimeoutMs !== undefined) timing.attemptTimeoutMs = opts.attemptTimeoutMs;
  if (opts.rateLimitCoolMs !== undefined) timing.rateLimitCoolMs = opts.rateLimitCoolMs;
  if (opts.primaryOnlyTimeoutMs !== undefined) timing.primaryOnlyTimeoutMs = opts.primaryOnlyTimeoutMs;
  if (opts.now) timing.now = opts.now;
  if (opts.log) log = opts.log;
}

/** Test seam: forget every cooldown and registration, and restore the timings and the log. */
export function __resetFailoverForTests(): void {
  registry.clear();
  coolUntil.clear();
  timing.stickyMs = STICKY_MS;
  timing.attemptTimeoutMs = ATTEMPT_TIMEOUT_MS;
  timing.rateLimitCoolMs = RATE_LIMIT_COOL_MS;
  timing.primaryOnlyTimeoutMs = PRIMARY_ONLY_TIMEOUT_MS;
  timing.now = () => Date.now();
  log = (line) => console.warn(line);
}
