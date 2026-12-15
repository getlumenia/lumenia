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
 *
 * One thing it knows better than the rules: that the code of a watched contract changed. The network
 * says so whatever the transaction looked like, while the monitor's rule for it misses a call whose
 * authorization is of a kind it cannot read yet. A change no rule matched is handed back as that.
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
 * The questions one rule file comes down to. When every event rule names an account as its first
 * argument (the sponsor's outflow rules) the RPC is asked for that name and that account, because the
 * contracts they watch are the asset contracts of XLM and USDC, the busiest on the network. Every
 * other file is asked by contract alone, and a file that has accounts in some of its rules only is
 * refused: it would be asked about every transfer there is.
 */
export function lookOf(file: string, monitor: MonitorFile): Look {
  const contracts = [...new Set(monitor.addresses.map((a) => a.address))];
  if (contracts.length === 0) throw new Error(`${file} names no contract: it would match every ledger`);
  const events = monitor.match_conditions.events ?? [];
  const functions = monitor.match_conditions.functions ?? [];
  const accounts = events.map((r) => firstArgument(r.expression));
  if (accounts.some((a) => a !== null)) {
    if (functions.length > 0 || accounts.some((a) => a === null)) throw new Error(`${file} names an account in some of its rules only: give each rule one, or split the file`);
    // An event's data is its last argument, so it has one topic fewer, and its name comes first.
    const shapes = new Set(events.map((r, n) => `${nameOf(r.signature)} ${argumentsOf(r.signature)} ${accounts[n]}`));
    const topics = [...shapes].map((shape) => {
      const [name, n, account] = shape.split(" ");
      const rest = Array.from({ length: Number(n) - 2 }, () => "*");
      return [xdr.ScVal.scvSymbol(name!).toXDR("base64"), Address.fromString(account!).toScVal().toXDR("base64"), ...rest];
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

export interface RpcOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  /** The most one answer may hold. */
  most?: number;
  wait?: (ms: number) => Promise<void>;
}
/** How often a question is put again to an RPC that answers HTTP 429 or 503, and the longest wait it may ask for. */
const AGAIN = 3;
const LONGEST_WAIT_S = 10;

/** A JSON-RPC client that says which method failed and never the address it asked (it may hold a key). */
export function rpcAt(url: string, { fetchImpl = fetch, timeoutMs = 20_000, most = MAX_ANSWER, wait = (ms) => new Promise((ok) => setTimeout(ok, ms)) }: RpcOptions = {}): Rpc {
  return async <T>(method: string, params?: unknown): Promise<T> => {
    let status = 0;
    let body: { result?: T; error?: { message?: string } };
    try {
      let res: Response;
      for (let again = 0; ; again++) {
        res = await fetchImpl(url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
          signal: AbortSignal.timeout(timeoutMs),
        });
        status = res.status;
        if ((status !== 429 && status !== 503) || again === AGAIN) break;
        const asked = Number(res.headers.get("retry-after"));
        await res.body?.cancel();
        await wait(1000 * Math.min(LONGEST_WAIT_S, asked > 0 ? asked : 2 ** again));
      }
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

/** Whether the network says with this event that a contract's code changed. */
function changesCode(event: FoundEvent): boolean {
  try {
    return event.topic?.[0] !== undefined && scValToNative(xdr.ScVal.fromXDR(event.topic[0], "base64")) === CODE_CHANGED;
  } catch {
    return false;
  }
}

/** An answer that lacks what it always has is no answer: read as "nothing", it would pass ledgers over. */
function must(method: string, ok: boolean): void {
  if (!ok) throw new Error(`${method}: an answer without the fields it always has`);
}

/**
 * What one set of questions came to: the ledgers to judge (true for one in which a watched contract's
 * code changed), the last ledger that is answered for, and what stopped it before the end.
 */
interface Looked {
  ledgers: Map<number, boolean>;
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
  const ledgers = new Map<number, boolean>();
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
    if (events.length >= EVENTS_PAGE) ledgers.set(at, ledgers.get(at) ?? false);
    for (const e of events) if (typeof e.ledger === "number" && e.ledger >= at && e.ledger <= end && couldMatch(look, e)) ledgers.set(e.ledger, (ledgers.get(e.ledger) ?? false) || changesCode(e));
    at = Math.max(at, seen + 1);
    if (seen < end) break;
    span = Math.min(SPAN, span * 2);
  }
  return { ledgers, read: at - 1 };
}

/** The ledger each contract's instance entry last changed in, if that is in the span, and how far the answer saw. */
async function instanceLedgers(rpc: Rpc, contracts: string[], from: number, to: number): Promise<Looked> {
  if (contracts.length === 0) return { ledgers: new Map(), read: to };
  const keys = contracts.map((c) => new Contract(c).getFootprint().toXDR("base64"));
  try {
    const answer = await rpc<{ entries?: Array<{ lastModifiedLedgerSeq?: number }>; latestLedger?: number }>("getLedgerEntries", { keys });
    must("getLedgerEntries", Array.isArray(answer.entries) && Number.isInteger(answer.latestLedger));
    return { ledgers: new Map(answer.entries!.map((e) => e.lastModifiedLedgerSeq ?? 0).filter((n) => n >= from && n <= to).map((n) => [n, false])), read: Math.min(to, answer.latestLedger!) };
  } catch (e) {
    return { ledgers: new Map(), read: from - 1, why: e instanceof Error ? e.message : String(e) };
  }
}

/** One ledger one rule file has to judge. */
export interface Task {
  file: string;
  ledger: number;
  /** When it was first on the list, how often the monitor was given it, and when last. */
  since: number;
  tries: number;
  tried?: number;
  /** A watched contract's code changed in it. */
  code?: true;
}
export interface FollowState {
  /** The last ledger every rule file was answered for. */
  last: number;
  /** The same for each rule file. One that is not in here starts at `last`. */
  files?: Record<string, number>;
  waiting: Task[];
}

/**
 * Whether it is this ledger's turn again. One that fails for an hour is tried once an hour for a day, and
 * every six hours after that: each try downloads 4 to 8 MB.
 */
export function due(task: Task, now: number): boolean {
  if (task.tries < 12 || task.tried === undefined) return true;
  return now - task.tried >= (task.tries < 36 ? 55 * 60_000 : 355 * 60_000);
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

/** What a person has to hear, once. */
export interface Found {
  /** Ledgers nobody can answer for any more, older than what the RPC keeps: the ones that were never asked about... */
  lost: Lost[];
  /** ...and the ones that waited for the monitor until then. They are off the list. */
  gone: Task[];
  /** Ledgers in which a watched contract's code changed and the monitor matched nothing. */
  unmatched: Task[];
}
export interface FollowResult extends Found {
  state: FollowState;
  judged: Array<Task & Judged>;
  latest: number;
  /** True when every ledger up to the newest was asked about, by a node that is up to date, and nothing waits. */
  caughtUp: boolean;
  /** Why not, when it is not the waiting ledgers that say so themselves. */
  why?: string;
}

export interface FollowOptions {
  /** Where a network's first run starts; the newest ledger otherwise. */
  startAt?: number;
  timeUp?: () => boolean;
  /** Called with what is known so far: before the first ledger is judged, and before each one with its try counted. */
  save?: (state: FollowState, found: Found) => Promise<void>;
}

/**
 * One run: ask, then judge. The first run on a network starts at the newest ledger (or `startAt`), a
 * later one where the last run stopped. What was never tried is judged before what failed already, and
 * when `timeUp` says so the rest stays on the list, so one ledger that hangs holds up no other. A try is
 * written down before it is made, so one that brings the whole run down is behind the others next time.
 * Throws only when the RPC does not say where it stands; then nothing moves and the next run asks again.
 */
export async function follow(rpc: Rpc, looks: Look[], before: FollowState | null, judge: Judge, now: number, options: FollowOptions = {}): Promise<FollowResult> {
  if (looks.length === 0) throw new Error("there is no rule file for this network: nothing would be looked at");
  const health = await rpc<{ latestLedger?: number; oldestLedger?: number; latestLedgerCloseTime?: string | number }>("getHealth");
  const closed = Number(health.latestLedgerCloseTime ?? Number.NaN) * 1000;
  must("getHealth", Number.isInteger(health.latestLedger) && Number.isInteger(health.oldestLedger) && Number.isFinite(closed));
  const latest = health.latestLedger!;
  const oldest = health.oldestLedger!;
  const whys: string[] = [];
  if (now - closed > STALE_AFTER_MS) whys.push(`the RPC's newest ledger, ${latest}, closed ${Math.round((now - closed) / 60_000)} minutes ago`);
  if (before && latest < before.last) whys.push(`the RPC is at ledger ${latest}, behind ${before.last}, where the last run stopped${latest < before.last / 2 ? " (a network that was reset? README.md, \"After a testnet reset\")" : ""}`);

  const gone = (before?.waiting ?? []).filter((t) => t.ledger < oldest);
  const waiting = new Map<string, Task>();
  for (const t of before?.waiting ?? []) if (t.ledger >= oldest) waiting.set(`${t.file} ${t.ledger}`, t);

  const lost: Lost[] = [];
  const files: Record<string, number> = {};
  // A rule file that had a place and is not there now keeps it: its ledgers are asked about when it is back.
  const absent = Object.entries(before?.files ?? {}).filter(([file]) => !looks.some((l) => l.file === file));
  for (const [file, place] of absent) whys.push(`${file} was followed up to ledger ${place} and is not there now (taken out on purpose? then take it out of the place file too)`);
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
    const events = await eventLedgers(rpc, look, from, latest);
    for (const [ledger, code] of [...instances.ledgers, ...events.ledgers]) {
      const key = `${look.file} ${ledger}`;
      const known = waiting.get(key) ?? { file: look.file, ledger, since: now, tries: 0 };
      waiting.set(key, code ? { ...known, code: true } : known);
    }
    // What either question found is judged; the place waits for both.
    files[look.file] = Math.max(from - 1, Math.min(events.read, instances.read));
    const why = instances.why ?? events.why ?? (files[look.file]! < latest ? `the newest ledger is ${latest}` : undefined);
    if (why) whys.push(`${look.name} was looked through up to ledger ${files[look.file]}: ${why}`);
  }

  const state = (): FollowState => ({
    last: Math.min(...Object.values(files)),
    files: { ...Object.fromEntries(absent), ...files },
    waiting: [...waiting.values()].sort((a, b) => a.ledger - b.ledger),
  });
  const judged: FollowResult["judged"] = [];
  const unmatched: Task[] = [];
  const order = [...waiting.entries()].sort(([, a], [, b]) => a.tries - b.tries || a.ledger - b.ledger).filter(([, t]) => due(t, now));
  if (order.length > 0) await options.save?.(state(), { lost, gone, unmatched });
  for (const [key, task] of order) {
    if (options.timeUp?.()) break;
    waiting.set(key, { ...task, tries: task.tries + 1, tried: now });
    await options.save?.(state(), { lost, gone, unmatched });
    const verdict = await judge(task.file, task.ledger);
    judged.push({ ...task, ...verdict });
    if (!verdict.ok) continue;
    waiting.delete(key);
    if (task.code && verdict.matches === 0) unmatched.push(task);
  }
  const why = whys.join("; ");
  return {
    state: state(),
    judged,
    latest,
    caughtUp: waiting.size === 0 && !why && lost.length === 0 && gone.length === 0 && unmatched.length === 0,
    ...(why ? { why } : {}),
    lost,
    gone,
    unmatched,
  };
}
