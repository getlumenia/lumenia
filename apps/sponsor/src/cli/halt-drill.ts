/**
 * Run the halt drill (lib/halt-drill.ts) against a live sponsor Worker and append the timings to
 * evidence/sow3/halt-drill.md.
 *
 *   pnpm -C apps/sponsor halt-drill --network testnet --env-file .dev.vars
 *   pnpm -C apps/sponsor halt-drill --network mainnet --env-file .dev.vars.mainnet --yes-halt-mainnet
 *
 * The env file supplies KV_REST_API_URL and KV_REST_API_TOKEN (or the UPSTASH_ names): the store
 * the Worker reads its halt from. Its values are loaded into this process only and never printed.
 * Mainnet needs the explicit flag: the drill stops every value route there for the few seconds it
 * runs, which is the point, and has to be a decision.
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { clearHalt, setHalt } from "../lib/kill-switch.js";
import { formatDrill, runHaltDrill, type HealthHalt } from "../lib/halt-drill.js";
import { SPONSOR_URL, argFail, argValue, networkArg } from "./deployment.js";
import { loadStoreEnv, storeFromEnv } from "./store-env.js";

const CLI = "halt-drill";
const network = networkArg(CLI);
const envFile = argValue("--env-file");
if (network === "mainnet" && !process.argv.includes("--yes-halt-mainnet")) {
  argFail(CLI, "mainnet stops every value route while the drill runs: add --yes-halt-mainnet to mean it");
}
loadStoreEnv(envFile);
if (!storeFromEnv()) argFail(CLI, "no store configured: pass --env-file with KV_REST_API_URL and KV_REST_API_TOKEN");

const base = SPONSOR_URL[network];
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const LOG = resolve(ROOT, "evidence/sow3/halt-drill.md");

async function health(): Promise<(HealthHalt & { version: string | null }) | null> {
  try {
    const r = await fetch(`${base}/health`, { signal: AbortSignal.timeout(10_000) });
    if (!r.ok) return null;
    const d = (await r.json()) as { halt?: HealthHalt; version?: { id?: string } };
    if (!d.halt) return null;
    return { halted: d.halt.halted === true, source: d.halt.source ?? null, reason: d.halt.reason ?? null, version: d.version?.id ?? null };
  } catch {
    return null;
  }
}

async function main(): Promise<void> {
  const reason = `halt drill (SOW 3 D1) ${new Date().toISOString()}`;
  const start = await health();
  console.log(`halt drill on ${network}: ${base}${start?.version ? ` (version ${start.version})` : ""}`);
  const result = await runHaltDrill(
    {
      probe: async (route) => {
        const r = await fetch(`${base}${route}`, { method: "GET", signal: AbortSignal.timeout(10_000) });
        return { status: r.status, body: await r.text() };
      },
      health,
      setHalt: async (why) => {
        if (!(await setHalt(network, why))) throw new Error("the store did not take the halt");
      },
      clearHalt: async () => {
        if (!(await clearHalt(network))) throw new Error("the store did not take the resume");
      },
      now: () => Date.now(),
      sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    },
    { reason },
  );
  const text = formatDrill(network, base, start?.version ?? null, result);
  mkdirSync(dirname(LOG), { recursive: true });
  if (!existsSync(LOG)) writeFileSync(LOG, "# Halt drills (SOW 3 D1)\n\nWritten by `apps/sponsor/src/cli/halt-drill.ts` (lib/halt-drill.ts).\n\n");
  appendFileSync(LOG, `${text}\n`);
  console.log(`\n${text}`);
  if (!result.ok) process.exit(1);
}

main().catch((e) => {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
});
