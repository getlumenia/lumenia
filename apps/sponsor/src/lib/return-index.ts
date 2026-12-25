/**
 * THE RETURN INDEX: which v2 links this service carried into the escrow, and when each one expires.
 *
 * WHY IT EXISTS. LumenDrop 0.4.0 lets anyone send an expired, unclaimed link back to the account
 * that funded it (`return_drop` / `return_pool`, contracts/lumen-drop). Somebody still has to make
 * that call, and the sponsor does it on a schedule (lib/return-sweep.ts) and when the sender's app
 * asks (the `/v2-return` route, lib/v2-return.ts). To do that it has to know which links exist and
 * when they fall due. The ledger cannot be asked "which links expired": the RPC keeps about a week
 * of events and has no listing of a contract's entries. So the deposit relay writes each link it
 * carries here, at the moment it carries it, and the two callers read it back.
 *
 * WHAT IT IS NOT. It is not a record of money. The escrow is the only authority on whether a link
 * holds anything: every caller reads the stored record (`get_drop` / `get_pool`) before it acts,
 * so a wrong or missing row here can delay a return and can never move a cent or stop one. A link
 * that was never written here (the store was down at deposit time, or the link was made by another
 * client) still comes home the way it always could: the sender's own `reclaim`, or anybody's call
 * to `return_drop` from a funded account.
 *
 * It is also the POLICY BOUNDARY of the return relay: the sponsor pays for a return only when the
 * link is listed here, which means only for links whose deposit it relayed, counted and capped
 * (lib/soroban-relay.ts, lib/caps.ts). Without that boundary anybody could fund ten thousand
 * one-stroop links with their own XLM and have the sponsor pay the fee of sending each one back.
 *
 * SHAPE (one Upstash sorted set per network and escrow, plus small companions):
 *   v2ret:<net>:<contract>:due      member "<d|p>:<link hex>", score = the unix second it is next
 *                                   looked at: its expiry at first, later the end of a wait
 *   v2ret:<net>:<contract>:tries    the same member, score = how many times it could not be returned
 *   v2ret:<net>:<contract>:parked   members that used up their tries; nothing reads them on a
 *                                   schedule, `/health` counts them so an operator sees them
 *   v2ret:<net>:<contract>:sent:<member>  the hash of a return that was sent and not seen to land,
 *                                   so the next look can tell that it did (`SENT_TTL_SECONDS`)
 *   v2ret:<net>:<contract>:done:<member>  what became of a settled link (`RECEIPT_TTL_SECONDS`)
 *   v2ret:<net>:<contract>:new:<member>   there while the link's deposit went out less than
 *                                   `NEW_LINK_SECONDS` ago (a claim may be early, lib/soroban-relay.ts)
 * A row leaves the three sets, and its `sent` key goes, the moment the ledger shows nothing left to
 * return.
 *
 * Every function is ONE store round trip (a pipeline), through `storeFetch` and its deadline, and
 * throws on a store error: each caller documents what it does then (the deposit relay ignores it,
 * the sweep ends its run, the route answers 503).
 */
import type { StellarNetwork } from "./config.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import { storeFetch } from "./store-fetch.js";

/** `drop` is a one-to-one link (`deposit`), `pool` a group link (`create_drop`). */
export type ReturnKind = "drop" | "pool";

export interface IndexedLink {
  kind: ReturnKind;
  /** The link's Ed25519 public key, the escrow's id for it: 64 lowercase hex characters. */
  linkHex: string;
}

/** Which escrow, on which network, a row belongs to. */
export interface IndexScope {
  network: StellarNetwork;
  contract: string;
}

const LINK_HEX = /^[0-9a-f]{64}$/;
const KIND_TAG: Record<ReturnKind, string> = { drop: "d", pool: "p" };
const TAG_KIND: Record<string, ReturnKind> = { d: "drop", p: "pool" };

/** True for a link id as the index stores it: exactly 32 bytes of lowercase hex. */
export function isLinkHex(v: unknown): v is string {
  return typeof v === "string" && LINK_HEX.test(v);
}

/** True for one of the two kinds, and nothing else (a prototype key such as "toString" is not one). */
export function isReturnKind(v: unknown): v is ReturnKind {
  return v === "drop" || v === "pool";
}

/** The sorted-set member of a link. */
export function memberOf(link: IndexedLink): string {
  return `${KIND_TAG[link.kind]}:${link.linkHex}`;
}

/** The link a member names, or null for anything this module did not write. */
export function linkOfMember(member: unknown): IndexedLink | null {
  if (typeof member !== "string") return null;
  const kind = TAG_KIND[member.slice(0, 1)];
  const linkHex = member.slice(2);
  if (!kind || member.charAt(1) !== ":" || !isLinkHex(linkHex)) return null;
  return { kind, linkHex };
}

function base(scope: IndexScope): string {
  return `v2ret:${scope.network}:${scope.contract}`;
}
export const dueKey = (scope: IndexScope): string => `${base(scope)}:due`;
export const triesKey = (scope: IndexScope): string => `${base(scope)}:tries`;
export const parkedKey = (scope: IndexScope): string => `${base(scope)}:parked`;
export const sweepStampKey = (scope: IndexScope): string => `${base(scope)}:lastsweep`;
/** What became of a link this index settled: one key per link, kept for `RECEIPT_TTL_SECONDS`. */
export const receiptKey = (scope: IndexScope, link: IndexedLink): string => `${base(scope)}:done:${memberOf(link)}`;

/** The return of a link that was sent and not seen to land: its transaction hash, kept until the link is settled. */
export const sentKey = (scope: IndexScope, link: IndexedLink): string => `${base(scope)}:sent:${memberOf(link)}`;

/** The link was made moments ago: gone by itself after `NEW_LINK_SECONDS`. */
export const newKey = (scope: IndexScope, link: IndexedLink): string => `${base(scope)}:new:${memberOf(link)}`;

/** Five minutes: a deposit has two to land (its sender's time bound), and its claim can follow at once. */
export const NEW_LINK_SECONDS = 300;
/** Ninety days: long past any link's seven-day life, so the sender's app can still show the return. */
export const RECEIPT_TTL_SECONDS = 90 * 86_400;
/** Seven days: the RPC keeps about a week of transactions, and the next look comes five minutes after the send. */
export const SENT_TTL_SECONDS = 7 * 86_400;

/**
 * What the index learned when it settled a link. `returned` carries the transaction that sent the
 * money home, so the sender's app can show it whichever of the sweep or the route sent it, and the
 * second the ledger holding it closed, which is the time the sender's history shows for the money;
 * `nothing` says there was nothing left to return (claimed, taken back, or returned by somebody
 * else: the escrow keeps one flag for all three).
 */
export type ReturnReceipt =
  | { status: "returned"; hash: string; at: number }
  | { status: "nothing"; why: "not-found" | "settled"; at: number };

const HASH_HEX = /^[0-9a-f]{64}$/;

/** A stored transaction hash, read back strictly, or null. */
const hashOf = (raw: unknown): string | null => (typeof raw === "string" && HASH_HEX.test(raw) ? raw : null);

/** A stored receipt, read back strictly: anything that is not one is no receipt at all. */
export function parseReceipt(raw: unknown): ReturnReceipt | null {
  if (typeof raw !== "string") return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!v || typeof v !== "object") return null;
  const r = v as Record<string, unknown>;
  if (typeof r.at !== "number" || !Number.isSafeInteger(r.at) || r.at < 0) return null;
  if (r.status === "returned" && typeof r.hash === "string" && HASH_HEX.test(r.hash)) return { status: "returned", hash: r.hash, at: r.at };
  if (r.status === "nothing" && (r.why === "not-found" || r.why === "settled")) return { status: "nothing", why: r.why, at: r.at };
  return null;
}

/** The store is not configured on this deployment: there is no index to read or write. */
export class ReturnIndexMissingError extends Error {
  constructor() {
    super("the return index has no store configured");
    this.name = "ReturnIndexMissingError";
  }
}

type KvReply = { result?: unknown; error?: string };

/** One pipeline, every reply checked: the results in order, or a throw naming the first error. */
async function pipeline(cmds: Array<Array<string | number>>): Promise<unknown[]> {
  const kv = kvConfigFromEnv();
  if (!kv) throw new ReturnIndexMissingError();
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify(cmds.map((c) => c.map(String))),
  });
  if (!res.ok) throw new Error(`return index store returned ${res.status}`);
  const replies = (await res.json()) as KvReply[];
  return cmds.map((_, i) => {
    const reply = replies[i];
    if (!reply || reply.error) throw new Error(`return index store error: ${reply?.error ?? "no reply"}`);
    return reply.result;
  });
}

/** A whole number of seconds at or above zero, or a throw: a score is never written from a guess. */
function seconds(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${what} must be a whole number of seconds, got ${String(value)}`);
  return value;
}

/** A store reply that should be a number (Upstash answers a score as a string, a count as a number). */
function numberOf(reply: unknown): number | null {
  if (reply === null || reply === undefined) return null;
  const n = Number(reply);
  return Number.isFinite(n) ? n : null;
}

/**
 * Write a link the deposit relay just carried. `NX`: the first row is the truth (a link id cannot be
 * deposited twice, the escrow refuses it), so a replayed request can never move a row that already
 * waited or was parked. True when the row is new. `justMade` is for the relay's own listing, as
 * against a link found later (cli/return-backfill.ts): `isNewLink` answers yes for a while.
 */
export async function recordLink(scope: IndexScope, link: IndexedLink, expirySeconds: number, justMade = false): Promise<boolean> {
  const cmds: Array<Array<string | number>> = [["ZADD", dueKey(scope), "NX", seconds(expirySeconds, "expiry"), memberOf(link)]];
  if (justMade) cmds.push(["SET", newKey(scope, link), 1, "EX", NEW_LINK_SECONDS]);
  const [added] = await pipeline(cmds);
  return numberOf(added) === 1;
}

/** Whether this service sent the link's deposit in the last `NEW_LINK_SECONDS`. */
export async function isNewLink(scope: IndexScope, link: IndexedLink): Promise<boolean> {
  const [made] = await pipeline([["GET", newKey(scope, link)]]);
  return numberOf(made) === 1;
}

export interface DueLink extends IndexedLink {
  /** The second this row asked to be looked at. */
  dueAt: number;
  /** An earlier return of it that was sent and not seen to land: its hash, or null. */
  sent: string | null;
}

/**
 * The rows whose time has come, oldest first, at most `limit`. Rows this module did not write are
 * skipped. A second round trip, made only when something is due, reads which of them already have a
 * return on the network.
 */
export async function dueLinks(scope: IndexScope, nowSeconds: number, limit: number): Promise<DueLink[]> {
  const [rows] = await pipeline([["ZRANGEBYSCORE", dueKey(scope), "-inf", seconds(nowSeconds, "now"), "WITHSCORES", "LIMIT", 0, limit]]);
  const flat = Array.isArray(rows) ? rows : [];
  const out: DueLink[] = [];
  const foreign: string[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) {
    const link = linkOfMember(flat[i]);
    const dueAt = numberOf(flat[i + 1]);
    if (link && dueAt !== null) out.push({ ...link, dueAt, sent: null });
    else if (!link && typeof flat[i] === "string") foreign.push(flat[i] as string);
  }
  // Only this module writes the set, so a member it cannot read is damage. Left in place it would sit
  // at the head of every read and take one of every run's `limit` places for ever, so it goes here.
  // Best effort: a failed removal only means the next read tries again.
  if (foreign.length > 0) await pipeline([["ZREM", dueKey(scope), ...foreign]]).catch(() => undefined);
  if (out.length > 0) {
    const [hashes] = await pipeline([["MGET", ...out.map((link) => sentKey(scope, link))]]);
    out.forEach((link, i) => {
      link.sent = hashOf(Array.isArray(hashes) ? hashes[i] : null);
    });
  }
  return out;
}

export interface LinkLookup {
  /** Listed at all, waiting or parked: the sponsor relayed this link's deposit. */
  indexed: boolean;
  /** Parked: it used up its tries, and only a request for it by name looks at it again. */
  parked: boolean;
  /** When a waiting row is next due; null for a parked or unknown one. */
  dueAt: number | null;
  /** What became of it, when the index already settled it (then it is no longer listed). */
  receipt: ReturnReceipt | null;
  /** A return of it that was sent and not seen to land: its hash, or null. */
  sent: string | null;
}

/** Whether a link is listed, for the route's policy check. */
export async function lookupLink(scope: IndexScope, link: IndexedLink): Promise<LinkLookup> {
  const member = memberOf(link);
  const [due, parked, done, sent] = await pipeline([
    ["ZSCORE", dueKey(scope), member],
    ["ZSCORE", parkedKey(scope), member],
    ["GET", receiptKey(scope, link)],
    ["GET", sentKey(scope, link)],
  ]);
  const dueAt = numberOf(due);
  const isParked = numberOf(parked) !== null;
  return { indexed: dueAt !== null || isParked, parked: isParked, dueAt, receipt: parseReceipt(done), sent: hashOf(sent) };
}

/**
 * The ledger shows nothing left to return for this link: drop every row of it, and keep what became
 * of it in the same round trip (no subrequest of its own) when the caller knows.
 */
export async function settleLink(scope: IndexScope, link: IndexedLink, receipt?: ReturnReceipt): Promise<void> {
  const member = memberOf(link);
  const cmds: Array<Array<string | number>> = [
    ["ZREM", dueKey(scope), member],
    ["ZREM", triesKey(scope), member],
    ["ZREM", parkedKey(scope), member],
    ["DEL", sentKey(scope, link)],
  ];
  if (receipt) cmds.push(["SET", receiptKey(scope, link), JSON.stringify(receipt), "EX", RECEIPT_TTL_SECONDS]);
  await pipeline(cmds);
}

/**
 * Look at a waiting row again at `untilSeconds`, with no try counted: the link is fine and simply
 * not ready (not expired by the ledger's clock, or a return of it is still undecided). `XX`: a row
 * that was settled or parked in the meantime is not brought back.
 *
 * `sentHash` is the return that is still undecided. The escrow keeps one flag for claimed, taken back
 * and returned, so without the hash the next look finds a settled link and cannot say that this very
 * transaction settled it, and the sender never sees "came back to you". A later undecided return
 * replaces it: by then the earlier one is past its time bound and can no longer land.
 */
export async function deferLink(scope: IndexScope, link: IndexedLink, untilSeconds: number, sentHash?: string): Promise<void> {
  const cmds: Array<Array<string | number>> = [["ZADD", dueKey(scope), "XX", seconds(untilSeconds, "the wait"), memberOf(link)]];
  if (hashOf(sentHash)) cmds.push(["SET", sentKey(scope, link), sentHash!, "EX", SENT_TTL_SECONDS]);
  await pipeline(cmds);
}

/**
 * A return of this link could not be made (the sender cannot receive USDC right now, the entry is
 * archived, the fee is over its ceiling): count one try and look again at `untilSeconds`. Past
 * `maxTries` the row moves to the parked set instead, where no scheduled run reads it. Answers
 * whether it was parked and the try count.
 */
export async function retryLink(
  scope: IndexScope,
  link: IndexedLink,
  untilSeconds: number,
  maxTries: number,
  nowSeconds: number,
): Promise<{ parked: boolean; tries: number }> {
  const member = memberOf(link);
  const [, counted] = await pipeline([
    ["ZADD", dueKey(scope), "XX", seconds(untilSeconds, "the wait"), member],
    ["ZINCRBY", triesKey(scope), 1, member],
  ]);
  const tries = numberOf(counted) ?? 1;
  if (tries <= maxTries) return { parked: false, tries };
  await pipeline([
    ["ZADD", parkedKey(scope), seconds(nowSeconds, "now"), member],
    ["ZREM", dueKey(scope), member],
  ]);
  return { parked: true, tries };
}

/** A parked link somebody asked for by name is given one more scheduled life. */
export async function unparkLink(scope: IndexScope, link: IndexedLink, dueAtSeconds: number): Promise<void> {
  const member = memberOf(link);
  await pipeline([
    ["ZADD", dueKey(scope), seconds(dueAtSeconds, "the wait"), member],
    ["ZREM", parkedKey(scope), member],
    ["ZREM", triesKey(scope), member],
  ]);
}

export interface IndexCounts {
  /** Rows waiting for their time, due ones included. */
  waiting: number;
  /** Rows whose time has come and that the next run will look at. */
  due: number;
  /** Rows that used up their tries. */
  parked: number;
}

/** The three counts `/health` and the risk page show. */
export async function indexCounts(scope: IndexScope, nowSeconds: number): Promise<IndexCounts> {
  const [waiting, due, parked] = await pipeline([
    ["ZCARD", dueKey(scope)],
    ["ZCOUNT", dueKey(scope), "-inf", seconds(nowSeconds, "now")],
    ["ZCARD", parkedKey(scope)],
  ]);
  return { waiting: numberOf(waiting) ?? 0, due: numberOf(due) ?? 0, parked: numberOf(parked) ?? 0 };
}

export interface IndexHealth extends IndexCounts {
  /** What the last scheduled run did (lib/return-sweep.ts), or null when none has run yet. */
  lastSweep: Record<string, unknown> | null;
}

/** The counts and the last run's stamp in ONE round trip: what `/health` reads. */
export async function indexHealth(scope: IndexScope, nowSeconds: number): Promise<IndexHealth> {
  const [waiting, due, parked, stamp] = await pipeline([
    ["ZCARD", dueKey(scope)],
    ["ZCOUNT", dueKey(scope), "-inf", seconds(nowSeconds, "now")],
    ["ZCARD", parkedKey(scope)],
    ["GET", sweepStampKey(scope)],
  ]);
  return { waiting: numberOf(waiting) ?? 0, due: numberOf(due) ?? 0, parked: numberOf(parked) ?? 0, lastSweep: parseStamp(stamp) };
}

export interface ReturnBacklog extends IndexHealth {
  /** The second the longest-waiting row asked to be looked at (it may lie ahead), or null when no row waits. */
  oldestDueAt: number | null;
}

/**
 * `indexHealth` and the head of the queue in ONE round trip: what the watchdog reads to tell a sweep
 * that keeps up from one that has fallen behind (lib/watchdog.ts, the returns check). The head is
 * read with the same command `dueLinks` uses, so it rests on nothing the sweep does not already.
 */
export async function returnBacklog(scope: IndexScope, nowSeconds: number): Promise<ReturnBacklog> {
  const [waiting, due, parked, stamp, head] = await pipeline([
    ["ZCARD", dueKey(scope)],
    ["ZCOUNT", dueKey(scope), "-inf", seconds(nowSeconds, "now")],
    ["ZCARD", parkedKey(scope)],
    ["GET", sweepStampKey(scope)],
    ["ZRANGEBYSCORE", dueKey(scope), "-inf", "+inf", "WITHSCORES", "LIMIT", 0, 1],
  ]);
  const row = Array.isArray(head) ? head : [];
  return {
    waiting: numberOf(waiting) ?? 0,
    due: numberOf(due) ?? 0,
    parked: numberOf(parked) ?? 0,
    lastSweep: parseStamp(stamp),
    oldestDueAt: row.length >= 2 ? numberOf(row[1]) : null,
  };
}

/**
 * The `stopped` text of a scheduled run that found the installed escrow older than LumenDrop 0.4.0.
 * lib/return-sweep.ts writes it and the watchdog reads it, to tell a wait that is planned (the
 * upgrade is not installed yet, senders take expired links back themselves) from a sweep that is stuck.
 */
export const SWEEP_STOPPED_UNSUPPORTED = "the installed escrow has no return entrypoint yet (it is older than 0.4.0)";

function parseStamp(raw: unknown): Record<string, unknown> | null {
  if (typeof raw !== "string") return null;
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** What one scheduled run did, as `/health` reports it. Thirty days, then it cleans itself up. */
const SWEEP_STAMP_TTL_SECONDS = 30 * 24 * 60 * 60;

export async function writeSweepStamp(scope: IndexScope, stamp: Record<string, unknown>): Promise<void> {
  await pipeline([["SET", sweepStampKey(scope), JSON.stringify(stamp), "EX", SWEEP_STAMP_TTL_SECONDS]]);
}

/** The last run's stamp, or null when there is none or it does not parse. */
export async function readSweepStamp(scope: IndexScope): Promise<Record<string, unknown> | null> {
  const [raw] = await pipeline([["GET", sweepStampKey(scope)]]);
  return parseStamp(raw);
}
