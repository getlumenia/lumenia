/**
 * The second watcher's follower (lib/oz-follow.ts, lib/oz-relay.ts, cli/oz-follow.ts), offline.
 *
 * It decides which ledgers the OpenZeppelin Monitor gets to see, so a ledger it leaves out is one no
 * rule is ever tried on. The suite holds it to the rule files as they are in ops/monitor, and to four
 * promises: nothing a rule could match is left out; what no rule can match is; a failure leaves the
 * ledger on the list; and the checkpoint the liveness check reads moves only when nothing waits.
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
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { oneLedger, restored, startRelay } from "./lib/oz-relay.js";
import { couldMatch, EVENTS_PAGE, follow, lookOf, readVerdict, Refused, rpcAt, SPAN, type FollowState, type Judge, type Look, type MonitorFile, type Rpc } from "./lib/oz-follow.js";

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
}
interface Chain {
  latest: number;
  oldest: number;
  events: Event[];
  instances: Record<string, number>;
  /** The longest look the RPC answers; a longer one is refused. */
  patience?: number;
  down?: boolean;
  calls: string[];
}
const chain = (over: Partial<Chain> = {}): Chain => ({ latest: 5000, oldest: 1, events: [], instances: {}, calls: [], ...over });
/** getEvents as the real one answers: by contract, by topic, in ascending order, one page. */
const rpcOf =
  (c: Chain): Rpc =>
  async <T>(method: string, params?: unknown): Promise<T> => {
    c.calls.push(method);
    if (c.down) throw new Error(`${method}: unreachable`);
    if (method === "getHealth") return { latestLedger: c.latest, oldestLedger: c.oldest } as T;
    if (method === "getLedgerEntries") {
      const keys = (params as { keys: string[] }).keys;
      const entries = keys.flatMap((k) => {
        const id = Address.fromScAddress(xdr.LedgerKey.fromXDR(k, "base64").contractData().contract()).toString();
        return c.instances[id] ? [{ lastModifiedLedgerSeq: c.instances[id] }] : [];
      });
      return { entries } as T;
    }
    const q = params as { startLedger: number; endLedger: number; filters: Look["filters"]; pagination: { limit: number } };
    if (c.patience && q.endLedger - q.startLedger > c.patience) throw new Refused("getEvents: [-32001] request exceeded processing limit threshold");
    const hit = (e: Event): boolean =>
      q.filters.some((f) => f.contractIds.includes(e.contract) && (!f.topics || f.topics.some((t) => t.length === e.topic.length && t.every((s, i) => s === "*" || s === e.topic[i]))));
    return { events: c.events.filter((e) => e.ledger >= q.startLedger && e.ledger < q.endLedger && hit(e)).slice(0, q.pagination.limit) } as T;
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
  check("every governance event of the rules is known by name", ["paused", "unpaused", "upgrade_proposed", "upgraded", "ownership_transfer", "limits_proposed"].every((n) => gov.names.includes(n)) && gov.names.length === 12, gov.names.join(" "));
  const who = Address.fromString(SPONSOR).toScVal().toXDR("base64");
  const topics = out.filters.flatMap((q) => q.topics ?? []);
  check("the asset contracts are asked only about what leaves the sponsor", topics.length === 2 && topics.every((t) => t[1] === who) && topics.some((t) => t[0] === symbol("transfer") && t.length === 4) && topics.some((t) => t[0] === symbol("burn") && t.length === 3), JSON.stringify(topics));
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
  r = await follow(rpcOf(busy), [gov, out], null, noting, 3, 4050);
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
  check("ledgers the RPC no longer keeps are counted, not passed over in silence", r.lost === 7899 && r.state.last === 9000, String(r.lost));
  check("one look is never longer than the span", SPAN <= 10_000);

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

  console.log("\n[5] reading the monitor's verdict (v1.7.0 exits 0 even when a page could not be sent)");
  const good = "2026-12-15T19:00:00Z  INFO Monitor execution completed successfully\n  INFO =========== Execution Results ===========\n  INFO test_monitor_execution: openzeppelin_monitor: Found matches, total: 2\n";
  check("finished, two matches", JSON.stringify(readVerdict(0, good)) === JSON.stringify({ ok: true, matches: 2 }));
  check("finished with colours in the log", readVerdict(0, "\u001b[32m INFO\u001b[0m Monitor execution completed successfully\n\u001b[32m INFO\u001b[0m \u001b[2mopenzeppelin_monitor\u001b[0m\u001b[2m:\u001b[0m Found matches, \u001b[1mtotal\u001b[0m: 1\n").matches === 1);
  check("the page did not go out", readVerdict(0, `ERROR Error sending notifications: Script execution failed\n${good}`).why === "its page did not go out");
  check("another error", !readVerdict(0, `ERROR something else\n${good}`).ok);
  check("a ledger it could not fetch (it ends with 1)", !readVerdict(1, "Error: Failed to get block 7").ok && !readVerdict(null, good).ok);
  check("silence is not a verdict", !readVerdict(0, "").ok);
  const refusedBy = rpcAt("https://rpc.example/secret-key", (async () => new Response(JSON.stringify({ error: { message: "no" } }))) as typeof fetch);
  let message = "";
  await refusedBy("getHealth").catch((e: Error) => (message = e.message));
  check("an error never shows the RPC's address", message === "getHealth: no");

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
  await relay.close();
  check("and is gone after the run", await fetch(relay.url).then(() => false, () => true));

  console.log("\n[7] the command itself");
  const home = mkdtempSync(join(tmpdir(), "oz-follow-"));
  const answers = chain({ latest: 4110, events: [at(4100, ESCROW, [symbol("paused")])] });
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
    writeFileSync(join(home, "oz/config/networks/stellar_testnet.json"), "{}");
    for (const f of [GOVERNANCE, OUTFLOW]) symlinkSync(join(MONITORS, f), join(home, "oz/config/monitors", f));
    const bin = join(home, "oz/bin/openzeppelin-monitor");
    writeFileSync(bin, `#!/bin/sh\necho "$@" >>"${home}/asked"\n[ ! -e "${home}/broken" ] || { echo "ERROR Error sending notifications: Script execution failed"; }\ncurl -fsS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getEvents","params":{"startLedger":4100,"endLedger":4101,"filters":[{"type":"contract","contractIds":["${ESCROW}"]}],"pagination":{"limit":10}}}' "$LUMENIA_OZ_TESTNET_RPC_URL" | grep -q '"inSuccessfulContractCall":true' || { echo "ERROR missing field"; exit 1; }\necho "INFO Monitor execution completed successfully"\necho "INFO Found matches, total: 1"\n`);
    chmodSync(bin, 0o755);
    const run = (...more: string[]): Promise<{ code: number | null; out: string }> =>
      new Promise((ok) => {
        const child = spawn(process.execPath, ["--import", "tsx", fileURLToPath(new URL("./cli/oz-follow.ts", import.meta.url)), "--oz-dir", join(home, "oz"), "--state-dir", join(home, "state"), ...more], {
          cwd: fileURLToPath(new URL("..", import.meta.url)),
          env: { ...process.env, LUMENIA_OZ_TESTNET_RPC_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` },
        });
        let text = "";
        child.stdout.on("data", (c) => (text += c));
        child.stderr.on("data", (c) => (text += c));
        child.on("close", (code) => ok({ code, out: text }));
      });
    const checkpoint = join(home, "oz/data/stellar_testnet_last_block.txt");
    writeFileSync(join(home, "broken"), "");
    let ran = await run("--from", "4050");
    check("a page that did not go out: exit 1, the ledger waits, no checkpoint", ran.code === 1 && ran.out.includes("WAITS, its page did not go out") && !existsSync(checkpoint), ran.out);
    rmSync(join(home, "broken"));
    ran = await run();
    check("the next run sends it: exit 0 and the checkpoint is written", ran.code === 0 && existsSync(checkpoint) && readFileSync(checkpoint, "utf8") === "4110", ran.out);
    const asked = readFileSync(join(home, "asked"), "utf8").trim().split("\n");
    check("the monitor was given that ledger, that rule file and that network", asked.length === 2 && asked.every((l) => l === `--monitor-path config/monitors/${GOVERNANCE} --network stellar_testnet --block 4100`), asked.join(" | "));
    ran = await run();
    check("and a quiet run asks the monitor nothing", ran.code === 0 && ran.out.includes("0 judged, 0 waiting") && readFileSync(join(home, "asked"), "utf8").trim().split("\n").length === 2, ran.out);
    answers.down = true;
    ran = await run();
    check("an RPC that is away: exit 1, and the address is not in the log", ran.code === 1 && !ran.out.includes("127.0.0.1"), ran.out);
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
