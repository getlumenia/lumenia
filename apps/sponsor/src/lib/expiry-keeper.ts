/**
 * THE ESCROW'S STATE-EXPIRY KEEPER (SOW 3, D3).
 *
 * Soroban state pays rent. The escrow's instance, the code it runs, the escrow's USDC balance entry
 * on the USDC contract and the code of an upgrade waiting out its seven-day notice each archive when
 * their time to live runs out, and an archived entry stops every claim, reclaim and return until it
 * is restored. The watchdog reads those expiries every quarter hour and pages 21 days ahead
 * (lib/watchdog.ts, checkStateExpiry). The keeper acts before that, at 28 days left: it extends every
 * watched entry that is below its target, in ONE ExtendFootprintTTL operation the sponsor pays for,
 * inside a monthly budget, and pages instead of paying when the simulated cost is above what is left
 * of it. Mainnet's default budget is zero, so there it is a dry run until the owner sets one: it
 * simulates, pages the cost and signs nothing.
 *
 * Anyone may pay to extend: ExtendFootprintTTL needs no authorization, moves no value and can only
 * make entries live longer. It is on the sponsor's allowlist (SPONSOR_ALLOWED_OPS in lib/watchdog.ts).
 *
 * One run (runKeeper):
 *   1. read the instance (the wasm it runs, its token, a pending upgrade) and the network's maximum
 *      time to live, then the code, the pending code and the balance entry, each with its expiry;
 *   2. plan (pure, planExtension): nothing happens unless an entry is inside the act floor; then
 *      every found entry below the target joins the footprint, so they come due together next time;
 *   3. simulate that one operation and read what it would cost;
 *   4. decide (pure, budgetVerdict) against the month's spend: no budget, a spend the store cannot
 *      read, or a cost above what is left is "needs approval", which pages and pays nothing;
 *   5. a lock against a second run, the month's counter takes the bid, the sponsor signs and pays
 *      (payAndSubmit, which also charges the sponsor's day fee budget), and the counter settles to
 *      what the network charged.
 *
 * keeperAlerts turns an outcome into pages. Each is a one-shot event (Alert.key): an extension is
 * mailed once by its transaction, a page that needs a person at most once every 24 hours.
 */
import {
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
  type FeeBumpTransaction,
  type Transaction,
} from "@stellar/stellar-sdk";
import type { ChannelLease, ChannelManager } from "./channels.js";
import type { SponsorConfig, StellarNetwork } from "./config.js";
import { codeKey, instanceKey, readInstance, sacBalanceKey, stateArchivalKey, type PendingUpgradeRead } from "./escrow-snapshot.js";
import { feeBudgetFromEnv, readSponsorFeeDay } from "./caps.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import type { SponsorSigner } from "./signer.js";
import { feeBumpBase, payAndSubmit, simErrorHead, type RelayDeps, type RelayRpc } from "./soroban-relay.js";
import { feeChargedOf, isSubmitUnconfirmed } from "./stellar.js";
import { failoverRpc } from "./failover.js";
import { storeFetch } from "./store-fetch.js";
import type { Alert } from "./watchdog.js";

/** Ledgers per day at the 5-second close the watchdog counts with. */
export const LEDGERS_PER_DAY = 17_280;
/** The keeper acts with this many days left. The watchdog pages at 21 (SPONSOR_MIN_TTL_DAYS), so a keeper that works is never paged about. */
export const KEEPER_ACT_DAYS = 28;
/** And extends to this many days, never past the network's maximum time to live. */
export const KEEPER_TARGET_DAYS = 120;
/** The inclusion bid, the relays' own (lib/v2-return.ts). */
export const KEEPER_INCLUSION_FEE = 100_000;
/** How long the same page stays quiet: a person hears about the same thing at most once every 24 hours. */
export const KEEPER_MAIL_HOLD_MS = 24 * 60 * 60 * 1000;

const STROOPS_PER_XLM = 10_000_000n;
const TIMEOUT_SECONDS = 120;
const POLL_MS = 2_000;
const MAX_POLLS = 20;
/** Mainnet pays nothing until the owner sets a budget; testnet's rent is play money. */
const DEFAULT_MONTHLY_BUDGET_XLM: Record<StellarNetwork, number> = { mainnet: 0, testnet: 250 };
/**
 * The most one extension may cost. Testnet rent runs about four and a half times mainnet's per byte
 * and day (simulated 2026-12-11: 157.3 XLM to carry the 0.3.0 and 0.4.0 code, about 57 KB, from 7 to
 * 120 days; mainnet charged 19.6 XLM for 21 KB over 174 days on 2026-09-06).
 */
const DEFAULT_RUN_CAP_XLM: Record<StellarNetwork, number> = { mainnet: 50, testnet: 250 };
const MONTH_KEY_TTL_SECONDS = 40 * 86_400;
const LOCK_TTL_SECONDS = 600;

/* ---------------------------------- what is watched ---------------------------------- */

export type WatchedKind = "instance" | "code" | "pending-code" | "usdc-balance";

export interface WatchedEntry {
  kind: WatchedKind;
  /** What a page calls it: the contract id or the wasm hash. */
  label: string;
  key: xdr.LedgerKey;
  /** The last ledger it is live in; null when the network holds no live copy (never written, or archived). */
  liveUntil: number | null;
}

export interface KeeperReading {
  /** The ledger the expiries were read at. */
  latest: number;
  /** The network's maximum time to live, in ledgers (state archival settings). */
  maxEntryTtl: number;
  entries: WatchedEntry[];
  pending: PendingUpgradeRead | null;
}

/** The slice of the Soroban RPC the keeper uses; `rpc.Server` satisfies it as is. */
export interface KeeperRpc extends RelayRpc {
  getLedgerEntries(...keys: xdr.LedgerKey[]): Promise<rpc.Api.GetLedgerEntriesResponse>;
}

export interface KeeperDeps extends RelayDeps {
  rpc?: (url: string) => KeeperRpc;
  now?: () => number;
}

const KIND_NAMES: Record<WatchedKind, string> = {
  instance: "the escrow instance",
  code: "the code it runs",
  "pending-code": "the code of the pending upgrade",
  "usdc-balance": "the escrow's USDC balance entry",
};

const sameKey = (a: xdr.LedgerKey, b: xdr.LedgerKey) => a.toXDR("base64") === b.toXDR("base64");

/**
 * Read every watched entry with its expiry. Two reads: the instance (and the network's archival
 * settings) first, because the code, the pending code and the token it holds its balance in are
 * named inside it. The balance is read on the token the instance pins, not on the configured asset:
 * it is the entry the escrow's own transfers touch.
 */
export async function readWatched(server: KeeperRpc, config: SponsorConfig): Promise<KeeperReading> {
  const escrow = config.lumendropContract;
  if (!escrow) throw new Error("no escrow is configured (LUMENDROP_CONTRACT unset)");
  const first = await server.getLedgerEntries(instanceKey(escrow), stateArchivalKey());
  const archival = first.entries.find((e) => e.key.switch().name === "configSetting");
  if (!archival) throw new Error("the network's state archival settings did not read");
  const maxEntryTtl = archival.val.configSetting().stateArchivalSettings().maxEntryTtl();
  const inst = first.entries.find((e) => sameKey(e.key, instanceKey(escrow)));
  const instance: WatchedEntry = { kind: "instance", label: escrow, key: instanceKey(escrow), liveUntil: inst?.liveUntilLedgerSeq ?? null };
  if (!inst) return { latest: first.latestLedger, maxEntryTtl, entries: [instance], pending: null };

  const { wasmHash, token, pendingUpgrade } = readInstance(inst.val);
  const more: WatchedEntry[] = [];
  if (wasmHash) more.push({ kind: "code", label: wasmHash.toString("hex"), key: codeKey(wasmHash), liveUntil: null });
  if (pendingUpgrade && !(wasmHash && pendingUpgrade.wasmHash.equals(wasmHash))) {
    more.push({ kind: "pending-code", label: pendingUpgrade.wasmHash.toString("hex"), key: codeKey(pendingUpgrade.wasmHash), liveUntil: null });
  }
  const usdc = token ?? config.usdc.contractId(config.networkPassphrase);
  more.push({ kind: "usdc-balance", label: usdc, key: sacBalanceKey(usdc, escrow), liveUntil: null });
  const second = await server.getLedgerEntries(...more.map((m) => m.key));
  for (const m of more) m.liveUntil = second.entries.find((e) => sameKey(e.key, m.key))?.liveUntilLedgerSeq ?? null;
  return { latest: Math.max(first.latestLedger, second.latestLedger), maxEntryTtl, entries: [instance, ...more], pending: pendingUpgrade };
}

/* ------------------------------------ the plan ------------------------------------ */

export interface KeeperPolicy {
  /** An entry with fewer ledgers than this left makes the run act. */
  actLedgers: number;
  /** The operation's extendTo: how many ledgers past the current one every extended entry will live. */
  targetLedgers: number;
}

/** KEEPER_ACT_DAYS and KEEPER_TARGET_DAYS, from the environment when set; never past the network's maximum. */
export function keeperPolicy(maxEntryTtl: number, env: Record<string, string | undefined> = process.env): KeeperPolicy {
  const days = (name: string, fallback: number) => {
    const n = Number.parseFloat(env[name] ?? "");
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  // ExtendFootprintTTL refuses an extendTo above the network's maximum time to live less one.
  const ceiling = Math.max(2, maxEntryTtl - 1);
  const targetLedgers = Math.min(Math.floor(days("KEEPER_TARGET_DAYS", KEEPER_TARGET_DAYS) * LEDGERS_PER_DAY), ceiling);
  const actLedgers = Math.min(Math.floor(days("KEEPER_ACT_DAYS", KEEPER_ACT_DAYS) * LEDGERS_PER_DAY), targetLedgers - 1);
  return { actLedgers, targetLedgers };
}

export interface ExtensionPlan {
  latest: number;
  /** The operation's extendTo (ledgers past `latest`). */
  extendTo: number;
  /** Found entries inside the act floor: what makes the run act. */
  due: WatchedEntry[];
  /** What the footprint carries: when anything is due, every found entry below the target. */
  extend: WatchedEntry[];
  /** Entries the network holds no live copy of. */
  missing: WatchedEntry[];
}

/**
 * Pure. Nothing is extended unless something is due; once something is, every entry that would
 * gain joins it, so the entries come due together and one transaction does what four would.
 */
export function planExtension(reading: KeeperReading, policy: KeeperPolicy): ExtensionPlan {
  const found = reading.entries.filter((e) => e.liveUntil !== null);
  const left = (e: WatchedEntry) => (e.liveUntil as number) - reading.latest;
  const due = found.filter((e) => left(e) < policy.actLedgers);
  return {
    latest: reading.latest,
    extendTo: policy.targetLedgers,
    due,
    extend: due.length > 0 ? found.filter((e) => left(e) < policy.targetLedgers) : [],
    missing: reading.entries.filter((e) => e.liveUntil === null),
  };
}

/** Days an entry has left at `latest`, one decimal. */
export function daysLeft(entry: WatchedEntry, latest: number): number {
  return entry.liveUntil === null ? 0 : Math.round(((entry.liveUntil - latest) / LEDGERS_PER_DAY) * 10) / 10;
}

/* ----------------------------------- the budget ----------------------------------- */

export interface KeeperBudget {
  /** Stroops a calendar month (UTC) may spend; 0 makes every run a dry run. */
  monthlyStroops: bigint;
  /** The most one extension may cost. */
  runCapStroops: bigint;
}

/**
 * `KEEPER_MONTHLY_BUDGET_XLM` and `KEEPER_MAX_RUN_XLM`, read at call time (the Worker hydrates
 * process.env per request). Anything that does not read as a number keeps the network's default.
 */
export function keeperBudgetFromEnv(network: StellarNetwork, env: Record<string, string | undefined> = process.env): KeeperBudget {
  const xlmOf = (name: string, fallback: number) => {
    const raw = env[name];
    const n = raw !== undefined && raw.trim() !== "" ? Number(raw) : Number.NaN;
    return BigInt(Math.floor((Number.isFinite(n) && n >= 0 ? n : fallback) * Number(STROOPS_PER_XLM)));
  };
  return {
    monthlyStroops: xlmOf("KEEPER_MONTHLY_BUDGET_XLM", DEFAULT_MONTHLY_BUDGET_XLM[network]),
    runCapStroops: xlmOf("KEEPER_MAX_RUN_XLM", DEFAULT_RUN_CAP_XLM[network]),
  };
}

/** The month's spend, in stroops, per network. */
export function keeperMonthKey(now: number, network: StellarNetwork): string {
  return `keeper:${network}:spent:${new Date(now).toISOString().slice(0, 7)}`;
}

export function keeperLockKey(network: StellarNetwork): string {
  return `keeper:${network}:lock`;
}

export type BudgetVerdict = { ok: true; left: bigint } | { ok: false; reason: string };

/**
 * Pure: whether `cost` may be paid, given what the month has spent (null: the store did not answer)
 * and what is left of the sponsor's day fee budget (lib/caps.ts; null when it could not be read, and
 * then payAndSubmit's own charge decides). That budget counts this payment too, so a cost above it
 * is refused here with its name rather than at the send.
 */
export function budgetVerdict(cost: bigint, spent: bigint | null, budget: KeeperBudget, dayLeft: bigint | null = null): BudgetVerdict {
  if (budget.monthlyStroops <= 0n) {
    return { ok: false, reason: "no monthly budget is set (KEEPER_MONTHLY_BUDGET_XLM), so the keeper only simulates" };
  }
  if (spent === null) return { ok: false, reason: "the month's spend could not be read from the store, and the keeper does not pay blind" };
  if (cost > budget.runCapStroops) {
    return { ok: false, reason: `it costs ${xlm(cost)} XLM, above the ${xlm(budget.runCapStroops)} XLM one extension may cost (KEEPER_MAX_RUN_XLM)` };
  }
  if (dayLeft !== null && cost > dayLeft) {
    return { ok: false, reason: `it costs ${xlm(cost)} XLM and the sponsor's day fee budget (MAX_DAY_FEE_XLM) has ${xlm(dayLeft > 0n ? dayLeft : 0n)} XLM left today` };
  }
  const left = budget.monthlyStroops - spent;
  if (cost > left) {
    return { ok: false, reason: `it costs ${xlm(cost)} XLM and ${xlm(left > 0n ? left : 0n)} XLM is left of this month's ${xlm(budget.monthlyStroops)} XLM` };
  }
  return { ok: true, left };
}

/** Stroops as XLM, trailing zeros dropped. */
export function xlm(stroops: bigint): string {
  const sign = stroops < 0n ? "-" : "";
  const abs = stroops < 0n ? -stroops : stroops;
  const frac = (abs % STROOPS_PER_XLM).toString().padStart(7, "0").replace(/0+$/, "");
  return `${sign}${abs / STROOPS_PER_XLM}${frac ? `.${frac}` : ""}`;
}

/* ------------------------------------ the store ------------------------------------ */

type Kv = { url: string; token: string };

async function pipeline(kv: Kv, commands: Array<Array<string | number>>): Promise<Array<{ result?: unknown }>> {
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify(commands.map((c) => c.map(String))),
  });
  if (!res.ok) throw new Error(`the store answered ${res.status}`);
  const out = (await res.json()) as Array<{ result?: unknown; error?: string }>;
  if (!Array.isArray(out) || out.length !== commands.length) throw new Error("the store answered with no result");
  const failed = out.find((r) => r?.error);
  if (failed) throw new Error(`the store refused: ${failed.error}`);
  return out;
}

async function readSpent(kv: Kv | null, key: string): Promise<bigint | null> {
  if (!kv) return null;
  try {
    const [got] = await pipeline(kv, [["GET", key]]);
    const raw = got?.result;
    if (raw === null || raw === undefined) return 0n;
    return /^-?\d+$/.test(String(raw)) ? BigInt(String(raw)) : null;
  } catch {
    return null;
  }
}

/** What is left today of the sponsor's day fee budget, or null when it cannot be read. */
async function sponsorDayLeft(network: StellarNetwork, now: number): Promise<bigint | null> {
  try {
    const day = await readSponsorFeeDay(feeBudgetFromEnv(network), now);
    return day.spentStroops === null ? null : day.maxStroops - day.spentStroops;
  } catch {
    return null;
  }
}

async function moveSpent(kv: Kv, key: string, delta: bigint): Promise<void> {
  await pipeline(kv, [
    ["INCRBY", key, delta.toString()],
    ["EXPIRE", key, MONTH_KEY_TTL_SECONDS],
  ]);
}

/** SET NX with an expiry: a run that dies holding it blocks the next one for ten minutes at most. */
async function takeLock(kv: Kv, key: string): Promise<boolean> {
  const [got] = await pipeline(kv, [["SET", key, `${Date.now()}`, "NX", "EX", LOCK_TTL_SECONDS]]);
  return got?.result === "OK";
}

/* ------------------------------------- the run ------------------------------------- */

export type KeeperOutcome =
  | { status: "skipped"; reason: string }
  | { status: "nothing"; reading: KeeperReading; plan: ExtensionPlan }
  | { status: "approval-needed"; reading: KeeperReading; plan: ExtensionPlan; cost: bigint; reason: string }
  | { status: "extended"; reading: KeeperReading; plan: ExtensionPlan; hash: string; cost: bigint; spent: bigint; budget: bigint }
  | { status: "unconfirmed"; reading: KeeperReading; plan: ExtensionPlan; hash: string; cost: bigint }
  | { status: "failed"; reason: string; reading?: KeeperReading; plan?: ExtensionPlan; hash?: string };

export interface KeeperOptions {
  /** Builds the signer and the channel pool, only when a payment is about to be made. Absent: simulate only. */
  signer?: () => Promise<{ signer: SponsorSigner; channels?: ChannelManager }>;
  budget?: KeeperBudget;
  /** Plan as if every entry below the target were due: the cost of a full extension today (the CLI's --all). */
  everythingDue?: boolean;
  env?: Record<string, string | undefined>;
}

const defaultRpc = (url: string): KeeperRpc => failoverRpc(url);

/** The one operation, simulated and assembled for `source`, with the fee the network would charge for it. */
async function prepareExtension(
  server: KeeperRpc,
  config: SponsorConfig,
  plan: ExtensionPlan,
  source: string,
): Promise<{ tx: Transaction } | { refused: string }> {
  const account = await server.getAccount(source);
  const draft = new TransactionBuilder(account, { fee: String(KEEPER_INCLUSION_FEE), networkPassphrase: config.networkPassphrase })
    .setSorobanData(new SorobanDataBuilder().setReadOnly(plan.extend.map((e) => e.key)).build())
    .addOperation(Operation.extendFootprintTtl({ extendTo: plan.extendTo }))
    .setTimeout(TIMEOUT_SECONDS)
    .build();
  const sim = await server.simulateTransaction(draft);
  if (rpc.Api.isSimulationError(sim)) return { refused: simErrorHead(sim.error) };
  if (rpc.Api.isSimulationRestore(sim)) return { refused: "an entry in the footprint is archived and needs a restore first" };
  const resourceFee = Number.parseInt(sim.minResourceFee, 10);
  if (!Number.isFinite(resourceFee) || resourceFee < 0) return { refused: "the simulation named no resource fee" };
  const tx = rpc.assembleTransaction(draft, sim).build();
  // What it bids is the simulation's resource fee and this module's own inclusion bid, never more.
  if (BigInt(tx.fee) > BigInt(resourceFee) + BigInt(KEEPER_INCLUSION_FEE)) {
    return { refused: `the assembled fee ${tx.fee} is above what the simulation named (${resourceFee} + ${KEEPER_INCLUSION_FEE})` };
  }
  return { tx };
}

/**
 * One run of the keeper. Never throws: every way it can end is an outcome, and keeperAlerts says
 * which of them a person hears about.
 */
export async function runKeeper(config: SponsorConfig, opts: KeeperOptions = {}, deps: KeeperDeps = {}): Promise<KeeperOutcome> {
  if (!config.lumendropContract) return { status: "skipped", reason: "no escrow is configured" };
  const now = (deps.now ?? Date.now)();
  const server = (deps.rpc ?? defaultRpc)(config.sorobanRpcUrl);

  let reading: KeeperReading;
  try {
    reading = await readWatched(server, config);
  } catch (e) {
    return { status: "failed", reason: `the escrow's entries did not read: ${describe(e)}` };
  }
  const policy = keeperPolicy(reading.maxEntryTtl, opts.env);
  const plan = planExtension(reading, opts.everythingDue ? { ...policy, actLedgers: policy.targetLedgers } : policy);
  if (plan.due.length === 0) return { status: "nothing", reading, plan };

  // The estimate is simulated from the sponsor's own account: it reads a sequence number, nothing more.
  let estimate: Awaited<ReturnType<typeof prepareExtension>>;
  try {
    estimate = await prepareExtension(server, config, plan, config.sponsorAccountId);
  } catch (e) {
    return { status: "failed", reason: `the extension did not simulate: ${describe(e)}`, reading, plan };
  }
  if ("refused" in estimate) return { status: "failed", reason: `the network refused the extension: ${estimate.refused}`, reading, plan };
  // On a channel the sponsor pays through a fee bump, one inclusion bid more: counted up front.
  const cost = BigInt(estimate.tx.fee) + BigInt(KEEPER_INCLUSION_FEE);

  const budget = opts.budget ?? keeperBudgetFromEnv(config.network, opts.env);
  const kv = kvConfigFromEnv();
  const monthKey = keeperMonthKey(now, config.network);
  const dayLeft = await sponsorDayLeft(config.network, now);
  const first = budgetVerdict(cost, await readSpent(kv, monthKey), budget, dayLeft);
  if (!first.ok) return { status: "approval-needed", reading, plan, cost, reason: first.reason };
  if (!opts.signer) return { status: "approval-needed", reading, plan, cost, reason: "this run was asked to simulate only" };
  if (!kv) return { status: "approval-needed", reading, plan, cost, reason: "no store is configured, and the keeper does not pay blind" };

  try {
    if (!(await takeLock(kv, keeperLockKey(config.network)))) return { status: "skipped", reason: "another run holds the keeper's lock" };
  } catch (e) {
    return { status: "failed", reason: `the keeper's lock could not be taken: ${describe(e)}`, reading, plan };
  }

  let lease: ChannelLease | null = null;
  let keepLease = false;
  try {
    const { signer, channels } = await opts.signer();
    lease = channels?.enabled ? await channels.lease() : null;
    const real = lease ? await prepareExtension(server, config, plan, lease.publicKey) : estimate;
    if ("refused" in real) return { status: "failed", reason: `the network refused the extension: ${real.refused}`, reading, plan };
    let submitTx: Transaction | FeeBumpTransaction = real.tx;
    if (lease) {
      // The channel lends its sequence and signs the inner (nothing is sent); the sponsor pays through the fee bump.
      real.tx.sign(lease.keypair);
      submitTx = TransactionBuilder.buildFeeBumpTransaction(config.sponsorAccountId, feeBumpBase(real.tx), real.tx, config.networkPassphrase);
    }
    const bid = BigInt(submitTx.fee);
    // The lock is held now, so the month's spend read here is the one this payment adds to.
    const second = budgetVerdict(bid, await readSpent(kv, monthKey), budget, dayLeft);
    if (!second.ok) return { status: "approval-needed", reading, plan, cost: bid, reason: second.reason };
    try {
      await moveSpent(kv, monthKey, bid);
    } catch (e) {
      return { status: "failed", reason: `the month's counter could not take the bid, so nothing was paid: ${describe(e)}`, reading, plan };
    }

    try {
      const { hash, got } = await payAndSubmit(server, signer, submitTx, "expiry-keeper", deps, {
        pollMs: deps.pollMs ?? POLL_MS,
        maxPolls: deps.maxPolls ?? MAX_POLLS,
        reserve: 3,
      });
      if (got.status === rpc.Api.GetTransactionStatus.SUCCESS || got.status === rpc.Api.GetTransactionStatus.FAILED) {
        // Included, so it paid: the counter drops from the bid to what the result says was charged.
        const charged = feeChargedOf((got as { resultXdr?: xdr.TransactionResult }).resultXdr) ?? bid;
        if (charged !== bid) await moveSpent(kv, monthKey, charged - bid).catch(() => undefined);
        if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
          return { status: "failed", reason: `the network included the extension and it failed (transaction ${hash})`, reading, plan, hash };
        }
        const spent = (await readSpent(kv, monthKey)) ?? charged;
        return { status: "extended", reading, plan, hash, cost: charged, spent, budget: budget.monthlyStroops };
      }
      // Unseen when the window closed: it may still land inside its timebound, on the channel's sequence.
      keepLease = lease !== null;
      return { status: "unconfirmed", reading, plan, hash, cost: bid };
    } catch (e) {
      if (isSubmitUnconfirmed(e)) {
        keepLease = lease !== null;
        return { status: "unconfirmed", reading, plan, hash: (e as { hash?: string }).hash ?? "(no hash)", cost: bid };
      }
      // Nothing reached the network (a refused send, the day's fee budget, a signer that threw).
      await moveSpent(kv, monthKey, -bid).catch(() => undefined);
      return { status: "failed", reason: `the extension was not sent: ${describe(e)}`, reading, plan };
    }
  } catch (e) {
    return { status: "failed", reason: `the extension could not be prepared: ${describe(e)}`, reading, plan };
  } finally {
    if (lease && !keepLease) await lease.release().catch(() => undefined);
  }
}

function describe(e: unknown): string {
  return (e instanceof Error ? e.message : String(e)).split("\n")[0]!.slice(0, 300);
}

/* ------------------------------------ the pages ------------------------------------ */

export const KEEPER_EXTENDED_TITLE = "Escrow state extended by the keeper";
export const KEEPER_UNCONFIRMED_TITLE = "Escrow state extension sent, not yet confirmed";
export const KEEPER_APPROVAL_TITLE = "Escrow state extension needs approval";
export const KEEPER_FAILED_TITLE = "Escrow state keeper failed";
export const KEEPER_PENDING_CODE_TITLE = "The pending upgrade's code is not live";

const RUNBOOK = "ops/RUNBOOK_STATE_EXPIRY.md";

function entryLines(entries: WatchedEntry[], latest: number, extendTo?: number): string {
  return entries
    .map((e) => `${KIND_NAMES[e.kind]} (${e.kind === "instance" || e.kind === "usdc-balance" ? e.label : `${e.label.slice(0, 12)}...`}): ${daysLeft(e, latest)} days left` + (extendTo ? ` -> ${Math.round(extendTo / LEDGERS_PER_DAY)} days` : ""))
    .join("; ");
}

/** Pure: the pages one outcome raises, each keyed so a person hears about it once (Alert.key). */
export function keeperAlerts(outcome: KeeperOutcome, network: StellarNetwork): Alert[] {
  const alerts: Alert[] = [];
  if ("plan" in outcome && outcome.plan) {
    for (const m of outcome.plan.missing.filter((e) => e.kind === "pending-code")) {
      alerts.push({
        severity: "page",
        title: KEEPER_PENDING_CODE_TITLE,
        key: `pending-code:${m.label}`,
        detail:
          `An upgrade to ${m.label} is proposed on the ${network} escrow, but the network holds no live code entry for that wasm ` +
          `(never uploaded, or archived). The install fails until it is uploaded again (stellar contract upload) or restored.`,
      });
    }
  }
  switch (outcome.status) {
    case "extended":
      alerts.push({
        severity: "page",
        title: KEEPER_EXTENDED_TITLE,
        key: outcome.hash,
        detail:
          `The keeper extended ${outcome.plan.extend.length} entr${outcome.plan.extend.length === 1 ? "y" : "ies"} of the ${network} escrow ` +
          `(${entryLines(outcome.plan.extend, outcome.plan.latest, outcome.plan.extendTo)}) in transaction ${outcome.hash}, for ${xlm(outcome.cost)} XLM. ` +
          `This month it has spent ${xlm(outcome.spent)} of ${xlm(outcome.budget)} XLM. Nothing to do.`,
      });
      break;
    case "unconfirmed":
      alerts.push({
        severity: "page",
        title: KEEPER_UNCONFIRMED_TITLE,
        key: outcome.hash,
        detail:
          `The keeper sent an extension of the ${network} escrow's state (transaction ${outcome.hash}, bid ${xlm(outcome.cost)} XLM) and the ` +
          `network had not decided it when the run ended. It may still land; the next run reads the expiries again and acts only if they did not move.`,
      });
      break;
    case "approval-needed":
      alerts.push({
        severity: "page",
        title: KEEPER_APPROVAL_TITLE,
        key: "approval",
        detail:
          `Due on the ${network} escrow: ${entryLines(outcome.plan.due, outcome.plan.latest)}. Extending ${outcome.plan.extend.length} ` +
          `entr${outcome.plan.extend.length === 1 ? "y" : "ies"} to ${Math.round(outcome.plan.extendTo / LEDGERS_PER_DAY)} days would cost ` +
          `${xlm(outcome.cost)} XLM (simulated). Not paid: ${outcome.reason}. To let the keeper pay, set KEEPER_MONTHLY_BUDGET_XLM on the ` +
          `${network} Worker; or extend by hand from any funded key (${RUNBOOK}). The watchdog pages again at 21 days.`,
      });
      break;
    case "failed":
      alerts.push({
        severity: "page",
        title: KEEPER_FAILED_TITLE,
        key: "failed",
        detail:
          `The ${network} keeper could not extend the escrow's state: ${outcome.reason}.` +
          (outcome.plan ? ` Due: ${entryLines(outcome.plan.due, outcome.plan.latest)}.` : "") +
          ` It tries again on its next run; the watchdog pages at 21 days. To act now, extend by hand from any funded key (${RUNBOOK}).`,
      });
      break;
    default:
      break;
  }
  return alerts;
}

/** One log line per run, for `wrangler tail`. */
export function describeKeeperOutcome(outcome: KeeperOutcome): string {
  switch (outcome.status) {
    case "skipped":
      return `skipped: ${outcome.reason}`;
    case "nothing": {
      const soonest = [...outcome.reading.entries].filter((e) => e.liveUntil !== null).sort((a, b) => (a.liveUntil as number) - (b.liveUntil as number))[0];
      return `nothing due${soonest ? `; soonest is ${KIND_NAMES[soonest.kind]} with ${daysLeft(soonest, outcome.reading.latest)} days` : ""}`;
    }
    case "approval-needed":
      return `${outcome.plan.due.length} due, ${outcome.plan.extend.length} to extend for ${xlm(outcome.cost)} XLM, not paid: ${outcome.reason}`;
    case "extended":
      return `extended ${outcome.plan.extend.length} entries in ${outcome.hash} for ${xlm(outcome.cost)} XLM (month: ${xlm(outcome.spent)} of ${xlm(outcome.budget)})`;
    case "unconfirmed":
      return `sent ${outcome.hash}, undecided when the window closed`;
    case "failed":
      return `failed: ${outcome.reason}`;
  }
}
