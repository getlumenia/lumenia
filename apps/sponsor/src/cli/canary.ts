/**
 * THE CANARY, one run (SOW 3 D3 (a)). See lib/canary.ts for what a run does and
 * ops/monitor/second-watcher/README.md for the one-time setup and the twice-daily timer.
 *
 *   RUN (testnet):
 *     pnpm --filter @lumenia/sponsor canary -- --network testnet \
 *       --key-a .canary/canary-testnet-a.secret --key-b .canary/canary-testnet-b.secret --no-page
 *
 *   FLAGS
 *     --network testnet|mainnet   required; mainnet moves real money (one cent, back and forth)
 *     --key-a FILE --key-b FILE   the two accounts' secret keys, one per file, chmod 600
 *     --state FILE                default <dir of key-a>/canary-<network>-state.json (0600; holds a pending link's key)
 *     --log FILE                  default <dir of key-a>/canary-<network>.jsonl (one JSON line per run, no secrets)
 *     --sponsor URL --rpc URL --horizon URL --contract C...   override the network's defaults
 *     --env-file FILE             the pager's env file (LUMENIA_PAGER_TOKEN, LUMENIA_PAGER_REPO), chmod 600
 *     --state-dir DIR             where the pager remembers its last page (default: the state file's dir)
 *     --no-page                   never touch GitHub (a laptop run)
 *
 *   EXIT: 0 passed (or skipped: the sponsor is halted), 1 failed (and paged, unless --no-page), 2 usage,
 *         3 the pager failed, whatever the run did (lib/canary.ts canaryExitCode).
 */
import { dirname, join, resolve as resolvePath } from "node:path";
import { Keypair, rpc } from "@stellar/stellar-sdk";
import { CANARY_NETWORKS, canaryExitCode, describeResult, runCanary, type CanaryNetworkId, type CanaryState } from "../lib/canary.js";
import { page, resolve } from "../lib/github-issue.js";
import { appendLine, flag, has, pagerSetup, readJsonFile, readKeyFile, sleep, UsageError, writePrivateJson } from "./watcher-common.js";

async function main(argv: string[]): Promise<number> {
  const netId = flag(argv, "network") as CanaryNetworkId;
  if (netId !== "testnet" && netId !== "mainnet") throw new UsageError("--network must be testnet or mainnet");
  const keyA = resolvePath(flag(argv, "key-a"));
  const keyB = resolvePath(flag(argv, "key-b"));
  const a = await readKeyFile(keyA);
  const b = await readKeyFile(keyB);
  if (a.publicKey() === b.publicKey()) throw new UsageError("--key-a and --key-b are the same account");
  const statePath = resolvePath(flag(argv, "state", join(dirname(keyA), `canary-${netId}-state.json`)));
  const logPath = resolvePath(flag(argv, "log", join(dirname(keyA), `canary-${netId}.jsonl`)));
  const base = CANARY_NETWORKS[netId];
  const network = {
    ...base,
    sponsorUrl: flag(argv, "sponsor", base.sponsorUrl),
    rpcUrl: flag(argv, "rpc", base.rpcUrl),
    horizonUrl: flag(argv, "horizon", base.horizonUrl),
    contract: flag(argv, "contract", base.contract),
  };
  const noPage = has(argv, "no-page");
  const { pager, memory } = await pagerSetup(argv.includes("--env-file") ? flag(argv, "env-file") : undefined, resolvePath(flag(argv, "state-dir", dirname(statePath))));
  if (!noPage && !pager) console.warn("[canary] no LUMENIA_PAGER_TOKEN configured: a failure will not page (pass --no-page to silence this)");

  console.log(`[canary] ${netId}: A ${a.publicKey()}  B ${b.publicKey()}  sponsor ${network.sponsorUrl}`);
  const server = new rpc.Server(network.rpcUrl);
  const result = await runCanary(
    { network, a, b },
    {
      rpc: server,
      fetch,
      now: () => Date.now(),
      sleep,
      newLinkKey: () => Keypair.random(),
      linkKeyFromSecret: (s) => Keypair.fromSecret(s),
      loadState: () => readJsonFile<CanaryState>(statePath),
      saveState: (s) => writePrivateJson(statePath, s),
      progress: (m) => console.log(`[canary] ${m}`),
    },
  );
  console.log(`[canary] ${describeResult(result)}`);
  await appendLine(logPath, { kind: "canary", ...result });

  if (noPage || !pager) return canaryExitCode(result.outcome, false);
  const label = `canary-${netId}`;
  try {
    if (result.outcome === "failed") {
      const out = await page(pager, {
        label,
        title: `Canary failed on ${netId}: ${result.failure?.replaceAll("_", " ")}`,
        fingerprint: result.failure ?? "failed",
        labelDescription: `The ${netId} canary (one cent by link, twice a day) failed`,
        body: [
          `The ${netId} canary failed at ${result.at} (sponsor version ${result.sponsorVersion ?? "unknown"}).`,
          "",
          `- failure: \`${result.failure}\``,
          `- detail: ${result.error}`,
          result.direction ? `- direction: ${result.direction} (${result.from} to ${result.to})` : "",
          result.linkHex ? `- link: \`${result.linkHex}\`` : "",
          result.depositHash ? `- deposit: \`${result.depositHash}\`` : "",
          "",
          "A link left in the escrow is finished by the next run. Runbook: `ops/monitor/second-watcher/README.md` (canary). This issue closes itself when a run passes.",
        ]
          .filter((l) => l !== "")
          .join("\n"),
      }, memory);
      console.log(`[canary] page: ${out.action} ${out.issues.join(",")}`);
    } else if (result.outcome === "ok") {
      const out = await resolve(pager, label, `The ${netId} canary passed again at ${result.at}: funded to claimed in ${result.fundToClaimSeconds} s (deposit \`${result.depositHash ?? "?"}\`, claim \`${result.claimHash ?? "?"}\`).`, memory);
      if (out.action === "closed") console.log(`[canary] closed ${out.issues.join(",")}`);
    }
  } catch (e) {
    console.error(`[canary] the pager failed: ${e instanceof Error ? e.message : String(e)}`);
    return canaryExitCode(result.outcome, true);
  }
  return canaryExitCode(result.outcome, false);
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[canary] ${e instanceof UsageError ? "usage: " : ""}${e instanceof Error ? e.message : String(e)}`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
