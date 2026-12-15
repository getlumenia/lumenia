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
 *     --dry-run           print a page instead of sending it, and leave the checkpoint alone
 *     --env-file FILE     the pager's env file, for the one page this sends itself: ledgers nobody can
 *                         answer for any more (a match's page is the trigger's)
 *   ENV
 *     LUMENIA_OZ_TESTNET_RPC_URL, LUMENIA_OZ_MAINNET_RPC_URL   the same endpoints the monitor reads (~/etc/oz.env)
 *
 *   A network is followed when its file is in <oz-dir>/config/networks (install.sh links it there).
 *   The checkpoint in <oz-dir>/data, which oz-liveness.sh watches, moves only when every ledger up to the
 *   newest was asked about, by a node of the right network that is up to date, and nothing waits.
 *
 *   EXIT: 0 every ledger judged, 1 something waits, was lost, could not be asked or could not be told, 2 usage.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { follow, lookOf, readVerdict, rpcAt, type FollowState, type Judge, type MonitorFile } from "../lib/oz-follow.js";
import { startRelay } from "../lib/oz-relay.js";
import { page } from "../lib/github-issue.js";
import { flag, has, pagerSetup, readJsonFile, UsageError, writePrivateJson } from "./watcher-common.js";

const JUDGE_TIMEOUT_MS = 3 * 60_000;
/** The unit is stopped after 20 minutes; what is not judged by then is kept for the next run instead of lost with this one. */
const RUN_MS = 12 * 60_000;
const LOST_LABEL = "oz-monitor-lost";

/** What is kept between two runs: the place, and what was lost and has not reached a person yet. */
interface Kept extends FollowState {
  untold?: string[];
}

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

/** A JSON file, or an error that says which one it is. */
async function json<T>(path: string): Promise<T> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch (e) {
    throw new Error(`${path} cannot be read (${e instanceof SyntaxError ? "not JSON" : ((e as NodeJS.ErrnoException).code ?? "unknown")})`);
  }
}

async function main(argv: string[]): Promise<number> {
  const ozDir = resolve(flag(argv, "oz-dir"));
  const stateDir = resolve(flag(argv, "state-dir"));
  const fromFlag = flag(argv, "from", "");
  const startAt = fromFlag === "" ? undefined : Number(fromFlag);
  if (startAt !== undefined && (!Number.isInteger(startAt) || startAt < 1)) throw new UsageError("--from is a ledger number");
  const networks = (await readdir(join(ozDir, "config/networks"))).flatMap((f) => /^stellar_(\w+)\.json$/.exec(f)?.[1] ?? []);
  if (networks.length === 0) {
    console.log(`[oz-follow] no network is configured in ${join(ozDir, "config/networks")}; nothing to follow`);
    return 0;
  }
  const { pager, memory } = await pagerSetup(argv.includes("--env-file") ? flag(argv, "env-file") : undefined, stateDir);
  const end = Date.now() + RUN_MS;
  let fine = true;
  for (const network of networks.sort()) {
    try {
      const r = await one(network);
      if (!r) fine = false;
    } catch (e) {
      // The place is kept as it was: the next run asks the same question again. One network never stops the other.
      fine = false;
      console.error(`[oz-follow] ${network}: ${e instanceof Error ? e.message : String(e)}; the next run asks again`);
    }
  }
  return fine ? 0 : 1;

  async function one(network: string): Promise<boolean> {
    const url = process.env[rpcVariable(network)];
    if (!url) throw new Error(`${rpcVariable(network)} is not set (~/etc/oz.env)`);
    const files = (await readdir(join(ozDir, "config/monitors"))).filter((f) => f.endsWith(`_${network}.json`)).sort();
    const looks = await Promise.all(files.map(async (f) => lookOf(f, await json<MonitorFile>(join(ozDir, "config/monitors", f)))));
    const rpc = rpcAt(url);
    const { network_passphrase: wanted } = await json<{ network_passphrase?: string }>(join(ozDir, "config/networks", `stellar_${network}.json`));
    const { passphrase } = await rpc<{ passphrase?: string }>("getNetwork");
    if (!wanted || passphrase !== wanted) throw new Error(`the RPC in ${rpcVariable(network)} serves another network ("${passphrase ?? "?"}")`);

    const statePath = join(stateDir, `oz-follow-${network}.json`);
    const before = await readJsonFile<Kept>(statePath).catch(() => {
      throw new Error(`${statePath} is damaged: look at it, then delete it to start at the newest ledger`);
    });
    const relay = await startRelay(url); // the monitor cannot read today's answers by itself (lib/oz-relay.ts)
    try {
      const r = await follow(rpc, looks, before, monitor(ozDir, network, relay.url, has(argv, "dry-run")), Date.now(), { startAt, timeUp: () => Date.now() > end });
      for (const j of r.judged) {
        console.log(`[oz-follow] ${network}: ledger ${j.ledger}, ${basename(j.file, `_${network}.json`)}: ${j.ok ? `${j.matches} match${j.matches === 1 ? "" : "es"}` : `WAITS, ${j.why} (try ${j.tries + 1})`}`);
      }
      const rules = (file: string): string => basename(file, `_${network}.json`);
      const untold = [...(before?.untold ?? [])];
      for (const l of r.lost) untold.push(`${rules(l.file)} was never tried on ledgers ${l.from} to ${l.to}`);
      for (const t of r.gone) untold.push(`${rules(t.file)} could not be tried on ledger ${t.ledger} before the RPC dropped it`);
      const told = untold.length === 0 || (await tellLost(network, untold));
      await writePrivateJson(statePath, { ...r.state, ...(told ? {} : { untold }) });
      if (r.caughtUp && !has(argv, "dry-run")) {
        await mkdir(join(ozDir, "data"), { recursive: true });
        await writeFile(join(ozDir, "data", `stellar_${network}_last_block.txt`), String(r.latest));
      }
      console.log(`[oz-follow] ${network}: looked through ledger ${r.state.last} of ${r.latest}, ${r.judged.length} judged, ${r.state.waiting.length} waiting${r.why ? `; ${r.why}` : ""}`);
      return r.caughtUp && told;
    } finally {
      await relay.close();
    }
  }

  /** To a person, until it has arrived once: what the rules were never tried on and now never can be. */
  async function tellLost(network: string, parts: string[]): Promise<boolean> {
    console.error(`[oz-follow] ${network}: ${parts.join("; ")}`);
    if (!pager || has(argv, "dry-run")) return false;
    const body = `The OpenZeppelin Monitor rules on the second watcher were not tried on every ledger of **${network}**. The RPC keeps about seven days, and these are gone:\n\n${parts.map((p) => `- ${p}`).join("\n")}\n\nLook at the escrow's and the sponsor's transactions of that time by hand, and at what the sponsor Worker's own watchdog mailed.\n\nRunbook: ops/monitor/second-watcher/README.md`;
    try {
      await page(pager, { label: LOST_LABEL, title: `OpenZeppelin Monitor rules missed ledgers on ${network}`, body, fingerprint: `lost:${network}:${parts.join(";")}`, labelDescription: "Ledgers the second watcher's rules were never tried on" }, memory);
      return true;
    } catch (e) {
      console.error(`[oz-follow] ${network}: the pager failed: ${e instanceof Error ? e.message : String(e)}; the next run tells it again`);
      return false;
    }
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[oz-follow] ${e instanceof UsageError ? "usage: " : ""}${e instanceof Error ? e.message : String(e)}`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
