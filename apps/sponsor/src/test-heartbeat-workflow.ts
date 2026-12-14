/**
 * The GitHub heartbeat workflow (.github/workflows/watchdog-heartbeat.yml), offline.
 *
 * The workflow is the one watcher that runs outside Cloudflare today, and its logic is bash and jq
 * inside a YAML file, which no type-check and no other suite reads. This suite takes the probe
 * step's script and the issue step's script OUT of the workflow file as it stands, and runs them:
 *
 *   the probe   with bash, curl and jq, against a local server that answers /health the way a
 *               Worker would in each state (healthy, halted, unable to sign, stale, not JSON, ...),
 *               reading the outputs it writes to $GITHUB_OUTPUT;
 *   the issue   with a stand-in for the GitHub client, reading which issue it opens, renames or
 *               comments on and under which title.
 *
 * What it holds the workflow to (PK-17, 2026-12-12): a halted sponsor and a sponsor that cannot
 * sign fail the run and raise the issue, even when the watchdog's stamps are fresh, and even when
 * the stamps end that Worker's probe early; text an attacker could put in a halt reason is one
 * clean line that runs nothing; and everything the heartbeat did before still fails as before. And
 * (P1-4) a mail to the owner that the provider refused fails the run, here AND in the second
 * watcher's heartbeat (lib/heartbeat.ts, cli/heartbeat.ts), which is run on the same answers.
 *
 * Needs bash, curl and jq on the machine (GitHub's ubuntu runner and a developer Mac have them).
 * No network beyond 127.0.0.1.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:heartbeat-workflow
 */
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DEFAULT_TARGETS, evaluateHealth, renderIssue } from "./lib/heartbeat.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${ok || !detail ? "" : `  (${detail})`}`);
  if (ok) pass += 1;
  else fail += 1;
}

/* ------------------------------ the workflow's own text ------------------------------ */

const WORKFLOW = readFileSync(new URL("../../../.github/workflows/watchdog-heartbeat.yml", import.meta.url), "utf8");
const LINES = WORKFLOW.split("\n");

/** The literal block scalar (`key: |`) that starts at `at`: its lines, with the block's indentation removed. */
function literalBlock(at: number): string {
  const head = LINES[at]!;
  const indent = head.length - head.trimStart().length + 2;
  const out: string[] = [];
  for (const line of LINES.slice(at + 1)) {
    if (line.trim() === "") {
      out.push("");
      continue;
    }
    if (line.length - line.trimStart().length < indent) break;
    out.push(line.slice(indent));
  }
  return `${out.join("\n")}\n`;
}
/** The first line at or after `from` whose trimmed text is `text`. */
function lineAfter(from: number, text: string): number {
  const i = LINES.findIndex((l, n) => n >= from && l.trim() === text);
  if (i < 0) throw new Error(`the workflow has no line "${text}" after line ${from + 1}`);
  return i;
}
const PROBE = literalBlock(lineAfter(lineAfter(0, "id: probe"), "run: |"));
const ISSUE = literalBlock(lineAfter(lineAfter(0, "name: Open or update the heartbeat issue"), "script: |"));

const TESTNET_URL = "https://lumenia-sponsor.avakit.workers.dev/health";
const MAINNET_URL = "https://lumenia-sponsor-mainnet.avakit.workers.dev/health";

/* ------------------------------ a Worker's /health, per scenario ------------------------------ */

type Health = Record<string, unknown>;
const iso = (secondsAgo: number): string => new Date(Date.now() - secondsAgo * 1000).toISOString();
function health(network: string, over: Health = {}, drop: string[] = []): string {
  const body: Health = {
    ok: true,
    network,
    halt: { halted: false, source: null, reason: null },
    signer: { kind: "env", publicKey: "G", available: true },
    alerting: { configured: true, missing: [] },
    watchdog: { lastRun: iso(300), ageSeconds: 300, lastFullRun: iso(300), fullAgeSeconds: 300 },
    ...over,
  };
  for (const k of drop) delete body[k];
  return JSON.stringify(body);
}

/** What the local server answers: a body per network, or null for a 404. */
const answers: { testnet: string | null; mainnet: string | null } = { testnet: null, mainnet: null };

interface ProbeRun {
  exit: number | null;
  outputs: Record<string, string>;
  report: string;
}

async function main(): Promise<void> {
  for (const tool of ["bash", "curl", "jq"]) {
    if (spawnSync(tool, ["--version"], { stdio: "ignore" }).status !== 0) {
      console.error(`test-heartbeat-workflow: "${tool}" is not on this machine, and the workflow's probe needs it. Nothing was tested.`);
      process.exit(1);
    }
  }
  const dir = mkdtempSync(join(tmpdir(), "heartbeat-workflow-"));
  const server = createServer((req, res) => {
    const network = (req.url ?? "").split("/")[1] === "mainnet" ? "mainnet" : "testnet";
    const body = answers[network];
    if (body === null) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" }).end(body);
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const probeFile = join(dir, "probe.sh");
  writeFileSync(probeFile, PROBE.replace(TESTNET_URL, `${base}/testnet/health`).replace(MAINNET_URL, `${base}/mainnet/health`));

  const probe = (testnet: string | null, mainnet: string | null, drill = false): Promise<ProbeRun> => {
    answers.testnet = testnet;
    answers.mainnet = mainnet;
    const out = join(dir, "github-output.txt");
    rmSync(out, { force: true });
    return new Promise((resolve) => {
      // GitHub runs a `shell: bash` step as `bash --noprofile --norc -eo pipefail {0}`.
      const child = spawn("bash", ["--noprofile", "--norc", "-eo", "pipefail", probeFile], {
        cwd: dir,
        env: { ...process.env, GITHUB_OUTPUT: out, TEST_ALERT: drill ? "true" : "false" },
        stdio: "ignore",
      });
      child.on("close", (exit) => {
        const text = existsSync(out) ? readFileSync(out, "utf8") : "";
        const outputs: Record<string, string> = {};
        for (const m of text.matchAll(/^([a-z_]+)=(.*)$/gm)) outputs[m[1]!] = m[2]!;
        const report = /^report<<(\S+)\n([\s\S]*?)\n?\1$/m.exec(text)?.[2] ?? "";
        resolve({ exit, outputs, report });
      });
    });
  };
  const flags = (r: ProbeRun): string => `exit ${r.exit} real=${r.outputs.real_failed} watch=${r.outputs.watch_failed} halted=${r.outputs.halted} unsigned=${r.outputs.unsigned}`;
  const OK = health("testnet");
  const OK_MAIN = health("mainnet");

  try {
    console.log("[1] the workflow file holds what this suite runs");
    check("the probe step was found, and it reads both Workers' public /health", PROBE.includes(TESTNET_URL) && PROBE.includes(MAINNET_URL) && PROBE.includes("jq -e -r"));
    check("the issue step was found", ISSUE.includes("github.rest.issues.create") && ISSUE.includes("watchdog-heartbeat"));
    check("the job hands the issue step what kind of failure it was", /watch_failed: \$\{\{ steps\.probe\.outputs\.watch_failed \}\}/.test(WORKFLOW) && /HALTED: \$\{\{ needs\.heartbeat\.outputs\.halted \}\}/.test(WORKFLOW) && /UNSIGNED: \$\{\{ needs\.heartbeat\.outputs\.unsigned \}\}/.test(WORKFLOW));
    check("the schedule and the label are unchanged", WORKFLOW.includes('- cron: "7,37 * * * *"') && WORKFLOW.includes('labels: ["watchdog-heartbeat"]'));

    console.log("[2] the probe: healthy Workers pass");
    {
      const r = await probe(OK, OK_MAIN);
      check("both healthy: the step passes and every flag is 0", r.exit === 0 && r.outputs.real_failed === "0" && r.outputs.watch_failed === "0" && r.outputs.halted === "0" && r.outputs.unsigned === "0", flags(r));
      check("each line says the sponsor's state beside the stamps", /testnet .*halted=false, ok=true, signer=true, alerting=true/.test(r.report) && /mainnet .*halted=false, ok=true, signer=true, alerting=true/.test(r.report), r.report);
      const old = await probe(health("testnet", {}, ["ok", "signer"]), health("mainnet", {}, ["ok", "signer"]));
      check("a Worker too old to report ok or signer: unknown, which is not a failure", old.exit === 0 && old.outputs.unsigned === "0" && old.report.includes("ok=unknown, signer=unknown"), flags(old));
      const stale = await probe(health("testnet", { halt: { halted: false, source: null, reason: "an old reason" } }), OK_MAIN);
      check("halted=false with a reason left behind is not a halt", stale.exit === 0 && stale.outputs.halted === "0", flags(stale));
    }

    console.log("[3] the probe: a halted sponsor fails the run");
    {
      const r = await probe(health("testnet", { halt: { halted: true, source: "store", reason: "drill 2026-12-12" } }), OK_MAIN);
      check("testnet halted, stamps fresh: the step FAILS", r.exit === 1 && r.outputs.real_failed === "1", flags(r));
      check("flagged as a halt, and not as an unobserved watchdog", r.outputs.halted === "1" && r.outputs.watch_failed === "0" && r.outputs.unsigned === "0", flags(r));
      check("the line names the source and the reason, and what a halt stops", r.report.includes("HALTED: the kill switch is set (source store; reason: drill 2026-12-12), so every value-moving route answers 503"), r.report);
      check("the healthy Worker is still reported beside it", /mainnet .*halted=false/.test(r.report), r.report);
      const bare = await probe(OK, health("mainnet", { halt: { halted: true, source: null, reason: null } }));
      check("mainnet halted with no source and no reason: still a halt, and it says none was given", bare.exit === 1 && bare.outputs.halted === "1" && bare.report.includes("source unknown; reason: none given"), bare.report);
      const noStamp = await probe(health("testnet", { halt: { halted: true, source: "store", reason: "r" }, watchdog: {} }), OK_MAIN);
      check("halted with NO watchdog stamp: the halt is not lost to the early exit, and both are said", noStamp.outputs.halted === "1" && noStamp.outputs.watch_failed === "1" && noStamp.report.includes("HALTED: the kill switch is set (source store; reason: r)") && noStamp.report.includes("no watchdog stamp in /health"), noStamp.report);
      const both = await probe(health("testnet", { halt: { halted: true, source: "env", reason: "x" }, watchdog: { lastRun: iso(4000), lastFullRun: iso(4000) } }), OK_MAIN);
      check("halted AND a stale stamp: both flags, both in the line", both.outputs.halted === "1" && both.outputs.watch_failed === "1" && both.report.includes("source env; reason: x") && /s old \(limit 2700s\)/.test(both.report), both.report);
    }

    console.log("[4] the probe: a sponsor that cannot sign fails the run");
    {
      const r = await probe(OK, health("mainnet", { ok: false, signer: { kind: "kms", publicKey: null, available: false } }));
      check("ok=false and signer.available=false: the step FAILS, flagged unsigned", r.exit === 1 && r.outputs.unsigned === "1" && r.outputs.halted === "0" && r.outputs.watch_failed === "0", flags(r));
      check("the line says every value route fails", r.report.includes("the sponsor cannot sign (ok=false, signer.available=false): every value route fails until the signer is back"), r.report);
      const probeFirst = await probe(health("testnet", { signer: { kind: "kms", publicKey: "G", available: false } }), OK_MAIN);
      check("signer.available=false while ok is still true: enough on its own", probeFirst.exit === 1 && probeFirst.outputs.unsigned === "1" && probeFirst.report.includes("ok=true, signer.available=false"), probeFirst.report);
      const notTime = await probe(OK, health("mainnet", { ok: false, watchdog: { lastRun: "yesterday", lastFullRun: null } }));
      check("with a stamp that is no time: the signer outage is still said", notTime.outputs.unsigned === "1" && notTime.outputs.watch_failed === "1" && notTime.report.includes("the sponsor cannot sign") && notTime.report.includes("is not an ISO-8601 UTC time"), notTime.report);
    }

    console.log("[5] the probe: text in a halt reason is data");
    {
      const marker = join(dir, "RAN");
      const hostile = `line1\nline2\t\`\`\`\n::error::forged%0A::set-output name=real_failed::0 $(touch ${marker}) \`touch ${marker}\``;
      const r = await probe(health("testnet", { halt: { halted: true, source: "store", reason: hostile } }), OK_MAIN);
      check("a reason with newlines, a tab, a code fence, a workflow command and two shell substitutions: nothing ran", !existsSync(marker));
      check("it is one line of the report, with the line breaks, backticks and percent signs gone", r.report.split("\n").filter((l) => l.startsWith("testnet")).length === 1 && r.report.includes("reason: line1 line2") && !r.report.includes("`") && !r.report.includes("%0A"), r.report);
      check("and it could not change an output", r.outputs.real_failed === "1" && r.outputs.halted === "1", flags(r));
      const long = await probe(health("testnet", { halt: { halted: true, source: "store", reason: "A".repeat(5000) } }), OK_MAIN);
      check("a very long reason is cut at 160 characters", long.report.includes(`${"A".repeat(160)})`) && !long.report.includes("A".repeat(161)), `${long.report.length} chars`);
    }

    console.log("[6] the probe: what failed before still fails, as an unobserved watchdog");
    {
      const notJson = await probe(OK, "<html>gateway</html>");
      check("a page that is not JSON: a failure, and the other Worker is still probed", notJson.exit === 1 && notJson.outputs.watch_failed === "1" && notJson.report.includes("is not a JSON object") && /testnet .*network=testnet/.test(notJson.report), notJson.report);
      const gone = await probe(null, OK_MAIN);
      check("a Worker that does not answer: fetch FAILED", gone.exit === 1 && gone.outputs.watch_failed === "1" && gone.report.includes("fetch FAILED"), gone.report);
      const stale = await probe(health("testnet", { watchdog: { lastRun: iso(3000), lastFullRun: iso(3000) } }), OK_MAIN);
      check("a stamp older than 45 minutes", stale.exit === 1 && stale.outputs.watch_failed === "1" && stale.outputs.halted === "0" && /s old \(limit 2700s\)/.test(stale.report), stale.report);
      const future = await probe(health("testnet", { watchdog: { lastRun: iso(-900), lastFullRun: iso(300) } }), OK_MAIN);
      check("a stamp from the future", future.exit === 1 && future.outputs.watch_failed === "1" && /in the FUTURE/.test(future.report), future.report);
      const noFull = await probe(health("testnet", { watchdog: { lastRun: iso(60), lastFullRun: null } }), OK_MAIN);
      check("no full run yet", noFull.exit === 1 && noFull.outputs.watch_failed === "1" && noFull.report.includes("no run has completed every check yet"), noFull.report);
      const oldFull = await probe(health("testnet", { watchdog: { lastRun: iso(60), lastFullRun: iso(11_000) } }), OK_MAIN);
      check("a full run older than 3 hours", oldFull.exit === 1 && oldFull.outputs.watch_failed === "1" && oldFull.report.includes("a check fails on every run"), oldFull.report);
      const absent = await probe(health("testnet", { watchdog: { lastRun: iso(60) } }), OK_MAIN);
      check("a /health with no lastFullRun field", absent.exit === 1 && absent.report.includes("has no watchdog.lastFullRun"), absent.report);
      const mute = await probe(OK, health("mainnet", { alerting: { configured: false, missing: ["RESEND_API_KEY"] } }));
      check("mainnet with alerting not configured", mute.exit === 1 && mute.outputs.watch_failed === "1" && mute.report.includes("alerting.configured is false"), mute.report);
      const muteTestnet = await probe(health("testnet", { alerting: { configured: false, missing: [] } }), OK_MAIN);
      check("testnet with alerting not configured still passes", muteTestnet.exit === 0, flags(muteTestnet));
      const drill = await probe(OK, OK_MAIN, true);
      check("the drill adds one synthetic failure and records that no REAL line failed", drill.exit === 1 && drill.outputs.real_failed === "0" && drill.report.includes("TEST ALERT"), flags(drill));
    }

    console.log("[6b] a mail to the owner that the provider refused fails both heartbeats, on either Worker");
    {
      const withMail = (network: string, lastOwnerMail: unknown, over: Health = {}) => health(network, { alerting: { configured: true, missing: [], lastOwnerMail }, ...over });
      const REFUSED = { accepted: false, at: iso(900), status: 429 };
      const quota = await probe(OK, withMail("mainnet", REFUSED));
      check("refused on mainnet with every stamp fresh: the step FAILS, as an unobserved watchdog", quota.exit === 1 && quota.outputs.real_failed === "1" && quota.outputs.watch_failed === "1" && quota.outputs.halted === "0" && quota.outputs.unsigned === "0", flags(quota));
      check("the line carries the provider's status and the time", quota.report.includes(`the mail provider refused the last mail to the owner (HTTP 429, at ${REFUSED.at})`), quota.report);
      const silent = await probe(withMail("testnet", { accepted: false, at: iso(900), status: null }), OK_MAIN);
      check("a provider that did not answer, on testnet: a failure too", silent.exit === 1 && silent.outputs.watch_failed === "1" && silent.report.includes("(no answer, at "), silent.report);
      const noStamp = await probe(OK, withMail("mainnet", REFUSED, { watchdog: {} }));
      check("with no watchdog stamp: the refusal is not lost to the early exit", noStamp.report.includes("refused the last mail to the owner") && noStamp.report.includes("no watchdog stamp in /health"), noStamp.report);
      const fine = await probe(withMail("testnet", null), withMail("mainnet", { accepted: true, at: iso(900), status: 200 }));
      check("nothing mailed yet, or the last one accepted: healthy", fine.exit === 0 && /testnet .*owner mail accepted=unknown/.test(fine.report) && /mainnet .*owner mail accepted=true/.test(fine.report), fine.report);
      const odd = await probe(OK, withMail("mainnet", "refused"));
      check("a field of another shape is unknown, never an abort", odd.exit === 0 && odd.report.includes("owner mail accepted=unknown"), odd.report);

      const [testnet, mainnet] = DEFAULT_TARGETS;
      const now = Date.now();
      const codes = (target: typeof testnet, body: string) => evaluateHealth(target!, { network: target!.network, status: 200, body: JSON.parse(body), serverDate: now }, now);
      check("the second watcher: both healthy Workers give no finding", codes(testnet, withMail("testnet", null)).length === 0 && codes(mainnet, withMail("mainnet", { accepted: true, at: iso(900), status: 200 })).length === 0 && codes(mainnet, OK_MAIN).length === 0);
      const found = codes(mainnet, withMail("mainnet", REFUSED));
      check("refused: one finding, owner_mail_refused, with the status and the time", found.length === 1 && found[0]!.code === "owner_mail_refused" && found[0]!.detail.includes(`at ${REFUSED.at} (HTTP 429)`), JSON.stringify(found));
      check("and on testnet, where unconfigured alerting alone is no finding", codes(testnet, withMail("testnet", REFUSED)).map((f) => f.code).join() === "owner_mail_refused" && codes(testnet, health("testnet", { alerting: { configured: false, missing: ["RESEND_API_KEY"] } })).length === 0);
      check("a time that is no time is not repeated into the issue", !renderIssue(codes(mainnet, withMail("mainnet", { accepted: false, at: "@everyone <b>", status: 429 })), iso(0)).body.includes("@everyone"));

      const cannotSign = (over: Record<string, unknown>) => codes(mainnet, health("mainnet", over)).map((f) => f.code).join();
      check(
        "the second watcher names a sponsor that cannot sign, from either field, as the workflow does",
        cannotSign({ ok: false, signer: { kind: "kms", available: false } }) === "signer_unavailable" && cannotSign({ ok: false }) === "signer_unavailable" && cannotSign({ ok: true, signer: { kind: "kms", available: false } }) === "signer_unavailable",
      );
      check("and says nothing about a Worker too old to report either", cannotSign({ ok: undefined, signer: undefined }) === "");

      answers.testnet = withMail("testnet", null);
      answers.mainnet = withMail("mainnet", REFUSED);
      const cli = await new Promise<{ exit: number | null; out: string }>((resolve) => {
        const args = ["--no-page", "--state-dir", join(dir, "second"), "--testnet-url", `${base}/testnet/health`, "--mainnet-url", `${base}/mainnet/health`];
        const child = spawn(process.execPath, [...process.execArgv, fileURLToPath(new URL("./cli/heartbeat.ts", import.meta.url)), ...args], { cwd: dir });
        let out = "";
        child.stdout.on("data", (d) => void (out += String(d)));
        child.stderr.on("data", (d) => void (out += String(d)));
        child.on("close", (exit) => resolve({ exit, out }));
      });
      check("and its CLI exits 1 naming it", cli.exit === 1 && /mainnet: owner_mail_refused/.test(cli.out) && /testnet: ok/.test(cli.out), cli.out.trim());
    }

    console.log("[7] the issue: its title says which kind of failure");
    {
      type Call = [kind: string, title: string, body: string];
      const issue = async (env: Record<string, string>, openTitle?: string): Promise<Call[]> => {
        const calls: Call[] = [];
        const github = {
          rest: {
            issues: {
              listForRepo: async () => ({ data: openTitle ? [{ number: 7, title: openTitle }] : [] }),
              create: async (a: { title: string; body: string }) => void calls.push(["create", a.title, a.body]),
              update: async (a: { title: string }) => void calls.push(["update", a.title, ""]),
              createComment: async (a: { body: string }) => void calls.push(["comment", "", a.body]),
            },
          },
        };
        const context = { serverUrl: "https://github.com", repo: { owner: "o", repo: "r" }, runId: 1 };
        // actions/github-script runs the script as the body of an async function with these names in scope.
        const run = new Function("github", "context", "process", `return (async () => {${ISSUE}})()`) as (g: unknown, c: unknown, p: unknown) => Promise<void>;
        await run(github, context, { env });
        return calls;
      };
      const BASE = { REPORT: "testnet: ...", TEST_ALERT: "false", REAL_FAILED: "1", WATCH_FAILED: "0", HALTED: "0", UNSIGNED: "0" };
      const HEARTBEAT = "Sponsor watchdog heartbeat check is failing";
      const HALTED = "Sponsor is HALTED: every value-moving route answers 503";
      const UNSIGNED = "Sponsor cannot sign: every value route fails";

      const halt = await issue({ ...BASE, HALTED: "1" });
      check("a halt with fresh stamps: an issue titled HALTED", halt.length === 1 && halt[0]![0] === "create" && halt[0]![1] === HALTED, JSON.stringify(halt.map((c) => c.slice(0, 2))));
      check("its body says the stamps are fresh, what a halt stops, and that escrowed money stays where it is", /own stamps are fresh\./.test(halt[0]![2]) && halt[0]![2].includes("HALTED means the kill switch is set") && halt[0]![2].includes("Money already in escrow stays in escrow"), halt[0]![2].slice(0, 160));
      check("and what to do when nobody on the team set it", halt[0]![2].includes("rotate its token before resuming"));
      check("a signer outage with fresh stamps: titled cannot sign", (await issue({ ...BASE, UNSIGNED: "1" }))[0]![1] === UNSIGNED);
      check("halted and unable to sign: the halt names the issue", (await issue({ ...BASE, HALTED: "1", UNSIGNED: "1" }))[0]![1] === HALTED);
      check("a halt beside an unobserved watchdog: the heartbeat's title, as before", (await issue({ ...BASE, WATCH_FAILED: "1", HALTED: "1" }))[0]![1] === HEARTBEAT);
      const watch = await issue({ ...BASE, WATCH_FAILED: "1" });
      check("a stale stamp alone: the heartbeat's title", watch[0]![1] === HEARTBEAT);
      check("its body says what a refused mail means and what clears it", watch[0]![2].includes("A refused mail to the owner means") && watch[0]![2].includes("that the provider accepts clears this"));
      check("a probe that never wrote its outputs: read as a real heartbeat failure", (await issue({ REPORT: "", TEST_ALERT: "false", REAL_FAILED: "", WATCH_FAILED: "", HALTED: "", UNSIGNED: "" }))[0]![1] === HEARTBEAT);
      check("the drill keeps its TEST title", /^TEST: watchdog heartbeat alert drill/.test((await issue({ ...BASE, TEST_ALERT: "true", REAL_FAILED: "0" }))[0]![1]));
      check("a drill run that finds a real halt is never titled a test", (await issue({ ...BASE, TEST_ALERT: "true", HALTED: "1" }))[0]![1] === HALTED);
      const renamed = await issue({ ...BASE, HALTED: "1" }, HEARTBEAT);
      check("an open heartbeat issue that is now a halt only: renamed, then commented, never a second issue", renamed.length === 2 && renamed[0]![0] === "update" && renamed[0]![1] === HALTED && renamed[1]![0] === "comment", JSON.stringify(renamed.map((c) => c.slice(0, 2))));
      const again = await issue({ ...BASE, HALTED: "1" }, HALTED);
      check("the same halt on the next run: one comment", again.length === 1 && again[0]![0] === "comment");
    }
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }

  console.log(fail === 0 ? `\n HEARTBEAT WORKFLOW TESTS PASS (${pass}/${pass})` : `\n HEARTBEAT WORKFLOW TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error("CRASH:", e);
  process.exit(1);
});
