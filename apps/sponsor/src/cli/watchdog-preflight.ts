/**
 * BEFORE `wrangler deploy`: run the watchdog of THIS checkout once against the live network, with
 * the settings wrangler.toml commits for that Worker. It answers what deploy-check can only answer
 * afterwards: what will the first scheduled run of this code raise, and would it halt the sponsor?
 *
 *   pnpm -C apps/sponsor watchdog-preflight --network mainnet
 *
 * READ-ONLY. Store, mail and signer settings are taken out of the environment first and the run is
 * made without `autoHalt` and `heartbeat`, so it writes no halt, no cursor and no stamp, sends no
 * mail and signs nothing. What lives in the store (the fee counter, the parked returns) or in a Worker
 * secret (the channel accounts, the mail settings) therefore reads as empty, and "cannot deliver alerts"
 * is not counted: /health reports the mail settings.
 *
 * Exit 0: every check completed and nothing would page or halt. Exit 1 otherwise.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { loadConfig } from "../lib/config.js";
import { isAutoHaltTripwire, runWatchdog } from "../lib/watchdog.js";
import { networkArg, readDeployment, wranglerVars } from "./deployment.js";

const CLI = "watchdog-preflight";
const NOT_COUNTED = "Watchdog cannot deliver alerts";

async function main(): Promise<void> {
  const network = networkArg(CLI);
  const live = await readDeployment(CLI, network);
  for (const name of Object.keys(process.env)) {
    if (/^(KV_|UPSTASH_|RESEND_|ALERT_|FEEDBACK_|KMS_|AWS_|SPONSOR_|CHANNEL_|LUMENDROP_|NEAR_)/.test(name)) delete process.env[name];
  }
  Object.assign(process.env, wranglerVars(network));
  // The config wants a signer. This key is made here, signs nothing and is forgotten.
  process.env.SPONSOR_SECRET = Keypair.random().secret();
  const config = loadConfig();
  if (config.lumendropContract !== live.contract) {
    console.log(`note: wrangler.toml names the escrow ${config.lumendropContract}, the live Worker runs ${live.contract}`);
  }

  const { alerts, checked } = await runWatchdog(config, live.feeAccount, {});
  const halts = alerts.filter((a) => isAutoHaltTripwire(a.title));
  const pages = alerts.filter((a) => a.severity !== "info" && a.title !== NOT_COUNTED);
  const incomplete = pages.filter((a) => a.title.startsWith("Watchdog check failed"));
  console.log(`\n${network}: sponsor ${live.feeAccount}, escrow ${live.contract}`);
  console.log(`checks completed (${checked.length}): ${checked.join(", ")}`);
  console.log(`would page: ${pages.length ? pages.map((a) => a.title).join("; ") : "nothing"}`);
  console.log(`would halt the sponsor: ${halts.length ? `YES (${halts.map((a) => a.title).join("; ")})` : "no"}`);
  if (incomplete.length) console.log("a check did not complete: run this again before reading the result as clean");
  process.exit(pages.length || halts.length ? 1 : 0);
}

main().catch((e: unknown) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
