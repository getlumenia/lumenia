/**
 * BEFORE `wrangler deploy`: run the watchdog of THIS checkout once against the live network, with
 * the settings wrangler.toml commits for that Worker. It answers what deploy-check can only answer
 * afterwards: what will the first scheduled run of this code raise, would it halt the sponsor, and is this
 * the checkout to deploy? The last line is the answer (lib/deploy-check.ts, `deployVerdict`).
 *
 *   pnpm -C apps/sponsor watchdog-preflight --network mainnet
 *
 * READ-ONLY. Store, mail and signer settings are taken out of the environment first and the run is
 * made without `autoHalt` and `heartbeat`, so it writes no halt, no cursor and no stamp, sends no
 * mail and signs nothing. What lives in the store (the fee counter, the parked returns) or in a Worker
 * secret (the channel accounts, the mail settings) therefore reads as empty, and "cannot deliver alerts"
 * is not counted: /health reports the mail settings.
 *
 * Exit 0: deploy it. What would page is listed, and does not change that: an install pages by itself. Exit 1:
 * it would halt the sponsor, or that could not be found out, or it expects code the escrow no longer runs.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { loadConfig } from "../lib/config.js";
import { deployVerdict } from "../lib/deploy-check.js";
import { isAutoHaltTripwire, runWatchdog, WASM_UNCONFIRMED_TITLE } from "../lib/watchdog.js";
import { networkArg, readDeployment, runningCode, wranglerVars } from "./deployment.js";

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
  const halts = alerts.filter((a) => isAutoHaltTripwire(a.title)).map((a) => a.title);
  const pages = alerts.filter((a) => a.severity !== "info" && a.title !== NOT_COUNTED);
  const incomplete = pages.filter((a) => a.title.startsWith("Watchdog check failed"));
  const expected = process.env.LUMENDROP_WASM_HASH;
  const announced = process.env.LUMENDROP_WASM_NEXT;
  const running = await runningCode([config.sorobanRpcUrl, ...(config.sorobanRpcFallbackUrls ?? [])], live.contract);
  const verdict = deployVerdict({ expected, announced, running, checked, halts, unconfirmed: alerts.some((a) => a.title === WASM_UNCONFIRMED_TITLE) });
  console.log(`\n${network}: sponsor ${live.feeAccount}, escrow ${live.contract}`);
  console.log(`this checkout expects ${expected || "nothing"}\n        and announces ${announced || "nothing"}\n     the escrow runs ${running ?? "code that could not be read"}`);
  console.log(`checks completed (${checked.length}): ${checked.join(", ")}`);
  console.log(`would page: ${pages.length ? pages.map((a) => a.title).join("; ") : "nothing"}`);
  if (incomplete.length) console.log("a check did not complete: what it would page is not in this list");
  console.log(`would halt the sponsor: ${verdict.halt === "yes" ? "YES" : verdict.halt}`);
  console.log(`DEPLOY THIS CHECKOUT: ${verdict.deploy ? "yes" : "NO"}, ${verdict.why}`);
  process.exit(verdict.deploy ? 0 : 1);
}

main().catch((e: unknown) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
