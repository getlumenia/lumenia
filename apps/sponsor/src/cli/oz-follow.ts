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
 *     --dry-run           print a page instead of sending it, and write nothing: no place, no checkpoint
 *     --env-file FILE     the pager's env file, for the two pages this sends itself: ledgers nobody can
 *                         answer for any more, and a change of the escrow's code that no rule matched
 *   ENV
 *     LUMENIA_OZ_TESTNET_RPC_URL, LUMENIA_OZ_MAINNET_RPC_URL   the same endpoints the monitor reads (~/etc/oz.env)
 *
 *   A network is followed when its file is in <oz-dir>/config/networks (install.sh links it there).
 *   The checkpoint in <oz-dir>/data, which oz-liveness.sh watches, moves only when every ledger up to the
 *   newest was asked about, by a node of the right network that is up to date, nothing waits, and nothing
 *   is still to be told.
 *
 *   EXIT: 0 every ledger judged, 1 something waits, was lost, could not be asked or could not be told, 2 usage.
 */
import { spawn } from "node:child_process";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { follow, lookOf, readVerdict, rpcAt, type Found, type FollowState, type Judge, type MonitorFile } from "../lib/oz-follow.js";
import { startRelay } from "../lib/oz-relay.js";
import { fileMemory, page, type PageMemory, type PagerConfig } from "../lib/github-issue.js";
import { flag, has, pagerSetup, UsageError, writePrivateJson } from "./watcher-common.js";

const JUDGE_TIMEOUT_MS = 3 * 60_000;
/** The unit is stopped after 20 minutes; what is not judged by then is kept for the next run instead of lost with this one. */
const RUN_MS = 12 * 60_000;

/** What is kept between two runs: the place, and what has not reached a person yet. */
interface Kept extends FollowState {
  /** Ledgers no rule can be tried on any more. */
  untold?: string[];
  /** Changes of a watched contract's code that no rule matched. */
  changed?: string[];
}

/** The place of a network, null before its first run, an error for anything else: believed in any shape, it would skip ledgers. */
async function placeIn(path: string): Promise<Kept | null> {
  const text = await readFile(path, "utf8").catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return null;
    throw e;
  });
  if (text === null) return null;
  let k: Partial<Kept> | null = null;
  try {
    k = JSON.parse(text) as Partial<Kept> | null;
  } catch {
    /* said below */
  }
  const ledger = (n: unknown): boolean => Number.isInteger(n) && Number(n) > 0;
  const fine =
    typeof k === "object" &&
    k !== null &&
    ledger(k.last) &&
    Array.isArray(k.waiting) &&
    k.waiting.every((t) => typeof t?.file === "string" && ledger(t.ledger) && Number.isInteger(t.tries)) &&
    (k.files === undefined || Object.values(k.files).every(ledger));
  if (!fine) throw new Error(`${path} is damaged: look at it, then delete it to start at the newest ledger`);
  return k as Kept;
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
      child.on("close", (code) => {
        const pageAt = dryRun ? out.indexOf("[dry run]") : -1;
        if (pageAt >= 0) console.log(out.slice(pageAt).replace(/\u001b\[[0-9;]*m/g, "").split("\n").slice(0, 40).join("\n"));
        done(readVerdict(code, out));
      });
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
  const dryRun = has(argv, "dry-run");
  const fromFlag = flag(argv, "from", "");
  const startAt = fromFlag === "" ? undefined : Number(fromFlag);
  if (startAt !== undefined && (!Number.isInteger(startAt) || startAt < 1)) throw new UsageError("--from is a ledger number");
  const networks = (await readdir(join(ozDir, "config/networks"))).flatMap((f) => /^stellar_(\w+)\.json$/.exec(f)?.[1] ?? []).sort();
  if (networks.length === 0) {
    // install.sh turns the timer off where nothing is to be followed, so a run that finds nothing found a fault.
    console.error(`[oz-follow] no network is linked in ${join(ozDir, "config/networks")}: nothing is followed. Run install.sh again`);
    return 1;
  }
  let fine = true;
  let pager: PagerConfig | null = null;
  let memory: PageMemory = fileMemory(stateDir);
  try {
    ({ pager, memory } = await pagerSetup(argv.includes("--env-file") ? flag(argv, "env-file") : undefined, stateDir));
  } catch (e) {
    // The rules go on without it: what matches or is lost waits until it can be told.
    fine = false;
    console.error(`[oz-follow] no pager: ${e instanceof Error ? e.message : String(e)}`);
  }
  for (const network of networks) {
    try {
      if (!(await one(network))) fine = false;
    } catch (e) {
      // The place is kept as it was: the next run asks the same question again. One network never stops the other.
      fine = false;
      console.error(`[oz-follow] ${network}: ${e instanceof Error ? e.message : String(e)}; the next run asks again`);
    }
  }
  return fine ? 0 : 1;

  async function one(network: string): Promise<boolean> {
    const end = Date.now() + RUN_MS / networks.length; // its share: ledgers that hang on one network leave the other its time
    const url = process.env[rpcVariable(network)];
    if (!url) throw new Error(`${rpcVariable(network)} is not set (~/etc/oz.env)`);
    const files = (await readdir(join(ozDir, "config/monitors"))).filter((f) => f.endsWith(`_${network}.json`)).sort();
    const looks = await Promise.all(files.map(async (f) => lookOf(f, await json<MonitorFile>(join(ozDir, "config/monitors", f)))));
    const rpc = rpcAt(url);
    const { network_passphrase: wanted } = await json<{ network_passphrase?: string }>(join(ozDir, "config/networks", `stellar_${network}.json`));
    const { passphrase } = await rpc<{ passphrase?: string }>("getNetwork");
    if (!wanted || passphrase !== wanted) throw new Error(`the RPC in ${rpcVariable(network)} serves another network ("${passphrase ?? "?"}")`);

    const statePath = join(stateDir, `oz-follow-${network}.json`);
    const before = await placeIn(statePath);
    if (before && startAt !== undefined) throw new Error(`there is a place for this network already (${statePath}), and --from is for a first run: use another --state-dir`);
    const rules = (file: string): string => basename(file, `_${network}.json`);
    const kept = (state: FollowState, found: Found): Kept => {
      const untold = [
        ...(before?.untold ?? []),
        ...found.lost.map((l) => `${rules(l.file)} was never tried on ledgers ${l.from} to ${l.to}`),
        ...found.gone.map((t) => `${rules(t.file)} could not be tried on ledger ${t.ledger} before the RPC dropped it`),
      ];
      const changed = [...(before?.changed ?? []), ...found.unmatched.map((t) => `ledger ${t.ledger} (${rules(t.file)})`)];
      return { ...state, ...(untold.length > 0 ? { untold } : {}), ...(changed.length > 0 ? { changed } : {}) };
    };
    const relay = await startRelay(url); // the monitor cannot read today's answers by itself (lib/oz-relay.ts)
    try {
      const save = dryRun ? undefined : (state: FollowState, found: Found) => writePrivateJson(statePath, kept(state, found));
      const r = await follow(rpc, looks, before, monitor(ozDir, network, relay.url, dryRun), Date.now(), { startAt, timeUp: () => Date.now() > end, save });
      for (const j of r.judged) console.log(`[oz-follow] ${network}: ledger ${j.ledger}, ${rules(j.file)}: ${j.ok ? `${j.matches} match${j.matches === 1 ? "" : "es"}` : `WAITS, ${j.why} (try ${j.tries + 1})`}`);
      const now = kept(r.state, r);
      if (now.untold && (await tell(network, lostPage(network), now.untold))) delete now.untold;
      if (now.changed && (await tell(network, codePage(network), now.changed))) delete now.changed;
      const told = !now.untold && !now.changed;
      if (!dryRun) await writePrivateJson(statePath, now);
      if (r.caughtUp && told && !dryRun) {
        await mkdir(join(ozDir, "data"), { recursive: true });
        await writeFile(join(ozDir, "data", `stellar_${network}_last_block.txt`), String(r.latest));
      }
      console.log(`[oz-follow] ${network}: looked through ledger ${r.state.last} of ${r.latest}, ${r.judged.length} judged, ${r.state.waiting.length} waiting${r.why ? `; ${r.why}` : ""}`);
      return r.caughtUp && told;
    } finally {
      await relay.close();
    }
  }

  /** To a person, until it has arrived once. */
  async function tell(network: string, what: { label: string; title: string; before: string; after: string }, parts: string[]): Promise<boolean> {
    console.error(`[oz-follow] ${network}: ${what.title}: ${parts.join("; ")}`);
    if (!pager || dryRun) return false;
    const body = `${what.before}\n\n${parts.map((p) => `- ${p}`).join("\n")}\n\n${what.after}\n\nRunbook: ops/monitor/second-watcher/README.md`;
    try {
      await page(pager, { label: what.label, title: what.title, body, fingerprint: `${what.label}:${parts.join(";")}`, labelDescription: "Opened by the second watcher's OpenZeppelin Monitor rules" }, memory);
      return true;
    } catch (e) {
      console.error(`[oz-follow] ${network}: the pager failed: ${e instanceof Error ? e.message : String(e)}; the next run tells it again`);
      return false;
    }
  }
}

const lostPage = (network: string) => ({
  label: "oz-monitor-lost",
  title: `OpenZeppelin Monitor rules missed ledgers on ${network}`,
  before: `The OpenZeppelin Monitor rules on the second watcher were not tried on every ledger of **${network}**. The RPC keeps about seven days, and these are gone:`,
  after: "Look at the escrow's and the sponsor's transactions of that time by hand, and at what the sponsor Worker's own watchdog mailed.",
});
const codePage = (network: string) => ({
  label: `oz-monitor-${network}`,
  title: `The escrow's code changed on ${network}, and no rule matched`,
  before: `The network says that the code of a watched contract changed on **${network}**, and the OpenZeppelin Monitor matched nothing in that ledger:`,
  after:
    "If the owner did not plan it, treat it as an incident: compare the code that runs with the reviewed release (LUMENDROP_WASM_HASH and LUMENDROP_WASM_NEXT in apps/sponsor/wrangler.toml) and look at the owner account's recent transactions. The rule misses a call authorised in a way the monitor cannot read yet (ops/monitor/README.md, \"Protocol 30 envelopes\").",
});

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[oz-follow] ${e instanceof UsageError ? "usage: " : ""}${e instanceof Error ? e.message : String(e)}`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
