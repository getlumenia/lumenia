/**
 * RETURN TESTS: expired v2 links going back to their senders with nobody's signature (offline).
 *
 * LumenDrop 0.4.0 lets anyone call `return_drop` / `return_pool` once a link has expired, and the
 * escrow can only pay the sender it stored. The sponsor makes that call on a schedule and when the
 * sender's app asks. This suite holds the four pieces that do it to what they promise:
 *
 *   lib/schedule.ts      which job a Cron Trigger runs, and that wrangler.toml agrees
 *   lib/return-index.ts  the rows of links waiting for their return, in a sorted set
 *   lib/v2-return.ts     one return: read the record, build ONE call, bound its fee, pay, watch
 *   lib/return-sweep.ts  the scheduled run over the due rows, and when it stops
 *   lib/return-backfill.ts  links deposited before the index existed, found in the sponsor's history
 *
 * plus the `/v2-return` route and the scheduled handler through the Worker itself.
 *
 * THE MODEL. The fake RPC holds a small escrow: links with a kind, a sender, an amount, an expiry
 * and a settled flag, read back through the same `get_drop` / `get_pool` encoding the contract
 * returns. A return that lands settles the link, so the next read says so, as the ledger would.
 * The store is an in-memory Upstash pipeline with the commands these modules send, so a test reads
 * the rows a run left behind. Nothing here touches a network.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:v2-return
 */
import { readFileSync } from "node:fs";
import {
  Account,
  Address,
  Asset,
  Keypair,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
  type FeeBumpTransaction,
  type Transaction,
} from "@stellar/stellar-sdk";
import { FEE_BUDGET_REFUSAL, feeDayKey } from "./lib/caps.js";
import type { ChannelManager } from "./lib/channels.js";
import { makeConfig, type SponsorConfig } from "./lib/config.js";
import { haltKey, resetHaltCache } from "./lib/kill-switch.js";
import {
  dueKey,
  dueLinks,
  indexCounts,
  indexHealth,
  isReturnKind,
  linkOfMember,
  lookupLink,
  memberOf,
  parkedKey,
  recordLink,
  retryLink,
  returnBacklog,
  settleLink,
  deferLink,
  sweepStampKey,
  triesKey,
  unparkLink,
  ReturnIndexMissingError,
  parseReceipt,
  receiptKey,
  RECEIPT_TTL_SECONDS,
  sentKey,
  SENT_TTL_SECONDS,
  type IndexScope,
  type IndexedLink,
} from "./lib/return-index.js";
import { backfill, depositsInEnvelope, type BackfillRow } from "./lib/return-backfill.js";
import { RETURN_SWEEP_MAX_SUBMITS, sweepReturns } from "./lib/return-sweep.js";
import { MAINNET_SWEEP_CRON, TESTNET_SWEEP_CRON, WATCHDOG_CRON, scheduledJob } from "./lib/schedule.js";
import { resetServiceCache } from "./lib/service.js";
import { signerFromSecret, type SponsorSigner } from "./lib/signer.js";
import { setRelayPollMsForTests, type RelayRpc } from "./lib/soroban-relay.js";
import { subrequestsUsed, withSubrequestMeter } from "./lib/subrequests.js";
import { closeSecondOf } from "./lib/tx-time.js";
import {
  RETURN_BLOCKED_WAIT_SECONDS,
  RETURN_GRACE_SECONDS,
  RETURN_MAX_TRIES,
  RETURN_UNDECIDED_WAIT_SECONDS,
  V2_RETURN_FEE_CAP,
  V2_RETURN_INCLUSION_FEE,
  __resetReturnBudgetForTests,
  applyOutcome,
  readLinkState,
  relayReturn,
  returnBudgetFromEnv,
  returnDayKey,
  returnRouteHandler,
  type ReturnDeps,
  type ReturnOutcome,
} from "./lib/v2-return.js";
import worker from "./worker.js";

let pass = 0;
let fail = 0;
const check = (name: string, ok: boolean, detail = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass++;
  else fail++;
};

const sponsor = Keypair.random();
const issuer = Keypair.random();
const alice = Keypair.random();
const bob = Keypair.random();
const CONTRACT = "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3";

function configFor(network: "testnet" | "mainnet"): SponsorConfig {
  return makeConfig({ network, sponsorSecret: sponsor.secret(), usdcIssuer: issuer.publicKey(), lumendropContract: CONTRACT });
}
const TESTNET = configFor("testnet");
const MAINNET = configFor("mainnet");
const SCOPE: IndexScope = { network: "testnet", contract: CONTRACT };

/** The suite's clock: 2027-01-15T08:00:00Z, and every expiry is set against it. */
const T0 = 1_800_000_000;
let nowSeconds = T0;
const clock = () => nowSeconds * 1000;
// Every module reads the suite's clock, the caps module's day keys included: a fee-day key built from
// the wall clock and one built from T0 name different days, and a check would read the wrong one.
Date.now = clock;

const hexLink = () => Buffer.from(Keypair.random().rawPublicKey()).toString("hex");
const drop = (linkHex = hexLink()): IndexedLink => ({ kind: "drop", linkHex });
const pool = (linkHex = hexLink()): IndexedLink => ({ kind: "pool", linkHex });

/* ------------------------------ the store ------------------------------ */

type Reply = { result?: unknown; error?: string };

/**
 * An in-memory Upstash: strings and sorted sets, the commands lib/return-index.ts, lib/v2-return.ts,
 * the fee budget, the limiter and the halt read send. `down` makes every request fail the way a
 * stalled or erroring store does. A counted RPC host is answered here too, so a test can put the
 * fake RPC's calls on the Worker's subrequest meter.
 */
function installStore() {
  const strings = new Map<string, string>();
  /** The seconds a SET ... EX gave a key, so a check can read what was asked for. */
  const ttls = new Map<string, number>();
  const zsets = new Map<string, Map<string, number>>();
  const pipelines: string[][][] = [];
  const state = { down: false as false | "500" | "throw", noTurns: false };
  const zset = (k: string) => {
    let m = zsets.get(k);
    if (!m) {
      m = new Map();
      zsets.set(k, m);
    }
    return m;
  };
  const ordered = (m: Map<string, number>) => [...m.entries()].sort((a, b) => a[1] - b[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  const bound = (raw: string) => {
    const ex = raw.startsWith("(");
    const body = ex ? raw.slice(1) : raw;
    return { v: body === "-inf" ? -Infinity : body === "+inf" ? Infinity : Number(body), ex };
  };
  const within = (s: number, lo: { v: number; ex: boolean }, hi: { v: number; ex: boolean }) =>
    (lo.ex ? s > lo.v : s >= lo.v) && (hi.ex ? s < hi.v : s <= hi.v);
  const score = (n: number) => (Number.isInteger(n) ? n.toFixed(0) : String(n));
  const run = (c: string[]): Reply => {
    const [op, key = "", ...a] = c;
    switch (op) {
      case "ZADD": {
        let i = 0;
        let nx = false;
        let xx = false;
        while (a[i] === "NX" || a[i] === "XX") (a[i++] === "NX" ? (nx = true) : (xx = true));
        const m = zset(key);
        let added = 0;
        for (; i + 1 < a.length; i += 2) {
          const member = a[i + 1]!;
          const has = m.has(member);
          if ((has && nx) || (!has && xx)) continue;
          if (!has) added++;
          m.set(member, Number(a[i]));
        }
        return { result: added };
      }
      case "ZINCRBY": {
        const m = zset(key);
        const next = (m.get(a[1]!) ?? 0) + Number(a[0]);
        m.set(a[1]!, next);
        return { result: score(next) };
      }
      case "ZREM": {
        const m = zset(key);
        let n = 0;
        for (const member of a) if (m.delete(member)) n++;
        return { result: n };
      }
      case "ZSCORE": {
        const s = zsets.get(key)?.get(a[0]!);
        return { result: s === undefined ? null : score(s) };
      }
      case "ZCARD":
        return { result: zsets.get(key)?.size ?? 0 };
      case "ZCOUNT": {
        const lo = bound(a[0]!);
        const hi = bound(a[1]!);
        return { result: ordered(zset(key)).filter(([, s]) => within(s, lo, hi)).length };
      }
      case "ZRANGEBYSCORE": {
        const lo = bound(a[0]!);
        const hi = bound(a[1]!);
        let withScores = false;
        let offset = 0;
        let count = Infinity;
        for (let i = 2; i < a.length; i++) {
          if (a[i] === "WITHSCORES") withScores = true;
          else if (a[i] === "LIMIT") {
            offset = Number(a[i + 1]);
            count = Number(a[i + 2]);
            i += 2;
          }
        }
        const hits = ordered(zset(key)).filter(([, s]) => within(s, lo, hi)).slice(offset, offset + count);
        return { result: withScores ? hits.flatMap(([m, s]) => [m, score(s)]) : hits.map(([m]) => m) };
      }
      case "SET": {
        if (a.includes("NX")) {
          if (state.noTurns) return { error: "ERR the store cannot take a turn" };
          if (strings.has(key)) return { result: null };
        }
        strings.set(key, a[0]!);
        const ex = a.indexOf("EX");
        if (ex >= 0) ttls.set(key, Number(a[ex + 1]));
        else ttls.delete(key);
        return { result: "OK" };
      }
      case "EVAL": {
        // The one script these modules send: delete KEYS[1] only while it still holds ARGV[1].
        const [, name, held] = a;
        if (key !== "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end") return { error: "UNSUPPORTED EVAL" };
        return { result: strings.get(name!) === held && strings.delete(name!) ? 1 : 0 };
      }
      case "GET":
        return { result: strings.get(key) ?? null };
      case "MGET":
        return { result: [key, ...a].map((k) => strings.get(k) ?? null) };
      case "DEL":
        return { result: strings.delete(key) ? 1 : 0 };
      case "INCR":
      case "DECR":
      case "INCRBY": {
        const d = op === "INCR" ? 1n : op === "DECR" ? -1n : BigInt(a[0]!);
        const next = BigInt(strings.get(key) ?? "0") + d;
        strings.set(key, next.toString());
        return { result: Number(next) };
      }
      case "EXPIRE":
      case "PEXPIRE":
        return { result: 1 };
      default:
        return { error: `UNSUPPORTED ${op}` };
    }
  };
  const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    if (u.origin === "https://rpc.counted.test") return Response.json({});
    if (u.origin !== "https://fake-kv.test") throw new Error(`unexpected fetch ${u.href}`);
    if (state.down === "throw") throw new TypeError("fetch failed");
    if (state.down === "500") return new Response("{}", { status: 500 });
    if (u.pathname === "/pipeline") {
      const cmds = (JSON.parse(String(init?.body ?? "[]")) as unknown[][]).map((c) => c.map(String));
      pipelines.push(cmds);
      return Response.json(cmds.map(run));
    }
    const segs = u.pathname.split("/").slice(1).map(decodeURIComponent);
    return Response.json(run([segs[0]!.toUpperCase(), ...segs.slice(1)]));
  }) as typeof fetch;
  const install = () => {
    process.env.KV_REST_API_URL = "https://fake-kv.test";
    process.env.KV_REST_API_TOKEN = "t";
    globalThis.fetch = fakeFetch;
  };
  install();
  return {
    strings,
    zsets,
    pipelines,
    state,
    install,
    reset() {
      strings.clear();
      ttls.clear();
      zsets.clear();
      pipelines.length = 0;
      state.down = false;
      state.noTurns = false;
    },
    score(key: string, member: string): number | undefined {
      return zsets.get(key)?.get(member);
    },
    count(key: string): number {
      return Number(strings.get(key) ?? "0");
    },
    ttl(key: string): number | undefined {
      return ttls.get(key);
    },
  };
}

function withoutStore<T>(run: () => Promise<T>): Promise<T> {
  const url = process.env.KV_REST_API_URL;
  const token = process.env.KV_REST_API_TOKEN;
  delete process.env.KV_REST_API_URL;
  delete process.env.KV_REST_API_TOKEN;
  return run().finally(() => {
    process.env.KV_REST_API_URL = url;
    process.env.KV_REST_API_TOKEN = token;
  });
}

/* ------------------------------ the escrow and its RPC ------------------------------ */

interface ModelLink {
  kind: "drop" | "pool";
  sender: string;
  amount: bigint;
  expiry: number;
  settled: boolean;
}

type SendPlan = "PENDING" | "TRY_AGAIN_LATER" | "ERROR" | "THROW_UNANSWERED";
type GetPlan = "SUCCESS" | "FAILED" | "NOT_FOUND";

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const field = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: sym(k), val: v });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const u64 = (n: number) => nativeToScVal(BigInt(n), { type: "u64" });
const POOL_SLOTS = 4;

/** A stored record exactly as `#[contracttype]` encodes it: a map of its fields, keys in name order. */
function recordOf(l: ModelLink): xdr.ScVal {
  const sender = Address.fromString(l.sender).toScVal();
  if (l.kind === "drop") {
    return xdr.ScVal.scvMap([field("amount", i128(l.amount)), field("claimed", xdr.ScVal.scvBool(l.settled)), field("expiry", u64(l.expiry)), field("sender", sender)]);
  }
  return xdr.ScVal.scvMap([
    field("amount_per", i128(l.amount / BigInt(POOL_SLOTS))),
    field("claimed", xdr.ScVal.scvU32(l.settled ? POOL_SLOTS : 1)),
    field("expiry", u64(l.expiry)),
    field("remaining", i128(l.settled ? 0n : l.amount)),
    field("sender", sender),
    field("slots", xdr.ScVal.scvU32(POOL_SLOTS)),
  ]);
}

const simError = (error: string) => ({ _parsed: true, latestLedger: 1, events: [], error }) as unknown as rpc.Api.SimulateTransactionResponse;
const simOk = (resourceFee: number, retval: xdr.ScVal, extra: Record<string, unknown> = {}) =>
  ({
    _parsed: true,
    latestLedger: 1,
    events: [],
    minResourceFee: String(resourceFee),
    transactionData: new SorobanDataBuilder().setResourceFee(resourceFee),
    result: { auth: [], retval },
    ...extra,
  }) as unknown as rpc.Api.SimulateTransactionResponse;

function invokeOf(tx: Transaction): { contract: string; fn: string; args: xdr.ScVal[]; auth: unknown[] } {
  const op = tx.operations[0] as { func?: xdr.HostFunction; auth?: unknown[] };
  const ic = op.func!.invokeContract();
  return { contract: Address.fromScAddress(ic.contractAddress()).toString(), fn: ic.functionName().toString(), args: ic.args(), auth: op.auth ?? [] };
}

/**
 * The escrow behind a fake Soroban RPC. `plan` is what the next calls answer: the ledger's clock
 * (behind ours, to reach the contract's own NotExpired), a contract refusal for chosen links, the
 * old wasm with no return entrypoint, recorded authorization, a restore, the resource fee, and what
 * sending and polling answer. `counted` puts every call on the Worker's subrequest meter.
 */
function fakeEscrow() {
  const links = new Map<string, ModelLink>();
  const calls = { getAccount: 0, view: 0, simulate: 0, send: 0, get: 0 };
  const plan = {
    ledgerNow: () => nowSeconds,
    refuse: new Map<string, string>(),
    missingFunction: false,
    auth: false,
    restore: false,
    resourceFee: 60_000,
    send: "PENDING" as SendPlan,
    get: (_n: number): GetPlan => "SUCCESS",
    viewRaw: undefined as xdr.ScVal | undefined,
    viewError: undefined as string | undefined,
    /** The second the ledger holding a landed transaction closed, as the RPC names it. */
    closedAt: undefined as number | undefined,
    counted: false,
  };
  const sent: Array<Transaction | FeeBumpTransaction> = [];
  const pending = new Map<string, string>();
  const polls = new Map<string, number>();
  const hop = async (m: string) => {
    if (plan.counted) await fetch(`https://rpc.counted.test/${m}`);
  };
  const rpcClient: RelayRpc = {
    async getAccount(a) {
      await hop("getAccount");
      calls.getAccount++;
      return new Account(a, "100");
    },
    async simulateTransaction(tx) {
      await hop("simulateTransaction");
      const { fn, args } = invokeOf(tx as Transaction);
      const hex = Buffer.from(args[0]!.bytes()).toString("hex");
      const l = links.get(hex);
      if (fn === "get_drop" || fn === "get_pool") {
        calls.view++;
        if (plan.viewError) return simError(plan.viewError);
        const match = l && l.kind === (fn === "get_drop" ? "drop" : "pool");
        return simOk(0, plan.viewRaw ?? (match ? recordOf(l) : xdr.ScVal.scvVoid()));
      }
      calls.simulate++;
      if (plan.missingFunction) return simError("HostError: Error(WasmVm, MissingValue)\n\nEvent log (newest first):\n   0: [Diagnostic Event] ...");
      if (!l) return simError("HostError: Error(Contract, #2)");
      if (l.settled) return simError(`HostError: Error(Contract, #${l.kind === "drop" ? 3 : 7})`);
      if (plan.ledgerNow() < l.expiry) return simError("HostError: Error(Contract, #4)");
      const refusal = plan.refuse.get(hex);
      if (refusal) return simError(`${refusal}\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error] data:[${l.sender}, ${l.amount}]`);
      const extra: Record<string, unknown> = {};
      if (plan.auth) {
        extra.result = {
          auth: [
            new xdr.SorobanAuthorizationEntry({
              credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
              rootInvocation: new xdr.SorobanAuthorizedInvocation({
                function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
                  new xdr.InvokeContractArgs({ contractAddress: Address.fromString(CONTRACT).toScAddress(), functionName: fn, args }),
                ),
                subInvocations: [],
              }),
            }),
          ],
          retval: xdr.ScVal.scvVoid(),
        };
      }
      if (plan.restore) extra.restorePreamble = { minResourceFee: "100000", transactionData: new SorobanDataBuilder() };
      return simOk(plan.resourceFee, xdr.ScVal.scvVoid(), extra);
    },
    async sendTransaction(tx) {
      await hop("sendTransaction");
      calls.send++;
      sent.push(tx);
      if (plan.send === "THROW_UNANSWERED") throw new TypeError("fetch failed: socket hang up");
      const hash = tx.hash().toString("hex");
      const inner = "innerTransaction" in tx ? tx.innerTransaction : tx;
      pending.set(hash, Buffer.from(invokeOf(inner).args[0]!.bytes()).toString("hex"));
      return { status: plan.send, hash, latestLedger: 1, latestLedgerCloseTime: 0, ...(plan.send === "ERROR" ? { errorResult: { code: "txBadSeq" } } : {}) } as unknown as rpc.Api.SendTransactionResponse;
    },
    async getTransaction(hash) {
      await hop("getTransaction");
      calls.get++;
      const n = (polls.get(hash) ?? 0) + 1;
      polls.set(hash, n);
      const st = plan.get(n);
      if (st === "SUCCESS") {
        const hex = pending.get(hash);
        const l = hex ? links.get(hex) : undefined;
        if (l) l.settled = true;
      }
      return {
        status: rpc.Api.GetTransactionStatus[st],
        txHash: hash,
        latestLedger: 1,
        latestLedgerCloseTime: 0,
        oldestLedger: 1,
        oldestLedgerCloseTime: 0,
        // A string of digits, the way the RPC sends it (and the SDK passes it on).
        ...(st !== "NOT_FOUND" && plan.closedAt !== undefined ? { createdAt: String(plan.closedAt) } : {}),
      } as unknown as rpc.Api.GetTransactionResponse;
    },
  };
  const add = (link: IndexedLink, o: Partial<ModelLink> = {}) => {
    links.set(link.linkHex, { kind: link.kind, sender: alice.publicKey(), amount: 50_000_000n, expiry: T0 - 3_600, settled: false, ...o });
    return link;
  };
  return { links, calls, plan, sent, rpcClient, add, deps: (): ReturnDeps => ({ rpc: () => rpcClient, pollMs: 0, maxPolls: 3, now: clock }) };
}

/** The real sponsor signer behind a recorder; `throws` makes it fail the way an unreachable KMS does. */
function recordingSigner(throws = false) {
  const signed: Array<Transaction | FeeBumpTransaction> = [];
  const real = signerFromSecret(sponsor.secret());
  const signer: SponsorSigner = {
    publicKey: () => sponsor.publicKey(),
    sign: (tx) => {
      if (throws) throw new Error("kms: the key could not be reached");
      signed.push(tx);
      return real.sign(tx);
    },
  };
  return { signer, signed };
}

/** A one-channel pool that counts its leases and releases (the relays only use `enabled` and `lease`). */
function oneChannel() {
  const channel = Keypair.random();
  const state = { leased: 0, released: 0 };
  const manager = {
    enabled: true,
    async lease() {
      state.leased++;
      return { keypair: channel, publicKey: channel.publicKey(), release: async () => void state.released++ };
    },
  } as unknown as ChannelManager;
  return { manager, state, channel };
}

async function main() {
  console.log("============================================================");
  console.log(" V2 RETURN TESTS (offline)");
  console.log("============================================================\n");
  process.env.STELLAR_NETWORK = "testnet";
  delete process.env.CAPS_FAIL_CLOSED;
  delete process.env.MAX_DAY_RETURNS;
  delete process.env.MAX_DAY_FEE_XLM;
  setRelayPollMsForTests(0);
  const realFetch = globalThis.fetch;
  const kv = installStore();

  /* ------------------------------ [1] the schedule ------------------------------ */
  console.log("[1] which job a trigger runs, and wrangler.toml agrees");
  {
    // 10 UTC: not one of the state-expiry keeper's hours, which take the sweep's minute 48 (checked below).
    const at = (minute: number) => Date.UTC(2026, 11, 11, 10, minute);
    check("the watchdog's trigger runs the watchdog", scheduledJob(WATCHDOG_CRON, at(15)) === "watchdog");
    const testnetJobs = [3, 7, 18, 22, 33, 37, 48, 52].map((m) => `${m}:${scheduledJob(TESTNET_SWEEP_CRON, at(m))}`).join(" ");
    check(
      "testnet's second trigger: the return sweep at 3, 18, 33, 48 and the demo link sweep at 7, 22, 37, 52",
      testnetJobs === "3:return-sweep 7:demo-sweep 18:return-sweep 22:demo-sweep 33:return-sweep 37:demo-sweep 48:return-sweep 52:demo-sweep",
      testnetJobs,
    );
    check("mainnet's second trigger only ever runs the return sweep", [3, 7, 18, 22].every((m) => scheduledJob(MAINNET_SWEEP_CRON, at(m)) === "return-sweep"));
    check("an expression this module does not know runs the watchdog, never nothing", scheduledJob("0 * * * *", at(0)) === "watchdog" && scheduledJob(undefined, undefined) === "watchdog");
    check("the shared trigger with no time on the event runs the return sweep, which can only pay a link's own sender", scheduledJob(TESTNET_SWEEP_CRON, undefined) === "return-sweep");
    const keeperAt = (hour: number) => Date.UTC(2026, 11, 11, hour, 48);
    check(
      "the state-expiry keeper takes the sweep's minute 48 at 03, 09, 15 and 21 UTC, on both Workers, and nowhere else",
      [3, 9, 15, 21].every((h) => scheduledJob(TESTNET_SWEEP_CRON, keeperAt(h)) === "expiry-keeper" && scheduledJob(MAINNET_SWEEP_CRON, keeperAt(h)) === "expiry-keeper") &&
        [0, 4, 10, 22].every((h) => scheduledJob(MAINNET_SWEEP_CRON, keeperAt(h)) === "return-sweep") &&
        scheduledJob(WATCHDOG_CRON, Date.UTC(2026, 11, 11, 3, 45)) === "watchdog",
    );
    const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    const [testnetPart = "", mainnetPart = ""] = toml.split("\n[env.mainnet]\n");
    const crons = (part: string) => {
      const m = /\[(?:env\.mainnet\.)?triggers\][^[]*?crons\s*=\s*\[([^\]]*)\]/.exec(part);
      return m ? [...m[1]!.matchAll(/"([^"]+)"/g)].map((x) => x[1]!) : [];
    };
    const t = crons(testnetPart);
    const mn = crons(mainnetPart);
    check("the testnet Worker's triggers are exactly the watchdog and the shared sweep", JSON.stringify(t) === JSON.stringify([WATCHDOG_CRON, TESTNET_SWEEP_CRON]), JSON.stringify(t));
    check("the mainnet Worker's triggers are exactly the watchdog and the return sweep", JSON.stringify(mn) === JSON.stringify([WATCHDOG_CRON, MAINNET_SWEEP_CRON]), JSON.stringify(mn));
    check("both Workers together stay inside the account's five Cron Triggers", t.length + mn.length <= 5, String(t.length + mn.length));
  }

  /* ------------------------------ [2] the index ------------------------------ */
  console.log("\n[2] the return index: one sorted set of due rows, a try count, a parked set");
  {
    kv.reset();
    const a = drop();
    check("a member is the kind's letter and the link id, and reads back", JSON.stringify(linkOfMember(memberOf(a))) === JSON.stringify(a) && memberOf(pool(a.linkHex)).startsWith("p:"));
    check(
      "anything this module did not write reads as nothing",
      [`x:${a.linkHex}`, `d:${a.linkHex.slice(1)}`, `d:${a.linkHex.toUpperCase()}`, `d-${a.linkHex}`, 7, null].every((m) => linkOfMember(m) === null),
    );
    check("a kind is 'drop' or 'pool' and nothing else, a prototype key included", isReturnKind("drop") && isReturnKind("pool") && !isReturnKind("toString") && !isReturnKind("DROP"));
    check("the first record of a link is written", (await recordLink(SCOPE, a, T0 + 100)) === true && kv.score(dueKey(SCOPE), memberOf(a)) === T0 + 100);
    check("a replayed record does not move the row (NX: the first write is the truth)", (await recordLink(SCOPE, a, T0 + 999)) === false && kv.score(dueKey(SCOPE), memberOf(a)) === T0 + 100);
    let threw = "";
    try {
      await recordLink(SCOPE, drop(), -5);
    } catch (e) {
      threw = (e as Error).message;
    }
    check("a score that is not a whole number of seconds is refused, never written", /whole number of seconds/.test(threw) && kv.pipelines.length === 2, threw);

    kv.reset();
    const [r1, r2, r3] = [drop(), pool(), drop()];
    await recordLink(SCOPE, r3, T0 + 300);
    await recordLink(SCOPE, r1, T0 + 100);
    await recordLink(SCOPE, r2, T0 + 200);
    kv.zsets.get(dueKey(SCOPE))!.set("junk-member", T0);
    const due = await dueLinks(SCOPE, T0 + 250, 10);
    check("the due rows come oldest first, a future row and a foreign member left out", due.map((d) => d.linkHex).join() === [r1, r2].map((d) => d.linkHex).join() && due[1]!.kind === "pool" && due[0]!.dueAt === T0 + 100);
    check("a member this code cannot read is dropped by the read that met it, so it never holds the head", kv.score(dueKey(SCOPE), "junk-member") === undefined);
    check("and `limit` bounds the read", (await dueLinks(SCOPE, T0 + 1_000, 1)).length === 1);
    const look = await lookupLink(SCOPE, r3);
    check("a listed row says when it is due", look.indexed && !look.parked && look.dueAt === T0 + 300);
    check("an unknown link is not listed", !(await lookupLink(SCOPE, drop())).indexed);

    await deferLink(SCOPE, r1, T0 + 5_000);
    check("a deferral moves the row's time", kv.score(dueKey(SCOPE), memberOf(r1)) === T0 + 5_000);
    await settleLink(SCOPE, r1);
    await deferLink(SCOPE, r1, T0 + 9_000);
    check("a deferral never brings back a row that was settled (XX)", kv.score(dueKey(SCOPE), memberOf(r1)) === undefined && !(await lookupLink(SCOPE, r1)).indexed);

    let last = { parked: false, tries: 0 };
    for (let i = 0; i < 3; i++) last = await retryLink(SCOPE, r2, T0 + 10_000, 2, T0);
    check("a link that keeps failing is counted, then parked past its tries", last.parked && last.tries === 3 && kv.score(dueKey(SCOPE), memberOf(r2)) === undefined && kv.score(parkedKey(SCOPE), memberOf(r2)) === T0);
    const parked = await lookupLink(SCOPE, r2);
    check("a parked link is still listed (the route may give it one more try), with no due time", parked.indexed && parked.parked && parked.dueAt === null);
    await unparkLink(SCOPE, r2, T0 + 20_000);
    check("unparking puts it back on the schedule with its tries forgotten", kv.score(dueKey(SCOPE), memberOf(r2)) === T0 + 20_000 && kv.score(parkedKey(SCOPE), memberOf(r2)) === undefined && kv.score(triesKey(SCOPE), memberOf(r2)) === undefined);
    await settleLink(SCOPE, r2);
    check("settling drops a link from all three sets", [dueKey, triesKey, parkedKey].every((k) => kv.score(k(SCOPE), memberOf(r2)) === undefined));

    kv.reset();
    await recordLink(SCOPE, drop(), T0 - 10);
    await recordLink(SCOPE, drop(), T0 + 10);
    const parkMe = drop();
    await recordLink(SCOPE, parkMe, T0 - 5);
    await retryLink(SCOPE, parkMe, T0, 0, T0);
    const counts = await indexCounts(SCOPE, T0);
    check("the counts: waiting rows, due rows among them, parked rows", counts.waiting === 2 && counts.due === 1 && counts.parked === 1, JSON.stringify(counts));
    kv.strings.set(sweepStampKey(SCOPE), JSON.stringify({ at: "2027-01-15T08:00:00.000Z", looked: 2 }));
    const health = await indexHealth(SCOPE, T0);
    check("/health's reading is the counts and the last run's stamp, in one round trip", health.lastSweep?.looked === 2 && health.due === 1 && kv.pipelines.at(-1)!.length === 4);
    const backlog = await returnBacklog(SCOPE, T0);
    check(
      "the watchdog's reading adds the head of the queue (the row that has waited longest), still in one round trip",
      backlog.waiting === 2 && backlog.due === 1 && backlog.parked === 1 && backlog.lastSweep?.looked === 2 && backlog.oldestDueAt === T0 - 10 && kv.pipelines.at(-1)!.length === 5,
      JSON.stringify(backlog),
    );
    kv.reset();
    await recordLink(SCOPE, drop(), T0 + 900);
    const ahead = await returnBacklog(SCOPE, T0);
    check("a queue whose head lies ahead: nothing is due, and the head says when", ahead.due === 0 && ahead.waiting === 1 && ahead.oldestDueAt === T0 + 900 && ahead.lastSweep === null, JSON.stringify(ahead));
    kv.reset();
    const none = await returnBacklog(SCOPE, T0);
    check("an empty index: zero everywhere and no head", none.waiting === 0 && none.due === 0 && none.parked === 0 && none.oldestDueAt === null && none.lastSweep === null, JSON.stringify(none));
    kv.state.down = "500";
    const backlogDown = await returnBacklog(SCOPE, T0).then(() => "", (e: unknown) => (e as Error).message);
    kv.state.down = false;
    check("and a store that answers 500 is an error for it too, never an empty backlog", /returned 500/.test(backlogDown), backlogDown);

    const missing = await withoutStore(() => dueLinks(SCOPE, T0, 5).then(() => null, (e: unknown) => e));
    check("with no store configured the index says so with its own error", missing instanceof ReturnIndexMissingError);
    kv.state.down = "500";
    const down = await dueLinks(SCOPE, T0, 5).then(() => "", (e: unknown) => (e as Error).message);
    kv.state.down = false;
    check("a store that answers 500 is an error, never an empty list", /returned 500/.test(down), down);
  }

  /* ------------------------------ [3] reading the record ------------------------------ */
  console.log("\n[3] what the escrow holds for a link, from its own read");
  {
    const esc = fakeEscrow();
    const open = esc.add(drop(), { expiry: T0 - 60, amount: 12_345n });
    const settled = esc.add(drop(), { settled: true });
    const openPool = esc.add(pool());
    const emptyPool = esc.add(pool(), { settled: true });
    const s1 = await readLinkState(esc.rpcClient, TESTNET, open);
    check("an open one-to-one link: its sender, its amount and its expiry", s1.state === "open" && s1.sender === alice.publicKey() && s1.amountStroops === 12_345n && s1.expiry === T0 - 60, JSON.stringify(s1, (_k, v) => (typeof v === "bigint" ? String(v) : v)));
    check("a one-to-one link whose flag is set is settled", (await readLinkState(esc.rpcClient, TESTNET, settled)).state === "settled");
    const s3 = await readLinkState(esc.rpcClient, TESTNET, openPool);
    check("an open group link reads its remainder", s3.state === "open" && s3.amountStroops === 50_000_000n);
    check("a group link with nothing left is settled", (await readLinkState(esc.rpcClient, TESTNET, emptyPool)).state === "settled");
    check("a link the escrow does not hold is missing", (await readLinkState(esc.rpcClient, TESTNET, drop())).state === "missing");
    check("a drop id read as a pool is missing (the kinds are separate stores)", (await readLinkState(esc.rpcClient, TESTNET, pool(open.linkHex))).state === "missing");
    check("a read signs nothing and sends nothing", esc.calls.send === 0 && esc.calls.simulate === 0 && esc.calls.view === 6);
  }

  /* ------------------------------ [4] one return ------------------------------ */
  console.log("\n[4] one return: one call, built here, bounded, paid once, watched");
  {
    kv.reset();
    __resetReturnBudgetForTests();
    const esc = fakeEscrow();
    const link = esc.add(drop(), { expiry: T0 - 600 });
    const rec = recordingSigner();
    const out = await relayReturn(TESTNET, rec.signer, link, undefined, esc.deps());
    check("an open, expired link goes home: returned, with the transaction's hash", out.status === "returned" && /^[0-9a-f]{64}$/.test((out as { hash: string }).hash), JSON.stringify(out));
    const tx = rec.signed[0] as Transaction;
    const inv = invokeOf(tx);
    check("the sponsor signed exactly one transaction", rec.signed.length === 1 && esc.calls.send === 1);
    check(
      "it is ONE call: return_drop on the current escrow with the link id as its only argument",
      tx.operations.length === 1 && inv.contract === CONTRACT && inv.fn === "return_drop" && inv.args.length === 1 && Buffer.from(inv.args[0]!.bytes()).toString("hex") === link.linkHex,
      `${inv.fn} ${inv.args.length}`,
    );
    check("sourced by the sponsor, and carrying no authorization entry", tx.source === sponsor.publicKey() && inv.auth.length === 0);
    check("its fee is the simulation's resource fee plus the return's own inclusion bid", tx.fee === String(60_000 + V2_RETURN_INCLUSION_FEE), tx.fee);
    check("the day's return counter took one", kv.count(returnDayKey(clock(), "testnet")) === 1);
    check("the fee budget counted the bid", kv.count(feeDayKey(clock(), "testnet")) === 60_000 + V2_RETURN_INCLUSION_FEE);
    check("and the escrow now reads the link as settled", (await readLinkState(esc.rpcClient, TESTNET, link)).state === "settled");

    const timed = esc.add(drop(), { expiry: T0 - 600 });
    esc.plan.closedAt = T0 + 6;
    const timedOut = await relayReturn(TESTNET, recordingSigner().signer, timed, undefined, esc.deps());
    esc.plan.closedAt = undefined;
    check("the return carries the second its ledger closed, and none when the RPC names none", timedOut.status === "returned" && timedOut.at === T0 + 6 && !("earlier" in timedOut) && !("at" in out), JSON.stringify(timedOut));
    check(
      "the close time is read as the RPC sends it, a string, and as the SDK's type says, a number; anything else is no time",
      closeSecondOf({ createdAt: "1797234072" }) === 1_797_234_072 &&
        closeSecondOf({ createdAt: 1_797_234_072 }) === 1_797_234_072 &&
        [{}, null, undefined, { createdAt: "" }, { createdAt: "0" }, { createdAt: 0 }, { createdAt: -5 }, { createdAt: 1.5 }, { createdAt: " 1797234072" }, { createdAt: "2026-12-14T07:41:12Z" }, { createdAt: null }, { createdAt: true }].every((x) => closeSecondOf(x) === undefined),
    );

    const p = esc.add(pool(), { expiry: T0 - 600 });
    const rec2 = recordingSigner();
    const outPool = await relayReturn(TESTNET, rec2.signer, p, undefined, esc.deps());
    check("a group link goes home through return_pool", outPool.status === "returned" && invokeOf(rec2.signed[0] as Transaction).fn === "return_pool");

    const ch = oneChannel();
    const viaChannel = esc.add(drop(), { expiry: T0 - 600 });
    const rec3 = recordingSigner();
    const outCh = await relayReturn(TESTNET, rec3.signer, viaChannel, ch.manager, esc.deps());
    const bump = rec3.signed[0] as FeeBumpTransaction;
    check(
      "with the channel pool on: the channel sources the call, the sponsor pays through a fee bump, the lease is freed once",
      outCh.status === "returned" && "innerTransaction" in bump && bump.feeSource === sponsor.publicKey() && bump.innerTransaction.source === ch.channel.publicKey() && ch.state.leased === 1 && ch.state.released === 1,
    );

    const before = { send: esc.calls.send, simulate: esc.calls.simulate };
    const nothing = await relayReturn(TESTNET, recordingSigner().signer, drop(), undefined, esc.deps());
    check("a link the escrow does not hold: nothing to return, and no return simulated", nothing.status === "nothing" && (nothing as { why: string }).why === "not-found" && esc.calls.simulate === before.simulate);
    const done = await relayReturn(TESTNET, recordingSigner().signer, link, undefined, esc.deps());
    check("a settled link: nothing to return", done.status === "nothing" && (done as { why: string }).why === "settled" && esc.calls.send === before.send);

    // The escrow keeps ONE flag for claimed, taken back and returned: only the transaction says which.
    const lateHash = "5e".repeat(32);
    const lateLook = { send: esc.calls.send, simulate: esc.calls.simulate };
    esc.plan.closedAt = T0 - 120;
    const landedLate = await relayReturn(TESTNET, recordingSigner().signer, { ...link, sent: lateHash }, undefined, esc.deps());
    esc.plan.closedAt = undefined;
    check(
      "a settled link whose earlier return had not been seen to land: that transaction is on the ledger, so it was returned, by it, then",
      landedLate.status === "returned" && landedLate.hash === lateHash && landedLate.at === T0 - 120 && landedLate.earlier === true && esc.calls.send === lateLook.send && esc.calls.simulate === lateLook.simulate,
      JSON.stringify(landedLate),
    );
    esc.plan.get = () => "FAILED";
    const lateFailed = await relayReturn(TESTNET, recordingSigner().signer, { ...link, sent: lateHash }, undefined, esc.deps());
    esc.plan.get = () => "NOT_FOUND";
    const lateNever = await relayReturn(TESTNET, recordingSigner().signer, { ...link, sent: lateHash }, undefined, esc.deps());
    esc.plan.get = () => "SUCCESS";
    check("and when that transaction failed, or never landed, somebody else settled the link: nothing, with no claim about a return", lateFailed.status === "nothing" && lateNever.status === "nothing");

    const fresh = esc.add(drop(), { expiry: T0 + 3_600 });
    const early = await relayReturn(TESTNET, recordingSigner().signer, fresh, undefined, esc.deps());
    check("before its expiry (plus the grace): not due, with the second it becomes due", early.status === "not-due" && (early as { dueAt: number }).dueAt === T0 + 3_600 + RETURN_GRACE_SECONDS);
    const justAt = esc.add(drop(), { expiry: T0 - 10 });
    check("inside the grace after its expiry: still not due (the ledger's clock may be behind)", (await relayReturn(TESTNET, recordingSigner().signer, justAt, undefined, esc.deps())).status === "not-due");

    const behind = esc.add(drop(), { expiry: T0 - 600 });
    esc.plan.ledgerNow = () => T0 - 700;
    const ledgerBehind = await relayReturn(TESTNET, recordingSigner().signer, behind, undefined, esc.deps());
    esc.plan.ledgerNow = () => nowSeconds;
    check("the ledger's clock behind ours (the contract's own NotExpired): not due, nothing signed", ledgerBehind.status === "not-due");

    esc.plan.missingFunction = true;
    const old = await relayReturn(TESTNET, recordingSigner().signer, behind, undefined, esc.deps());
    esc.plan.missingFunction = false;
    check("an escrow older than 0.4.0 (no return entrypoint): unsupported", old.status === "unsupported");

    const cannot = esc.add(drop(), { expiry: T0 - 600 });
    esc.plan.refuse.set(cannot.linkHex, "HostError: Error(Contract, #10)");
    const rec4 = recordingSigner();
    const blocked = await relayReturn(TESTNET, rec4.signer, cannot, undefined, esc.deps());
    check("a return the contract refuses for this link: blocked, nothing signed", blocked.status === "blocked" && rec4.signed.length === 0, JSON.stringify(blocked));
    check("and the reason carries the first line only: not the sender's address, not the amount", !(blocked as { reason: string }).reason.includes(alice.publicKey()) && !(blocked as { reason: string }).reason.includes("50000000"), (blocked as { reason: string }).reason);
    esc.plan.refuse.clear();

    esc.plan.auth = true;
    const rec5 = recordingSigner();
    const asks = await relayReturn(TESTNET, rec5.signer, cannot, undefined, esc.deps());
    esc.plan.auth = false;
    check("a simulation that records an authorization is refused: the sponsor never gives one", asks.status === "blocked" && /authorization/.test((asks as { reason: string }).reason) && rec5.signed.length === 0);
    esc.plan.restore = true;
    const archived = await relayReturn(TESTNET, recordingSigner().signer, cannot, undefined, esc.deps());
    esc.plan.restore = false;
    check("a simulation that asks for a restore first: blocked, for an operator", archived.status === "blocked" && /restore/.test((archived as { reason: string }).reason));
    const countBefore = kv.count(returnDayKey(clock(), "testnet"));
    esc.plan.resourceFee = V2_RETURN_FEE_CAP;
    const rec6 = recordingSigner();
    const dear = await relayReturn(TESTNET, rec6.signer, cannot, undefined, esc.deps());
    esc.plan.resourceFee = 60_000;
    check("a return whose fee would pass the ceiling is not paid, and takes no slot of the day", dear.status === "blocked" && rec6.signed.length === 0 && kv.count(returnDayKey(clock(), "testnet")) === countBefore, JSON.stringify(dear));

    // Under the ceiling for the inner, over it for what the fee bump bids: the channel path is refused.
    esc.plan.resourceFee = V2_RETURN_FEE_CAP - 150_000;
    const chCap = oneChannel();
    const rec6b = recordingSigner();
    const dearBump = await relayReturn(TESTNET, rec6b.signer, cannot, chCap.manager, esc.deps());
    esc.plan.resourceFee = 60_000;
    check(
      "on the channel path the ceiling holds for the fee bump's bid (one inclusion bid above the inner's), the lease given back",
      dearBump.status === "blocked" && rec6b.signed.length === 0 && kv.count(returnDayKey(clock(), "testnet")) === countBefore && chCap.state.released === 1,
      JSON.stringify(dearBump),
    );

    process.env.MAX_DAY_RETURNS = String(countBefore);
    const rec7 = recordingSigner();
    const over = await relayReturn(TESTNET, rec7.signer, cannot, undefined, esc.deps());
    delete process.env.MAX_DAY_RETURNS;
    check("past the day's return budget: refused before the signature, and the counter given back", over.status === "budget" && rec7.signed.length === 0 && kv.count(returnDayKey(clock(), "testnet")) === countBefore);

    kv.strings.set(feeDayKey(clock(), "testnet"), String(10n ** 15n));
    const rec8 = recordingSigner();
    const feeSpent = await relayReturn(TESTNET, rec8.signer, cannot, undefined, esc.deps());
    kv.strings.delete(feeDayKey(clock(), "testnet"));
    check("the day's sponsor fee budget spent: budget, nothing signed, the return slot given back", feeSpent.status === "budget" && (feeSpent as { reason: string }).reason === FEE_BUDGET_REFUSAL && rec8.signed.length === 0 && kv.count(returnDayKey(clock(), "testnet")) === countBefore);

    esc.plan.send = "TRY_AGAIN_LATER";
    const busy = await relayReturn(TESTNET, recordingSigner().signer, cannot, undefined, esc.deps());
    esc.plan.send = "PENDING";
    check("the network will not queue it: busy, and the slot comes back (nothing is on the network)", busy.status === "busy" && kv.count(returnDayKey(clock(), "testnet")) === countBefore);

    const ch2 = oneChannel();
    esc.plan.get = () => "NOT_FOUND";
    const unseen = await relayReturn(TESTNET, recordingSigner().signer, cannot, ch2.manager, esc.deps());
    esc.plan.get = () => "SUCCESS";
    check("sent and not seen to land: unconfirmed with the hash, the slot kept, the channel lease kept", unseen.status === "unconfirmed" && /^[0-9a-f]{64}$/.test((unseen as { hash: string }).hash) && kv.count(returnDayKey(clock(), "testnet")) === countBefore + 1 && ch2.state.released === 0);

    const ch3 = oneChannel();
    esc.plan.send = "THROW_UNANSWERED";
    const lost = await relayReturn(TESTNET, recordingSigner().signer, cannot, ch3.manager, esc.deps());
    esc.plan.send = "PENDING";
    check("a send whose answer was lost: unconfirmed with the hash, the lease kept", lost.status === "unconfirmed" && !!(lost as { hash?: string }).hash && ch3.state.released === 0);

    esc.plan.get = () => "FAILED";
    const failed = await relayReturn(TESTNET, recordingSigner().signer, cannot, undefined, esc.deps());
    esc.plan.get = () => "SUCCESS";
    check("included and failed (somebody settled it first): failed, with the hash", failed.status === "failed" && !!(failed as { hash?: string }).hash);

    const before2 = kv.count(returnDayKey(clock(), "testnet"));
    const ch4 = oneChannel();
    const kms = recordingSigner(true);
    const faulted = await relayReturn(TESTNET, kms.signer, cannot, ch4.manager, esc.deps()).then(() => "", (e: unknown) => (e as Error).message);
    check("a signer that cannot sign is a fault of the run, thrown, the slot and the lease given back", /kms/.test(faulted) && kv.count(returnDayKey(clock(), "testnet")) === before2 && ch4.state.released === 1, faulted);

    const badKind = await relayReturn(TESTNET, recordingSigner().signer, { kind: "toString" as "drop", linkHex: cannot.linkHex }, undefined, esc.deps()).then(() => "", (e: unknown) => (e as Error).message);
    const badHex = await relayReturn(TESTNET, recordingSigner().signer, { kind: "drop", linkHex: cannot.linkHex.toUpperCase() }, undefined, esc.deps()).then(() => "", (e: unknown) => (e as Error).message);
    check("a kind or a link id that is not one is refused before any read", /kind/.test(badKind) && /lowercase hex/.test(badHex));

    esc.plan.viewRaw = xdr.ScVal.scvU32(7);
    const odd = await relayReturn(TESTNET, recordingSigner().signer, cannot, undefined, esc.deps());
    esc.plan.viewRaw = undefined;
    check("a read that answers something that is not a record: blocked, never read as settled", odd.status === "blocked");

    check("the budget defaults: 500 a day on testnet, 60 on mainnet, mainnet fails closed", returnBudgetFromEnv("testnet").maxDayReturns === 500 && returnBudgetFromEnv("mainnet").maxDayReturns === 60 && returnBudgetFromEnv("mainnet").failClosed && !returnBudgetFromEnv("testnet").failClosed);
    const mainEsc = fakeEscrow();
    const mainLink = mainEsc.add(drop(), { expiry: T0 - 600 });
    const recM = recordingSigner();
    const noCounter = await withoutStore(() => relayReturn(MAINNET, recM.signer, mainLink, undefined, mainEsc.deps()));
    check("on mainnet with no counter store: no return is sent (fail-closed)", noCounter.status === "budget" && recM.signed.length === 0);
    kv.install();
  }

  /* ------------------------------ [5] the row after an outcome ------------------------------ */
  console.log("\n[5] the row after an outcome: the same rule for the sweep and the route");
  {
    kv.reset();
    const fresh = async () => {
      const l = drop();
      await recordLink(SCOPE, l, T0 - 100);
      return l;
    };
    const rowOf = (l: IndexedLink) => kv.score(dueKey(SCOPE), memberOf(l));
    const cases: Array<[ReturnOutcome, (l: IndexedLink, move: string) => boolean, string]> = [
      [{ status: "returned", hash: "h" }, (l, m) => m === "settled" && rowOf(l) === undefined, "returned: the row is gone"],
      [{ status: "nothing", why: "settled" }, (l, m) => m === "settled" && rowOf(l) === undefined, "nothing to return: the row is gone"],
      [{ status: "unconfirmed", hash: "h" }, (l, m) => m === "deferred" && rowOf(l) === T0 + RETURN_UNDECIDED_WAIT_SECONDS, "unconfirmed: looked at again in five minutes"],
      [{ status: "failed", hash: "h" }, (l, m) => m === "deferred" && rowOf(l) === T0 + RETURN_UNDECIDED_WAIT_SECONDS, "failed: looked at again in five minutes (the next read says why)"],
      [{ status: "not-due", dueAt: T0 + 900 }, (l, m) => m === "deferred" && rowOf(l) === T0 + 900, "not due: looked at again when it is"],
      [{ status: "not-due", dueAt: T0 - 50 }, (l, m) => m === "deferred" && rowOf(l) === T0 + RETURN_GRACE_SECONDS, "not due with a time already past: never sooner than the grace"],
      [{ status: "blocked", reason: "r" }, (l, m) => m === "retry" && rowOf(l) === T0 + RETURN_BLOCKED_WAIT_SECONDS && kv.score(triesKey(SCOPE), memberOf(l)) === 1, "blocked: one try counted, six hours"],
      [{ status: "unsupported" }, (l, m) => m === "kept" && rowOf(l) === T0 - 100, "unsupported: nothing learned about the link, the row stays"],
      [{ status: "budget", reason: "r" }, (l, m) => m === "kept" && rowOf(l) === T0 - 100, "budget: the row stays"],
      [{ status: "busy" }, (l, m) => m === "kept" && rowOf(l) === T0 - 100, "busy: the row stays"],
    ];
    for (const [outcome, ok, name] of cases) {
      const l = await fresh();
      const move = await applyOutcome(SCOPE, l, outcome, T0);
      check(name, ok(l, move), `${move} ${rowOf(l)}`);
    }
    const home = await fresh();
    await applyOutcome(SCOPE, home, { status: "returned", hash: "ab".repeat(32) }, T0);
    const homeLook = await lookupLink(SCOPE, home);
    check(
      "a return keeps its receipt with the hash and the second, in the settle's own round trip",
      !homeLook.indexed && homeLook.receipt?.status === "returned" && homeLook.receipt.hash === "ab".repeat(32) && homeLook.receipt.at === T0 && kv.ttl(receiptKey(SCOPE, home)) === RECEIPT_TTL_SECONDS,
      JSON.stringify(homeLook),
    );
    const gone = await fresh();
    await applyOutcome(SCOPE, gone, { status: "nothing", why: "settled" }, T0);
    check("nothing to return keeps a receipt that says so, with no hash", (await lookupLink(SCOPE, gone)).receipt?.status === "nothing");
    const waiting = await fresh();
    await applyOutcome(SCOPE, waiting, { status: "unconfirmed", hash: "cd".repeat(32) }, T0);
    const undecided = await lookupLink(SCOPE, waiting);
    check("an undecided return keeps no receipt: only the ledger can say it landed", undecided.receipt === null);
    check(
      "its hash is kept beside the row for the next look, for as long as the RPC remembers transactions",
      undecided.indexed && undecided.sent === "cd".repeat(32) && kv.ttl(sentKey(SCOPE, waiting)) === SENT_TTL_SECONDS && (await dueLinks(SCOPE, T0 + RETURN_UNDECIDED_WAIT_SECONDS, 10)).find((d) => d.linkHex === waiting.linkHex)?.sent === "cd".repeat(32),
      JSON.stringify(undecided),
    );
    await applyOutcome(SCOPE, waiting, { status: "unconfirmed", hash: "ef".repeat(32) }, T0);
    check("a later undecided return replaces it (the earlier one is past its time bound by then)", (await lookupLink(SCOPE, waiting)).sent === "ef".repeat(32));
    await applyOutcome(SCOPE, waiting, { status: "failed", hash: "aa".repeat(32) }, T0);
    check("a return that was included and refused leaves no hash behind as if it might have landed", (await lookupLink(SCOPE, waiting)).sent === "ef".repeat(32));
    await applyOutcome(SCOPE, waiting, { status: "returned", hash: "ef".repeat(32), at: T0 + 9, earlier: true }, T0 + 400);
    const closedLook = await lookupLink(SCOPE, waiting);
    check(
      "settled: the hash beside the row is gone, and the receipt keeps the ledger's second, not the look's",
      !closedLook.indexed && closedLook.sent === null && !kv.strings.has(sentKey(SCOPE, waiting)) && closedLook.receipt?.status === "returned" && closedLook.receipt.at === T0 + 9,
      JSON.stringify(closedLook),
    );
    check(
      "a stored receipt is read strictly: a bad hash, a missing second or a stranger's shape is no receipt",
      parseReceipt(JSON.stringify({ status: "returned", hash: "AB".repeat(32), at: 1 })) === null &&
        parseReceipt(JSON.stringify({ status: "returned", hash: "ab".repeat(32) })) === null &&
        parseReceipt(JSON.stringify({ status: "nothing", why: "lost", at: 1 })) === null &&
        parseReceipt("not json") === null &&
        parseReceipt(null) === null,
    );

    const stubborn = await fresh();
    let move = "";
    for (let i = 0; i <= RETURN_MAX_TRIES; i++) move = await applyOutcome(SCOPE, stubborn, { status: "blocked", reason: "r" }, T0);
    check(`blocked ${RETURN_MAX_TRIES + 1} times: parked, off the schedule`, move === "parked" && rowOf(stubborn) === undefined && kv.score(parkedKey(SCOPE), memberOf(stubborn)) === T0);
  }

  /* ------------------------------ [6] the sweep ------------------------------ */
  console.log("\n[6] the scheduled sweep: due rows oldest first, bounded, and it never throws");
  {
    kv.reset();
    __resetReturnBudgetForTests();
    const esc = fakeEscrow();
    const claimed = esc.add(drop(), { settled: true });
    const a = esc.add(drop(), { expiry: T0 - 900 });
    const p = esc.add(pool(), { expiry: T0 - 800 });
    const stuck = esc.add(drop(), { expiry: T0 - 700 });
    const later = esc.add(drop(), { expiry: T0 + 3_600 });
    esc.plan.refuse.set(stuck.linkHex, "HostError: Error(Contract, #10)");
    // The link that cannot go home is due before the two that can: the run stops at its submit bound
    // after the second return, so a row after them would wait for the next run (checked below).
    for (const [l, at] of [[claimed, T0 - 1_000], [stuck, T0 - 950], [a, T0 - 900], [p, T0 - 800], [later, T0 + 3_600]] as const) await recordLink(SCOPE, l, at);
    const lines: string[] = [];
    const rec = recordingSigner();
    const run = await sweepReturns(TESTNET, rec.signer, undefined, { log: (l) => lines.push(JSON.stringify(l)) }, esc.deps());
    check("it read the four due rows, oldest first, and not the future one", run.looked === 4 && lines.length === 4 && esc.links.get(later.linkHex)!.settled === false, JSON.stringify(run));
    check("the claimed link was dropped from the index without a transaction", kv.score(dueKey(SCOPE), memberOf(claimed)) === undefined && run.settled === 1);
    check("the open drop and the open pool went home", run.returned === 2 && esc.links.get(a.linkHex)!.settled && esc.links.get(p.linkHex)!.settled && rec.signed.length === 2);
    check("the link that cannot go home waits six hours with one try counted", kv.score(dueKey(SCOPE), memberOf(stuck)) === T0 + RETURN_BLOCKED_WAIT_SECONDS && kv.score(triesKey(SCOPE), memberOf(stuck)) === 1 && run.waiting === 1);
    check("the future row is untouched", kv.score(dueKey(SCOPE), memberOf(later)) === T0 + 3_600);
    check("one line per decision, with eight characters of the link id and never the whole key", lines.every((l) => !l.includes(a.linkHex)) && lines.some((l) => l.includes(a.linkHex.slice(0, 8))));
    const stamp = JSON.parse(kv.strings.get(sweepStampKey(SCOPE)) ?? "{}") as Record<string, unknown>;
    check("the run left its stamp for /health", stamp.looked === 4 && stamp.returned === 2 && typeof stamp.at === "string" && stamp.stopped === undefined, JSON.stringify(stamp));

    kv.reset();
    const many = Array.from({ length: 5 }, (_, i) => esc.add(drop(), { expiry: T0 - 600 + i }));
    for (const [i, l] of many.entries()) await recordLink(SCOPE, l, T0 - 600 + i);
    const capped = await sweepReturns(TESTNET, recordingSigner().signer, undefined, { noStamp: true, log: () => undefined }, esc.deps());
    check(`at most ${RETURN_SWEEP_MAX_SUBMITS} returns are sent in one run, and it says why it stopped`, capped.returned === RETURN_SWEEP_MAX_SUBMITS && /bound of one run/.test(capped.stopped ?? ""), JSON.stringify(capped));

    kv.reset();
    const x = esc.add(drop(), { expiry: T0 - 600 });
    const y = esc.add(drop(), { expiry: T0 - 500 });
    await recordLink(SCOPE, x, T0 - 600);
    await recordLink(SCOPE, y, T0 - 500);
    esc.plan.missingFunction = true;
    const old = await sweepReturns(TESTNET, recordingSigner().signer, undefined, { noStamp: true, log: () => undefined }, esc.deps());
    esc.plan.missingFunction = false;
    check("an escrow older than 0.4.0 ends the run at the first link, and keeps every row", old.looked === 1 && /older than 0.4.0/.test(old.stopped ?? "") && kv.score(dueKey(SCOPE), memberOf(x)) === T0 - 600 && kv.score(dueKey(SCOPE), memberOf(y)) === T0 - 500);

    esc.plan.get = () => "NOT_FOUND";
    const unseen = await sweepReturns(TESTNET, recordingSigner().signer, undefined, { noStamp: true, log: () => undefined }, esc.deps());
    esc.plan.get = () => "SUCCESS";
    check("a return not seen to land ends the run (the next one would share its sequence), its row deferred", unseen.looked === 1 && unseen.unconfirmed === 1 && /not seen to land/.test(unseen.stopped ?? "") && kv.score(dueKey(SCOPE), memberOf(x)) === T0 + RETURN_UNDECIDED_WAIT_SECONDS);

    // The ledger took that return a moment after the window closed. The run that looks again says so,
    // with the hash, and still has its own two returns to send.
    esc.links.get(x.linkHex)!.settled = true;
    const firstHash = (await lookupLink(SCOPE, x)).sent;
    // Two more links that can go home stand behind it, so a run that counted it would send only one.
    const z = esc.add(drop(), { expiry: T0 - 400 });
    await deferLink(SCOPE, y, T0 + RETURN_UNDECIDED_WAIT_SECONDS + 10);
    await recordLink(SCOPE, z, T0 + RETURN_UNDECIDED_WAIT_SECONDS + 20);
    nowSeconds = T0 + RETURN_UNDECIDED_WAIT_SECONDS + 60;
    esc.plan.closedAt = T0 + 21;
    const lateLines: string[] = [];
    const looksAgain = await sweepReturns(TESTNET, recordingSigner().signer, undefined, { noStamp: true, log: (l) => lateLines.push(`${l.link} ${l.status} ${l.hash ?? ""}`) }, esc.deps());
    esc.plan.closedAt = undefined;
    nowSeconds = T0;
    const kept = (await lookupLink(SCOPE, x)).receipt;
    check(
      "the next run finds it settled by that very transaction: returned, with its hash and the ledger's second, and it costs the run none of its returns",
      looksAgain.looked === 3 && looksAgain.returned === 3 && looksAgain.stopped === undefined && kept?.status === "returned" && kept.hash === firstHash && kept.at === T0 + 21 && lateLines.some((l) => l === `${x.linkHex.slice(0, 8)} returned ${firstHash}`),
      JSON.stringify({ looksAgain, kept, lateLines }),
    );

    kv.state.down = "throw";
    const storeDown = await sweepReturns(TESTNET, recordingSigner().signer, undefined, { log: () => undefined }, esc.deps());
    kv.state.down = false;
    check("a store that is down ends the run with a reason, and nothing is thrown", storeDown.looked === 0 && /the run failed/.test(storeDown.stopped ?? ""), storeDown.stopped);

    kv.reset();
    for (let i = 0; i < 6; i++) await recordLink(SCOPE, esc.add(drop(), { settled: true }), T0 - 100 + i);
    for (let i = 0; i < 3; i++) await recordLink(SCOPE, esc.add(drop(), { expiry: T0 - 600 }), T0 - 50 + i);
    esc.plan.counted = true;
    const meteredRun = (limit: number) =>
      withSubrequestMeter(async () => {
        const r = await sweepReturns(TESTNET, recordingSigner().signer, undefined, { maxLooks: 9, log: () => undefined }, esc.deps());
        return { r, used: subrequestsUsed() };
      }, limit);
    const TIGHT = 26;
    const tight = await meteredRun(TIGHT);
    const left = kv.zsets.get(dueKey(SCOPE))?.size ?? 0;
    check(
      `inside a ${TIGHT}-subrequest invocation it starts no link it could not finish, and never passes the limit`,
      /subrequest limit/.test(tight.r.stopped ?? "") && tight.used <= TIGHT && tight.r.looked >= 1 && tight.r.looked < 9,
      `${tight.used} used, ${JSON.stringify(tight.r)}`,
    );
    check("the rows it never reached are still due, for the next run", left === 9 - tight.r.settled - tight.r.returned, `${left} left`);
    const FREE_PLAN = 50;
    const free = await meteredRun(FREE_PLAN);
    esc.plan.counted = false;
    check(
      `inside the Free plan's ${FREE_PLAN} subrequests the rest of the rows fit: the run ends at its submit bound, not at the limit`,
      free.used <= FREE_PLAN && free.r.returned === RETURN_SWEEP_MAX_SUBMITS && !/subrequest limit/.test(free.r.stopped ?? ""),
      `${free.used} used, ${JSON.stringify(free.r)}`,
    );
  }

  /* ------------------------------ [7] the route ------------------------------ */
  console.log("\n[7] /v2-return: the sender's app asks, and the answer never guesses");
  {
    kv.reset();
    __resetReturnBudgetForTests();
    const esc = fakeEscrow();
    const call = (body: Record<string, unknown>, signer = recordingSigner().signer) => returnRouteHandler(TESTNET, signer, body, undefined, esc.deps());
    const bad1 = await call({ linkHex: "zz", kind: "drop" });
    const bad2 = await call({ linkHex: hexLink(), kind: "toString" });
    check("a link id that is not 32 bytes of hex, or a kind that is not one: 400", bad1.http === 400 && bad2.http === 400);
    const views = esc.calls.view;
    const stranger = await call({ linkHex: hexLink(), kind: "drop" });
    check("a link this service never carried: 404, and the escrow is not even read", stranger.http === 404 && stranger.body.status === "not-listed" && esc.calls.view === views);

    const early = esc.add(drop(), { expiry: T0 + 3_600 });
    await recordLink(SCOPE, early, T0 + 3_600);
    const wait = await call({ linkHex: early.linkHex, kind: "drop" });
    check("a link that has not expired: 200 waiting with its time, answered from the index alone", wait.http === 200 && wait.body.status === "waiting" && wait.body.dueAt === T0 + 3_600 && esc.calls.view === views);

    const due = esc.add(drop(), { expiry: T0 - 600 });
    await recordLink(SCOPE, due, T0 - 600);
    const upper = await call({ linkHex: due.linkHex.toUpperCase(), kind: "drop" });
    check("an expired one goes home: 200 returned with the hash (upper-case hex is read as the same link)", upper.http === 200 && upper.body.status === "returned" && /^[0-9a-f]{64}$/.test(String(upper.body.hash)), JSON.stringify(upper.body));
    check("and leaves the index", !(await lookupLink(SCOPE, due)).indexed);
    const viewsBefore = esc.calls.view;
    const sendsBefore = esc.calls.send;
    const repeat = await call({ linkHex: due.linkHex, kind: "drop" });
    check(
      "asked again later: 200 returned with the SAME hash and the second it happened, from the receipt, with no read and no transaction",
      repeat.http === 200 && repeat.body.status === "returned" && repeat.body.hash === upper.body.hash && repeat.body.at === T0 && esc.calls.view === viewsBefore && esc.calls.send === sendsBefore,
      JSON.stringify(repeat.body),
    );

    const slow = esc.add(drop(), { expiry: T0 - 600 });
    await recordLink(SCOPE, slow, T0 - 600);
    esc.plan.get = () => "NOT_FOUND";
    const first = await call({ linkHex: slow.linkHex, kind: "drop" });
    esc.plan.get = () => "SUCCESS";
    const sends = esc.calls.send;
    const again = await call({ linkHex: slow.linkHex, kind: "drop" });
    check("sent and not seen to land: 202 with the hash", first.http === 202 && first.body.status === "unconfirmed" && !!first.body.hash);
    check("asked again at once: 200 waiting, and NO second transaction (one link is never paid for twice)", again.http === 200 && again.body.status === "waiting" && esc.calls.send === sends && again.body.dueAt === T0 + RETURN_UNDECIDED_WAIT_SECONDS);
    esc.links.get(slow.linkHex)!.settled = true; // the ledger took it a moment after the window closed
    nowSeconds = T0 + RETURN_UNDECIDED_WAIT_SECONDS;
    esc.plan.closedAt = T0 + 22;
    const cameHome = await call({ linkHex: slow.linkHex, kind: "drop" });
    const fromReceipt = await call({ linkHex: slow.linkHex, kind: "drop" });
    esc.plan.closedAt = undefined;
    nowSeconds = T0;
    check(
      "asked once the wait is over: 200 returned, with the hash the first answer named and the ledger's second, and still no second transaction",
      cameHome.http === 200 && cameHome.body.status === "returned" && cameHome.body.hash === first.body.hash && cameHome.body.at === T0 + 22 && esc.calls.send === sends,
      JSON.stringify(cameHome.body),
    );
    check("and the receipt says the same from then on", JSON.stringify(fromReceipt) === JSON.stringify(cameHome));

    const twice = esc.add(drop(), { expiry: T0 - 600 });
    await recordLink(SCOPE, twice, T0 - 600);
    const sentBefore = esc.calls.send;
    const tabs = await Promise.all([call({ linkHex: twice.linkHex, kind: "drop" }), call({ linkHex: twice.linkHex, kind: "drop" }), call({ linkHex: twice.linkHex, kind: "drop" })]);
    check(
      "three asks for one link at the same moment: one transaction, and the others are told busy",
      esc.calls.send === sentBefore + 1 && tabs.filter((t) => t.http === 200 && t.body.status === "returned").length === 1 && tabs.filter((t) => t.http === 503 && t.body.status === "busy").length === 2,
      tabs.map((t) => `${t.http} ${String(t.body.status)}`).join(", "),
    );
    check("the turn is given back with the answer", ![...kv.strings.keys()].some((k) => k.startsWith("v2return:")));
    const alone = esc.add(pool(), { expiry: T0 - 600 });
    await recordLink(SCOPE, alone, T0 - 600);
    kv.state.noTurns = true;
    const without = await call({ linkHex: alone.linkHex, kind: "pool" });
    kv.state.noTurns = false;
    check("a store that cannot take a turn stops no return", without.http === 200 && without.body.status === "returned", JSON.stringify(without.body));

    const stuck = esc.add(drop(), { expiry: T0 - 600 });
    await recordLink(SCOPE, stuck, T0 - 600);
    esc.plan.refuse.set(stuck.linkHex, "HostError: Error(Contract, #10)");
    const blocked = await call({ linkHex: stuck.linkHex, kind: "drop" });
    check("one that cannot go home: 409 with a sentence that says nothing about the sender's account", blocked.http === 409 && blocked.body.status === "blocked" && !JSON.stringify(blocked.body).includes("#10"), JSON.stringify(blocked.body));

    await retryLink(SCOPE, stuck, T0 - 1, 0, T0);
    check("(parked after its tries)", (await lookupLink(SCOPE, stuck)).parked);
    const byName = await call({ linkHex: stuck.linkHex, kind: "drop" });
    check("a parked link asked for by name is tried again, and when still blocked is put back on the schedule", byName.http === 409 && !(await lookupLink(SCOPE, stuck)).parked && kv.score(dueKey(SCOPE), memberOf(stuck)) === T0 + RETURN_BLOCKED_WAIT_SECONDS);
    esc.plan.refuse.clear();
    nowSeconds = T0 + RETURN_BLOCKED_WAIT_SECONDS + 1;
    const healed = await call({ linkHex: stuck.linkHex, kind: "drop" });
    nowSeconds = T0;
    check("and once it can, it goes home", healed.http === 200 && healed.body.status === "returned");

    const claimedLink = esc.add(drop(), { settled: true });
    await recordLink(SCOPE, claimedLink, T0 - 600);
    const claimedAnswer = await call({ linkHex: claimedLink.linkHex, kind: "drop" });
    check("a link that was claimed in time: 200 nothing, and the row is gone", claimedAnswer.http === 200 && claimedAnswer.body.status === "nothing" && !(await lookupLink(SCOPE, claimedLink)).indexed);
    const claimedAgain = await call({ linkHex: claimedLink.linkHex, kind: "drop" });
    check("and asked again: still 200 nothing from its receipt, never a 404 that would call it a stranger", claimedAgain.http === 200 && claimedAgain.body.status === "nothing");

    const none = await withoutStore(() => call({ linkHex: hexLink(), kind: "drop" }));
    kv.install();
    check("a deployment with no store: 503, returns are not available there", none.http === 503 && none.body.status === "unavailable");
    kv.state.down = "500";
    const stalled = await call({ linkHex: hexLink(), kind: "drop" });
    kv.state.down = false;
    check("a store that fails: 503, try again shortly", stalled.http === 503 && /shortly/.test(String(stalled.body.error)));
  }

  /* ------------------------------ [8] through the Worker ------------------------------ */
  console.log("\n[8] through the Worker: the route, /health, the halt, and the scheduled run");
  {
    kv.reset();
    __resetReturnBudgetForTests();
    resetServiceCache();
    resetHaltCache();
    const esc = fakeEscrow();
    const proto = rpc.Server.prototype as unknown as Record<string, unknown>;
    const names = ["getAccount", "simulateTransaction", "sendTransaction", "getTransaction"] as const;
    const saved = Object.fromEntries(names.map((k) => [k, proto[k]]));
    for (const k of names) proto[k] = (esc.rpcClient as unknown as Record<string, unknown>)[k];
    const ENV = { STELLAR_NETWORK: "testnet", SPONSOR_SECRET: sponsor.secret(), USDC_ISSUER: issuer.publicKey(), LUMENDROP_CONTRACT: CONTRACT, KV_REST_API_URL: "https://fake-kv.test", KV_REST_API_TOKEN: "t" };
    const request = (method: string, route: string, body?: unknown) =>
      worker.fetch(
        new Request(`https://sponsor.test${route}`, {
          method,
          headers: { "content-type": "application/json", "cf-connecting-ip": `203.0.113.${10 + Math.floor(Math.random() * 200)}` },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        }),
        ENV,
      );
    try {
      const l = esc.add(drop(), { expiry: T0 - 600 });
      await recordLink(SCOPE, l, T0 - 600);
      const res = await request("POST", "/v2-return", { linkHex: l.linkHex, kind: "drop" });
      const body = (await res.json()) as Record<string, unknown>;
      check("POST /v2-return through the Worker: 200 returned", res.status === 200 && body.status === "returned", `${res.status} ${JSON.stringify(body)}`);

      kv.strings.set(haltKey("testnet"), "1");
      resetHaltCache();
      const halted = await request("POST", "/v2-return", { linkHex: hexLink(), kind: "drop" });
      check("while the sponsor is halted: 503 like every value route", halted.status === 503);
      kv.strings.delete(haltKey("testnet"));
      resetHaltCache();

      await recordLink(SCOPE, drop(), T0 + 3_600);
      kv.strings.set(sweepStampKey(SCOPE), JSON.stringify({ at: "2027-01-15T07:48:00.000Z", looked: 1, returned: 1 }));
      const health = (await (await request("GET", "/health")).json()) as { returns?: Record<string, unknown> };
      check(
        "/health shows the waiting, due and parked counts, the day's ceiling and the last run",
        health.returns?.waiting === 1 && health.returns?.due === 0 && health.returns?.parked === 0 && health.returns?.maxDayReturns === 500 && (health.returns?.lastSweep as { returned?: number })?.returned === 1,
        JSON.stringify(health.returns),
      );

      kv.reset();
      const s = esc.add(drop(), { expiry: T0 - 600 });
      await recordLink(SCOPE, s, T0 - 600);
      const ctx = { waitUntil: (_p: Promise<unknown>) => undefined };
      const logs: string[] = [];
      const realLog = console.log;
      console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
      try {
        await worker.scheduled({ cron: TESTNET_SWEEP_CRON, scheduledTime: Date.UTC(2027, 0, 15, 8, 7) }, ENV, ctx);
        const returnSweepStayedOut = !kv.strings.has(sweepStampKey(SCOPE)) && !esc.links.get(s.linkHex)!.settled;
        await worker.scheduled({ cron: TESTNET_SWEEP_CRON, scheduledTime: Date.UTC(2027, 0, 15, 8, 3) }, ENV, ctx);
        console.log = realLog;
        check("minute 7 of the shared trigger is the demo link sweep's, not the return sweep's: the due link is left", returnSweepStayedOut, logs.join(" | ").slice(0, 200));
        check("minute 3 runs the return sweep: the due link went home and the stamp was written", esc.links.get(s.linkHex)!.settled && kv.strings.has(sweepStampKey(SCOPE)) && logs.some((x) => /\[return-sweep\] looked at 1: 1 returned/.test(x)), logs.join(" | ").slice(0, 300));
        const t = esc.add(drop(), { expiry: T0 - 600 });
        await recordLink(SCOPE, t, T0 - 600);
        kv.strings.set(haltKey("testnet"), "1");
        resetHaltCache();
        logs.length = 0;
        console.log = (...a: unknown[]) => void logs.push(a.map(String).join(" "));
        await worker.scheduled({ cron: TESTNET_SWEEP_CRON, scheduledTime: Date.UTC(2027, 0, 15, 8, 18) }, ENV, ctx);
        console.log = realLog;
        check("while halted the sweep is skipped, and says so", !esc.links.get(t.linkHex)!.settled && logs.some((x) => /skipped: the sponsor is halted/.test(x)), logs.join(" | ").slice(0, 200));
        kv.strings.delete(haltKey("testnet"));
        resetHaltCache();
      } finally {
        console.log = realLog;
      }
    } finally {
      Object.assign(proto, saved);
    }
  }

  /* ------------------------------ [9] the backfill ------------------------------ */
  console.log("\n[9] the backfill: links deposited before the index existed, found in the sponsor's history");
  {
    kv.install();
    kv.reset();
    nowSeconds = T0;
    const OTHER_CONTRACT = Address.contract(Buffer.alloc(32, 7)).toString();
    const bytes = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, "hex"));
    const from = () => Address.fromString(alice.publicKey()).toScVal();
    const depositArgs = (link: IndexedLink, expiry: number): xdr.ScVal[] =>
      link.kind === "drop" ? [from(), bytes(link.linkHex), i128(50_000_000n), u64(expiry)] : [from(), bytes(link.linkHex), i128(12_500_000n), xdr.ScVal.scvU32(POOL_SLOTS), u64(expiry)];
    const call = (contract: string, fn: string, args: xdr.ScVal[]) => Operation.invokeContractFunction({ contract, function: fn, args });
    const deposit = (link: IndexedLink, expiry: number, contract = CONTRACT) => call(contract, link.kind === "drop" ? "deposit" : "create_drop", depositArgs(link, expiry));
    /** A sender's transaction as the relay carried it: fee-bumped by the sponsor, or (bump=false) plain. */
    const envelope = (op: xdr.Operation, bump = true): string => {
      const inner = new TransactionBuilder(new Account(alice.publicKey(), "41"), { fee: "100", networkPassphrase: TESTNET.networkPassphrase }).addOperation(op).setTimeout(0).build();
      return (bump ? TransactionBuilder.buildFeeBumpTransaction(sponsor.publicKey(), "2000", inner, TESTNET.networkPassphrase) : inner).toEnvelope().toXDR("base64");
    };

    const d1 = drop();
    const p1 = pool();
    const seenD = depositsInEnvelope(envelope(deposit(d1, T0 + 999)), CONTRACT);
    check(
      "a fee-bumped deposit: its link, kind, method and the expiry it asked for",
      seenD.length === 1 && seenD[0]!.kind === "drop" && seenD[0]!.linkHex === d1.linkHex && seenD[0]!.method === "deposit" && seenD[0]!.expiry === T0 + 999,
      JSON.stringify(seenD),
    );
    const seenP = depositsInEnvelope(envelope(deposit(p1, T0 + 777), false), CONTRACT);
    check("a plain transaction's group deposit is read too, its expiry from the fifth argument", seenP.length === 1 && seenP[0]!.kind === "pool" && seenP[0]!.method === "create_drop" && seenP[0]!.expiry === T0 + 777);
    check("a deposit into another escrow is not this one's", depositsInEnvelope(envelope(deposit(d1, T0 + 999, OTHER_CONTRACT)), CONTRACT).length === 0);
    check("a claim on the escrow is no deposit", depositsInEnvelope(envelope(call(CONTRACT, "claim", [bytes(d1.linkHex), from()])), CONTRACT).length === 0);
    check("a deposit with the wrong number of arguments is no deposit", depositsInEnvelope(envelope(call(CONTRACT, "deposit", depositArgs(d1, T0 + 999).slice(0, 3))), CONTRACT).length === 0);
    check(
      "a link id that is not 32 bytes, or an expiry of zero, is no deposit",
      depositsInEnvelope(envelope(call(CONTRACT, "deposit", [from(), bytes("ab".repeat(31)), i128(1n), u64(T0)])), CONTRACT).length === 0 &&
        depositsInEnvelope(envelope(call(CONTRACT, "deposit", [from(), bytes(d1.linkHex), i128(1n), u64(0)])), CONTRACT).length === 0,
    );
    check(
      "a classic payment the sponsor paid the fee for carries no deposit",
      depositsInEnvelope(envelope(Operation.payment({ destination: bob.publicKey(), asset: Asset.native(), amount: "1" })), CONTRACT).length === 0,
    );
    check("an envelope that does not decode is no deposit, and nothing throws", depositsInEnvelope("AAAA", CONTRACT).length === 0 && depositsInEnvelope("", CONTRACT).length === 0);

    // The escrow: what the ledger holds for each link the history shows.
    const esc = fakeEscrow();
    const open = esc.add(drop(), { expiry: T0 + 86_400 });
    const openPool = esc.add(pool(), { expiry: T0 + 172_800 });
    const claimed = esc.add(drop(), { settled: true });
    const neverLanded = drop();
    const relayListed = esc.add(drop(), { expiry: T0 + 3_000 });
    const parked = esc.add(drop(), { expiry: T0 - 600 });
    const receipted = esc.add(drop(), { expiry: T0 - 900 });
    const unreadable = esc.add(drop(), { expiry: T0 + 50 });
    await recordLink(SCOPE, relayListed, T0 + 5);
    await recordLink(SCOPE, parked, T0 - 600);
    await retryLink(SCOPE, parked, T0, 0, T0);
    await settleLink(SCOPE, receipted, { status: "returned", hash: "cd".repeat(32), at: T0 - 100 });

    const history = [
      { hash: "01".repeat(32), envelopeXdr: envelope(deposit(open, T0 + 999)) },
      { hash: "02".repeat(32), envelopeXdr: envelope(deposit(openPool, T0 + 172_800)) },
      { hash: "03".repeat(32), envelopeXdr: envelope(deposit(claimed, T0 - 5)) },
      { hash: "04".repeat(32), envelopeXdr: envelope(deposit(neverLanded, T0 + 10)) },
      { hash: "05".repeat(32), envelopeXdr: envelope(deposit(relayListed, T0 + 3_000)) },
      { hash: "06".repeat(32), envelopeXdr: envelope(deposit(parked, T0 - 600)) },
      { hash: "07".repeat(32), envelopeXdr: envelope(deposit(receipted, T0 - 900)) },
      { hash: "08".repeat(32), envelopeXdr: envelope(deposit(unreadable, T0 + 50)) },
      { hash: "09".repeat(32), envelopeXdr: envelope(deposit(open, T0 + 999)) }, // the same link, carried again
      { hash: "0a".repeat(32), envelopeXdr: envelope(Operation.payment({ destination: bob.publicKey(), asset: Asset.native(), amount: "1" })) },
    ];
    let reads = 0;
    let records = 0;
    const deps = {
      async *transactions() {
        for (const t of history) yield t;
      },
      read: async (link: IndexedLink) => {
        reads += 1;
        if (link.linkHex === unreadable.linkHex) throw new Error("the RPC timed out");
        return readLinkState(esc.rpcClient, TESTNET, link);
      },
      lookup: (link: IndexedLink) => lookupLink(SCOPE, link),
      record: (link: IndexedLink, expiry: number) => {
        records += 1;
        return recordLink(SCOPE, link, expiry);
      },
    };
    const actionOf = (rows: BackfillRow[], link: IndexedLink) => rows.find((r) => r.linkHex === link.linkHex)?.action;
    const dueBefore = new Map(kv.zsets.get(dueKey(SCOPE)) ?? []);

    const dry = await backfill(deps, CONTRACT, { apply: false });
    check("every transaction is read, and a link carried twice is one row read once", dry.scanned === history.length && dry.rows.length === 8 && reads === 8, `scanned=${dry.scanned} rows=${dry.rows.length} reads=${reads}`);
    check(
      "a dry run says what it would do with each link",
      actionOf(dry.rows, open) === "would-list" &&
        actionOf(dry.rows, openPool) === "would-list" &&
        actionOf(dry.rows, claimed) === "settled" &&
        actionOf(dry.rows, neverLanded) === "missing" &&
        actionOf(dry.rows, relayListed) === "already-listed" &&
        actionOf(dry.rows, parked) === "parked" &&
        actionOf(dry.rows, receipted) === "done" &&
        actionOf(dry.rows, unreadable) === "unread",
      dry.rows.map((r) => `${r.linkHex.slice(0, 4)}:${r.action}`).join(" "),
    );
    check("an open link is listed at the expiry the ESCROW stores, not the one the call asked for", dry.rows.find((r) => r.linkHex === open.linkHex)?.expiry === T0 + 86_400);
    check("an unreadable link says why, and is left for the next run", /timed out/.test(dry.rows.find((r) => r.linkHex === unreadable.linkHex)?.detail ?? ""));
    check(
      "a dry run writes nothing, and the escrow is only read",
      records === 0 && JSON.stringify([...(kv.zsets.get(dueKey(SCOPE)) ?? [])]) === JSON.stringify([...dueBefore]) && esc.calls.send === 0 && esc.calls.simulate === 0,
    );

    const applied = await backfill(deps, CONTRACT, { apply: true });
    check(
      "applied: the two open links are listed at their own expiries",
      actionOf(applied.rows, open) === "listed" &&
        actionOf(applied.rows, openPool) === "listed" &&
        kv.score(dueKey(SCOPE), memberOf(open)) === T0 + 86_400 &&
        kv.score(dueKey(SCOPE), memberOf(openPool)) === T0 + 172_800,
    );
    check("a link the relay already listed keeps its row as it was", kv.score(dueKey(SCOPE), memberOf(relayListed)) === T0 + 5 && actionOf(applied.rows, relayListed) === "already-listed");
    check(
      "a parked link stays parked and a settled one is not brought back",
      kv.score(dueKey(SCOPE), memberOf(parked)) === undefined && kv.score(parkedKey(SCOPE), memberOf(parked)) === T0 && kv.score(dueKey(SCOPE), memberOf(receipted)) === undefined,
    );
    check(
      "nothing the escrow does not hold open is listed",
      [claimed, neverLanded, unreadable].every((l) => kv.score(dueKey(SCOPE), memberOf(l)) === undefined) && records === 2,
      `records=${records}`,
    );
    const again = await backfill(deps, CONTRACT, { apply: true });
    check("running it again changes nothing", actionOf(again.rows, open) === "already-listed" && actionOf(again.rows, openPool) === "already-listed" && records === 2 && kv.score(dueKey(SCOPE), memberOf(open)) === T0 + 86_400);

    const blind = await withoutStore(() => backfill(deps, CONTRACT, { apply: false }));
    check("with no store a dry run still reads the escrow and says what it would list", blind.rows.filter((r) => r.action === "would-list").length === 5 && actionOf(blind.rows, claimed) === "settled");
    let refused: unknown = null;
    const recordsBefore = records;
    try {
      await withoutStore(() => backfill(deps, CONTRACT, { apply: true }));
    } catch (e) {
      refused = e;
    }
    check("with no store a run that would write refuses, before writing anything", refused instanceof ReturnIndexMissingError && records === recordsBefore);
  }

  globalThis.fetch = realFetch;
  setRelayPollMsForTests(null);
  console.log("\n============================================================");
  console.log(fail === 0 ? ` ✅ V2 RETURN TESTS PASS (${pass}/${pass + fail})` : ` ❌ ${fail} FAILURES (${pass} passed)`);
  console.log("============================================================");
  process.exit(fail === 0 ? 0 : 1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
