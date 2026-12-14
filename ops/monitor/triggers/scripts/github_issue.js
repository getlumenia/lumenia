/**
 * OpenZeppelin Monitor script trigger: one Stellar match becomes one page.
 *
 * The monitor runs this file as `node -e <its content>` and writes
 * {"monitor_match": {"Stellar": {...}}, "args": ["--label", "oz-monitor-<network>"]} to stdin.
 * The page itself is opened by the sponsor's page CLI (apps/sponsor/src/cli/page.ts, through
 * ops/monitor/second-watcher/run.sh), so the heartbeat, the canary and this trigger share one
 * GitHub issue per label and one dedup rule.
 *
 * There is no __dirname under `node -e`, so every path comes from the environment that
 * lumenia-oz-monitor.service sets:
 *   LUMENIA_HOME          the watcher's home (default /opt/lumenia-monitor): repo/, etc/, state/
 *   LUMENIA_PAGE_DRY_RUN  "1" prints the page instead of sending it (for a local test run)
 *
 * The issue lands in a PUBLIC repository: the body carries only public chain data (transaction
 * hash, ledger, contract, decoded event arguments), never a host name, a path or a secret.
 * A non-zero exit makes the monitor log "Script execution failed" with this script's stderr.
 */
"use strict";

const { spawnSync } = require("node:child_process");
const path = require("node:path");

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
  });
}

function argValue(args, name) {
  const i = args.indexOf(name);
  return i >= 0 && typeof args[i + 1] === "string" ? args[i + 1] : undefined;
}

/** Inline code that cannot break out of its backticks or run past a sane length. */
function code(value, max = 160) {
  let s = typeof value === "string" ? value : JSON.stringify(value);
  if (s === undefined) s = String(value);
  s = s.replace(/[`\r\n]/g, " ");
  return "`" + (s.length > max ? `${s.slice(0, max)}...` : s) + "`";
}

function nameOf(signature) {
  const i = String(signature).indexOf("(");
  return i > 0 ? signature.slice(0, i) : String(signature);
}

function describeParams(m) {
  const args = Array.isArray(m && m.args) ? m.args : [];
  if (args.length === 0) return "no arguments";
  return args.map((a) => `${a.name} = ${code(a.value)}`).join(", ");
}

function hintFor(monitorName) {
  if (/governance/i.test(monitorName)) {
    return [
      "A governance action reached the escrow. If the owner did not plan it, treat it as an incident:",
      "check the owner multisig's recent transactions, and for an upgrade compare the wasm hash with",
      "the reviewed release (LUMENDROP_WASM_HASH / LUMENDROP_WASM_NEXT in apps/sponsor/wrangler.toml).",
      "The sponsor Worker's own watchdog should page for the same event; if it did not, it is down.",
    ].join(" ");
  }
  if (/sponsor/i.test(monitorName)) {
    return [
      "Value left the sponsor account, which only ever creates 0-XLM accounts and pays fees.",
      "If nobody planned this transfer, halt the sponsor (SPONSOR_HALT=1 or the sponsor:halt KV key),",
      "then rotate the sponsor key. The Worker watchdog's allowlist scan should page for it as well.",
    ].join(" ");
  }
  return "Check the transaction on the explorer and the runbook.";
}

function buildPage(input) {
  const mm = input && input.monitor_match ? input.monitor_match : {};
  const m = mm.Stellar || mm.stellar || mm;
  const args = Array.isArray(input && input.args) ? input.args : [];
  const label = argValue(args, "--label");
  if (!label) throw new Error("no --label in the trigger arguments");
  const monitorName = (m.monitor && m.monitor.name) || "unnamed monitor";
  const network = m.network_slug || "unknown network";
  const tx = m.transaction || {};
  const hash = tx.txHash || tx.hash || "";
  const ledger = tx.ledger || (m.ledger && m.ledger.sequence) || "?";
  const closedAt = Number(tx.createdAt) > 0 ? new Date(Number(tx.createdAt) * 1000).toISOString() : "unknown";
  const explorerNet = /mainnet|public|pubnet/i.test(network) ? "public" : "testnet";
  const explorer = hash ? `https://stellar.expert/explorer/${explorerNet}/tx/${hash}` : "";
  const onArgs = m.matched_on_args || {};
  const events = Array.isArray(onArgs.events) ? onArgs.events : [];
  const functions = Array.isArray(onArgs.functions) ? onArgs.functions : [];
  const matchedNames = [...functions.map((f) => `${nameOf(f.signature)}()`), ...events.map((e) => nameOf(e.signature))];
  const what = matchedNames.length > 0 ? [...new Set(matchedNames)].join(", ") : "a match";

  const lines = [
    `The OpenZeppelin Monitor on the second watcher matched **${monitorName}** on **${network}**.`,
    "",
    `- transaction: ${code(hash)}${explorer ? ` (${explorer})` : ""}`,
    `- ledger: ${ledger}, closed ${closedAt}`,
    `- status: ${tx.status || "unknown"}${tx.feeBump ? ", fee bump" : ""}`,
  ];
  for (const f of functions) lines.push(`- function ${code(f.signature)}: ${describeParams(f)}`);
  for (const e of events) lines.push(`- event ${code(e.signature)}: ${describeParams(e)}`);
  lines.push("", hintFor(monitorName), "", "Runbook: ops/monitor/README.md");

  return {
    label,
    title: `${monitorName}: ${what} in ledger ${ledger} (tx ${String(hash).slice(0, 12)})`.slice(0, 200),
    body: lines.join("\n"),
    // One page per transaction per monitor: a second match on the same transaction comments nothing new.
    fingerprint: `${monitorName}|${hash}`,
  };
}

async function main() {
  const raw = await readStdin();
  const input = JSON.parse(raw);
  const page = buildPage(input);
  if (process.env.LUMENIA_PAGE_DRY_RUN === "1") {
    process.stdout.write(`[dry run] label ${page.label}\n[dry run] title ${page.title}\n[dry run] fingerprint ${page.fingerprint}\n${page.body}\n`);
    return 0;
  }
  const home = process.env.LUMENIA_HOME || "/opt/lumenia-monitor";
  const runner = path.join(home, "repo", "ops", "monitor", "second-watcher", "run.sh");
  const r = spawnSync(
    runner,
    [
      "page",
      "--label", page.label,
      "--title", page.title,
      "--fingerprint", page.fingerprint,
      "--env-file", path.join(home, "etc", "pager.env"),
      "--state-dir", path.join(home, "state"),
    ],
    { input: page.body, encoding: "utf8", timeout: 140000, maxBuffer: 1 << 20 },
  );
  if (r.error) {
    process.stderr.write(`github_issue.js: could not run the page CLI: ${r.error.message}\n`);
    return 1;
  }
  if (r.stdout) process.stdout.write(r.stdout);
  if (r.status !== 0) {
    process.stderr.write(`github_issue.js: the page CLI exited ${r.status}: ${(r.stderr || "").trim().slice(0, 500)}\n`);
    return 1;
  }
  return 0;
}

main().then(
  (codeOut) => process.exit(codeOut),
  (e) => {
    process.stderr.write(`github_issue.js: ${e && e.message ? e.message : String(e)}\n`);
    process.exit(1);
  },
);
