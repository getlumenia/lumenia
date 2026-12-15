/**
 * The second watcher's follower (lib/oz-follow.ts, lib/oz-relay.ts, cli/oz-follow.ts), offline.
 *
 * It decides which ledgers the OpenZeppelin Monitor gets to see, so a ledger it leaves out is one no
 * rule is ever tried on. The suite holds it to the rule files as they are in ops/monitor, and to five
 * promises: nothing a rule could match is left out; what no rule can match is; a failure leaves the
 * ledger on the list; what can never be judged any more is named; and the checkpoint the liveness check
 * reads moves only when the right network answered, up to date, and nothing waits.
 *
 * The last part runs the command itself, with a stand-in for the monitor and for the RPC on this machine.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:oz-follow
 */
import { spawn } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { MAX_ANSWER, oneLedger, restored, startRelay, textWithin } from "./lib/oz-relay.js";
import { couldMatch, due, EDGE, EVENTS_PAGE, follow, lookOf, readVerdict, Refused, rpcAt, SPAN, STALE_AFTER_MS, type FollowState, type Judge, type Look, type MonitorFile, type Rpc } from "./lib/oz-follow.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `  (${detail.slice(0, 300)})`}`);
  if (ok) pass += 1;
  else fail += 1;
}

const MONITORS = fileURLToPath(new URL("../../../ops/monitor/monitors/", import.meta.url));
const rules = (file: string): MonitorFile => JSON.parse(readFileSync(join(MONITORS, file), "utf8")) as MonitorFile;
const GOVERNANCE = "lumendrop_governance_testnet.json";
const OUTFLOW = "sponsor_outflow_testnet.json";
const SPONSOR = "GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL";
const symbol = (s: string): string => xdr.ScVal.scvSymbol(s).toXDR("base64");
const i128 = (n: bigint): string => nativeToScVal(n, { type: "i128" }).toXDR("base64");

/* ------------------------------ a network made of events ------------------------------ */

interface Event {
  ledger: number;
  contract: string;
  topic: string[];
  value: string;
  /** The network's own, not the contract's. */
  system?: boolean;
}
interface Chain {
  latest: number;
  oldest: number;
  events: Event[];
  instances: Record<string, number>;
  /** The longest look the RPC answers; a longer one is refused. */
  patience?: number;
  down?: boolean;
  /** The last ledger the node that answers getEvents has seen, and the one that answers getLedgerEntries. */
  eventsUpTo?: number;
  entriesUpTo?: number;
  /** When the newest ledger closed, in seconds. */
  closed?: number;
  /** Answers that lack a field, by method. */
  lacking?: Record<string, string>;
  /** After this many calls the RPC has had enough of us: HTTP 429. */
  enough?: number;
  /** Ledgers that come and go with every call. */
  moves?: number;
  /** Questions with topics get no answer (the sponsor's outflow has them, the escrow does not). */
  noTopics?: boolean;
  passphrase?: string;
  calls: string[];
}
const chain = (over: Partial<Chain> = {}): Chain => ({ latest: 5000, oldest: 1, events: [], instances: {}, calls: [], ...over });
/** getEvents as the real one answers: by contract, by topic, in ascending order, one page. */
const rpcOf =
  (c: Chain): Rpc =>
  async <T>(method: string, params?: unknown): Promise<T> => {
    c.calls.push(method);
    if (c.down) throw new Error(`${method}: unreachable`);
    if (c.enough !== undefined && c.calls.length > c.enough) throw new Error(`${method}: HTTP 429, not JSON`);
    c.oldest += c.moves ?? 0;
    c.latest += c.moves ?? 0;
    const answer = (full: Record<string, unknown>): T => {
      if (c.lacking?.[method]) delete full[c.lacking[method]!];
      return full as T;
    };
    if (method === "getNetwork") return answer({ passphrase: c.passphrase ?? "Test SDF Network ; September 2015" });
    if (method === "getHealth") return answer({ latestLedger: c.latest, oldestLedger: c.oldest, latestLedgerCloseTime: String(c.closed ?? 0) });
    if (method === "getLedgerEntries") {
      const keys = (params as { keys: string[] }).keys;
      const entries = keys.flatMap((k) => {
        const id = Address.fromScAddress(xdr.LedgerKey.fromXDR(k, "base64").contractData().contract()).toString();
        return c.instances[id] ? [{ lastModifiedLedgerSeq: c.instances[id] }] : [];
      });
      return answer({ entries, latestLedger: c.entriesUpTo ?? c.latest });
    }
    const q = params as { startLedger: number; endLedger: number; filters: Look["filters"]; pagination: { limit: number } };
    if (q.startLedger < c.oldest) throw new Refused(`getEvents: startLedger must be within the ledger range: ${c.oldest} - ${c.latest}`);
    if (c.noTopics && q.filters.some((f) => f.topics)) throw new Error("getEvents: no answer in time");
    if (c.patience && q.endLedger - q.startLedger > c.patience) throw new Refused("getEvents: [-32001] request exceeded processing limit threshold");
    const upTo = c.eventsUpTo ?? c.latest;
    const hit = (e: Event): boolean =>
      e.ledger <= upTo &&
      q.filters.some((f) => (f.type === "system") === (e.system ?? false) && f.contractIds.includes(e.contract) && (!f.topics || f.topics.some((t) => t.length === e.topic.length && t.every((x, n) => x === "*" || x === e.topic[n]))));
    return answer({ events: c.events.filter((e) => e.ledger >= q.startLedger && e.ledger < q.endLedger && hit(e)).slice(0, q.pagination.limit), latestLedger: upTo });
  };
const fine: Judge = async () => ({ ok: true, matches: 0 });

async function main(): Promise<void> {
  console.log("[1] what is asked comes from the rule files");
  for (const net of ["testnet", "mainnet"]) {
    for (const f of readdirSync(MONITORS).filter((n) => n.endsWith(`_${net}.json`))) {
      const look = lookOf(f, rules(f));
      check(`${f} comes down to one getEvents call`, look.filters.length >= 1 && look.filters.length <= 5 && look.filters.every((q) => q.contractIds.length <= 5 && (q.topics?.length ?? 0) <= 5));
      const watched = rules(f).addresses.map((a) => a.address);
      check("...about every contract it watches", watched.every((a) => look.filters.some((q) => q.contractIds.includes(a))));
    }
  }
  const gov = lookOf(GOVERNANCE, rules(GOVERNANCE));
  const out = lookOf(OUTFLOW, rules(OUTFLOW));
  const ESCROW = rules(GOVERNANCE).addresses[0]!.address;
  const ASSET = rules(OUTFLOW).addresses[0]!.address;
  check("the escrow is asked about without a word on its events, and its instance is read", gov.filters.every((q) => !q.topics) && gov.instances.includes(ESCROW));
  check("...and the network is asked whether the escrow's code changed", gov.filters.some((q) => q.type === "system" && q.contractIds.includes(ESCROW)) && gov.names.includes("executable_update"));
  check("every governance event of the rules is known by name", ["paused", "unpaused", "upgrade_proposed", "upgraded", "ownership_transfer", "limits_proposed"].every((n) => gov.names.includes(n)) && gov.names.length === 13, gov.names.join(" "));
  const who = Address.fromString(SPONSOR).toScVal().toXDR("base64");
  const topics = out.filters.flatMap((q) => q.topics ?? []);
  check("the asset contracts are asked only about what leaves the sponsor", topics.length === 2 && topics.every((t) => t[1] === who) && topics.some((t) => t[0] === symbol("transfer") && t.length === 4) && topics.some((t) => t[0] === symbol("burn") && t.length === 3), JSON.stringify(topics));
  const OTHER = Keypair.random().publicKey();
  const two = rules(OUTFLOW);
  two.match_conditions.events = [...two.match_conditions.events!, ...two.match_conditions.events!.map((e) => ({ ...e, expression: (e.expression ?? "").replace(SPONSOR, OTHER) }))];
  const both = lookOf(OUTFLOW, two).filters.flatMap((q) => q.topics ?? []);
  check("two accounts in one outflow rule (an old and a new sponsor) are asked about by name as well", both.length === 4 && new Set(both.map((t) => t[1])).size === 2, JSON.stringify(both));
  const half = rules(OUTFLOW);
  half.match_conditions.events = [...half.match_conditions.events!, { signature: "transfer(Address,Address,String,I128)" }];
  const halfSaid = ((): string => {
    try {
      lookOf(OUTFLOW, half);
      return "";
    } catch (e) {
      return (e as Error).message;
    }
  })();
  check("a rule file that names an account in some of its rules only is refused: it would be asked about every transfer", halfSaid.includes("some of its rules only"), halfSaid);
  const noContract = (() => {
    try {
      lookOf("x.json", { name: "x", networks: [], addresses: [], match_conditions: {} });
      return false;
    } catch {
      return true;
    }
  })();
  check("a rule file that names no contract is refused: it would match every ledger", noContract);

  console.log("\n[2] what a rule could match, and what none can");
  const event = (name: string, value = i128(5n)) => ({ ledger: 7, topic: [symbol(name)], value });
  check("a governance event stays", couldMatch(gov, event("upgrade_proposed")) && couldMatch(gov, event("paused", xdr.ScVal.scvMap([]).toXDR("base64"))));
  check("a deposit and a claim do not", !couldMatch(gov, event("deposit")) && !couldMatch(gov, event("claim")));
  check("a transfer of one unit stays, a transfer of nothing does not (an account opened with 0 XLM)", couldMatch(out, event("transfer", i128(1n))) && !couldMatch(out, event("transfer", i128(0n))));
  check("what cannot be read stays", couldMatch(gov, { ledger: 7, topic: ["not xdr"], value: "nor this" }) && couldMatch(gov, { ledger: 7 }));

  console.log("\n[3] finding the ledgers");
  const at = (ledger: number, contract: string, topic: string[], value = i128(5n)): Event => ({ ledger, contract, topic, value });
  const leaves = (ledger: number, amount: bigint): Event => at(ledger, ASSET, [symbol("transfer"), who, who, symbol("native")], i128(amount));
  const busy = chain({
    events: [at(4001, ESCROW, [symbol("deposit")]), at(4100, ESCROW, [symbol("paused")]), at(4100, ESCROW, [symbol("unpaused")]), leaves(4200, 0n), leaves(4300, 9n), at(4400, ESCROW, [symbol("upgraded")])],
    instances: { [ESCROW]: 4444 },
  });
  const start: FollowState = { last: 4000, waiting: [] };
  let seen: string[] = [];
  const noting: Judge = async (file, ledger) => {
    seen.push(`${file === GOVERNANCE ? "gov" : "out"} ${ledger}`);
    return { ok: true, matches: 1 };
  };
  let r = await follow(rpcOf(busy), [gov, out], start, noting, 1);
  check("the governance ledgers, the outflow and the changed instance, each once, in order", seen.join(", ") === "gov 4100, out 4300, gov 4400, gov 4444", seen.join(", "));
  check("...and the next run starts after the newest ledger", r.state.last === 5000 && r.caughtUp && r.state.waiting.length === 0);
  seen = [];
  r = await follow(rpcOf(busy), [gov, out], r.state, noting, 2);
  check("a second run right after has nothing to judge", seen.length === 0 && r.caughtUp && r.state.last === 5000);
  r = await follow(rpcOf(busy), [gov, out], null, noting, 3);
  check("the first run of all starts at the newest ledger", r.state.last === 5000 && seen.length === 0);
  r = await follow(rpcOf(busy), [gov, out], null, noting, 3, { startAt: 4050 });
  check("...or where it is told to", seen.includes("gov 4100") && seen.includes("out 4300"), seen.join(", "));

  const strict = chain({ ...busy, patience: 40, calls: [] });
  seen = [];
  r = await follow(rpcOf(strict), [out], { last: 4250, waiting: [] }, noting, 4);
  check("an RPC that refuses a long look is asked for shorter ones", seen.join() === "out 4300" && r.caughtUp && strict.calls.length > 20, `${seen.join()} ${strict.calls.length}`);
  const crowd = chain({ events: Array.from({ length: EVENTS_PAGE * 3 }, (_, i) => at(4500 + Math.floor(i / 400), ESCROW, [symbol(i === EVENTS_PAGE * 3 - 1 ? "paused" : "deposit")])) });
  seen = [];
  r = await follow(rpcOf(crowd), [gov], { last: 4499, waiting: [] }, noting, 5);
  check("a page that comes back full is asked again in parts, so its last event is not lost", seen.join() === "gov 4507" && r.caughtUp, seen.join());
  const far = chain({ latest: 2_000_000, events: [at(1_999_000, ESCROW, [symbol("paused")])] });
  r = await follow(rpcOf(far), [gov], { last: 1_800_000, waiting: [] }, fine, 6);
  check("a host that was away for days catches up over several runs, and says it is behind", !r.caughtUp && r.state.last > 1_800_000 && r.state.last < 1_999_000, String(r.state.last));
  let state = r.state;
  seen = [];
  for (let i = 0; i < 10 && state.last < far.latest; i++) state = (await follow(rpcOf(far), [gov], state, noting, 7 + i)).state;
  check("...until it is there, with the event found", state.last === far.latest && seen.join() === "gov 1999000", `${state.last} ${seen.join()}`);
  r = await follow(rpcOf(chain({ latest: 9000, oldest: 8000 })), [gov], { last: 100, waiting: [] }, fine, 9);
  check("ledgers the RPC no longer keeps are named, not passed over in silence", JSON.stringify(r.lost) === JSON.stringify([{ file: GOVERNANCE, from: 101, to: 8000 + EDGE - 1 }]) && r.state.last === 9000, JSON.stringify(r.lost));
  check("one look is never longer than the span", SPAN <= 10_000);
  // LumenDrop 0.2.0 installs without an event of its own, and the proposal after it moves the instance entry again.
  const silent = chain({ events: [{ ...at(4200, ESCROW, [symbol("executable_update")]), system: true }, at(4260, ESCROW, [symbol("upgrade_proposed")])], instances: { [ESCROW]: 4260 } });
  seen = [];
  await follow(rpcOf(silent), [gov], start, noting, 20);
  check("an install the contract says nothing about is found, also with a proposal right behind it", seen.join(", ") === "gov 4200, gov 4260", seen.join(", "));
  const full = chain({ events: Array.from({ length: EVENTS_PAGE + 1 }, (_, i) => at(4700, ESCROW, [symbol(i === EVENTS_PAGE ? "paused" : "deposit")])) });
  seen = [];
  r = await follow(rpcOf(full), [gov], { last: 4690, waiting: [] }, noting, 21);
  check("one ledger with more events than a page holds goes to the monitor unread", seen.join() === "gov 4700" && r.caughtUp, seen.join());
  const none = await follow(rpcOf(busy), [], start, fine, 22).catch((e: Error) => e.message);
  check("a network without a rule file is an error, not a quiet run", typeof none === "string" && none.includes("no rule file"));

  console.log("\n[3b] an answer is believed only for what it covers");
  const slow = chain({ events: [at(4100, ESCROW, [symbol("paused")]), at(4990, ESCROW, [symbol("unpaused")])], eventsUpTo: 4980 });
  seen = [];
  r = await follow(rpcOf(slow), [gov], start, noting, 30);
  check("a node that is a few ledgers behind: judged as far as it saw, and no further", seen.join() === "gov 4100" && r.state.last === 4980 && !r.caughtUp && (r.why ?? "").includes("4980"), `${seen.join()} ${r.state.last} ${r.why}`);
  seen = [];
  r = await follow(rpcOf({ ...slow, eventsUpTo: undefined }), [gov], r.state, noting, 31);
  check("...and the next run finds the rest", seen.join() === "gov 4990" && r.state.last === 5000 && r.caughtUp, `${seen.join()} ${r.state.last}`);
  r = await follow(rpcOf(chain({ entriesUpTo: 4970 })), [gov], start, fine, 32);
  check("the same for the node that answers about the instance entry", r.state.last === 4970 && !r.caughtUp, String(r.state.last));
  r = await follow(rpcOf(chain({ eventsUpTo: 3000 })), [gov], start, fine, 33);
  check("a node that is behind the last run takes nothing back", r.state.last === 4000 && !r.caughtUp, String(r.state.last));
  for (const [method, field] of [["getEvents", "events"], ["getEvents", "latestLedger"], ["getLedgerEntries", "entries"], ["getLedgerEntries", "latestLedger"]] as const) {
    r = await follow(rpcOf(chain({ lacking: { [method]: field } })), [gov], start, fine, 34);
    check(`${method} without "${field}" is no answer, and the place stays`, r.state.last === 4000 && !r.caughtUp && (r.why ?? "").includes(method), r.why);
  }
  for (const field of ["latestLedger", "oldestLedger", "latestLedgerCloseTime"]) {
    const said = await follow(rpcOf(chain({ lacking: { getHealth: field } })), [gov], start, fine, 34).catch((e: Error) => e.message);
    check(`getHealth without "${field}" ends the run`, typeof said === "string" && said.includes("getHealth"), String(said));
  }
  const noon = Date.UTC(2026, 11, 15, 12);
  r = await follow(rpcOf(chain({ closed: (noon - STALE_AFTER_MS - 60_000) / 1000 })), [gov], start, fine, noon);
  check("a network whose newest ledger is old: nothing is called caught up", !r.caughtUp && (r.why ?? "").includes("11 minutes ago"), r.why);
  r = await follow(rpcOf(chain({ closed: (noon - 6000) / 1000 })), [gov], start, fine, noon);
  check("...and one that closed seconds ago is fine", r.caughtUp && r.why === undefined, r.why);
  r = await follow(rpcOf(chain({ latest: 3500 })), [gov], start, fine, 35);
  check("an RPC behind the place of the last run: said, and the place stays", !r.caughtUp && r.state.last === 4000 && (r.why ?? "").includes("behind 4000") && !(r.why ?? "").includes("reset"), r.why);
  r = await follow(rpcOf(chain({ latest: 900 })), [gov], start, fine, 36);
  check("...and one that is far behind it is asked whether the network was reset", r.state.last === 4000 && (r.why ?? "").includes("reset?"), r.why);
  seen = [];
  r = await follow(rpcOf(chain({ events: [at(4100, ESCROW, [symbol("upgrade_proposed")])], lacking: { getLedgerEntries: "entries" } })), [gov], start, noting, 37);
  check("while the second question gets no answer, what the first one found is judged all the same", seen.join() === "gov 4100" && r.state.last === 4000 && !r.caughtUp, `${seen.join()} ${r.why}`);
  seen = [];
  const outOnly: FollowState = { last: 4000, files: { [GOVERNANCE]: 5000, [OUTFLOW]: 4250 }, waiting: [] };
  r = await follow(rpcOf(chain({ ...busy, calls: [] })), [gov], outOnly, noting, 38);
  check("a rule file that is missing for a run keeps its place, and the run says so", r.state.files?.[OUTFLOW] === 4250 && !r.caughtUp && (r.why ?? "").includes(`${OUTFLOW} was followed up to ledger 4250 and is not there now`), r.why);
  r = await follow(rpcOf(chain({ ...busy, calls: [] })), [gov, out], r.state, noting, 39);
  check("...so nothing is passed over when it is back", r.caughtUp && seen.join() === "out 4300", seen.join());

  console.log("\n[3d] a change of the escrow's code that no rule matched");
  const changed = chain({ events: [{ ...at(4200, ESCROW, [symbol("executable_update")]), system: true }] });
  const blind: Judge = async () => ({ ok: true, matches: 0 });
  r = await follow(rpcOf(changed), [gov], start, blind, 70);
  check("is handed back, not passed over with '0 matches'", r.unmatched.length === 1 && r.unmatched[0]!.ledger === 4200 && !r.caughtUp);
  r = await follow(rpcOf(changed), [gov], start, noting, 71);
  check("one that a rule matched is the monitor's to page", r.unmatched.length === 0 && r.caughtUp);
  r = await follow(rpcOf(changed), [gov], start, async () => ({ ok: false, matches: 0, why: "x" }), 72);
  r = await follow(rpcOf(changed), [gov], r.state, blind, 73);
  check("it is still known for one when the ledger had to wait", r.unmatched.length === 1 && r.state.waiting.length === 0, JSON.stringify(r.state));
  r = await follow(rpcOf(chain({ events: [at(4200, ESCROW, [symbol("paused")])] })), [gov], start, blind, 74);
  check("another event without a match is not called a change of code", r.unmatched.length === 0 && r.caughtUp);

  console.log("\n[3c] a run that gets only half of its answers keeps that half");
  const long = { latest: 100_000, events: [at(10_000, ESCROW, [symbol("paused")]), at(90_000, ESCROW, [symbol("unpaused")]), leaves(80_000, 9n)] };
  seen = [];
  r = await follow(rpcOf(chain({ ...long, enough: 30 })), [gov, out], { last: 1000, waiting: [] }, noting, 40);
  check("an RPC that has had enough after 28 looks (HTTP 429): what they covered is judged and kept", seen.join() === "gov 10000" && r.state.files?.[GOVERNANCE] === 29_000 && !r.caughtUp && (r.why ?? "").includes("429"), `${seen.join()} ${JSON.stringify(r.state.files)} ${r.why}`);
  check("...the rule file whose turn never came stays where it was, and the run says so", r.state.files?.[OUTFLOW] === 1000 && r.state.last === 1000 && (r.why ?? "").split(";").length === 2, r.why);
  for (let i = 0; i < 12 && !r.caughtUp; i++) r = await follow(rpcOf(chain({ ...long, enough: 30 })), [gov, out], r.state, noting, 41 + i);
  check("...so it gets there run by run, and finds everything once", r.caughtUp && [...seen].sort().join(", ") === "gov 10000, gov 90000, out 80000", `${seen.join(", ")} ${JSON.stringify(r.state)}`);
  seen = [];
  r = await follow(rpcOf(chain({ ...busy, calls: [], noTopics: true })), [gov, out], start, noting, 60);
  check("one rule file's question that gets no answer does not hold the other one up", r.state.files?.[GOVERNANCE] === 5000 && r.state.files?.[OUTFLOW] === 4000 && seen.join(", ") === "gov 4100, gov 4400, gov 4444", `${seen.join(", ")} ${JSON.stringify(r.state.files)}`);
  seen = [];
  r = await follow(rpcOf(chain({ ...busy, calls: [] })), [gov, out], r.state, noting, 61);
  check("...and is made up for by the next run, without judging the rest again", r.caughtUp && seen.join(", ") === "out 4300", seen.join(", "));
  const window = chain({ latest: 200_000, oldest: 120_000, moves: 1, events: [at(150_000, ESCROW, [symbol("paused")]), leaves(150_001, 9n)] });
  seen = [];
  r = await follow(rpcOf(window), [gov, out], { last: 500, waiting: [] }, noting, 62);
  check("after a long absence the second rule file is answered too, though the RPC drops ledgers meanwhile", seen.join(", ") === "gov 150000, out 150001" && r.lost.length === 2 && r.lost.every((l) => l.from === 501) && r.state.last > 199_000, `${seen.join(", ")} ${JSON.stringify(r.lost)} ${r.why}`);
  r = await follow(rpcOf(chain({ latest: 9000, oldest: 8000, enough: 1 })), [gov], { last: 100, waiting: [] }, fine, 63);
  check("what is lost is told once, also when the first question after it gets no answer", r.lost.length === 1 && r.state.last === 8000 + EDGE - 1 && (await follow(rpcOf(chain({ latest: 9000, oldest: 8000 })), [gov], r.state, fine, 64)).lost.length === 0, JSON.stringify(r.state));

  console.log("\n[4] a failure leaves the ledger on the list");
  const one = chain({ events: [at(4100, ESCROW, [symbol("paused")])] });
  r = await follow(rpcOf(one), [gov], start, async () => ({ ok: false, matches: 1, why: "its page did not go out" }), 10);
  check("what was not judged waits, with its first date and its tries", r.state.waiting.length === 1 && r.state.waiting[0]!.ledger === 4100 && r.state.waiting[0]!.tries === 1 && r.state.waiting[0]!.since === 10);
  check("...the place moves on, and the checkpoint does not", r.state.last === 5000 && !r.caughtUp);
  seen = [];
  r = await follow(rpcOf(one), [gov], r.state, noting, 11);
  check("the next run judges it again and is done", seen.join() === "gov 4100" && r.caughtUp && r.state.waiting.length === 0);
  let threw = "";
  await follow(rpcOf(chain({ down: true })), [gov], start, fine, 12).catch((e: Error) => (threw = e.message));
  check("an RPC that is away moves nothing: the run ends and the place stays", threw.includes("unreachable"));

  const kept = chain({ latest: 9000, oldest: 4150, events: [at(8000, ESCROW, [symbol("paused")])] });
  const waitingTwo: FollowState = { last: 7000, waiting: [{ file: GOVERNANCE, ledger: 4100, since: 1, tries: 40 }, { file: GOVERNANCE, ledger: 4200, since: 2, tries: 3 }] };
  seen = [];
  r = await follow(rpcOf(kept), [gov], waitingTwo, noting, 13);
  check("a ledger the RPC dropped while it waited is named and leaves the list", r.gone.length === 1 && r.gone[0]!.ledger === 4100 && r.state.waiting.length === 0 && !r.caughtUp);
  check("...and what was never tried goes before what failed already", seen.join(", ") === "gov 8000, gov 4200", seen.join(", "));
  r = await follow(rpcOf(kept), [gov], r.state, noting, 14);
  check("it is named once: the run after that is caught up", r.gone.length === 0 && r.caughtUp);
  let left = 1;
  r = await follow(rpcOf(kept), [gov], { last: 7000, waiting: [waitingTwo.waiting[1]!] }, fine, 15, { timeUp: () => left-- <= 0 });
  check("when the time is up the rest stays on the list, no try counted", r.judged.length === 1 && r.state.waiting.length === 1 && r.state.waiting[0]!.ledger === 4200 && r.state.waiting[0]!.tries === 3 && !r.caughtUp);

  const written: FollowState[] = [];
  let given: number[] = [];
  const dies: Judge = async (_, ledger) => {
    given.push(ledger);
    if (ledger === 4100) throw new Error("the run is killed");
    return { ok: true, matches: 1 };
  };
  const twoLedgers = chain({ events: [at(4100, ESCROW, [symbol("paused")]), at(4200, ESCROW, [symbol("unpaused")])] });
  const save = async (state: FollowState): Promise<void> => void written.push(JSON.parse(JSON.stringify(state)) as FollowState);
  await follow(rpcOf(twoLedgers), [gov], start, dies, 16, { save }).catch(() => null);
  check("the place and the list are written down before the first ledger is judged", written.length === 2 && written[0]!.last === 5000 && written[0]!.waiting.length === 2, JSON.stringify(written));
  await follow(rpcOf(twoLedgers), [gov], written.at(-1)!, dies, 17, { save }).catch(() => null);
  check("...with the try in hand counted, so a ledger that brings the run down is behind the others next time", given.join() === "4100,4200,4100", given.join());
  const hour = 3_600_000;
  const tried = (tries: number, ago: number): boolean => due({ file: GOVERNANCE, ledger: 1, since: 0, tries, tried: 100 * hour - ago }, 100 * hour);
  check("a ledger that keeps failing is tried every run for an hour, then once an hour, then every six hours", tried(11, 1) && !tried(12, hour / 2) && tried(12, hour) && !tried(36, 2 * hour) && tried(36, 6 * hour));
  given = [];
  r = await follow(rpcOf(chain()), [gov], { last: 5000, waiting: [{ file: GOVERNANCE, ledger: 4100, since: 1, tries: 40, tried: 99 * hour }] }, async (_, l) => (given.push(l), { ok: true, matches: 1 }), 100 * hour);
  check("...and until then it stays on the list without a word to the monitor", given.length === 0 && r.state.waiting.length === 1 && !r.caughtUp, JSON.stringify(r.state));

  console.log("\n[5] reading the monitor's verdict (v1.7.0 exits 0 even when a page could not be sent)");
  const good = "2026-12-15T19:00:00Z  INFO Monitor execution completed successfully\n  INFO =========== Execution Results ===========\n  INFO test_monitor_execution: openzeppelin_monitor: Found matches, total: 2\n";
  check("finished, two matches", JSON.stringify(readVerdict(0, good)) === JSON.stringify({ ok: true, matches: 2 }));
  check("finished with colours in the log", readVerdict(0, "\u001b[32m INFO\u001b[0m Monitor execution completed successfully\n\u001b[32m INFO\u001b[0m \u001b[2mopenzeppelin_monitor\u001b[0m\u001b[2m:\u001b[0m Found matches, \u001b[1mtotal\u001b[0m: 1\n").matches === 1);
  check("the page did not go out", readVerdict(0, `ERROR Error sending notifications: Script execution failed\n${good}`).why === "its page did not go out");
  check("another error", !readVerdict(0, `ERROR something else\n${good}`).ok);
  check("a ledger it could not fetch (it ends with 1)", !readVerdict(1, "Error: Failed to get block 7").ok && !readVerdict(null, good).ok);
  check("silence is not a verdict", !readVerdict(0, "").ok);
  const refusedBy = rpcAt("https://rpc.example/secret-key", { fetchImpl: (async () => new Response(JSON.stringify({ error: { message: "no" } }))) as typeof fetch });
  let message = "";
  await refusedBy("getHealth").catch((e: Error) => (message = e.message));
  check("an error never shows the RPC's address", message === "getHealth: no");
  const endless = rpcAt("https://rpc.example/secret-key", { fetchImpl: (async () => new Response("x".repeat(5000))) as typeof fetch, most: 4999 });
  await endless("getEvents").catch((e: Error) => (message = e.message));
  check("an answer that never ends is cut off", message === "getEvents: HTTP 200, cut off", message);
  const waits: number[] = [];
  let busyFor = 2;
  const later = rpcAt("https://rpc.example/secret-key", { fetchImpl: (async () => (busyFor-- > 0 ? new Response("later", { status: 429, headers: { "retry-after": "1" } }) : new Response('{"result":{"ok":1}}'))) as typeof fetch, wait: async (ms) => void waits.push(ms) });
  check("an RPC that says 'later' (HTTP 429) is asked again after the time it names", ((await later("getEvents")) as { ok: number }).ok === 1 && waits.join() === "1000,1000", waits.join());
  busyFor = 99;
  await later("getEvents").catch((e: Error) => (message = e.message));
  check("...three times, and then it is an answer that did not come", message === "getEvents: HTTP 429, not JSON" && busyFor === 95 && waits.length === 5, `${message} ${busyFor} ${waits.length}`);

  console.log("\n[6] the address the monitor is given: today's answers, with the one field v1.7.0 insists on");
  const today = JSON.stringify({ jsonrpc: "2.0", id: 1, result: { events: [{ id: "1", ledger: 7 }, { id: "2", inSuccessfulContractCall: false }], cursor: "c", latestLedger: 9 } });
  const put = JSON.parse(restored("getEvents", today)) as { result: { events: Array<{ inSuccessfulContractCall: boolean }>; cursor: string } };
  check("the missing field comes back as true, one that is there stays as it is", put.result.events[0]!.inSuccessfulContractCall === true && put.result.events[1]!.inSuccessfulContractCall === false && put.result.cursor === "c");
  check("no other answer is touched, nor one that is not JSON", restored("getTransactions", today) === today && restored("getEvents", "<html>") === "<html>" && restored("getEvents", '{"error":{"code":1}}') === '{"error":{"code":1}}');
  const page = '{"method":"getLedgers","params":{"pagination":{"cursor":"7","limit":200}}}';
  check("the 200 ledgers it would throw away are asked for as one", oneLedger(page) === page.replace("200", "1") && oneLedger('{"method":"getTransactions","params":{"pagination":{"limit":200}}}').includes("200") && oneLedger('{"method":"getLedgers"}') === '{"method":"getLedgers"}');
  const passed: string[] = [];
  const relay = await startRelay("https://rpc.example/secret-key", (async (url: string, init: RequestInit) => {
    passed.push(`${url} ${String(init.body)}`);
    if (passed.length > 1) throw new Error("down");
    return new Response(today, { status: 200 });
  }) as typeof fetch);
  const through = await fetch(relay.url, { method: "POST", body: '{"method":"getEvents","params":{"a":1}}' });
  check("a request goes on unchanged and its answer comes back whole", passed[0] === 'https://rpc.example/secret-key {"method":"getEvents","params":{"a":1}}' && through.status === 200 && (await through.text()).includes('"inSuccessfulContractCall":true'));
  const away = await fetch(relay.url, { method: "POST", body: '{"method":"getEvents"}' });
  const said = await away.text();
  check("an RPC that is away is an error the monitor sees, without the address", away.status === 502 && !said.includes("secret-key") && said.includes("did not answer"));
  check("it listens on this machine only", relay.url.startsWith("http://127.0.0.1:"));
  const tooLong = await textWithin(new Response("x".repeat(5000)), 4999).catch((e: Error) => e.message);
  check("an answer longer than it may be is cut off, not collected", tooLong === "the answer is too long" && (await textWithin(new Response("caf\u00e9"), 5)) === "caf\u00e9" && MAX_ANSWER > 10_000_000);
  await relay.close();
  check("and is gone after the run", await fetch(relay.url).then(() => false, () => true));

  console.log("\n[7] the command itself");
  const home = mkdtempSync(join(tmpdir(), "oz-follow-"));
  const answers = chain({ latest: 4110, closed: Math.floor(Date.now() / 1000), events: [at(4100, ESCROW, [symbol("paused")])] });
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const q = JSON.parse(body) as { method: string; params?: unknown };
      rpcOf(answers)(q.method, q.params).then(
        (result) => res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result })),
        (e: Error) => res.end(JSON.stringify({ jsonrpc: "2.0", id: 1, error: { message: e.message } })),
      );
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  try {
    for (const d of ["oz/bin", "oz/config/networks", "oz/config/monitors", "state"]) mkdirSync(join(home, d), { recursive: true });
    const NETWORKS = fileURLToPath(new URL("../../../ops/monitor/networks/", import.meta.url));
    symlinkSync(join(NETWORKS, "stellar_testnet.json"), join(home, "oz/config/networks/stellar_testnet.json"));
    for (const f of [GOVERNANCE, OUTFLOW]) symlinkSync(join(MONITORS, f), join(home, "oz/config/monitors", f));
    const bin = join(home, "oz/bin/openzeppelin-monitor");
    writeFileSync(bin, `#!/bin/sh\necho "$@" >>"${home}/asked"\n[ ! -e "${home}/broken" ] || { echo "ERROR Error sending notifications: Script execution failed"; }\ncurl -fsS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getEvents","params":{"startLedger":'"$6"',"endLedger":'$(($6 + 1))',"filters":[{"type":"contract","contractIds":["${ESCROW}"]},{"type":"system","contractIds":["${ESCROW}"]}],"pagination":{"limit":10}}}' "$LUMENIA_OZ_TESTNET_RPC_URL" | grep -q '"inSuccessfulContractCall":true' || { echo "ERROR missing field"; exit 1; }\n[ -z "$LUMENIA_PAGE_DRY_RUN" ] || { echo "INFO started"; echo "[dry run] label oz-monitor-testnet"; echo "[dry run] title the page"; }\necho "INFO Monitor execution completed successfully"\nif [ -e "${home}/blind" ]; then echo "INFO Found matches, total: 0"; else echo "INFO Found matches, total: 1"; fi\n`);
    chmodSync(bin, 0o755);
    const run = (...more: string[]): Promise<{ code: number | null; out: string }> =>
      new Promise((ok) => {
        const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./cli/oz-follow.ts", import.meta.url)), "--oz-dir", join(home, "oz"), "--state-dir", join(home, "state"), ...more], {
          cwd: fileURLToPath(new URL("..", import.meta.url)),
          env: { ...process.env, LUMENIA_OZ_TESTNET_RPC_URL: here, LUMENIA_OZ_MAINNET_RPC_URL: here, NODE_OPTIONS: `--import ${join(home, "github.mjs")}` },
        });
        let text = "";
        child.stdout.on("data", (c) => (text += c));
        child.stderr.on("data", (c) => (text += c));
        child.on("close", (code) => ok({ code, out: text }));
      });
    const here = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    // GitHub, as far as the pager knows it: every request is written down, and no issue is open.
    writeFileSync(join(home, "github.mjs"), `import { appendFileSync, existsSync } from "node:fs";
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://api.github.com")) return real(url, init);
  if (existsSync(${JSON.stringify(join(home, "github-down"))})) return new Response("{}", { status: 503 });
  appendFileSync(${JSON.stringify(join(home, "github"))}, (init?.method ?? "GET") + " " + String(url).slice(22) + " " + (init?.body ?? "") + "\\n");
  return new Response(init?.method === "POST" ? '{"number":1}' : "[]", { status: init?.method === "POST" ? 201 : 200 });
};
`);
    const pages = (): string => (existsSync(join(home, "github")) ? readFileSync(join(home, "github"), "utf8") : "");
    const checkpoint = join(home, "oz/data/stellar_testnet_last_block.txt");
    const before = await run("--from", "4050", "--dry-run");
    check("a replay prints the page and writes nothing down: no place, no checkpoint", before.code === 0 && before.out.includes("[dry run] title the page") && readdirSync(join(home, "state")).length === 0 && !existsSync(checkpoint), before.out);
    writeFileSync(join(home, "broken"), "");
    let ran = await run("--from", "4050");
    check("a page that did not go out: exit 1, the ledger waits, no checkpoint", ran.code === 1 && ran.out.includes("WAITS, its page did not go out") && !existsSync(checkpoint), ran.out);
    rmSync(join(home, "broken"));
    ran = await run();
    check("the next run sends it: exit 0 and the checkpoint is written", ran.code === 0 && existsSync(checkpoint) && readFileSync(checkpoint, "utf8") === "4110", ran.out);
    const asked = readFileSync(join(home, "asked"), "utf8").trim().split("\n");
    check("the monitor was given that ledger, that rule file and that network", asked.length === 3 && asked.every((l) => l === `--monitor-path config/monitors/${GOVERNANCE} --network stellar_testnet --block 4100`), asked.join(" | "));
    writeFileSync(checkpoint, "1");
    ran = await run("--dry-run");
    check("a dry run leaves the checkpoint alone, so a replay cannot hide a stall", ran.code === 0 && readFileSync(checkpoint, "utf8") === "1", ran.out);
    ran = await run();
    check("and a quiet run asks the monitor nothing", ran.code === 0 && ran.out.includes("0 judged, 0 waiting") && readFileSync(join(home, "asked"), "utf8").trim().split("\n").length === 3, ran.out);
    ran = await run("--from", "4000");
    check("--from beside a place that is there is refused, not ignored", ran.code === 1 && ran.out.includes("--from is for a first run"), ran.out);
    answers.down = true;
    ran = await run();
    check("an RPC that is away: exit 1, and the address is not in the log", ran.code === 1 && !ran.out.includes("127.0.0.1"), ran.out);
    answers.down = false;

    const place = join(home, "state/oz-follow-testnet.json");
    const stood = readFileSync(place, "utf8");
    answers.passphrase = "Public Global Stellar Network ; September 2015";
    ran = await run();
    check("an endpoint of the other network: refused before anything is asked, and the place stays", ran.code === 1 && ran.out.includes("serves another network") && readFileSync(place, "utf8") === stood, ran.out);
    answers.passphrase = undefined;

    symlinkSync(join(NETWORKS, "stellar_mainnet.json"), join(home, "oz/config/networks/stellar_mainnet.json"));
    for (const f of [GOVERNANCE, OUTFLOW]) symlinkSync(join(MONITORS, f.replace("testnet", "mainnet")), join(home, "oz/config/monitors", f.replace("testnet", "mainnet")));
    answers.latest = 4120;
    ran = await run();
    check("a network that cannot be followed (mainnet comes first) does not stop the other", ran.code === 1 && ran.out.includes("mainnet: the RPC in LUMENIA_OZ_MAINNET_RPC_URL serves another network") && ran.out.includes("testnet: looked through ledger 4120 of 4120"), ran.out);
    rmSync(join(home, "oz/config/networks/stellar_mainnet.json"));

    const env = join(home, "pager.env");
    writeFileSync(env, "LUMENIA_PAGER_TOKEN=not-a-real-one\n", { mode: 0o600 });
    Object.assign(answers, { latest: 9000, oldest: 8000 });
    writeFileSync(place, JSON.stringify({ last: 4120, waiting: [{ file: GOVERNANCE, ledger: 4100, since: 1, tries: 9 }] }));
    writeFileSync(join(home, "github-down"), "");
    ran = await run("--env-file", env);
    check("ledgers nobody can answer for any more, and GitHub is away: kept until they are told", ran.code === 1 && ran.out.includes("the pager failed") && (JSON.parse(readFileSync(place, "utf8")) as { untold?: string[] }).untold?.length === 3 && pages() === "", ran.out);
    rmSync(join(home, "github-down"));
    ran = await run("--env-file", env);
    check("...and paged by the next run, by number", ran.code === 0 && /POST \/repos\/getlumenia\/lumenia\/issues /.test(pages()) && pages().includes("oz-monitor-lost") && pages().includes(`lumendrop_governance was never tried on ledgers 4121 to ${8000 + EDGE - 1}`) && pages().includes(`sponsor_outflow was never tried on ledgers 4121 to ${8000 + EDGE - 1}`) && pages().includes("lumendrop_governance could not be tried on ledger 4100"), `${ran.out} ${pages()}`);
    check("...and the token is not in the log", !ran.out.includes("not-a-real-one"));
    const told = pages();
    ran = await run("--env-file", env);
    check("...once: the next run is quiet and the checkpoint moves", ran.code === 0 && pages() === told && readFileSync(checkpoint, "utf8") === "9000", `${ran.out} ${pages()}`);

    Object.assign(answers, { latest: 9100, events: [{ ...at(9050, ESCROW, [symbol("executable_update")]), system: true }] });
    writeFileSync(join(home, "blind"), "");
    ran = await run("--env-file", env);
    check("a change of the escrow's code that the monitor did not match is paged by the follower itself", ran.code === 1 && pages().includes("The escrow's code changed on testnet, and no rule matched") && pages().includes("ledger 9050 (lumendrop_governance)") && readFileSync(checkpoint, "utf8") === "9000", `${ran.out} ${pages().slice(told.length)}`);
    ran = await run("--env-file", env);
    check("...once, and the checkpoint moves again", ran.code === 0 && pages().split("no rule matched").length === 2 && readFileSync(checkpoint, "utf8") === "9100", ran.out);
    rmSync(join(home, "blind"));

    chmodSync(env, 0o644);
    Object.assign(answers, { latest: 9200, events: [at(9150, ESCROW, [symbol("paused")])] });
    ran = await run("--env-file", env);
    check("a pager file the tools refuse does not stop the rules", ran.code === 1 && ran.out.includes("no pager:") && ran.out.includes("ledger 9150, lumendrop_governance: 1 match") && readFileSync(checkpoint, "utf8") === "9200", ran.out);
    chmodSync(env, 0o600);

    Object.assign(answers, { latest: 19_000, oldest: 18_000, events: [] });
    ran = await run();
    ran = await run();
    check("without a pager what is lost stays to be told, and the checkpoint waits for that", ran.code === 1 && ran.out.includes("was never tried on ledgers 9201 to") && readFileSync(checkpoint, "utf8") === "9200", ran.out);

    for (const odd of ["{ half a fi", "null", "{}", '{"last":"4940","waiting":[]}', '{"last":4940,"waiting":[{}]}', '{"last":4940,"waiting":[],"files":{"x":null}}']) {
      writeFileSync(place, odd);
      ran = await run();
      check(`a place that is not one is named, and not started over in silence: ${odd}`, ran.code === 1 && ran.out.includes("oz-follow-testnet.json is damaged") && readFileSync(place, "utf8") === odd, ran.out);
    }
    rmSync(join(home, "oz/config/networks/stellar_testnet.json"));
    ran = await run();
    check("nothing linked is a fault, not a quiet run", ran.code === 1 && ran.out.includes("nothing is followed"), ran.out);
  } finally {
    server.close();
    rmSync(home, { recursive: true, force: true });
  }

  console.log(fail === 0 ? `\n OZ FOLLOW TESTS PASS (${pass}/${pass})` : `\n OZ FOLLOW TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
