/**
 * THE CANARY'S RECORD, read from its log (SOW 3 D3). See lib/canary-report.ts.
 *
 *   pnpm -C apps/sponsor canary-report --network mainnet --log FILE [--days 7] [--write]
 *
 *   FLAGS
 *     --network testnet|mainnet  required: the runs of this network are read, every other line is counted and left
 *     --log FILE                 the canary's log, one JSON line per run. On the watcher's host it is
 *                                ~/state/canary-<network>.jsonl; it holds no secret, so it may be copied here first
 *     --days N                   the consecutive days the evidence needs (default 7)
 *     --write                    write evidence/sow3/canary-<network>.md, replaced on every run (it is read from the whole log)
 *
 *   EXIT: 0 that many consecutive days count (the heading says whether a run in them did not pass),
 *   1 not yet, 2 usage.
 *
 * Read-only: no key, no network.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { canaryReport, formatCanaryReport } from "../lib/canary-report.js";
import { argFail, argValue, networkArg } from "./deployment.js";

const CLI = "canary-report";
const network = networkArg(CLI);
const log = argValue("--log") ?? argFail(CLI, "--log FILE is required");
const days = Number(argValue("--days") ?? "7");
if (!Number.isInteger(days) || days < 1) argFail(CLI, "--days takes a whole number of days");

const lines: unknown[] = [];
for (const line of readFileSync(resolve(log), "utf8").split("\n")) {
  if (!line.trim()) continue;
  try {
    lines.push(JSON.parse(line));
  } catch {
    lines.push(null); // counted as ignored
  }
}
const r = canaryReport(lines, network, { days });
const block = formatCanaryReport(r, new Date().toISOString().slice(0, 16).replace("T", " ") + " UTC");
console.log(block);
if (r.ignored) console.log(`(${r.ignored} lines were not runs of ${network} and were left out)`);
if (process.argv.includes("--write")) {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
  const file = resolve(root, `evidence/sow3/canary-${network}.md`);
  writeFileSync(file, `# The canary on ${network} (SOW 3 D3)\n\nWritten by \`pnpm -C apps/sponsor canary-report --network ${network} --log ... --write\` from the canary's own log. One cent by link between two accounts of our own, twice a day, through the public routes.\n\n${block}`);
  console.log(`written: ${file}`);
}
process.exit(r.window !== null && r.window.days >= days ? 0 : 1);
