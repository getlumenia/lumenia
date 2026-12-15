/**
 * THE OPENZEPPELIN MONITOR, ONLY WHERE IT HAS SOMETHING TO JUDGE (SOW 3 D3).
 *
 * In its own loop the monitor downloads every transaction and every event of every ledger and
 * filters them on this side: about 110 GB a day on mainnet and 70 GB on testnet (measured 2026-12-15,
 * ops/monitor/README.md, "RPC load"), to look at a handful of our own. A small shared host cannot
 * spend that. So the question "which ledgers can one of our rules match at all" is put to the RPC,
 * which answers it from its index, and exactly those ledgers are handed to the monitor (`--block`).
 * The monitor still judges them, with the rules in ops/monitor, and pages through the same trigger.
 *
 * What is asked comes out of the rule files themselves (`lookOf`), so a rule that changes changes the
 * question with it, and it stays wider than the rule: the escrow's events by NAME only, never by what
 * is in them, and every movement of XLM or USDC out of the sponsor that moved anything at all. A
 * contract may change its code without a word (LumenDrop 0.2.0 does), so two more things are asked: the
 * event the network itself publishes for every such change, and, as a second net, the ledger the
 * escrow's instance entry last changed in.
 *
 * Nothing is skipped by a failure. Every rule file keeps its own place, which moves as far as its
 * questions were answered and no further, so an RPC that stops answering half way costs nothing that was
 * read before. A ledger the monitor could not judge, or whose page did not go out, stays on the list and
 * is judged again on the next run; the pager knows a transaction it has paged already. What nobody can
 * answer for any more is named, once. And the checkpoint the liveness check reads moves only when the
 * answers came from the right network, are recent, and nothing waits.
 */
import { Address, Contract, scValToNative, xdr } from "@stellar/stellar-sdk";
import { MAX_ANSWER, textWithin } from "./oz-relay.js";

/** A rule file of ops/monitor/monitors, as far as this reads it. */
export interface MonitorFile {
  name: string;
  networks: string[];
  paused?: boolean;
  addresses: Array<{ address: string }>;
  match_conditions: { functions?: Rule[]; events?: Rule[] };
}
interface Rule {
  signature: string;
  expression?: string | null;
}

/** One filter of a getEvents call. */
export interface EventFilter {
  type: "contract" | "system";
  contractIds: string[];
  topics?: string[][];
}

/** What to ask the RPC so that no ledger a rule file could match is missed. */
export interface Look {
  /** The rule file, as the monitor is given it. */
  file: string;
  name: string;
  filters: EventFilter[];
  /** The event names its rules know. A deposit or a claim is none of them, and no rule can match it. */
  names: string[];
  /** Contracts whose instance entry is read too: the ones a function rule watches. */
  instances: string[];
}

/** getEvents takes at most five contracts in one filter and five filters in one call. */
const CONTRACTS_PER_FILTER = 5;
const FILTERS_PER_CALL = 5;
/** The most topic lists one filter takes. */
const TOPICS_PER_FILTER = 5;
export const EVENTS_PAGE = 1000;
/**
 * Ledgers one getEvents call is asked to look through, at most. A public mainnet RPC refuses a long
 * look at the asset contracts ("request exceeded processing limit threshold", 2026-12-15); a call that
 * is refused or comes back full is asked again for half as many.
 */
export const SPAN = 1000;
/** Calls one run may make for one file. A host that was away for days catches up over a few runs. */
export const MAX_CALLS = 80;

/** The network's own event for a change of a contract's code: its topics carry the old hash and the new one. */
const CODE_CHANGED = "executable_update";
/** A newest ledger older than this is a node that stopped, not a quiet network (one closes every 5 seconds). */
export const STALE_AFTER_MS = 10 * 60_000;
/**
 * Where a place older than everything the RPC keeps is taken up again: this many ledgers above its oldest
 * one. It drops one every five seconds, also while it is being asked, and refuses a question that starts
 * below; the second rule file's turn can come a minute after the first one's.
 */
export const EDGE = 240;

const nameOf = (signature: string): string => signature.slice(0, signature.indexOf("("));
/** How many arguments a signature has, the angle brackets of a map not counted. */
function argumentsOf(signature: string): number {
  const inside = signature.slice(signature.indexOf("(") + 1, signature.lastIndexOf(")"));
  if (inside.trim() === "") return 0;
  let depth = 0;
  let n = 1;
  for (const c of inside) {
    if (c === "<") depth += 1;
    else if (c === ">") depth -= 1;
    else if (c === "," && depth === 0) n += 1;
  }
  return n;
}
/** The one account an expression ties the first argument to (`0 == 'G...'`), or null. */
function firstArgument(expression: string | null | undefined): string | null {
  return /^\s*0 == '([GC][A-Z2-7]{55})'(?:\s+AND\s|\s*$)/.exec(expression ?? "")?.[1] ?? null;
}
const chunks = <T>(list: T[], n: number): T[][] => Array.from({ length: Math.ceil(list.length / n) }, (_, i) => list.slice(i * n, i * n + n));

/**
 * The questions one rule file comes down to. When every event rule names the same account as its first
 * argument (the sponsor's outflow rules) the RPC is asked for that name and that account, because the
 * contracts they watch are the asset contracts of XLM and USDC, the busiest on the network. Every
 * other file is asked by contract alone.
 */
export function lookOf(file: string, monitor: MonitorFile): Look {
  const contracts = [...new Set(monitor.addresses.map((a) => a.address))];
  if (contracts.length === 0) throw new Error(`${file} names no contract: it would match every ledger`);
  const events = monitor.match_conditions.events ?? [];
  const functions = monitor.match_conditions.functions ?? [];
  const accounts = new Set(events.map((r) => firstArgument(r.expression)));
  const one = accounts.size === 1 ? [...accounts][0] : null;
  if (one && functions.length === 0) {
    // An event's data is its last argument, so it has one topic fewer, and its name comes first.
    const shapes = new Set(events.map((r) => `${nameOf(r.signature)} ${argumentsOf(r.signature)}`));
    const topics = [...shapes].map((shape) => {
      const [name, n] = shape.split(" ");
      const rest = Array.from({ length: Number(n) - 2 }, () => "*");
      return [xdr.ScVal.scvSymbol(name!).toXDR("base64"), Address.fromString(one).toScVal().toXDR("base64"), ...rest];
    });
    const filters = chunks(contracts, CONTRACTS_PER_FILTER).flatMap((ids) => chunks(topics, TOPICS_PER_FILTER).map((t): EventFilter => ({ type: "contract", contractIds: ids, topics: t })));
    if (filters.length > FILTERS_PER_CALL) throw new Error(`${file} needs more filters than one getEvents call takes`);
    return { file, name: monitor.name, filters, names: [...new Set(events.map((r) => nameOf(r.signature)))], instances: [] };
  }
  const code = functions.length > 0;
  const filters = chunks(contracts, CONTRACTS_PER_FILTER).flatMap((ids): EventFilter[] => [{ type: "contract", contractIds: ids }, ...(code ? [{ type: "system" as const, contractIds: ids }] : [])]);
  if (filters.length > FILTERS_PER_CALL) throw new Error(`${file} watches more contracts than one getEvents call takes`);
  return { file, name: monitor.name, filters, names: [...new Set(events.map((r) => nameOf(r.signature))), ...(code ? [CODE_CHANGED] : [])], instances: code ? contracts : [] };
}

export type Rpc = <T>(method: string, params?: unknown) => Promise<T>;

/** The RPC answered, and said no: to a look that was too long, for one. */
export class Refused extends Error {}

/** A JSON-RPC client that says which method failed and never the address it asked (it may hold a key). */
export function rpcAt(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 20_000, most = MAX_ANSWER): Rpc {
  return async <T>(method: string, params?: unknown): Promise<T> => {
    let status = 0;
    let body: { result?: T; error?: { message?: string } };
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
        signal: AbortSignal.timeout(timeoutMs),
      });
      status = res.status;
      body = JSON.parse(await textWithin(res, most)) as typeof body;
    } catch (e) {
      throw new Error(`${method}: ${status ? `HTTP ${status}, ${e instanceof SyntaxError ? "not JSON" : "cut off"}` : e instanceof Error && e.name === "TimeoutError" ? "no answer in time" : "unreachable"}`);
    }
    if (body.error) throw new Refused(`${method}: ${body.error.message ?? "refused"}`);
    if (body.result === undefined) throw new Error(`${method}: HTTP ${status}, no result`);
    return body.result;
  };
}

/** One event of a getEvents answer, as far as this reads it. */
interface FoundEvent {
  ledger?: number;
  topic?: string[];
  value?: string;
}

/**
 * Whether a rule of this file could match the event: it carries one of their names, and it did not
 * move exactly nothing (the sponsor opens an account with 0 XLM, and the asset contract reports that as
 * a transfer). Anything that cannot be read stays on the list; the monitor is the judge.
 */
export function couldMatch(look: Look, event: FoundEvent): boolean {
  try {
    const name = event.topic?.[0] ? scValToNative(xdr.ScVal.fromXDR(event.topic[0], "base64")) : null;
    if (typeof name === "string" && !look.names.includes(name)) return false;
    if (event.value) {
      const value: unknown = scValToNative(xdr.ScVal.fromXDR(event.value, "base64"));
      if (typeof value === "bigint" && value === 0n) return false;
    }
  } catch {
    return true;
  }
  return true;
}

/** An answer that lacks what it always has is no answer: read as "nothing", it would pass ledgers over. */
function must(method: string, ok: boolean): void {
  if (!ok) throw new Error(`${method}: an answer without the fields it always has`);
}

/** What one set of questions came to: the ledgers to judge, the last ledger that is answered for, and what stopped it before the end. */
interface Looked {
  ledgers: Set<number>;
  read: number;
  why?: string;
}

/**
 * The ledgers from `from` to `to` that hold an event a rule of this file could match. Asked span by span,
 * so an answer is always about all of what it was asked; a single ledger with more events than a page
 * holds goes on the list unread. The node that answers may be a little behind the one that named the
 * newest ledger, or stop answering half way: what was read until then counts, the rest is left for the
 * next run.
 */
async function eventLedgers(rpc: Rpc, look: Look, from: number, to: number): Promise<Looked> {
  const ledgers = new Set<number>();
  let span = SPAN;
  let at = from;
  for (let calls = 0; calls < MAX_CALLS && at <= to; calls++) {
    const end = Math.min(to, at + span - 1);
    let events: FoundEvent[];
    let seen: number;
    try {
      const answer = await rpc<{ events?: FoundEvent[]; latestLedger?: number }>("getEvents", { startLedger: at, endLedger: end + 1, filters: look.filters, pagination: { limit: EVENTS_PAGE } });
      must("getEvents", Array.isArray(answer.events) && Number.isInteger(answer.latestLedger));
      events = answer.events!;
      seen = Math.min(end, answer.latestLedger!);
    } catch (e) {
      if (span === 1 || !(e instanceof Refused)) return { ledgers, read: at - 1, why: e instanceof Error ? e.message : String(e) };
      span = Math.max(1, Math.floor(span / 2));
      continue;
    }
    if (events.length >= EVENTS_PAGE && end > at) {
      span = Math.max(1, Math.floor((end - at + 1) / 2));
      continue;
    }
    if (events.length >= EVENTS_PAGE) ledgers.add(at);
    for (const e of events) if (typeof e.ledger === "number" && e.ledger >= at && e.ledger <= end && couldMatch(look, e)) ledgers.add(e.ledger);
    at = Math.max(at, seen + 1);
    if (seen < end) break;
    span = Math.min(SPAN, span * 2);
  }
  return { ledgers, read: at - 1 };
}

/** The ledger each contract's instance entry last changed in, for the ones that changed in the span, and how far that answer saw. */
async function instanceLedgers(rpc: Rpc, contracts: string[], from: number, to: number): Promise<Looked> {
  if (contracts.length === 0) return { ledgers: new Set(), read: to };
  const keys = contracts.map((c) => new Contract(c).getFootprint().toXDR("base64"));
  try {
    const answer = await rpc<{ entries?: Array<{ lastModifiedLedgerSeq?: number }>; latestLedger?: number }>("getLedgerEntries", { keys });
    must("getLedgerEntries", Array.isArray(answer.entries) && Number.isInteger(answer.latestLedger));
    return { ledgers: new Set(answer.entries!.map((e) => e.lastModifiedLedgerSeq ?? 0).filter((n) => n >= from && n <= to)), read: Math.min(to, answer.latestLedger!) };
  } catch (e) {
    return { ledgers: new Set(), read: from - 1, why: e instanceof Error ? e.message : String(e) };
  }
}

/** One ledger one rule file has to judge. */
export interface Task {
  file: string;
  ledger: number;
  /** When it was first on the list, and how often the monitor failed on it. */
  since: number;
  tries: number;
}
export interface FollowState {
  /** The last ledger every rule file was answered for. */
  last: number;
  /** The same for each rule file. One that is not in here starts at `last`. */
  files?: Record<string, number>;
  waiting: Task[];
}
/** Ledgers that left the RPC before a rule file was asked about them. */
export interface Lost {
  file: string;
  from: number;
  to: number;
}

/** What running the monitor on one ledger came to. */
export interface Judged {
  ok: boolean;
  matches: number;
  why?: string;
}
export type Judge = (file: string, ledger: number) => Promise<Judged>;

/**
 * Reads what the monitor printed for one ledger. It exits 0 also when a match's page could not be
 * sent (v1.7.0, src/utils/monitor/execution.rs: "Error sending notifications", and goes on), so the
 * lines decide: an ERROR line is a failure.
 */
export function readVerdict(code: number | null, output: string): Judged {
  // Its log lines carry colour codes when it thinks somebody is watching.
  const lines = output.replace(/\u001b\[[0-9;]*m/g, "").split("\n");
  const matches = Number(/Found matches, total: (\d+)/.exec(lines.join("\n"))?.[1] ?? 0);
  const error = lines.find((l) => /\bERROR\b/.test(l));
  if (code !== 0) return { ok: false, matches, why: `the monitor ended with ${code ?? "no code (stopped)"}` };
  if (error) return { ok: false, matches, why: /notification|trigger|script/i.test(error) ? "its page did not go out" : "the monitor reported an error" };
  if (!lines.some((l) => l.includes("Monitor execution completed successfully"))) return { ok: false, matches, why: "the monitor did not say that it finished" };
  return { ok: true, matches };
}

export interface FollowResult {
  state: FollowState;
  judged: Array<Task & Judged>;
  latest: number;
  /** True when every ledger up to the newest was asked about, by a node that is up to date, and nothing waits. */
  caughtUp: boolean;
  /** Why not, when it is not the waiting ledgers that say so themselves. */
  why?: string;
  /** Ledgers nobody can answer for any more, older than what the RPC keeps: the ones that were never asked about... */
  lost: Lost[];
  /** ...and the ones that waited for the monitor until then. They are off the list. */
  gone: Task[];
}

/**
 * One run: ask, then judge. The first run on a network starts at the newest ledger (or `startAt`), a
 * later one where the last run stopped. What was never tried is judged before what failed already, and
 * when `timeUp` says so the rest stays on the list, so one ledger that hangs holds up no other. Throws
 * only when the RPC does not say where it stands; then nothing moves and the next run asks again.
 */
export async function follow(rpc: Rpc, looks: Look[], before: FollowState | null, judge: Judge, now: number, options: { startAt?: number; timeUp?: () => boolean } = {}): Promise<FollowResult> {
  if (looks.length === 0) throw new Error("there is no rule file for this network: nothing would be looked at");
  const health = await rpc<{ latestLedger?: number; oldestLedger?: number; latestLedgerCloseTime?: string | number }>("getHealth");
  must("getHealth", Number.isInteger(health.latestLedger) && Number.isInteger(health.oldestLedger));
  const latest = health.latestLedger!;
  const oldest = health.oldestLedger!;
  const closed = Number(health.latestLedgerCloseTime ?? Number.NaN) * 1000;
  const whys: string[] = [];
  if (Number.isFinite(closed) && now - closed > STALE_AFTER_MS) whys.push(`the RPC's newest ledger, ${latest}, closed ${Math.round((now - closed) / 60_000)} minutes ago`);
  if (before && latest < before.last) whys.push(`the RPC is at ledger ${latest}, behind ${before.last}, where the last run stopped`);

  const gone = (before?.waiting ?? []).filter((t) => t.ledger < oldest);
  const waiting = new Map<string, Task>();
  for (const t of before?.waiting ?? []) if (t.ledger >= oldest) waiting.set(`${t.file} ${t.ledger}`, t);

  const lost: Lost[] = [];
  const files: Record<string, number> = {};
  for (const look of looks) {
    const place = before ? (before.files?.[look.file] ?? before.last) : (options.startAt ?? latest) - 1;
    let from = place + 1;
    if (from < oldest) {
      const again = Math.min(oldest + EDGE, latest);
      lost.push({ file: look.file, from, to: again - 1 });
      from = again;
    }
    files[look.file] = from - 1;
    if (from > latest) continue;
    // The one short question first: an RPC that has had enough of the long ones would refuse it after them.
    const instances = await instanceLedgers(rpc, look.instances, from, latest);
    const events = instances.why ? { ledgers: new Set<number>(), read: from - 1 } : await eventLedgers(rpc, look, from, latest);
    for (const ledger of new Set([...events.ledgers, ...instances.ledgers])) {
      const key = `${look.file} ${ledger}`;
      if (!waiting.has(key)) waiting.set(key, { file: look.file, ledger, since: now, tries: 0 });
    }
    files[look.file] = Math.min(events.read, instances.read);
    const why = instances.why ?? events.why ?? (files[look.file]! < latest ? `the newest ledger is ${latest}` : undefined);
    if (why) whys.push(`${look.name} was looked through up to ledger ${files[look.file]}: ${why}`);
  }

  const judged: FollowResult["judged"] = [];
  const left: Task[] = [];
  for (const task of [...waiting.values()].sort((a, b) => a.tries - b.tries || a.ledger - b.ledger)) {
    if (options.timeUp?.()) {
      left.push(task);
      continue;
    }
    const verdict = await judge(task.file, task.ledger);
    judged.push({ ...task, ...verdict });
    if (!verdict.ok) left.push({ ...task, tries: task.tries + 1 });
  }
  const why = whys.join("; ");
  return {
    state: { last: Math.min(...Object.values(files)), files, waiting: left.sort((a, b) => a.ledger - b.ledger) },
    judged,
    latest,
    caughtUp: left.length === 0 && !why && lost.length === 0 && gone.length === 0,
    ...(why ? { why } : {}),
    lost,
    gone,
  };
}
