/**
 * THE OPENZEPPELIN MONITOR, ONLY WHERE IT HAS SOMETHING TO JUDGE (SOW 3 D3).
 *
 * In its own loop the monitor downloads every transaction and every event of every ledger and
 * filters them on this side: about 50 GB a day on mainnet and 40 GB on testnet (measured 2026-12-11,
 * ops/monitor/README.md, "RPC load"), to look at a handful of our own. A small shared host cannot
 * spend that. So the question "which ledgers can one of our rules match at all" is put to the RPC,
 * which answers it from its index, and exactly those ledgers are handed to the monitor (`--block`).
 * The monitor still judges them, with the rules in ops/monitor, and pages through the same trigger.
 *
 * What is asked comes out of the rule files themselves (`lookOf`), so a rule that changes changes the
 * question with it, and it stays wider than the rule: the escrow's events by NAME only, never by what
 * is in them, and every movement of XLM or USDC out of the sponsor that moved anything at all. An
 * escrow's instance entry is read as well, because an upgrade of LumenDrop 0.2.0 emits no event: the
 * entry names the ledger it last changed in.
 *
 * Nothing is skipped by a failure. A ledger the monitor could not judge, or whose page did not go
 * out, stays on the list and is judged again on the next run; the pager knows a transaction it has
 * paged already. And the checkpoint the liveness check reads only moves while nothing waits.
 */
import { Address, Contract, scValToNative, xdr } from "@stellar/stellar-sdk";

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
  type: "contract";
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
  const filters = chunks(contracts, CONTRACTS_PER_FILTER).map((ids): EventFilter => ({ type: "contract", contractIds: ids }));
  if (filters.length > FILTERS_PER_CALL) throw new Error(`${file} watches more contracts than one getEvents call takes`);
  return { file, name: monitor.name, filters, names: [...new Set(events.map((r) => nameOf(r.signature)))], instances: functions.length > 0 ? contracts : [] };
}

export type Rpc = <T>(method: string, params?: unknown) => Promise<T>;

/** The RPC answered, and said no: to a look that was too long, for one. */
export class Refused extends Error {}

/** A JSON-RPC client that says which method failed and never the address it asked (it may hold a key). */
export function rpcAt(url: string, fetchImpl: typeof fetch = fetch, timeoutMs = 20_000): Rpc {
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
      body = (await res.json()) as typeof body;
    } catch (e) {
      throw new Error(`${method}: ${status ? `HTTP ${status}, not JSON` : e instanceof Error && e.name === "TimeoutError" ? "no answer in time" : "unreachable"}`);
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

/**
 * The ledgers from `from` to `to` that hold an event a rule of this file could match, and the last
 * ledger that was looked through. Asked span by span, so an answer is always about all of what it was
 * asked; a span of one ledger is taken as it comes, because that ledger is on the list either way.
 */
async function eventLedgers(rpc: Rpc, look: Look, from: number, to: number): Promise<{ ledgers: Set<number>; read: number }> {
  const ledgers = new Set<number>();
  let span = SPAN;
  let at = from;
  for (let calls = 0; calls < MAX_CALLS && at <= to; calls++) {
    const end = Math.min(to, at + span - 1);
    let events: FoundEvent[];
    try {
      const answer = await rpc<{ events?: FoundEvent[] }>("getEvents", { startLedger: at, endLedger: end + 1, filters: look.filters, pagination: { limit: EVENTS_PAGE } });
      events = answer.events ?? [];
    } catch (e) {
      if (span === 1 || !(e instanceof Refused)) throw e;
      span = Math.max(1, Math.floor(span / 2));
      continue;
    }
    if (events.length >= EVENTS_PAGE && end > at) {
      span = Math.max(1, Math.floor((end - at + 1) / 2));
      continue;
    }
    for (const e of events) if (typeof e.ledger === "number" && e.ledger >= at && e.ledger <= end && couldMatch(look, e)) ledgers.add(e.ledger);
    at = end + 1;
    span = Math.min(SPAN, span * 2);
  }
  return { ledgers, read: at - 1 };
}

/** The ledger each contract's instance entry last changed in, for the ones that changed in the span. */
async function instanceLedgers(rpc: Rpc, contracts: string[], from: number, to: number): Promise<Set<number>> {
  if (contracts.length === 0) return new Set();
  const keys = contracts.map((c) => new Contract(c).getFootprint().toXDR("base64"));
  const answer = await rpc<{ entries?: Array<{ lastModifiedLedgerSeq?: number }> }>("getLedgerEntries", { keys });
  return new Set((answer.entries ?? []).map((e) => e.lastModifiedLedgerSeq ?? 0).filter((n) => n >= from && n <= to));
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
  /** The last ledger whose questions were all answered. */
  last: number;
  waiting: Task[];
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
  const matches = Number(/Found matches.*?total=(\d+)/.exec(lines.join("\n"))?.[1] ?? 0);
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
  /** True when nothing waits and the questions reached the newest ledger: the liveness checkpoint may move. */
  caughtUp: boolean;
  /** Ledgers nobody can answer for any more: older than what the RPC keeps. */
  lost: number;
}

/**
 * One run: ask, then judge. The first run on a network starts at the newest ledger (or `startAt`), a
 * later one where the last run stopped. Throws only when the RPC does not answer the questions at
 * all; then nothing moves and the next run asks again.
 */
export async function follow(rpc: Rpc, looks: Look[], before: FollowState | null, judge: Judge, now: number, startAt?: number): Promise<FollowResult> {
  const health = await rpc<{ latestLedger: number; oldestLedger: number }>("getHealth");
  const latest = health.latestLedger;
  const start = before ? before.last + 1 : (startAt ?? latest);
  const from = Math.max(start, health.oldestLedger);
  const lost = from - start;

  const waiting = new Map<string, Task>();
  for (const t of before?.waiting ?? []) waiting.set(`${t.file} ${t.ledger}`, t);
  let reached = latest;
  if (from <= latest) {
    for (const look of looks) {
      const { ledgers, read } = await eventLedgers(rpc, look, from, latest);
      for (const n of await instanceLedgers(rpc, look.instances, from, latest)) ledgers.add(n);
      reached = Math.min(reached, read);
      for (const ledger of ledgers) {
        const key = `${look.file} ${ledger}`;
        if (!waiting.has(key)) waiting.set(key, { file: look.file, ledger, since: now, tries: 0 });
      }
    }
  }

  const judged: FollowResult["judged"] = [];
  const left: Task[] = [];
  for (const task of [...waiting.values()].sort((a, b) => a.ledger - b.ledger)) {
    const verdict = await judge(task.file, task.ledger);
    judged.push({ ...task, ...verdict });
    if (!verdict.ok) left.push({ ...task, tries: task.tries + 1 });
  }
  return {
    state: { last: Math.max(before?.last ?? 0, reached), waiting: left },
    judged,
    latest,
    caughtUp: left.length === 0 && reached >= latest,
    lost,
  };
}
