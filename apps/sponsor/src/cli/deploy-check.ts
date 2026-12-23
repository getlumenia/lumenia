/**
 * After `wrangler deploy`, check the live Worker (lib/deploy-check.ts) and wait for the watchdog's
 * first full run and the first return run on the new version; append the result to
 * evidence/sow3/deploy-check.md.
 *
 *   pnpm -C apps/sponsor deploy-check --network testnet --since 2026-12-11T19:30:00Z --write
 *   pnpm -C apps/sponsor deploy-check --network mainnet --version <id from wrangler> --signer env --write
 *
 * --since defaults to the version's own upload time; --timeout-min to 35. The commit the version names (its
 * tag) has to expect the code the escrow runs: a deploy of the old pin is not the re-pin it was meant to be.
 */
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatChecks, versionUrl, waitForDeploy, type DeployExpectations, type HealthSnapshot } from "../lib/deploy-check.js";
import { defaultSorobanRpc } from "../lib/config.js";
import { SPONSOR_URL, argFail, argValue, networkArg, runningCode, wranglerVars } from "./deployment.js";

const CLI = "deploy-check";
const network = networkArg(CLI);
const base = SPONSOR_URL[network].replace(/\/$/, "");
const signer = argValue("--signer");
if (signer && signer !== "env" && signer !== "kms") argFail(CLI, "--signer is env or kms");
const timeoutMin = Number(argValue("--timeout-min") ?? "35");
if (!Number.isFinite(timeoutMin) || timeoutMin <= 0 || timeoutMin > 120) argFail(CLI, "--timeout-min is 1 to 120");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const LOG = resolve(ROOT, "evidence/sow3/deploy-check.md");

async function read(): Promise<HealthSnapshot | null> {
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    return (await r.json()) as HealthSnapshot;
  } catch {
    return null;
  }
}

/** Ask up to three times: one lost answer is not an answer. */
async function twiceMore<T>(ask: () => Promise<T | null>): Promise<T | null> {
  for (let n = 0; ; n++) {
    const got = await ask();
    if (got !== null || n === 2) return got;
    await new Promise((ok) => setTimeout(ok, 3_000));
  }
}

/** The code settings of the commit a version names, or null when this checkout does not know that commit. */
function settingsAt(commit: string | null | undefined): Record<string, string> | null {
  if (!commit || !/^[0-9a-f]{7,40}$/.test(commit)) return null;
  try {
    return wranglerVars(network, execFileSync("git", ["-C", ROOT, "show", `${commit}:apps/sponsor/wrangler.toml`], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }));
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const first = await twiceMore(read);
  const sinceArg = argValue("--since");
  const since = sinceArg ? Date.parse(sinceArg) : first?.version?.timestamp ? Date.parse(first.version.timestamp) : Number.NaN;
  if (!Number.isFinite(since)) argFail(CLI, "no --since and /health reports no version timestamp");
  const running = first?.version?.id;
  const own = running ? await twiceMore(() => fetch(`${versionUrl(base, running)}/health`, { signal: AbortSignal.timeout(10_000) }).then((r) => r.status, () => null)) : null;
  const commit = first?.version?.tag ?? null;
  const settings = settingsAt(commit);
  const escrow = argValue("--contract") ?? first?.contract;
  const e: DeployExpectations = {
    network,
    since,
    versionUrlStatus: own,
    versionId: argValue("--version"),
    account: argValue("--account"),
    contract: argValue("--contract"),
    signerKind: signer as DeployExpectations["signerKind"],
    code: {
      commit: settings ? commit : null,
      expected: settings?.LUMENDROP_WASM_HASH,
      announced: settings?.LUMENDROP_WASM_NEXT,
      running: escrow ? await twiceMore(() => runningCode([defaultSorobanRpc(network)], escrow)) : null,
    },
  };
  console.log(`checking ${base} (deploy ${new Date(since).toISOString()}), waiting up to ${timeoutMin} min for a full watchdog run and a return run`);
  const r = await waitForDeploy(
    { read, now: () => Date.now(), sleep: (ms) => new Promise((ok) => setTimeout(ok, ms)) },
    e,
    { timeoutMs: timeoutMin * 60_000 },
  );
  const table = formatChecks(r.lines);
  console.log(table);
  console.log(r.passed ? `PASS after ${Math.round(r.waitedMs / 1000)} s` : "FAIL");
  if (r.passed) {
    console.log(
      network === "mainnet"
        ? "NEXT (owner, real money): send one $0.10 link from getlumenia.com, claim it in another browser, and note both transaction hashes under this entry."
        : "NEXT: the live claim regression (gh workflow run e2e.yml) and the integration test (pnpm -C apps/sponsor test:integration).",
    );
  }
  if (process.argv.includes("--write")) {
    mkdirSync(dirname(LOG), { recursive: true });
    if (!existsSync(LOG)) writeFileSync(LOG, "# Sponsor deploy checks (SOW 3 D1)\n\nWritten by `pnpm -C apps/sponsor deploy-check` after each deploy: `/health` and one full watchdog run on the new version.\n");
    const v = (await read())?.version?.id ?? "?";
    appendFileSync(LOG, `\n## ${network}, version ${v}, checked ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC: ${r.passed ? "PASS" : "FAIL"}\n\n${table}\n`);
    console.log(`appended to ${LOG}`);
  }
  if (!r.passed) process.exit(1);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
