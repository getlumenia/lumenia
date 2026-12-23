/**
 * return-backfill: list the open links deposited BEFORE the return index existed (SOW 3 D2), so the
 * sweep sends them home once LumenDrop 0.4.0 is installed on that network. Run it right after the
 * install; running it again is harmless (rows are written ZADD NX, and a listed link is left alone).
 *
 * How it finds them (lib/return-backfill.ts): every relayed deposit is a fee-bump the sponsor ACCOUNT
 * paid for, so Horizon's history of that account, and of the ones it was before (cli/deployment.ts),
 * holds them all. Each candidate is read from the
 * escrow (a read-only simulation) and only a link the escrow still holds unclaimed is listed, at the
 * expiry the escrow stores.
 *
 *   DRY RUN (the default; read-only, no keys; reads the index too when the store env is set):
 *     pnpm --filter @lumenia/sponsor return-backfill -- --network testnet
 *   APPLY (writes the index; needs that deployment's store, from a file or from the env):
 *     pnpm -C apps/sponsor return-backfill --network mainnet --store .dev.vars --apply
 *
 *   --store FILE         the store's address and token (KV_REST_API_URL / _TOKEN or the UPSTASH_ pair);
 *                        nothing else in the file is read, and nothing in it is printed
 *   --since YYYY-MM-DD   stop paging at transactions older than this (default: the whole history)
 *   --max-pages N        Horizon pages of 200, newest first (default 250, so 50,000 transactions)
 *   --fee-account G...   the one account whose history is read (default: the sponsor account /health
 *                        names, and the earlier ones)
 *   --contract C...      the escrow (default: the one /health names)
 *   --sponsor-url URL    the deployment asked for those defaults
 *
 * It never signs, never submits, and prints no secret. With --apply and no store configured it stops
 * before writing anything.
 */
import { Horizon, rpc } from "@stellar/stellar-sdk";
import { defaultHorizon, defaultSorobanRpc, makeConfig } from "../lib/config.js";
import { kvConfigFromEnv } from "../lib/rate-limit.js";
import { backfill, type BackfillAction } from "../lib/return-backfill.js";
import { lookupLink, recordLink } from "../lib/return-index.js";
import { readLinkState } from "../lib/v2-return.js";
import { argFail, argValue, historyArgs, networkArg, readDeployment, relayedTransactions } from "./deployment.js";
import { loadStoreEnv, storeFileArg } from "./store-env.js";

const CLI = "return-backfill";

async function main(): Promise<void> {
  const network = networkArg(CLI);
  const apply = process.argv.includes("--apply");
  loadStoreEnv(storeFileArg());
  const { sinceMs, since, maxPages } = historyArgs(CLI);
  const dep = await readDeployment(CLI, network, { sponsorUrl: argValue("--sponsor-url"), contract: argValue("--contract"), feeAccount: argValue("--fee-account") });
  if (apply && !kvConfigFromEnv()) argFail(CLI, "--apply needs this deployment's store: --store FILE, or KV_REST_API_URL and KV_REST_API_TOKEN in the env");

  const config = makeConfig({
    network,
    sponsorSecret: "",
    sponsorAccountId: dep.feeAccount,
    usdcIssuer: dep.usdcIssuer ?? dep.feeAccount,
    lumendropContract: dep.contract,
    sorobanRpcUrl: defaultSorobanRpc(network),
  });
  const scope = { network, contract: dep.contract };
  const horizon = new Horizon.Server(defaultHorizon(network));
  const server = new rpc.Server(config.sorobanRpcUrl);

  console.log(`${CLI} ${apply ? "APPLY" : "dry run"}: ${network}, escrow ${dep.contract}`);
  console.log(`  reading the history of ${dep.feeAccounts.join(" and ")} (newest first, up to ${maxPages} pages${since ? `, back to ${since}` : ""})`);
  console.log(`  index store: ${kvConfigFromEnv() ? "configured" : "not configured (nothing is read from or written to it)"}`);

  const result = await backfill(
    {
      transactions: () => relayedTransactions(horizon, dep.feeAccounts, { sinceMs, maxPages, log: (l) => console.log(l) }),
      read: (link) => readLinkState(server, config, link),
      lookup: (link) => lookupLink(scope, link),
      record: (link, expiry) => recordLink(scope, link, expiry),
    },
    dep.contract,
    { apply },
  );

  const counts = new Map<BackfillAction, number>();
  for (const r of result.rows) counts.set(r.action, (counts.get(r.action) ?? 0) + 1);
  console.log(`\n  ${result.scanned} transactions read, ${result.rows.length} deposits into this escrow found`);
  for (const [action, n] of [...counts.entries()].sort()) console.log(`    ${action.padEnd(15)} ${n}`);
  const shown = result.rows.filter((r) => r.action !== "settled" && r.action !== "missing");
  if (shown.length > 0) {
    console.log("\n  link (kind)                 expiry (UTC)          action           tx");
    for (const r of shown.sort((a, b) => a.expiry - b.expiry)) {
      const when = new Date(r.expiry * 1000).toISOString().slice(0, 16).replace("T", " ");
      console.log(`  ${r.linkHex.slice(0, 8)}...${r.linkHex.slice(-6)} (${r.kind})  ${when}      ${r.action.padEnd(15)}  ${r.tx.slice(0, 12)}...${r.detail ? `  ${r.detail}` : ""}`);
    }
  }
  if (!apply && (counts.get("would-list") ?? 0) > 0) console.log("\n  Nothing was written. Run again with --apply (and the store env) to list them.");
  const unread = counts.get("unread") ?? 0;
  if (unread > 0) {
    // Not listed and not known to be settled: a run that leaves one out has not done its work.
    console.log(`\n  NOT COMPLETE: ${unread} could not be read from the escrow, so nothing is known about ${unread === 1 ? "it" : "them"}. Wait half a minute and run this again.`);
    process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
