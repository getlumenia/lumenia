/**
 * The state-expiry keeper's dry run, read-only (lib/expiry-keeper.ts): what each watched entry of the
 * escrow has left, what a keeper run would extend, and what that would cost, simulated against the
 * live network. It signs nothing and sends nothing; the Worker's scheduled run is the one that pays.
 *
 *   pnpm --filter @lumenia/sponsor expiry-keeper --network testnet|mainnet [--contract C...] [--all]
 *
 *   --contract  the escrow (default: the one the network's Worker reports on /health)
 *   --all       price a full extension today, as if every entry below the target were due
 *
 * KEEPER_ACT_DAYS and KEEPER_TARGET_DAYS are read from the environment as the Worker reads them.
 * The month's spend is not read (no store here): the budget line says what the Worker would weigh.
 */
import { USDC_ISSUERS, defaultSorobanRpc, makeConfig } from "../lib/config.js";
import {
  LEDGERS_PER_DAY,
  daysLeft,
  keeperBudgetFromEnv,
  keeperPolicy,
  runKeeper,
  xlm,
  type KeeperOutcome,
} from "../lib/expiry-keeper.js";
import { argValue, networkArg, readDeployment } from "./deployment.js";

const CLI = "expiry-keeper";

const KIND: Record<string, string> = {
  instance: "instance",
  code: "running code",
  "pending-code": "pending code",
  "usdc-balance": "USDC balance",
};

async function main(): Promise<void> {
  const network = networkArg(CLI);
  const everythingDue = process.argv.includes("--all");
  const contractArg = argValue("--contract");
  const deployment = await readDeployment(CLI, network, contractArg ? { contract: contractArg } : {});
  const config = makeConfig({
    network,
    sponsorSecret: "",
    sponsorAccountId: deployment.feeAccount,
    usdcIssuer: deployment.usdcIssuer ?? USDC_ISSUERS[network],
    sorobanRpcUrl: defaultSorobanRpc(network),
    lumendropContract: deployment.contract,
  });
  // No signer and no store: the run stops at the simulation, whatever the budget would say.
  const outcome = await runKeeper(config, { everythingDue, budget: { ...keeperBudgetFromEnv(network), monthlyStroops: 0n } });
  print(outcome, network, deployment.contract);
  if (outcome.status === "failed") process.exit(1);
}

function print(outcome: KeeperOutcome, network: string, contract: string): void {
  console.log(`escrow   ${contract} (${network})`);
  if (outcome.status === "skipped") {
    console.log(`skipped: ${outcome.reason}`);
    return;
  }
  if (outcome.status === "failed" && !outcome.reading) {
    console.log(`FAILED: ${outcome.reason}`);
    return;
  }
  const reading = "reading" in outcome && outcome.reading ? outcome.reading : null;
  const plan = "plan" in outcome && outcome.plan ? outcome.plan : null;
  if (!reading) return;
  const policy = keeperPolicy(reading.maxEntryTtl);
  console.log(`ledger   ${reading.latest} (max time to live ${reading.maxEntryTtl} ledgers, ${Math.round(reading.maxEntryTtl / LEDGERS_PER_DAY)} days)`);
  console.log(
    `policy   act under ${Math.round(policy.actLedgers / LEDGERS_PER_DAY)} days, extend to ${Math.round(policy.targetLedgers / LEDGERS_PER_DAY)} days` +
      (process.argv.includes("--all") ? " (--all: everything below the target counts as due)" : ""),
  );
  if (reading.pending) {
    console.log(`pending  upgrade to ${reading.pending.wasmHash.toString("hex")}, installable from ${new Date(reading.pending.notBefore * 1000).toISOString()}`);
  }
  for (const e of reading.entries) {
    const due = plan?.due.includes(e) ? "DUE" : plan?.extend.includes(e) ? "joins" : "";
    const left = e.liveUntil === null ? "NO LIVE COPY" : `${daysLeft(e, reading.latest)} days (until ledger ${e.liveUntil})`;
    console.log(`  ${KIND[e.kind]!.padEnd(13)} ${e.label.slice(0, 20).padEnd(21)} ${left.padEnd(34)} ${due}`);
  }
  const budget = keeperBudgetFromEnv(network === "mainnet" ? "mainnet" : "testnet");
  console.log(
    `budget   the ${network} Worker's defaults: ${budget.monthlyStroops === 0n ? "no monthly budget (a dry run until KEEPER_MONTHLY_BUDGET_XLM is set)" : `${xlm(budget.monthlyStroops)} XLM a month`}, ` +
      `at most ${xlm(budget.runCapStroops)} XLM an extension`,
  );
  switch (outcome.status) {
    case "nothing":
      console.log("result   nothing is due; a keeper run would do nothing");
      break;
    case "approval-needed":
      console.log(`result   extending ${outcome.plan.extend.length} entr${outcome.plan.extend.length === 1 ? "y" : "ies"} to ${Math.round(outcome.plan.extendTo / LEDGERS_PER_DAY)} days would cost ${xlm(outcome.cost)} XLM (simulated; nothing signed or sent)`);
      break;
    case "failed":
      console.log(`FAILED   ${outcome.reason}`);
      break;
    default:
      console.log(`result   ${outcome.status}`);
  }
}

main().catch((e) => {
  console.error(`${CLI}: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
