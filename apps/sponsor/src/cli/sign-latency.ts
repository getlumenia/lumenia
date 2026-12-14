/**
 * Read the recorded signing latency (lib/sign-latency.ts) back from the store, day by day, and with
 * --write append it to evidence/sow3/kms-latency.md: the record SOW 3 D1 asks for before the KMS
 * signer moves from testnet to mainnet.
 *
 *   pnpm -C apps/sponsor sign-latency --network testnet --store .dev.vars
 *   pnpm -C apps/sponsor sign-latency --network testnet --store .dev.vars --kind kms --days 3 --write
 *
 * --kind defaults to both kinds (the hot-key baseline and KMS); --days to 3 (today and the two
 * days before it, UTC).
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { formatBound, readSignLatency, utcDay, type LatencySummary, type SignerKind } from "../lib/sign-latency.js";
import { argFail, argValue, networkArg } from "./deployment.js";
import { loadStoreEnv, storeFileArg, storeFromEnv } from "./store-env.js";

const CLI = "sign-latency";
const network = networkArg(CLI);
loadStoreEnv(storeFileArg());
const store = storeFromEnv();
if (!store) argFail(CLI, "no store configured: pass --store FILE with KV_REST_API_URL and KV_REST_API_TOKEN");
const kindArg = argValue("--kind");
if (kindArg && kindArg !== "env" && kindArg !== "kms") argFail(CLI, "--kind is env or kms");
const kinds: SignerKind[] = kindArg ? [kindArg as SignerKind] : ["env", "kms"];
const days = Number(argValue("--days") ?? "3");
if (!Number.isInteger(days) || days < 1 || days > 30) argFail(CLI, "--days is a whole number from 1 to 30");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const LOG = resolve(ROOT, "evidence/sow3/kms-latency.md");

function row(day: string, kind: SignerKind, s: LatencySummary): string {
  return `| ${day} | ${network} | ${kind} | ${s.n} | ${s.fail} | ${s.meanMs ?? "n/a"} | ${formatBound(s.p50LeMs)} | ${formatBound(s.p95LeMs)} |`;
}

async function main(): Promise<void> {
  const rows: string[] = [];
  const hours: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const day = utcDay(Date.now() - i * 24 * 60 * 60 * 1000);
    for (const kind of kinds) {
      const s = await readSignLatency(store!, network, kind, day);
      if (s === null) argFail(CLI, `the store did not answer for ${day} ${kind}`);
      if (s!.n === 0) continue;
      rows.push(row(day, kind, s!));
      if (s!.hours.length) hours.push(`${day} ${kind}: ${s!.hours.map((h) => `${h.hour}h ${h.n} @ ${h.meanMs} ms`).join(", ")}`);
    }
  }
  const head = "| Day (UTC) | Network | Signer | Signatures | Failed | Mean ms | Median | 95th percentile |\n|---|---|---|---|---|---|---|---|";
  console.log(head);
  for (const r of rows) console.log(r);
  if (rows.length === 0) console.log(`(no signatures recorded on ${network} in the last ${days} day(s))`);
  for (const h of hours) console.log(`  ${h}`);
  if (process.argv.includes("--write")) {
    mkdirSync(dirname(LOG), { recursive: true });
    if (!existsSync(LOG)) {
      writeFileSync(
        LOG,
        "# Sponsor signing latency (SOW 3 D1)\n\nRecorded by `lib/sign-latency.ts` on the live Worker, read back by `pnpm -C apps/sponsor sign-latency`. " +
          "Percentiles are bucket bounds (5, 10, 25, 50, 100, 250, 500, 1000, 2500 ms). On Workers the clock advances only across I/O, so the hot-key signer reads 0 ms; a KMS signature is one HTTPS call, measured end to end.\n",
      );
    }
    appendFileSync(LOG, `\n## Read ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC\n\n${head}\n${rows.join("\n") || "| none | | | | | | | |"}\n${hours.length ? `\nHourly: ${hours.join("; ")}\n` : ""}`);
    console.log(`appended to ${LOG}`);
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
