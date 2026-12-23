/**
 * The post-deploy checks, offline: lib/deploy-check.ts, and the refusals of the two live checks that
 * spend (cli/concurrency-check.ts, live-payout-check.ts), run as processes against a local stand-in.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { allPassed, checkHealth, deployVerdict, formatChecks, onlyWaiting, versionUrl, waitForDeploy, type HealthSnapshot, type PreflightRun } from "./lib/deploy-check.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass += 1;
  else fail += 1;
}

const DEPLOY = Date.UTC(2026, 11, 11, 19, 30, 0);
const after = (min: number) => new Date(DEPLOY + min * 60_000).toISOString();

function healthy(over: Partial<HealthSnapshot> = {}): HealthSnapshot {
  return {
    ok: true,
    network: "mainnet",
    version: { id: "v-new", timestamp: after(0) },
    account: "GACC",
    contract: "CESC",
    pilotMode: true,
    signer: { kind: "env", publicKey: "GACC", available: true },
    halt: { halted: false, source: null, reason: null },
    watchdog: { lastRun: after(15), lastFullRun: after(15) },
    alerting: { configured: true, missing: [] },
    returns: { lastSweep: { at: after(18) } },
    ...over,
  };
}

const failed = (h: HealthSnapshot | null, e = { network: "mainnet" as const, since: DEPLOY }) =>
  checkHealth(h, e).filter((l) => !l.ok).map((l) => l.name);

/**
 * The two checks that make the sponsor spend, each against a stand-in Worker that says which network
 * it serves and refuses everything else, so no run here reaches a real network. HOME is a folder of
 * its own: on mainnet concurrency-check writes the keys it is about to use under it.
 */
async function spendingChecks(): Promise<void> {
  console.log("[4] the two live checks that spend ask the Worker for its network first");
  const home = mkdtempSync(join(tmpdir(), "lumenia-check-"));
  const keyFiles = () => (existsSync(join(home, ".lumenia")) ? readdirSync(join(home, ".lumenia")) : []);
  const G = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  let serves = "mainnet";
  let asked: string[] = [];
  const worker = createServer((req, res) => {
    asked.push(`${req.method} ${req.url}`);
    res.statusCode = req.url === "/health" ? 200 : 503;
    res.end(JSON.stringify(req.url === "/health" ? { ok: true, network: serves, account: G, sponsorPublicKey: G, contract: `C${"A".repeat(55)}`, usdcCode: "USDC", usdcIssuer: G } : { error: "stand-in" }));
  });
  await new Promise<void>((ok) => worker.listen(0, "127.0.0.1", ok));
  const url = `http://127.0.0.1:${(worker.address() as AddressInfo).port}`;
  const run = async (network: string, file: string, ...args: string[]) => {
    serves = network;
    asked = [];
    const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(new URL(file, import.meta.url)), ...args], { env: { ...process.env, HOME: home, SPONSOR_URL: url } });
    let out = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    const code = await new Promise<number | null>((ok) => child.on("close", ok));
    return { code, out, onlyHealth: asked.join() === "GET /health", posts: asked.filter((a) => a === "POST /create-account").length };
  };
  const said = (r: { out: string }) => r.out.split("\n").filter((l) => /serves|add --yes|stand-in/.test(l)).join(" ").trim().slice(0, 200);
  const CONCURRENCY = "./cli/concurrency-check.ts";
  const PAYOUT = "./live-payout-check.ts";
  const YES = "--yes-lock-mainnet-reserve";

  let r = await run("mainnet", CONCURRENCY, "--url", url, "--count", "2");
  check("concurrency-check built for testnet refuses a mainnet Worker before asking it for an account", r.code === 2 && r.onlyHealth && /serves mainnet, not testnet/.test(r.out), said(r));
  r = await run("testnet", CONCURRENCY, "--url", url, "--count", "2", "--network", "mainnet", YES);
  check("and built for mainnet it refuses a testnet Worker, before it writes a key", r.code === 2 && r.onlyHealth && /serves testnet, not mainnet/.test(r.out) && keyFiles().length === 0, said(r));
  r = await run("mainnet", CONCURRENCY, "--url", url, "--count", "2", "--network", "mainnet");
  check("on mainnet it stops without the explicit flag, naming what the run would lock", r.code === 2 && r.onlyHealth && /3 XLM for 2: add --yes-lock-mainnet-reserve/.test(r.out) && keyFiles().length === 0, said(r));
  r = await run("mainnet", CONCURRENCY, "--url", url, "--count", "2", "--network", "mainnet", YES);
  check("with the flag it goes ahead, the keys on disk first", r.posts === 2 && keyFiles().length === 1, `${r.posts} requests for an account, ${keyFiles().length} key file`);
  r = await run("testnet", CONCURRENCY, "--url", url, "--count", "2");
  check("on a matching testnet Worker it needs no flag", r.posts === 2, `${r.posts} requests for an account`);
  r = await run("mainnet", PAYOUT);
  check("live-payout-check, which builds for testnet only, refuses a mainnet Worker before asking for an account", r.code === 1 && r.onlyHealth && /serves mainnet/.test(r.out), said(r));
  r = await run("testnet", PAYOUT);
  check("and goes ahead on a testnet one", r.posts === 1, said(r));

  worker.close();
  rmSync(home, { recursive: true, force: true });
}

async function main(): Promise<void> {
  console.log("[1] one reading");
  const good = checkHealth(healthy(), { network: "mainnet", since: DEPLOY, versionId: "v-new", account: "GACC", contract: "CESC", signerKind: "env" });
  check("a healthy hardened mainnet deploy passes every check", allPassed(good), good.filter((l) => !l.ok).map((l) => l.name).join(", "));
  check("no answer is one failed check", JSON.stringify(failed(null)) === JSON.stringify(["/health answers"]));
  check("a wrong network fails", failed(healthy({ network: "testnet" })).includes("on the expected network"));
  check("another version id fails when one is expected", checkHealth(healthy(), { network: "mainnet", since: DEPLOY, versionId: "v-other" }).some((l) => !l.ok && l.name === "runs the deployed version"));
  check("without an id, a version uploaded before the deploy fails", failed(healthy({ version: { id: "v-old", timestamp: after(-60) } })).includes("runs a version uploaded after the deploy started"));
  check("a minute of clock skew is tolerated", !failed(healthy({ version: { id: "v", timestamp: after(-0.5) } })).includes("runs a version uploaded after the deploy started"));
  const own = (status: number | null) => checkHealth(healthy(), { network: "mainnet", since: DEPLOY, versionUrlStatus: status }).find((l) => l.name === "no version has an address of its own");
  check("a version that answers at an address of its own fails: so would the one before it", own(200)?.ok === false && own(404)?.ok === true);
  check("no answer there is not taken for a closed door", own(null)?.ok === false && !checkHealth(healthy(), { network: "mainnet", since: DEPLOY }).some((l) => l.name.startsWith("no version")));
  check("the address is the version's first eight characters before the Worker's host", versionUrl("https://lumenia-sponsor.example.workers.dev", "550fe84f-f46a-44c0-bcf7-6be1e1a60b4e") === "https://550fe84f-lumenia-sponsor.example.workers.dev");
  check("a halted sponsor fails", failed(healthy({ halt: { halted: true, source: "store", reason: "drill" } })).includes("not halted"));
  check("an unavailable signer fails", failed(healthy({ signer: { kind: "kms", available: false } })).includes("the signer is available"));
  check("the wrong signer kind fails when one is expected", checkHealth(healthy(), { network: "mainnet", since: DEPLOY, signerKind: "kms" }).some((l) => !l.ok && l.name === "the signer is kms"));
  check("the wrong account fails when one is expected", checkHealth(healthy(), { network: "mainnet", since: DEPLOY, account: "GOTHER" }).some((l) => !l.ok && l.name === "the expected sponsor account"));
  check("mainnet out of pilot mode fails", failed(healthy({ pilotMode: false })).includes("mainnet is in pilot mode"));
  check("testnet is not held to pilot mode", !checkHealth(healthy({ network: "testnet", pilotMode: false }), { network: "testnet", since: DEPLOY }).some((l) => l.name === "mainnet is in pilot mode"));
  const noMail = checkHealth(healthy({ alerting: { configured: false, missing: ["ALERT_NOTIFY_TO"] } }), { network: "mainnet", since: DEPLOY });
  check("unconfigured alerting fails and names what is missing", noMail.some((l) => !l.ok && l.name === "alerting is configured" && /ALERT_NOTIFY_TO/.test(l.detail)));
  const refused = checkHealth(healthy({ alerting: { configured: true, missing: [], lastOwnerMail: { accepted: false, at: after(1), status: 429 } } }), { network: "mainnet", since: DEPLOY });
  check("a refused last mail to the owner fails, with the provider's status", refused.some((l) => !l.ok && l.name === "the last mail to the owner was not refused" && /HTTP 429/.test(l.detail)));
  check("no mail sent yet, or the last one accepted, passes", allPassed(good) && allPassed(checkHealth(healthy({ alerting: { configured: true, missing: [], lastOwnerMail: { accepted: true, at: after(1), status: 200 } } }), { network: "mainnet", since: DEPLOY })));
  check("an older build (no returns field) fails", failed(healthy({ returns: undefined })).includes("the hardened build (return index reported)"));
  const early = checkHealth(healthy({ watchdog: { lastRun: after(-5), lastFullRun: after(-5) } }), { network: "mainnet", since: DEPLOY });
  check("a full run from before the deploy is not enough", early.some((l) => !l.ok && l.name === "one full watchdog run after the deploy"));
  check("and that check is the waitable one", onlyWaiting(early));
  const unswept = checkHealth(healthy({ returns: { lastSweep: { at: after(-12) } } }), { network: "mainnet", since: DEPLOY });
  check("a return run from before the deploy is not enough either", unswept.some((l) => !l.ok && l.name === "one return run after the deploy") && onlyWaiting(unswept));
  check("a second schedule that never ran is waited for and named", onlyWaiting(checkHealth(healthy({ returns: { lastSweep: null } }), { network: "mainnet", since: DEPLOY })));
  check("a partial run (lastRun only) does not count", failed(healthy({ watchdog: { lastRun: after(15), lastFullRun: after(-5) } })).includes("one full watchdog run after the deploy"));
  check("a halt is not something to wait for", !onlyWaiting(checkHealth(healthy({ halt: { halted: true }, watchdog: { lastFullRun: after(-5) } }), { network: "mainnet", since: DEPLOY })));

  const OLD = "a".repeat(64);
  const NEW = "f".repeat(64);
  const pin = (code: { commit?: string | null; expected?: string; announced?: string; running: string | null }) =>
    checkHealth(healthy(), { network: "mainnet", since: DEPLOY, code: { commit: "abc1234", ...code } }).find((l) => l.name === "expects the code the escrow runs");
  check("a deploy that expects the code the escrow runs passes, and names its commit", pin({ expected: NEW, running: NEW })?.ok === true && /commit abc1234 expects f{12}/.test(pin({ expected: NEW, running: NEW })?.detail ?? ""));
  check("the old pin fails, though it announces the new code and halts nothing", pin({ expected: OLD, announced: NEW, running: NEW })?.ok === false);
  check("a version whose commit this checkout does not know fails, and says what was left out", pin({ commit: null, running: NEW })?.ok === false && /--tag/.test(pin({ commit: null, running: NEW })?.detail ?? ""));
  check("code that could not be read is not taken for the expected one", pin({ expected: NEW, running: null })?.ok === false && pin({ running: null })?.ok === false);
  check("a pin in capitals is the same hash", pin({ expected: NEW.toUpperCase(), running: NEW })?.ok === true);

  console.log("[2] waiting for the watchdog");
  let clock = DEPLOY + 60_000;
  let reads = 0;
  const seq = (full: string) => healthy({ watchdog: { lastRun: full, lastFullRun: full } });
  const r1 = await waitForDeploy(
    {
      read: async () => (++reads < 3 ? seq(after(-5)) : seq(after(15))),
      now: () => clock,
      sleep: async (ms) => void (clock += ms),
    },
    { network: "mainnet", since: DEPLOY },
    { timeoutMs: 20 * 60_000, pollMs: 30_000 },
  );
  check("it waits until the full run arrives, then passes", r1.passed && reads === 3 && r1.waitedMs === 60_000);
  let reads2 = 0;
  clock = DEPLOY;
  const r2 = await waitForDeploy(
    { read: async () => (reads2++, seq(after(-5))), now: () => clock, sleep: async (ms) => void (clock += ms) },
    { network: "mainnet", since: DEPLOY },
    { timeoutMs: 5 * 60_000, pollMs: 60_000 },
  );
  check("it gives up at the timeout", !r2.passed && r2.waitedMs >= 5 * 60_000 && reads2 === 6);
  let reads3 = 0;
  const r3 = await waitForDeploy(
    { read: async () => (reads3++, healthy({ halt: { halted: true } })), now: () => clock, sleep: async (ms) => void (clock += ms) },
    { network: "mainnet", since: DEPLOY },
  );
  check("a hard failure stops at once, no waiting", !r3.passed && reads3 === 1);
  const answers = async (list: Array<HealthSnapshot | null>) => {
    let n = 0;
    clock = DEPLOY;
    const r = await waitForDeploy({ read: async () => list[Math.min(n++, list.length - 1)]!, now: () => clock, sleep: async (ms) => void (clock += ms) }, { network: "mainnet", since: DEPLOY });
    return { ...r, reads: n };
  };
  const lostOnce = await answers([healthy({ watchdog: { lastRun: after(-5), lastFullRun: after(-5) } }), null, null, null, null, healthy()]);
  check("four lost answers in a row are asked again, and the check goes on", lostOnce.passed && lostOnce.reads === 6);
  const gone = await answers([null]);
  check("the fifth in a row is the finding", !gone.passed && gone.reads === 5 && gone.lines.map((l) => l.name).join() === "/health answers");

  console.log("[3] the evidence table");
  const t = formatChecks(checkHealth(healthy({ halt: { halted: true, reason: "a|b" } }), { network: "mainnet", since: DEPLOY }));
  check("a markdown table with a header", t.startsWith("| Check | Result | Detail |\n|---|---|---|"));
  check("pipes in details are escaped", t.includes("a\\|b"));
  check("failures read FAIL", /\| not halted \| FAIL \|/.test(t));

  await spendingChecks();

  console.log("[5] before the deploy: may this checkout go out?");
  const run = (over: Partial<PreflightRun> = {}): PreflightRun => ({ expected: NEW, running: NEW, checked: ["sponsor-account", "escrow-governance", "escrow-wasm"], halts: [], unconfirmed: false, ...over });
  const said = (over: Partial<PreflightRun> = {}) => deployVerdict(run(over));
  check("the code it expects runs: yes", said().halt === "no" && said().deploy);
  check("the same with the next release announced, as before an install", said({ expected: OLD, announced: NEW, running: OLD }).deploy);
  check("a halting finding: no, with its name", said({ halts: ["Escrow WASM CHANGED"] }).halt === "yes" && !said({ halts: ["Escrow WASM CHANGED"] }).deploy && /WASM CHANGED/.test(said({ halts: ["Escrow WASM CHANGED"] }).why));
  check("the code was not compared: unknown, not no", said({ checked: ["sponsor-account"] }).halt === "unknown" && !said({ checked: ["sponsor-account"] }).deploy && /escrow-wasm/.test(said({ checked: ["sponsor-account"] }).why));
  check("the sponsor's own operations were not read: unknown as well", said({ checked: ["escrow-wasm"] }).halt === "unknown" && !said({ checked: ["escrow-wasm"] }).deploy);
  check("a mismatch the second read did not confirm: unknown", said({ unconfirmed: true }).halt === "unknown" && !said({ unconfirmed: true }).deploy);
  check("no answer about the running code: unknown", said({ running: null }).halt === "unknown" && !said({ running: null }).deploy);
  check("the old pin after the install halts nothing and is not the one to deploy", said({ expected: OLD, announced: NEW }).halt === "no" && !said({ expected: OLD, announced: NEW }).deploy && /still expects a{12}/.test(said({ expected: OLD, announced: NEW }).why));
  check("the new pin before the install, seen by the second reader alone: no deploy", !said({ expected: NEW, running: OLD }).deploy && said({ expected: NEW, running: OLD }).halt === "unknown");
  check("nothing pinned at all: no deploy", !said({ expected: undefined }).deploy);

  console.log(fail === 0 ? `\n DEPLOY CHECK TESTS PASS (${pass}/${pass})` : `\n DEPLOY CHECK TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
