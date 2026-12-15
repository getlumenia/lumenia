/**
 * THE SECOND WATCHER'S OPENZEPPELIN MONITOR, one run (SOW 3 D3). Asks each network which ledgers the
 * rules in ops/monitor could match since the last run, and lets the monitor judge those and no others
 * (lib/oz-follow.ts says why). Run every 5 minutes by lumenia-oz-follow.timer
 * (ops/monitor/second-watcher/).
 *
 *   RUN: run.sh oz-follow --oz-dir ~/oz --state-dir ~/state
 *
 *   FLAGS
 *     --oz-dir DIR        the monitor's folder: bin/, config/ (networks, monitors, triggers), data/
 *     --state-dir DIR     where each network's place is kept (oz-follow-<network>.json)
 *     --from LEDGER       where a network's FIRST run starts (default: the newest ledger)
 *     --dry-run           print a page instead of sending it
 *   ENV
 *     LUMENIA_OZ_TESTNET_RPC_URL, LUMENIA_OZ_MAINNET_RPC_URL   the same endpoints the monitor reads (~/etc/oz.env)
 *
 *   A network is followed when its file is in <oz-dir>/config/networks (install.sh links it there).
 *   The checkpoint in <oz-dir>/data, which oz-liveness.sh watches, moves only when nothing waits.
 *
 *   EXIT: 0 every ledger judged, 1 something waits for the next run, 2 usage.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { follow, lookOf, readVerdict, rpcAt, type FollowState, type Judge, type MonitorFile } from "../lib/oz-follow.js";
import { startRelay } from "../lib/oz-relay.js";
import { flag, has, readJsonFile, UsageError, writePrivateJson } from "./watcher-common.js";

const JUDGE_TIMEOUT_MS = 3 * 60_000;

/** The variable the monitor's network file reads its endpoint from (ops/monitor/networks). */
const rpcVariable = (network: string): string => `LUMENIA_OZ_${network.toUpperCase()}_RPC_URL`;

/** The monitor on one ledger. Its output is read here and only its verdict is printed: it may name the RPC address. */
function monitor(ozDir: string, network: string, rpcUrl: string, dryRun: boolean): Judge {
  return (file, ledger) =>
    new Promise((done) => {
      const child = spawn(join(ozDir, "bin/openzeppelin-monitor"), ["--monitor-path", `config/monitors/${file}`, "--network", `stellar_${network}`, "--block", String(ledger)], {
        cwd: ozDir,
        env: { ...process.env, RUST_LOG: "info", [rpcVariable(network)]: rpcUrl, ...(dryRun ? { LUMENIA_PAGE_DRY_RUN: "1" } : {}) },
        stdio: ["ignore", "pipe", "pipe"],
        timeout: JUDGE_TIMEOUT_MS,
      });
      let out = "";
      for (const stream of [child.stdout, child.stderr]) {
        stream.setEncoding("utf8");
        stream.on("data", (chunk: string) => {
          out = (out + chunk).slice(-2_000_000);
        });
      }
      child.on("error", (e) => done({ ok: false, matches: 0, why: `the monitor did not start (${(e as NodeJS.ErrnoException).code ?? "unknown"})` }));
      child.on("close", (code) => done(readVerdict(code, out)));
    });
}

async function main(argv: string[]): Promise<number> {
  const ozDir = resolve(flag(argv, "oz-dir"));
  const stateDir = resolve(flag(argv, "state-dir"));
  const fromFlag = flag(argv, "from", "");
  const from = fromFlag === "" ? undefined : Number(fromFlag);
  if (from !== undefined && (!Number.isInteger(from) || from < 1)) throw new UsageError("--from is a ledger number");
  const networks = (await readdir(join(ozDir, "config/networks"))).flatMap((f) => /^stellar_(\w+)\.json$/.exec(f)?.[1] ?? []);
  if (networks.length === 0) {
    console.log(`[oz-follow] no network is configured in ${join(ozDir, "config/networks")}; nothing to follow`);
    return 0;
  }
  let waits = false;
  for (const network of networks.sort()) {
    const url = process.env[rpcVariable(network)];
    if (!url) throw new UsageError(`${rpcVariable(network)} is not set (~/etc/oz.env)`);
    const files = (await readdir(join(ozDir, "config/monitors"))).filter((f) => f.endsWith(`_${network}.json`)).sort();
    const looks = await Promise.all(files.map(async (f) => lookOf(f, JSON.parse(await readFile(join(ozDir, "config/monitors", f), "utf8")) as MonitorFile)));
    const statePath = join(stateDir, `oz-follow-${network}.json`);
    const before = await readJsonFile<FollowState>(statePath);
    const relay = await startRelay(url); // the monitor cannot read today's answers by itself (lib/oz-relay.ts)
    try {
      const r = await follow(rpcAt(url), looks, before, monitor(ozDir, network, relay.url, has(argv, "dry-run")), Date.now(), from);
      for (const j of r.judged) {
        const what = basename(j.file, `_${network}.json`);
        console.log(`[oz-follow] ${network}: ledger ${j.ledger}, ${what}: ${j.ok ? `${j.matches} match${j.matches === 1 ? "" : "es"}` : `WAITS, ${j.why} (try ${j.tries + 1})`}`);
      }
      if (r.lost > 0) console.error(`[oz-follow] ${network}: ${r.lost} ledgers are older than what the RPC keeps and were not looked at`);
      await writePrivateJson(statePath, r.state);
      if (r.caughtUp) {
        await mkdir(join(ozDir, "data"), { recursive: true });
        await writeFile(join(ozDir, "data", `stellar_${network}_last_block.txt`), String(r.latest));
      } else waits = true;
      console.log(`[oz-follow] ${network}: looked through ledger ${r.state.last} of ${r.latest}, ${r.judged.length} judged, ${r.state.waiting.length} waiting`);
    } catch (e) {
      // The place is kept as it was: the next run asks the same question again.
      waits = true;
      console.error(`[oz-follow] ${network}: ${e instanceof Error ? e.message : String(e)}; the next run asks again`);
    } finally {
      await relay.close();
    }
  }
  return waits ? 1 : 0;
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[oz-follow] ${e instanceof UsageError ? "usage: " : ""}${e instanceof Error ? e.message : String(e)}`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
