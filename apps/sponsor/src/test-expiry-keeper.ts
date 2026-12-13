/**
 * Offline suite for the state-expiry keeper (lib/expiry-keeper.ts, SOW 3 D3): what is due and what is
 * extended with it, the monthly budget and the dry run mainnet starts as, every way a run can end
 * against a fake RPC and a fake store, the pages each outcome raises and how often they are mailed, the
 * instance's pending upgrade, and the schedule slots that run it. No network, no keys.
 *
 *   pnpm --filter @lumenia/sponsor test:expiry-keeper
 */
import {
  Account,
  Address,
  FeeBumpTransaction,
  Keypair,
  SorobanDataBuilder,
  StrKey,
  Transaction,
  rpc,
  xdr,
} from "@stellar/stellar-sdk";
import { makeConfig, type SponsorConfig } from "./lib/config.js";
import { codeKey, instanceKey, readInstance, sacBalanceKey, stateArchivalKey } from "./lib/escrow-snapshot.js";
import {
  KEEPER_APPROVAL_TITLE,
  KEEPER_EXTENDED_TITLE,
  KEEPER_FAILED_TITLE,
  KEEPER_INCLUSION_FEE,
  KEEPER_MAIL_HOLD_MS,
  KEEPER_PENDING_CODE_TITLE,
  LEDGERS_PER_DAY,
  budgetVerdict,
  keeperAlerts,
  keeperBudgetFromEnv,
  keeperLockKey,
  keeperMonthKey,
  keeperPolicy,
  planExtension,
  runKeeper,
  xlm,
  type KeeperOutcome,
  type KeeperReading,
  type KeeperRpc,
  type WatchedEntry,
} from "./lib/expiry-keeper.js";
import { KEEPER_HOURS_UTC, MAINNET_SWEEP_CRON, TESTNET_SWEEP_CRON, WATCHDOG_CRON, scheduledJob } from "./lib/schedule.js";
import type { SponsorSigner } from "./lib/signer.js";
import { mailEventAlerts, resetWatchdogMemory, type Alert } from "./lib/watchdog.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail?: unknown): void {
  if (ok) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}${detail === undefined ? "" : `  (${typeof detail === "string" ? detail : JSON.stringify(detail, (_k, v) => (typeof v === "bigint" ? v.toString() : v))})`}`);
  }
}

/* ------------------------------------ fixtures ------------------------------------ */

const sponsor = Keypair.random();
const issuer = Keypair.random();
const channel = Keypair.random();
const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 7));
const TOKEN = StrKey.encodeContract(Buffer.alloc(32, 9));
const WASM = Buffer.alloc(32, 0xea);
const PENDING = Buffer.alloc(32, 0x29);
const MAX_TTL = 3_110_400;
const DAY = LEDGERS_PER_DAY;

const config = (network: "testnet" | "mainnet" = "testnet"): SponsorConfig =>
  makeConfig({ network, sponsorSecret: sponsor.secret(), usdcIssuer: issuer.publicKey(), lumendropContract: CONTRACT, sorobanRpcUrl: "https://rpc.keeper.test" });

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const u64 = (n: bigint) => xdr.ScVal.scvU64(xdr.Uint64.fromString(n.toString()));

function pendingValue(hash: Buffer, notBefore: bigint, tag = "V1"): xdr.ScVal {
  return xdr.ScVal.scvVec([
    sym(tag),
    xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: sym("not_before"), val: u64(notBefore) }),
      new xdr.ScMapEntry({ key: sym("proposed_at"), val: u64(notBefore > 604_800n ? notBefore - 604_800n : 0n) }),
      new xdr.ScMapEntry({ key: sym("wasm_hash"), val: xdr.ScVal.scvBytes(hash) }),
    ]),
  ]);
}

function instanceData(opts: { pending?: xdr.ScVal | null; token?: boolean } = {}): xdr.LedgerEntryData {
  const storage: xdr.ScMapEntry[] = [];
  if (opts.token !== false) storage.push(new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([sym("Token")]), val: Address.fromString(TOKEN).toScVal() }));
  if (opts.pending) storage.push(new xdr.ScMapEntry({ key: xdr.ScVal.scvVec([sym("PendingUpgrade")]), val: opts.pending }));
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: Address.fromString(CONTRACT).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({ executable: xdr.ContractExecutable.contractExecutableWasm(WASM), storage: storage.length ? storage : null }),
      ),
    }),
  );
}

/** The network's archival settings, as far as the keeper reads them. */
const archivalData = (maxEntryTtl: number) =>
  ({ configSetting: () => ({ stateArchivalSettings: () => ({ maxEntryTtl: () => maxEntryTtl }) }) }) as unknown as xdr.LedgerEntryData;

function resultCharging(feeCharged: number): xdr.TransactionResult {
  return new xdr.TransactionResult({
    feeCharged: xdr.Int64.fromString(String(feeCharged)),
    result: xdr.TransactionResultResult.txSuccess([]),
    ext: new xdr.TransactionResultExt(0),
  });
}

/* ------------------------------------ the world ------------------------------------ */

interface World {
  latest: number;
  instanceUntil: number | null;
  codeUntil: number | null;
  pendingUntil: number | null;
  balanceUntil: number | null;
  pending: boolean;
  simFee: number;
  simError: string | null;
  send: "PENDING" | "ERROR" | "THROW_UNANSWERED";
  get: "SUCCESS" | "FAILED" | "NOT_FOUND";
  charged: number;
}
const world: World = {} as World;
const calls = { sims: [] as Transaction[], sent: [] as Array<Transaction | FeeBumpTransaction>, signed: 0, signerBuilt: 0, released: 0 };

function resetWorld(): void {
  Object.assign(world, {
    latest: 6_197_674,
    instanceUntil: 6_197_674 + 77 * DAY,
    codeUntil: 6_197_674 + 7 * DAY,
    pendingUntil: 6_197_674 + 7 * DAY,
    balanceUntil: 6_197_674 + 29 * DAY,
    pending: true,
    simFee: 200_000_000, // 20 XLM, about what testnet charges to carry two code entries four months
    simError: null,
    send: "PENDING",
    get: "SUCCESS",
    charged: 0,
  } satisfies World);
  world.charged = KEEPER_INCLUSION_FEE + world.simFee;
  calls.sims.length = 0;
  calls.sent.length = 0;
  calls.signed = 0;
  calls.signerBuilt = 0;
  calls.released = 0;
}

const KEYS = {
  instance: instanceKey(CONTRACT).toXDR("base64"),
  archival: stateArchivalKey().toXDR("base64"),
  code: codeKey(WASM).toXDR("base64"),
  pending: codeKey(PENDING).toXDR("base64"),
  balance: sacBalanceKey(TOKEN, CONTRACT).toXDR("base64"),
};

const fakeRpc: KeeperRpc = {
  async getLedgerEntries(...keys: xdr.LedgerKey[]) {
    const entries = keys.flatMap((key) => {
      const k = key.toXDR("base64");
      const at = (until: number | null, val: xdr.LedgerEntryData) => (until === null ? [] : [{ key, val, liveUntilLedgerSeq: until, lastModifiedLedgerSeq: 1 }]);
      if (k === KEYS.archival) return [{ key, val: archivalData(MAX_TTL), lastModifiedLedgerSeq: 1 }];
      if (k === KEYS.instance) return at(world.instanceUntil, instanceData({ pending: world.pending ? pendingValue(PENDING, 1_797_617_351n) : null }));
      if (k === KEYS.code) return at(world.codeUntil, {} as xdr.LedgerEntryData);
      if (k === KEYS.pending) return at(world.pendingUntil, {} as xdr.LedgerEntryData);
      if (k === KEYS.balance) return at(world.balanceUntil, {} as xdr.LedgerEntryData);
      return [];
    });
    return { latestLedger: world.latest, entries } as unknown as rpc.Api.GetLedgerEntriesResponse;
  },
  async getAccount(address: string) {
    return new Account(address, "100");
  },
  async simulateTransaction(tx: Transaction | FeeBumpTransaction) {
    const inner = tx as Transaction;
    calls.sims.push(inner);
    if (world.simError) return { _parsed: true, id: "1", latestLedger: world.latest, events: [], error: world.simError } as unknown as rpc.Api.SimulateTransactionResponse;
    const data = inner.toEnvelope().v1().tx().ext().value() as xdr.SorobanTransactionData;
    return {
      _parsed: true,
      id: "1",
      latestLedger: world.latest,
      events: [],
      minResourceFee: String(world.simFee),
      transactionData: new SorobanDataBuilder(data).setResourceFee(world.simFee),
    } as unknown as rpc.Api.SimulateTransactionResponse;
  },
  async sendTransaction(tx: Transaction | FeeBumpTransaction) {
    calls.sent.push(tx);
    const hash = tx.hash().toString("hex");
    if (world.send === "THROW_UNANSWERED") throw new TypeError("fetch failed");
    if (world.send === "ERROR") return { status: "ERROR", hash, latestLedger: world.latest, latestLedgerCloseTime: 0, errorResult: resultCharging(0) } as unknown as rpc.Api.SendTransactionResponse;
    return { status: "PENDING", hash, latestLedger: world.latest, latestLedgerCloseTime: 0 } as unknown as rpc.Api.SendTransactionResponse;
  },
  async getTransaction(_hash: string) {
    if (world.get === "NOT_FOUND") return { status: "NOT_FOUND", latestLedger: world.latest } as unknown as rpc.Api.GetTransactionResponse;
    return { status: world.get, latestLedger: world.latest, resultXdr: resultCharging(world.charged) } as unknown as rpc.Api.GetTransactionResponse;
  },
};

const stubSigner: SponsorSigner = {
  publicKey: () => sponsor.publicKey(),
  sign: (tx) => {
    calls.signed++;
    tx.sign(sponsor);
  },
};

const fakeChannels = {
  enabled: true,
  async lease() {
    return {
      keypair: channel,
      publicKey: channel.publicKey(),
      release: async () => {
        calls.released++;
      },
    };
  },
};

const signerFactory = (withChannels = false) => async () => {
  calls.signerBuilt++;
  return withChannels ? { signer: stubSigner, channels: fakeChannels as never } : { signer: stubSigner };
};

const deps = { rpc: () => fakeRpc, pollMs: 0, maxPolls: 3, now: () => Date.UTC(2026, 11, 11, 21, 48) };

/* ------------------------------------ the store ------------------------------------ */

const strings = new Map<string, string>();
const mails: Array<{ subject: string; text: string }> = [];
const store = { down: false };

function runCommand(cmd: string[]): { result?: unknown; error?: string } {
  const [op, key = "", ...args] = cmd;
  switch ((op ?? "").toUpperCase()) {
    case "GET":
      return { result: strings.has(key) ? strings.get(key) : null };
    case "SET": {
      const nx = args.slice(1).some((a) => a.toUpperCase() === "NX");
      if (nx && strings.has(key)) return { result: null };
      strings.set(key, args[0] ?? "");
      return { result: "OK" };
    }
    case "INCRBY": {
      const next = BigInt(strings.get(key) ?? "0") + BigInt(args[0] ?? "0");
      strings.set(key, next.toString());
      return { result: Number(next) };
    }
    case "DEL":
      return { result: strings.delete(key) ? 1 : 0 };
    case "EXPIRE":
      return { result: 1 };
    default:
      return { error: `UNSUPPORTED ${op}` };
  }
}

globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
  if (u.href === "https://api.resend.com/emails") {
    mails.push(JSON.parse(String(init?.body ?? "{}")) as { subject: string; text: string });
    return Response.json({ id: "mail" });
  }
  if (u.origin !== "https://fake-kv.test") throw new Error(`unexpected fetch ${u.href}`);
  if (store.down) return new Response("store down", { status: 500 });
  if (u.pathname === "/pipeline") {
    const cmds = (JSON.parse(String(init?.body ?? "[]")) as unknown[][]).map((c) => c.map(String));
    return Response.json(cmds.map(runCommand));
  }
  const segs = u.pathname.split("/").slice(1).map(decodeURIComponent);
  return Response.json(runCommand([segs[0]!, ...segs.slice(1)]));
}) as typeof fetch;

function resetStore(): void {
  strings.clear();
  mails.length = 0;
  store.down = false;
  resetWatchdogMemory();
  process.env.KV_REST_API_URL = "https://fake-kv.test";
  process.env.KV_REST_API_TOKEN = "t";
  delete process.env.KEEPER_MONTHLY_BUDGET_XLM;
  delete process.env.KEEPER_ACT_DAYS;
  delete process.env.KEEPER_TARGET_DAYS;
  delete process.env.MAX_DAY_FEE_XLM;
  process.env.STELLAR_NETWORK = "testnet";
}

const footprintOf = (tx: Transaction): string[] =>
  (tx.toEnvelope().v1().tx().ext().value() as xdr.SorobanTransactionData)
    .resources()
    .footprint()
    .readOnly()
    .map((k) => k.toXDR("base64"))
    .sort();

const entry = (kind: WatchedEntry["kind"], days: number | null): WatchedEntry => ({
  kind,
  label: kind,
  key: instanceKey(CONTRACT),
  liveUntil: days === null ? null : 1_000_000 + Math.round(days * DAY),
});
const reading = (entries: WatchedEntry[]): KeeperReading => ({ latest: 1_000_000, maxEntryTtl: MAX_TTL, entries, pending: null });

async function main(): Promise<void> {
  /* ------------------------------ [1] policy and plan ------------------------------ */
  console.log("[1] what is due, and what is extended with it");
  {
    const p = keeperPolicy(MAX_TTL, {});
    check("acts at 28 days and extends to 120, in ledgers", p.actLedgers === 28 * DAY && p.targetLedgers === 120 * DAY, p);
    check("a target past the network maximum is held under it", keeperPolicy(MAX_TTL, { KEEPER_TARGET_DAYS: "400" }).targetLedgers === MAX_TTL - 1);
    check("an act floor at or past the target is held just under it", keeperPolicy(MAX_TTL, { KEEPER_ACT_DAYS: "200" }).actLedgers === 120 * DAY - 1);
    check("nonsense in the environment keeps the defaults", keeperPolicy(MAX_TTL, { KEEPER_ACT_DAYS: "-3", KEEPER_TARGET_DAYS: "soon" }).targetLedgers === 120 * DAY);

    const far = planExtension(reading([entry("instance", 77), entry("code", 90), entry("usdc-balance", 60)]), p);
    check("nothing inside 28 days: nothing due, nothing extended", far.due.length === 0 && far.extend.length === 0);
    const soon = planExtension(reading([entry("instance", 77), entry("code", 7), entry("pending-code", 7), entry("usdc-balance", 29)]), p);
    check("the code and the pending code at 7 days are due", soon.due.map((e) => e.kind).join(",") === "code,pending-code");
    check("and every entry below the target joins them in the footprint", soon.extend.map((e) => e.kind).join(",") === "instance,code,pending-code,usdc-balance");
    check("to the target", soon.extendTo === 120 * DAY);
    const above = planExtension(reading([entry("instance", 150), entry("code", 7)]), p);
    check("an entry already past the target stays out of it", above.extend.map((e) => e.kind).join(",") === "code");
    const gone = planExtension(reading([entry("instance", 77), entry("pending-code", null)]), p);
    check("an entry with no live copy is listed as missing, never extended", gone.missing.map((e) => e.kind).join(",") === "pending-code" && gone.extend.length === 0);
  }

  /* ------------------------------------ [2] budget ------------------------------------ */
  console.log("[2] the monthly budget, and mainnet's dry run");
  {
    check("mainnet's default budget is zero: a dry run", keeperBudgetFromEnv("mainnet", {}).monthlyStroops === 0n);
    check("testnet's default is 250 XLM", keeperBudgetFromEnv("testnet", {}).monthlyStroops === 2_500_000_000n);
    check("one extension may cost at most 50 XLM on mainnet and 250 on testnet", keeperBudgetFromEnv("mainnet", {}).runCapStroops === 500_000_000n && keeperBudgetFromEnv("testnet", {}).runCapStroops === 2_500_000_000n);
    check("KEEPER_MAX_RUN_XLM moves that ceiling", keeperBudgetFromEnv("mainnet", { KEEPER_MAX_RUN_XLM: "20" }).runCapStroops === 200_000_000n);
    check("KEEPER_MONTHLY_BUDGET_XLM=12.5 is 125,000,000 stroops", keeperBudgetFromEnv("mainnet", { KEEPER_MONTHLY_BUDGET_XLM: "12.5" }).monthlyStroops === 125_000_000n);
    check("an explicit 0 on testnet is a dry run too", keeperBudgetFromEnv("testnet", { KEEPER_MONTHLY_BUDGET_XLM: "0" }).monthlyStroops === 0n);
    check("nonsense keeps the network's default", keeperBudgetFromEnv("mainnet", { KEEPER_MONTHLY_BUDGET_XLM: "lots" }).monthlyStroops === 0n);
    const b = { monthlyStroops: 500_000_000n, runCapStroops: 500_000_000n };
    const zero = budgetVerdict(1n, 0n, { monthlyStroops: 0n, runCapStroops: 1n });
    check("no budget: refused as a simulation only", !zero.ok && /only simulates/.test(zero.reason));
    const blind = budgetVerdict(1n, null, b);
    check("a spend the store cannot read: refused, never paid blind", !blind.ok && /pay blind/.test(blind.reason));
    const over = budgetVerdict(400_000_000n, 200_000_000n, b);
    check("above what is left: refused, naming both", !over.ok && /40 XLM and 30 XLM is left of this month's 50 XLM/.test(over.reason), over);
    const capped = budgetVerdict(300_000_001n, 0n, { monthlyStroops: 5_000_000_000n, runCapStroops: 300_000_000n });
    check("above what one extension may cost: refused whatever the month has left", !capped.ok && /KEEPER_MAX_RUN_XLM/.test(capped.reason), capped);
    const day = budgetVerdict(200_000_000n, 0n, b, 150_000_000n);
    check("above what is left of the sponsor's day fee budget: refused, naming it", !day.ok && /MAX_DAY_FEE_XLM\) has 15 XLM left today/.test(day.reason), day);
    check("a day budget that could not be read leaves the decision to the charge at the send", budgetVerdict(200_000_000n, 0n, b, null).ok);
    const fits = budgetVerdict(300_000_000n, 200_000_000n, b);
    check("inside it: allowed, with what is left", fits.ok && fits.left === 300_000_000n);
    check("XLM formatting", xlm(1n) === "0.0000001" && xlm(25_000_000n) === "2.5" && xlm(0n) === "0" && xlm(-5_000_000n) === "-0.5");
    check("the month key is per network and month", keeperMonthKey(Date.UTC(2026, 11, 11), "testnet") === "keeper:testnet:spent:2026-12");
  }

  /* ------------------------------ [3] the instance's pending upgrade ------------------------------ */
  console.log("[3] the instance names the upgrade waiting out its notice");
  {
    const read = readInstance(instanceData({ pending: pendingValue(PENDING, 1_797_617_351n) }));
    check("the token and the running wasm still read", read.token === TOKEN && read.wasmHash?.equals(WASM) === true);
    check("the pending wasm and its not_before read", read.pendingUpgrade?.wasmHash.equals(PENDING) === true && read.pendingUpgrade?.notBefore === 1_797_617_351);
    check("no proposal: none", readInstance(instanceData({ pending: null })).pendingUpgrade === null);
    check("a layout this code does not know (another version tag): none, not a guess", readInstance(instanceData({ pending: pendingValue(PENDING, 1n, "V2") })).pendingUpgrade === null);
    check("an instance without storage reads", readInstance(instanceData({ token: false })).token === null);
  }

  /* ------------------------------------ [4] a run ------------------------------------ */
  console.log("[4] one run, every way it can end");
  resetStore();
  resetWorld();
  {
    world.codeUntil = world.latest + 90 * DAY;
    world.pendingUntil = world.latest + 90 * DAY;
    world.balanceUntil = world.latest + 60 * DAY;
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("nothing inside 28 days: nothing, and nothing simulated, signed or locked", r.status === "nothing" && calls.sims.length === 0 && calls.signerBuilt === 0 && !strings.has(keeperLockKey("testnet")), r.status);
    check("and no page", keeperAlerts(r, "testnet").length === 0);
  }

  resetStore();
  resetWorld();
  {
    const r = await runKeeper(config("mainnet"), { signer: signerFactory() }, deps);
    check("mainnet with entries due and no budget: needs approval", r.status === "approval-needed", r);
    check("it simulated once and never built the signer or sent anything", calls.sims.length === 1 && calls.signerBuilt === 0 && calls.sent.length === 0);
    check(
      "the page carries the simulated cost (resource fee, inclusion bid, a fee bump's bid)",
      r.status === "approval-needed" && r.cost === BigInt(world.simFee + 2 * KEEPER_INCLUSION_FEE) && /only simulates/.test(r.reason),
      r.status === "approval-needed" ? r.cost : r,
    );
    const pages = keeperAlerts(r, "mainnet");
    check("one approval page, one key whatever the day (the hold decides how often)", pages.length === 1 && pages[0]!.title === KEEPER_APPROVAL_TITLE && pages[0]!.key === "approval");
    check("which names the cost and how to approve", /20\.02 XLM \(simulated\)/.test(pages[0]!.detail) && /KEEPER_MONTHLY_BUDGET_XLM/.test(pages[0]!.detail), pages[0]!.detail);
  }

  resetStore();
  resetWorld();
  {
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("testnet with entries due and a budget: extended", r.status === "extended", r);
    const sent = calls.sent[0];
    check("one transaction, sent from the sponsor, signed once", calls.sent.length === 1 && sent instanceof Transaction && sent.source === sponsor.publicKey() && calls.signed === 1);
    const tx = sent as Transaction;
    const op = tx.operations[0] as { type: string; extendTo?: number };
    check("one ExtendFootprintTTL to 120 days", tx.operations.length === 1 && op.type === "extendFootprintTtl" && op.extendTo === 120 * DAY, op);
    check(
      "whose footprint is the instance, the running code, the pending code and the balance entry, read-only",
      footprintOf(tx).join() === [KEYS.instance, KEYS.code, KEYS.pending, KEYS.balance].sort().join(),
    );
    check("bidding the simulation's resource fee and one inclusion bid, no more", tx.fee === String(world.simFee + KEEPER_INCLUSION_FEE), tx.fee);
    check("the month's counter holds what the network charged", strings.get(keeperMonthKey(deps.now(), "testnet")) === String(world.charged), strings.get(keeperMonthKey(deps.now(), "testnet")));
    check("the lock was taken", strings.has(keeperLockKey("testnet")));
    const pages = keeperAlerts(r, "testnet");
    check("one page, keyed by the transaction", pages.length === 1 && pages[0]!.title === KEEPER_EXTENDED_TITLE && pages[0]!.key === (r as { hash: string }).hash);
    check("which says what was extended and for how much", /extended 4 entries/.test(pages[0]!.detail) && /20\.01 XLM/.test(pages[0]!.detail) && /-> 120 days/.test(pages[0]!.detail), pages[0]!.detail);
  }

  resetStore();
  resetWorld();
  {
    strings.set(keeperLockKey("testnet"), "1");
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("another run holding the lock: skipped, nothing sent", r.status === "skipped" && /lock/.test((r as { reason: string }).reason) && calls.sent.length === 0);
  }

  resetStore();
  resetWorld();
  {
    strings.set(keeperMonthKey(deps.now(), "testnet"), String(2_400_000_000)); // 240 of 250 XLM spent
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("more than is left of the month: needs approval, nothing sent", r.status === "approval-needed" && /left of this month's 250 XLM/.test((r as { reason: string }).reason) && calls.sent.length === 0, r);
  }

  resetStore();
  resetWorld();
  {
    store.down = true;
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("a store that does not answer: needs approval, never paid blind", r.status === "approval-needed" && /pay blind/.test((r as { reason: string }).reason) && calls.sent.length === 0, r);
  }

  resetStore();
  resetWorld();
  {
    world.simError = "HostError: Error(Storage, ExceededLimit)";
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("a simulation the network refuses: failed, nothing signed", r.status === "failed" && /refused/.test((r as { reason: string }).reason) && calls.signed === 0, r);
    const pages = keeperAlerts(r, "testnet");
    check("one failure page", pages.length === 1 && pages[0]!.title === KEEPER_FAILED_TITLE && pages[0]!.key === "failed");
  }

  resetStore();
  resetWorld();
  {
    world.send = "ERROR";
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("a send the network refuses outright: failed", r.status === "failed" && /not sent/.test((r as { reason: string }).reason), r);
    check("and the month's counter gives the bid back", (strings.get(keeperMonthKey(deps.now(), "testnet")) ?? "0") === "0", strings.get(keeperMonthKey(deps.now(), "testnet")));
  }

  resetStore();
  resetWorld();
  {
    world.send = "THROW_UNANSWERED";
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("a send the RPC never answered: unconfirmed, with its hash", r.status === "unconfirmed" && /^[0-9a-f]{64}$/.test((r as { hash: string }).hash), r);
    check("and the month's counter keeps the bid, since it may land", strings.get(keeperMonthKey(deps.now(), "testnet")) === String(world.simFee + KEEPER_INCLUSION_FEE));
  }

  resetStore();
  resetWorld();
  {
    world.get = "FAILED";
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("included and failed: failed, naming the transaction", r.status === "failed" && typeof (r as { hash?: string }).hash === "string", r);
    check("and the counter holds what it was charged", strings.get(keeperMonthKey(deps.now(), "testnet")) === String(world.charged));
  }

  resetStore();
  resetWorld();
  {
    const r = await runKeeper(config(), { signer: signerFactory(true) }, deps);
    const sent = calls.sent[0];
    check("with the channel pool: extended through a fee bump", r.status === "extended" && sent instanceof FeeBumpTransaction, r.status);
    const bump = sent as FeeBumpTransaction;
    check("the sponsor pays it and the channel lends its sequence", bump.feeSource === sponsor.publicKey() && bump.innerTransaction.source === channel.publicKey());
    check("and the lease is given back", calls.released === 1);
  }

  resetStore();
  resetWorld();
  {
    world.pendingUntil = null;
    const r = await runKeeper(config("mainnet"), {}, deps);
    const pages = keeperAlerts(r, "mainnet");
    check(
      "a proposed wasm with no live code entry pages on its own",
      pages.some((a) => a.title === KEEPER_PENDING_CODE_TITLE && a.key === `pending-code:${PENDING.toString("hex")}`),
      pages.map((a) => a.title),
    );
  }

  resetStore();
  resetWorld();
  {
    world.instanceUntil = null;
    const r = await runKeeper(config(), { signer: signerFactory() }, deps);
    check("an escrow instance with no live copy: nothing to extend (the watchdog pages that one)", r.status === "nothing" && calls.sims.length === 0, r.status);
  }

  resetStore();
  resetWorld();
  {
    world.codeUntil = world.latest + 90 * DAY;
    world.pendingUntil = world.latest + 90 * DAY;
    world.balanceUntil = world.latest + 60 * DAY;
    const r = await runKeeper(config("mainnet"), { everythingDue: true }, deps);
    check("--all prices a full extension today, simulated only", r.status === "approval-needed" && r.plan.extend.length === 4 && calls.sent.length === 0, r.status);
  }

  /* ------------------------------------ [5] the mail ------------------------------------ */
  console.log("[5] the keeper's pages are mailed once every 24 hours at most, and never touch the watchdog's own");
  resetStore();
  resetWorld();
  {
    process.env.RESEND_API_KEY = "re_test";
    process.env.ALERT_NOTIFY_TO = "owner@example.test";
    // A watchdog condition, mailed an hour ago: the keeper's mail must leave its clock alone.
    const t0 = Date.UTC(2026, 11, 11, 21, 48);
    strings.set("watchdog:testnet:alerting", "sponsor-float-below-the-floor");
    strings.set("watchdog:testnet:alerted:sponsor-float-below-the-floor", String(t0 - 3_600_000));
    const outcome = await runKeeper(config("mainnet"), {}, deps);
    const pages = keeperAlerts(outcome, "mainnet");
    const first = await mailEventAlerts(pages, "mainnet", { now: t0, holdMs: KEEPER_MAIL_HOLD_MS });
    check("the approval page is mailed", first.length === 1 && mails.length === 1 && /needs approval/.test(mails[0]!.subject), mails.map((m) => m.subject));
    const later = await mailEventAlerts(keeperAlerts(outcome, "mainnet"), "mainnet", { now: t0 + 6 * 3_600_000, holdMs: KEEPER_MAIL_HOLD_MS });
    check("the next run, six hours later and past midnight UTC, mails nothing", later.length === 0 && mails.length === 1);
    const nextDay = t0 + 26 * 3_600_000;
    const tomorrow = await mailEventAlerts(keeperAlerts(outcome, "mainnet"), "mainnet", { now: nextDay, holdMs: KEEPER_MAIL_HOLD_MS });
    check("a day later, still due, it is mailed again", tomorrow.length === 1 && mails.length === 2);
    check(
      "the watchdog's condition stamp and its list are untouched",
      strings.get("watchdog:testnet:alerted:sponsor-float-below-the-floor") === String(t0 - 3_600_000) && strings.get("watchdog:testnet:alerting") === "sponsor-float-below-the-floor",
    );
    const condition: Alert = { severity: "page", title: "Sponsor float below the floor", detail: "x" };
    check("a page without a key is a condition, and is not mailed from here", (await mailEventAlerts([condition], "testnet", { now: t0 })).length === 0 && mails.length === 2);
    delete process.env.RESEND_API_KEY;
    delete process.env.ALERT_NOTIFY_TO;
    check("with delivery not configured nothing is mailed", (await mailEventAlerts(pages, "mainnet", { now: nextDay + 86_400_000 })).length === 0);
  }

  /* ------------------------------------ [6] the schedule ------------------------------------ */
  console.log("[6] the keeper's slots");
  {
    const at = (h: number, m: number) => Date.UTC(2026, 11, 12, h, m);
    check(
      "minute 48 of 03, 09, 15 and 21 UTC runs the keeper on both Workers",
      KEEPER_HOURS_UTC.every((h) => scheduledJob(TESTNET_SWEEP_CRON, at(h, 48)) === "expiry-keeper" && scheduledJob(MAINNET_SWEEP_CRON, at(h, 48)) === "expiry-keeper"),
    );
    check("the same minute at another hour is still the return sweep", scheduledJob(MAINNET_SWEEP_CRON, at(4, 48)) === "return-sweep" && scheduledJob(TESTNET_SWEEP_CRON, at(22, 48)) === "return-sweep");
    check("the keeper's hours leave the other minutes alone", scheduledJob(TESTNET_SWEEP_CRON, at(3, 37)) === "near-practice-sweep" && scheduledJob(MAINNET_SWEEP_CRON, at(3, 33)) === "return-sweep");
    check("the watchdog's trigger is never the keeper", scheduledJob(WATCHDOG_CRON, at(3, 45)) === "watchdog");
  }

  /* ------------------------------ [7] every outcome is keyed ------------------------------ */
  console.log("[7] every page the keeper raises is a one-shot event");
  {
    resetStore();
    resetWorld();
    const outcomes: KeeperOutcome[] = [];
    outcomes.push(await runKeeper(config("mainnet"), {}, deps));
    outcomes.push(await runKeeper(config(), { signer: signerFactory() }, deps));
    resetStore();
    world.send = "ERROR";
    outcomes.push(await runKeeper(config(), { signer: signerFactory() }, deps));
    const pages = outcomes.flatMap((o) => keeperAlerts(o, "testnet"));
    check("each has a key, so the watchdog's conditions are never counted as cleared by it", pages.length >= 3 && pages.every((a) => typeof a.key === "string" && a.key.length > 0), pages.map((a) => a.key));
  }

  console.log("\n============================================================");
  console.log(fail === 0 ? ` EXPIRY KEEPER TESTS PASS (${pass}/${pass})` : ` FAIL: ${fail} FAILURES (${pass} passed)`);
  console.log("============================================================");
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error("CRASH:", e);
  process.exit(1);
});
