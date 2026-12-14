/**
 * Offline suite for the CCTP outbound fee-bump policy (lib/cctp-outbound.ts) and its three Worker
 * routes. SOW 3, "a second place to land": a recipient burns USDC on Stellar and Circle mints it on
 * Base; the sponsor only pays the fee, under its own policy, and refuses anything else before a fee
 * is paid.
 *
 * Every transaction here is REAL XDR, built in the test and signed by a throwaway key. The Soroban
 * RPC, the Upstash store, Iris and the Base RPC are fakes, so nothing reaches a network. A refusal
 * counts only when the fake RPC saw no send. The golden status checks read the two messages Circle
 * actually attested for the 2026-12-11 testnet run (evidence/sow3/cctp-outbound-testnet.md).
 *
 *   pnpm --filter @lumenia/sponsor test:cctp-outbound
 */
import {
  Account,
  Address,
  Asset,
  Keypair,
  MuxedAccount,
  Networks,
  Operation,
  SorobanDataBuilder,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
  type FeeBumpTransaction,
} from "@stellar/stellar-sdk";
import { toFunctionSelector } from "viem";

// Never a real store, whatever the shell exports; the policy's knobs start from their defaults.
const CLEARED = [
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "CAPS_FAIL_CLOSED",
  "MAX_DROP_USDC",
  "MAX_DAY_USDC",
  "MAX_DAY_FEE_XLM",
  "SPONSOR_HALT",
  "CCTP_BURN_ENABLED",
  "CCTP_BURN_ONLY_FOR",
  "CCTP_BURN_MIN_USDC",
  "CCTP_BURN_MAX_USDC",
  "CCTP_BURN_MAX_DAY_USDC",
  "CCTP_BURN_MAX_DAY_TXS",
  "CCTP_BURN_MAX_DAY_TXS_PER_ACCOUNT",
  "CCTP_FORWARD_MAX_FEE_USDC",
  "CCTP_BASE_RPC_URL",
];
for (const k of CLEARED) delete process.env[k];
process.env.STELLAR_NETWORK = "testnet";

const { USDC_ISSUERS, makeConfig } = await import("./lib/config.js");
const { signerFromSecret } = await import("./lib/signer.js");
const { isPublicRefusal } = await import("./lib/caps.js");
const { isRelayBusy, setRelayPollMsForTests } = await import("./lib/soroban-relay.js");
const { isSubmitUnconfirmed } = await import("./lib/stellar.js");
const out = await import("./lib/cctp-outbound.js");
const {
  CCTP_FORWARD_HOOK_HEX,
  CCTP_OUT_PINS,
  __resetCctpOutBudgetForTests,
  cctpBurnEnabled,
  cctpBurnQuote,
  cctpOutDayKeys,
  cctpOutPolicyFromEnv,
  checkMintRecipient,
  evmAddressToBytes32,
  floorToSixDecimals,
  microToUsdc,
  normalizeBurnHash,
  parseBurnMessage,
  readCctpBurnStatus,
  relayCctpBurnHandler,
} = out;
type SponsorSigner = import("./lib/signer.js").SponsorSigner;
type SponsorConfig = import("./lib/config.js").SponsorConfig;
type RelayRpc = import("./lib/soroban-relay.js").RelayRpc;

setRelayPollMsForTests(1);

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${!ok && detail ? `  (${detail})` : ""}`);
}
function section(title: string): void {
  console.log(`\n[${title}]`);
}
function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const before: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return fn().finally(() => {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });
}

/* ------------------------------------------ fixtures ------------------------------------------ */

const sponsor = Keypair.random();
const alice = Keypair.random();
const mallory = Keypair.random();
const T = CCTP_OUT_PINS.testnet;
const M = CCTP_OUT_PINS.mainnet;
const TESTNET = makeConfig({ network: "testnet", sponsorSecret: sponsor.secret(), usdcIssuer: USDC_ISSUERS.testnet });
const MAINNET = makeConfig({ network: "mainnet", sponsorSecret: sponsor.secret(), usdcIssuer: USDC_ISSUERS.mainnet });
const EVM = "0x18762f1cb5871147ab83598956f695fa5dc4d03d";
const LATEST = 1_000;
const HALF = 5_000_000n; // 0.5 USDC
const FWD_FEE = 522_670n; // Circle's quoted med, 0.052267 USDC, in Stellar base units
const HOOK = Buffer.from(CCTP_FORWARD_HOOK_HEX, "hex");

const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
const u64 = (n: number) => nativeToScVal(BigInt(n), { type: "u64" });
const addr = (a: string) => new Address(a).toScVal();
const bytes = (b: Buffer) => xdr.ScVal.scvBytes(b);

interface ApproveOpts {
  from?: string;
  spender?: string;
  amount?: xdr.ScVal;
  expiration?: number;
}
function approveArgs(o: ApproveOpts = {}, pins = T): xdr.ScVal[] {
  return [addr(o.from ?? alice.publicKey()), addr(o.spender ?? pins.tokenMessengerMinter), o.amount ?? i128(HALF), u32(o.expiration ?? LATEST + 600)];
}

interface BurnOpts {
  caller?: string;
  amount?: bigint;
  domain?: xdr.ScVal;
  recipient?: Buffer;
  token?: string;
  destCaller?: Buffer;
  maxFee?: bigint;
  finality?: number;
  hook?: Buffer;
}
function burnArgs(o: BurnOpts = {}, pins = T): xdr.ScVal[] {
  const args = [
    addr(o.caller ?? alice.publicKey()),
    i128(o.amount ?? HALF),
    o.domain ?? u32(6),
    bytes(o.recipient ?? evmAddressToBytes32(EVM)),
    addr(o.token ?? pins.usdcSac),
    bytes(o.destCaller ?? Buffer.alloc(32)),
    i128(o.maxFee ?? (o.hook ? FWD_FEE : 0n)),
    u32(o.finality ?? 2000),
  ];
  if (o.hook) args.push(bytes(o.hook));
  return args;
}

function ledgerKey(contract: string, n: number): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: new Address(contract).toScAddress(),
      key: nativeToScVal(n, { type: "u32" }),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}
const RO = [ledgerKey(T.tokenMessengerMinter, 1)];
const RW = [ledgerKey(T.usdcSac, 2)];
interface DataOpts {
  instructions?: number;
  read?: number;
  write?: number;
  fee?: number;
  ro?: xdr.LedgerKey[];
  rw?: xdr.LedgerKey[];
}
function sorobanData(o: DataOpts = {}): xdr.SorobanTransactionData {
  return new SorobanDataBuilder()
    .setResourceFee(o.fee ?? 20_000)
    .setResources(o.instructions ?? 3_000_000, o.read ?? 2_000, o.write ?? 1_000)
    .setFootprint(o.ro ?? RO, o.rw ?? RW)
    .build();
}

function invocation(contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []): xdr.SorobanAuthorizedInvocation {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(contract).toScAddress(), functionName: fn, args }),
    ),
    subInvocations: subs,
  });
}
function sourceAuth(contract: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: invocation(contract, fn, args, subs) });
}
function addressAuth(address: string, contract: string, fn: string, args: xdr.ScVal[]): xdr.SorobanAuthorizationEntry {
  return new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
      new xdr.SorobanAddressCredentials({
        address: new Address(address).toScAddress(),
        nonce: xdr.Int64.fromString("1"),
        signatureExpirationLedger: 100,
        signature: xdr.ScVal.scvVoid(),
      }),
    ),
    rootInvocation: invocation(contract, fn, args),
  });
}

interface InnerOpts {
  source?: Keypair;
  muxed?: boolean;
  contract?: string;
  fn?: string;
  args?: xdr.ScVal[];
  auth?: xdr.SorobanAuthorizationEntry[];
  inclusion?: number;
  data?: xdr.SorobanTransactionData;
  signers?: Keypair[];
  opSource?: string;
  extraOp?: boolean;
  passphrase?: string;
}
function innerTx(o: InnerOpts = {}): Transaction {
  const source = o.source ?? alice;
  const contract = o.contract ?? T.usdcSac;
  const fn = o.fn ?? "approve";
  const args = o.args ?? approveArgs();
  const auth = o.auth ?? [sourceAuth(contract, fn, args)];
  const acct = new Account(source.publicKey(), "100");
  const b = new TransactionBuilder(o.muxed ? new MuxedAccount(acct, "7") : acct, {
    fee: String(o.inclusion ?? 100_000),
    networkPassphrase: o.passphrase ?? Networks.TESTNET,
  }).addOperation(Operation.invokeContractFunction({ contract, function: fn, args, auth, ...(o.opSource ? { source: o.opSource } : {}) }));
  if (o.extraOp) b.addOperation(Operation.bumpSequence({ bumpTo: "200" }));
  const tx = b.setSorobanData(o.data ?? sorobanData()).setTimeout(60).build();
  for (const s of o.signers ?? [source]) tx.sign(s);
  return tx;
}
const approveTx = (a: ApproveOpts = {}, o: InnerOpts = {}) => innerTx({ contract: T.usdcSac, fn: "approve", args: approveArgs(a), ...o });
function burnTx(a: BurnOpts = {}, o: InnerOpts = {}): Transaction {
  const fn = a.hook ? "deposit_for_burn_with_hook" : "deposit_for_burn";
  return innerTx({ contract: T.tokenMessengerMinter, fn, args: burnArgs(a), ...o });
}

/** Re-sign a transaction after changing its body, so only the change is under test. */
function mutate(tx: Transaction, f: (t: xdr.Transaction) => void, signer = alice, passphrase = Networks.TESTNET): Transaction {
  const env = xdr.TransactionEnvelope.fromXDR(tx.toEnvelope().toXDR());
  f(env.v1().tx());
  env.v1().signatures([]);
  const t = new Transaction(env, passphrase);
  t.sign(signer);
  return t;
}

/* ------------------------------------- the fake Soroban RPC ------------------------------------ */

interface SimPlan {
  error?: string;
  restore?: boolean;
  noFee?: boolean;
  minResourceFee?: number;
  data?: xdr.SorobanTransactionData;
  auth?: xdr.SorobanAuthorizationEntry[];
  latestLedger?: number;
}
type SendPlan = "PENDING" | "ERROR" | "TRY_AGAIN_LATER" | "THROW_UNANSWERED" | "THROW_REFUSED";
type GetPlan = "SUCCESS" | "FAILED" | "NOT_FOUND" | "THROW";
interface Plan {
  sim?: SimPlan;
  send?: SendPlan;
  get?: GetPlan[];
}

function declaredData(tx: Transaction): xdr.SorobanTransactionData {
  return tx.toEnvelope().v1().tx().ext().value() as xdr.SorobanTransactionData;
}

function fakeRpc(plan: Plan = {}) {
  const calls = { simulate: 0, send: 0, get: 0, sent: [] as Array<Transaction | FeeBumpTransaction> };
  const server: RelayRpc = {
    async getAccount(a: string) {
      return new Account(a, "1");
    },
    async simulateTransaction(tx: Transaction | FeeBumpTransaction) {
      calls.simulate++;
      const p = plan.sim ?? {};
      if (p.error) return { _parsed: true, id: "1", latestLedger: LATEST, events: [], error: p.error } as unknown as rpc.Api.SimulateTransactionResponse;
      const data = p.data ?? declaredData(tx as Transaction);
      const success = {
        _parsed: true,
        id: "1",
        latestLedger: p.latestLedger ?? LATEST,
        events: [],
        ...(p.noFee ? {} : { minResourceFee: String(p.minResourceFee ?? Number(data.resourceFee().toString())) }),
        transactionData: new SorobanDataBuilder(data),
        result: { auth: p.auth ?? [], retval: xdr.ScVal.scvVoid() },
      };
      if (p.restore) {
        return { ...success, restorePreamble: { minResourceFee: "100", transactionData: new SorobanDataBuilder(data) } } as unknown as rpc.Api.SimulateTransactionResponse;
      }
      return success as unknown as rpc.Api.SimulateTransactionResponse;
    },
    async sendTransaction(tx: Transaction | FeeBumpTransaction) {
      calls.send++;
      calls.sent.push(tx);
      const status = plan.send ?? "PENDING";
      if (status === "THROW_UNANSWERED") throw new TypeError("fetch failed: socket hang up");
      if (status === "THROW_REFUSED") throw { code: -32602, message: "invalid params" };
      return {
        status,
        hash: tx.hash().toString("hex"),
        latestLedger: LATEST,
        latestLedgerCloseTime: 0,
        ...(status === "ERROR" ? { errorResult: { code: "txBadSeq" } } : {}),
      } as unknown as rpc.Api.SendTransactionResponse;
    },
    async getTransaction(hash: string) {
      const i = calls.get++;
      const seq = plan.get ?? ["SUCCESS"];
      const st = seq[Math.min(i, seq.length - 1)]!;
      if (st === "THROW") throw new Error("the rpc went away");
      return {
        status: rpc.Api.GetTransactionStatus[st],
        txHash: hash,
        latestLedger: LATEST,
        latestLedgerCloseTime: 0,
        oldestLedger: 1,
        oldestLedgerCloseTime: 0,
      } as unknown as rpc.Api.GetTransactionResponse;
    },
  };
  return { factory: (_url: string) => server, server, calls };
}

/* ------------------------------------------ the fake KV ---------------------------------------- */

function installFakeKv(opts: { fail?: boolean } = {}) {
  const store = new Map<string, bigint>();
  const realFetch = globalThis.fetch;
  process.env.KV_REST_API_URL = "https://fake-kv.test";
  process.env.KV_REST_API_TOKEN = "t";
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    if (!u.startsWith("https://fake-kv.test")) throw new Error(`unexpected fetch ${u}`);
    if (opts.fail) return new Response("down", { status: 500 });
    const cmds = JSON.parse(String(init?.body ?? "[]")) as string[][];
    const results = cmds.map(([op, key, arg]) => {
      if (op === "EXPIRE" || op === "PEXPIRE") return { result: 1 };
      const delta = op === "INCRBY" ? BigInt(arg!) : op === "INCR" ? 1n : op === "DECR" ? -1n : null;
      if (delta === null) return { error: `unexpected ${op}` };
      const next = (store.get(key!) ?? 0n) + delta;
      store.set(key!, next);
      return { result: next.toString() };
    });
    return new Response(JSON.stringify(results), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return {
    store,
    get: (k: string) => store.get(k) ?? 0n,
    restore: () => {
      globalThis.fetch = realFetch;
      delete process.env.KV_REST_API_URL;
      delete process.env.KV_REST_API_TOKEN;
    },
  };
}

/* ------------------------------------------- verdicts ------------------------------------------ */

const SENTINEL = "stub-signer: the guard let this through";
/** Never signs. Reaching it is the assertion, and it is why no guard test can submit anything. */
const stub: SponsorSigner = {
  publicKey: () => sponsor.publicKey(),
  sign: () => {
    throw new Error(SENTINEL);
  },
};
const realSigner = signerFromSecret(sponsor.secret());

interface Verdict {
  accepted: boolean;
  message: string;
  publicRefusal: boolean;
  sends: number;
}
async function verdict(config: SponsorConfig, tx: Transaction | FeeBumpTransaction | string, plan: Plan = {}, source = alice.publicKey()): Promise<Verdict> {
  __resetCctpOutBudgetForTests();
  const f = fakeRpc(plan);
  try {
    await relayCctpBurnHandler(config, stub, { xdr: typeof tx === "string" ? tx : tx.toXDR(), sourcePublicKey: source }, { rpc: f.factory, pollMs: 1, maxPolls: 2 });
    return { accepted: false, message: "returned without signing", publicRefusal: false, sends: f.calls.send };
  } catch (e) {
    const message = (e as Error).message;
    return { accepted: message.includes(SENTINEL), message, publicRefusal: isPublicRefusal(e), sends: f.calls.send };
  }
}
async function refused(name: string, tx: Transaction | FeeBumpTransaction | string, o: { plan?: Plan; config?: SponsorConfig; source?: string; pub?: boolean; match?: RegExp } = {}): Promise<void> {
  const v = await verdict(o.config ?? TESTNET, tx, o.plan, o.source);
  const ok = !v.accepted && v.sends === 0 && (o.pub === undefined || v.publicRefusal === o.pub) && (!o.match || o.match.test(v.message));
  check(name, ok, `accepted=${v.accepted} public=${v.publicRefusal} sends=${v.sends}: ${v.message}`);
}
async function accepted(name: string, tx: Transaction | string, o: { plan?: Plan; config?: SponsorConfig; source?: string } = {}): Promise<void> {
  const v = await verdict(o.config ?? TESTNET, tx, o.plan, o.source);
  check(name, v.accepted, v.message);
}

/* ============================================ tests ============================================ */

section("1. pins, helpers and the policy's numbers");
check("testnet USDC SAC pin = Asset.contractId of Circle's testnet issuer", new Asset("USDC", USDC_ISSUERS.testnet).contractId(Networks.TESTNET) === T.usdcSac);
check("mainnet USDC SAC pin = Asset.contractId of Circle's mainnet issuer", new Asset("USDC", USDC_ISSUERS.mainnet).contractId(Networks.PUBLIC) === M.usdcSac);
check("Iris hosts: sandbox for testnet, production for mainnet", T.irisUrl === "https://iris-api-sandbox.circle.com" && M.irisUrl === "https://iris-api.circle.com");
check("Base chain ids 84532 / 8453", T.base.chainId === 84532 && M.base.chainId === 8453);
check("floorToSixDecimals keeps whole six-decimal units, the seventh digit stays", floorToSixDecimals(12_345_678n) === 12_345_670n && floorToSixDecimals(9n) === 0n && floorToSixDecimals(-5n) === 0n);
{
  const b = evmAddressToBytes32(EVM);
  check("evmAddressToBytes32: 32 bytes, twelve zero, then the address", b.length === 32 && b.subarray(0, 12).every((x) => x === 0) && `0x${b.subarray(12).toString("hex")}` === EVM);
  let threw = false;
  try {
    evmAddressToBytes32("0x1234");
  } catch {
    threw = true;
  }
  check("evmAddressToBytes32 refuses a short address", threw);
}
check("microToUsdc formats six decimals", microToUsdc(500_000n) === "0.5" && microToUsdc(52_267n) === "0.052267" && microToUsdc(1_000_000n) === "1" && microToUsdc(0n) === "0");
check("normalizeBurnHash: 0x and capitals are tolerated, Iris gets 64 lowercase hex", normalizeBurnHash(`0x${"AB".repeat(32)}`) === "ab".repeat(32));
{
  let pub = false;
  try {
    normalizeBurnHash("xyz");
  } catch (e) {
    pub = isPublicRefusal(e);
  }
  check("normalizeBurnHash refuses a non-hash in words", pub);
}
check("switch: mainnet is off by default", !cctpBurnEnabled("mainnet"));
check("switch: testnet is on by default", cctpBurnEnabled("testnet"));
await withEnv({ CCTP_BURN_ENABLED: "1" }, async () => check("switch: mainnet on only with CCTP_BURN_ENABLED=1", cctpBurnEnabled("mainnet")));
await withEnv({ CCTP_BURN_ENABLED: "true" }, async () => check("switch: 'true' does not open mainnet", !cctpBurnEnabled("mainnet")));
await withEnv({ CCTP_BURN_ENABLED: "0" }, async () => check("switch: CCTP_BURN_ENABLED=0 closes testnet", !cctpBurnEnabled("testnet")));
{
  const p = cctpOutPolicyFromEnv("testnet");
  check(
    "testnet defaults: 0.1 to 100 USDC, 1000 a day, 400 txs (20 per account), forward fee cap 0.25, fail open",
    p.minStroops === 1_000_000n && p.maxStroops === 1_000_000_000n && p.maxDayStroops === 10_000_000_000n && p.maxDayTxs === 400 && p.maxDayTxsPerAccount === 20 && p.maxForwardFeeStroops === 2_500_000n && !p.failClosed,
  );
  const m = cctpOutPolicyFromEnv("mainnet");
  check("mainnet defaults: the pilot's 5 USDC per transfer, 20 a day, 20 txs (4 per account), fail closed", m.maxStroops === 50_000_000n && m.maxDayStroops === 200_000_000n && m.maxDayTxs === 20 && m.maxDayTxsPerAccount === 4 && m.failClosed && !m.enabled);
}
await withEnv({ CCTP_BURN_MAX_USDC: "1000", CCTP_BURN_MAX_DAY_USDC: "100000" }, async () => {
  const m = cctpOutPolicyFromEnv("mainnet");
  check("the policy can never exceed the Worker's escrow caps (5 per transfer, 50 a day on mainnet)", m.maxStroops === 50_000_000n && m.maxDayStroops === 500_000_000n);
});
await withEnv({ CCTP_BURN_MAX_USDC: "1", CCTP_BURN_MAX_DAY_TXS: "3", CCTP_BURN_MAX_DAY_TXS_PER_ACCOUNT: "9" }, async () => {
  const m = cctpOutPolicyFromEnv("mainnet");
  check("lower numbers are honoured; the per-account share is clamped to the day", m.maxStroops === 10_000_000n && m.maxDayTxs === 3 && m.maxDayTxsPerAccount === 3);
});
{
  const refusal = (b: Buffer): string => {
    try {
      checkMintRecipient(b, T);
      return "accepted";
    } catch (e) {
      return isPublicRefusal(e) ? "public" : "plain";
    }
  };
  check("checkMintRecipient accepts a padded 20-byte address", refusal(evmAddressToBytes32(EVM)) === "accepted");
  check("checkMintRecipient refuses 20 bytes unpadded", refusal(Buffer.from(EVM.slice(2), "hex")) === "public");
  check("checkMintRecipient refuses a 32-byte key with a non-zero head (not an EVM address)", refusal(Buffer.from(Keypair.random().rawPublicKey())) === "public");
  check("checkMintRecipient refuses the zero address", refusal(Buffer.alloc(32)) === "public");
  check("checkMintRecipient refuses a precompile (0x...0001)", refusal(evmAddressToBytes32(`0x${"0".repeat(39)}1`)) === "public");
  check("checkMintRecipient refuses Base Sepolia USDC", refusal(evmAddressToBytes32(T.base.usdc)) === "public");
  check("checkMintRecipient refuses Circle's TokenMessengerV2", refusal(evmAddressToBytes32(T.base.tokenMessengerV2)) === "public");
  check("checkMintRecipient refuses Circle's MessageTransmitterV2 and TokenMinterV2", refusal(evmAddressToBytes32(T.base.messageTransmitterV2)) === "public" && refusal(evmAddressToBytes32(T.base.tokenMinterV2)) === "public");
}

section("2. the honest transactions pass every rule (the stub signer is reached)");
await accepted("approve: from = source, spender = TokenMessengerMinter, 0.5 USDC, expires in 600 ledgers", approveTx());
await accepted("plain burn: domain 6, padded recipient, caller zero, finality 2000, max fee 0", burnTx());
await accepted("forwarded burn: Circle's hook, max fee = the quoted med", burnTx({ hook: HOOK }));
await accepted("a simulation that names the same source-account entry agrees", approveTx(), { plan: { sim: { auth: [sourceAuth(T.usdcSac, "approve", approveArgs())] } } });
await accepted("the allowance may expire exactly 1000 ledgers out", approveTx({ expiration: LATEST + 1000 }));
await accepted("a burn of exactly the minimum (0.1 USDC)", burnTx({ amount: 1_000_000n }));
await accepted("a burn of exactly the testnet maximum (100 USDC)", burnTx({ amount: 1_000_000_000n }));

section("3. rule 1: the switch and the allowlist");
await withEnv({ CCTP_BURN_ENABLED: "0" }, () => refused("testnet with CCTP_BURN_ENABLED=0 refuses, in words", approveTx(), { pub: true, match: /switched off/ }));
{
  const mTx = innerTx({ contract: M.usdcSac, fn: "approve", args: approveArgs({}, M), passphrase: Networks.PUBLIC });
  await refused("mainnet refuses while the switch is off (the default)", mTx, { config: MAINNET, pub: true, match: /switched off/ });
  await withEnv({ CCTP_BURN_ENABLED: "1" }, () => refused("mainnet, switched on, with no store: the day budget fails closed", mTx, { config: MAINNET, pub: true, match: /fail-closed/ }));
  const kv = installFakeKv();
  await withEnv({ CCTP_BURN_ENABLED: "1" }, () => accepted("mainnet, switched on, with a store: accepted", mTx, { config: MAINNET }));
  await withEnv({ CCTP_BURN_ENABLED: "1" }, () =>
    refused("mainnet keeps the pilot's 5 USDC per transfer", innerTx({ contract: M.usdcSac, fn: "approve", args: approveArgs({ amount: i128(60_000_000n) }, M), passphrase: Networks.PUBLIC }), { config: MAINNET, pub: true, match: /limit of 5 USDC/ }),
  );
  await withEnv({ CCTP_BURN_ENABLED: "1" }, () => refused("a testnet transaction is not accepted by the mainnet Worker", approveTx(), { config: MAINNET }));
  await withEnv({ CCTP_BURN_ENABLED: "1" }, () =>
    refused("mainnet refuses the testnet pins even when signed for mainnet", innerTx({ contract: T.usdcSac, fn: "approve", args: approveArgs(), passphrase: Networks.PUBLIC }), { config: MAINNET, match: /only approve on Circle's USDC/ }),
  );
  kv.restore();
  const failing = installFakeKv({ fail: true });
  await withEnv({ CCTP_BURN_ENABLED: "1" }, () => refused("mainnet with the store down: refused (fail-closed)", mTx, { config: MAINNET, pub: true, match: /fail-closed/ }));
  failing.restore();
}
await withEnv({ CCTP_BURN_ONLY_FOR: mallory.publicKey() }, () => refused("CCTP_BURN_ONLY_FOR names another account: refused in words", approveTx(), { pub: true, match: /not open/ }));
await withEnv({ CCTP_BURN_ONLY_FOR: ` ${mallory.publicKey()} , ${alice.publicKey()} ` }, () => accepted("CCTP_BURN_ONLY_FOR names this account: accepted", approveTx()));

section("4. rule 2: the envelope, its source and its one signature");
await refused("an XDR that does not parse", "AAAA");
{
  const bump = TransactionBuilder.buildFeeBumpTransaction(mallory, "200000", approveTx(), Networks.TESTNET);
  bump.sign(mallory);
  await refused("a fee bump instead of the signed transaction", bump);
}
await refused("the source differs from sourcePublicKey", approveTx({ from: mallory.publicKey() }, { source: mallory }), { source: alice.publicKey() });
await refused("sourcePublicKey is a contract, not a G account", approveTx(), { source: T.usdcSac, pub: true });
await refused("a muxed (M...) source", approveTx({}, { muxed: true }));
await refused("the sponsor as source", innerTx({ source: sponsor, args: approveArgs({ from: sponsor.publicKey() }) }), { source: sponsor.publicKey() });
await refused("unsigned", approveTx({}, { signers: [] }), { match: /exactly one signature/ });
await refused("two signatures (the source's and another)", approveTx({}, { signers: [alice, mallory] }), { match: /exactly one signature/ });
await refused("signed by another key only", approveTx({}, { signers: [mallory] }), { match: /not the source account's own/ });
await refused("inner fee above the 2 XLM cap", approveTx({}, { inclusion: 20_000_001 }), { match: /exceeds the cap/ });
await refused("a declared resource fee the inner fee cannot cover", mutate(approveTx(), (t) => t.fee(20_050)), { match: /cannot cover/ });
await refused(
  "a negative declared resource fee",
  mutate(approveTx(), (t) => (t.ext().value() as xdr.SorobanTransactionData).resourceFee(xdr.Int64.fromString("-1"))),
  { match: /cannot cover/ },
);
{
  let built: Transaction | null = null;
  try {
    built = approveTx({}, { extraOp: true });
  } catch {
    built = null;
  }
  if (built) await refused("two operations", built, { match: /exactly one operation/ });
  else check("two operations (the SDK refuses to build them)", true);
}
{
  const pay = new TransactionBuilder(new Account(alice.publicKey(), "100"), { fee: "1000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.payment({ destination: mallory.publicKey(), asset: Asset.native(), amount: "1" }))
    .setTimeout(60)
    .build();
  pay.sign(alice);
  await refused("a classic payment, not a contract call", pay, { match: /not a contract invoke/ });
}
await refused("the invoke sourced by another account", approveTx({}, { opSource: mallory.publicKey() }), { match: /sourced by another account/ });
{
  const other = makeConfig({ network: "testnet", sponsorSecret: sponsor.secret(), usdcIssuer: Keypair.random().publicKey() });
  await refused("a Worker whose USDC is not Circle's pinned USDC", approveTx(), { config: other, match: /pinned Circle USDC/ });
}

section("5. rule 3: one call, on one of the two pinned contracts");
await refused("approve on another contract", innerTx({ contract: M.usdcSac, fn: "approve", args: approveArgs() }), { match: /only approve on Circle's USDC/ });
await refused("transfer on the pinned USDC", innerTx({ contract: T.usdcSac, fn: "transfer", args: [addr(alice.publicKey()), addr(mallory.publicKey()), i128(HALF)] }), { match: /only approve/ });
await refused("another function on the TokenMessengerMinter", innerTx({ contract: T.tokenMessengerMinter, fn: "deposit_for_burn_with_caller", args: burnArgs() }), { match: /only approve/ });
await refused("deposit_for_burn on the MessageTransmitter", innerTx({ contract: T.messageTransmitter, fn: "deposit_for_burn", args: burnArgs() }), { match: /only approve/ });

section("6. rule 4: the allowance");
await refused("approve with three arguments", innerTx({ args: approveArgs().slice(0, 3) }), { match: /expects 4/ });
await refused("approve of somebody else's USDC", approveTx({ from: mallory.publicKey() }), { match: /source's own USDC/ });
await refused("approve naming another spender", approveTx({ spender: mallory.publicKey() }), { match: /spender/ });
await refused("approve naming another contract as spender", approveTx({ spender: T.messageTransmitter }), { match: /spender/ });
await refused("an approve amount that is not an i128", approveTx({ amount: u64(5_000_000) }), { match: /not an i128/ });
await refused("an approve amount with a seventh decimal", approveTx({ amount: i128(5_000_001n) }), { pub: true, match: /six-decimal/ });
await refused("an approve amount below the minimum", approveTx({ amount: i128(500_000n) }), { pub: true, match: /below the minimum/ });
await refused("an approve amount above the maximum", approveTx({ amount: i128(1_010_000_000n) }), { pub: true, match: /above the limit/ });
await refused("an approve amount of zero", approveTx({ amount: i128(0n) }), { pub: true, match: /positive/ });
await refused("an allowance that has already expired (= the simulation's ledger)", approveTx({ expiration: LATEST }), { match: /expire within/ });
await refused("an allowance that lives too long (1001 ledgers)", approveTx({ expiration: LATEST + 1001 }), { match: /expire within/ });
await refused("expiration_ledger of the wrong type", innerTx({ args: [...approveArgs().slice(0, 3), u64(LATEST + 10)] }), { match: /not a u32/ });

section("7. rule 5: the burn");
await refused("plain burn with nine arguments", innerTx({ contract: T.tokenMessengerMinter, fn: "deposit_for_burn", args: burnArgs({ hook: HOOK }) }), { match: /expects 8/ });
await refused("hook burn with eight arguments", innerTx({ contract: T.tokenMessengerMinter, fn: "deposit_for_burn_with_hook", args: burnArgs() }), { match: /expects 9/ });
await refused("a burn of somebody else's USDC", burnTx({ caller: mallory.publicKey() }), { match: /source's own USDC/ });
await refused("a burn with a seventh decimal", burnTx({ amount: 5_000_005n }), { pub: true, match: /six-decimal/ });
await refused("a burn below the minimum", burnTx({ amount: 990_000n }), { pub: true, match: /below the minimum/ });
await refused("a burn above the maximum", burnTx({ amount: 1_000_000_010n }), { pub: true, match: /above the limit/ });
await refused("destination domain 3 (Arbitrum)", burnTx({ domain: u32(3) }), { pub: true, match: /only destination/ });
await refused("destination domain 0 (Ethereum)", burnTx({ domain: u32(0) }), { pub: true, match: /only destination/ });
await refused("destination domain of the wrong type", burnTx({ domain: i128(6n) }), { match: /not a u32/ });
await refused("mint recipient as 20 bare bytes", burnTx({ recipient: Buffer.from(EVM.slice(2), "hex") }), { pub: true });
await refused("mint recipient a 32-byte key with a non-zero head", burnTx({ recipient: Buffer.from(Keypair.random().rawPublicKey()) }), { pub: true });
await refused("mint recipient zero", burnTx({ recipient: Buffer.alloc(32) }), { pub: true });
await refused("mint recipient a reserved low address", burnTx({ recipient: evmAddressToBytes32(`0x${"0".repeat(36)}ffff`) }), { pub: true });
await refused("mint recipient Base Sepolia USDC itself", burnTx({ recipient: evmAddressToBytes32(T.base.usdc) }), { pub: true });
await refused("burn token another asset's contract", burnTx({ token: M.usdcSac }), { match: /burn token/ });
await refused("destination caller not zero", burnTx({ destCaller: evmAddressToBytes32(EVM) }), { match: /destination_caller/ });
await refused("Fast finality (1000)", burnTx({ finality: 1000 }), { match: /Standard transfer/ });
await refused("plain burn with a max fee", burnTx({ maxFee: 10n }), { match: /max_fee 0/ });
await refused("hook burn with another hook", burnTx({ hook: Buffer.from(`636374702d666f7277617264000000000000000100000000${"0".repeat(16)}`, "hex") }), { match: /Forwarding Service hook/ });
await refused("hook burn with an empty hook", burnTx({ hook: Buffer.alloc(0) }), { match: /Forwarding Service hook/ });
await refused("hook burn with max fee 0", burnTx({ hook: HOOK, maxFee: 0n }), { match: /positive/ });
await refused("hook burn with a max fee carrying a seventh decimal", burnTx({ hook: HOOK, maxFee: 522_671n }), { match: /six-decimal/ });
await refused("hook burn with a max fee above the 0.25 USDC cap", burnTx({ hook: HOOK, amount: 50_000_000n, maxFee: 2_500_010n }), { pub: true, match: /above the limit/ });
await refused("hook burn whose fee would take more than half", burnTx({ hook: HOOK, amount: 1_000_000n, maxFee: 522_670n }), { pub: true, match: /more than half/ });
await withEnv({ CCTP_FORWARD_MAX_FEE_USDC: "0.05" }, () => refused("a lower CCTP_FORWARD_MAX_FEE_USDC binds", burnTx({ hook: HOOK }), { pub: true, match: /limit of 0.05 USDC/ }));

section("8. rule 6: the authorization is the source account's own, for exactly this call");
await refused("no authorization entry", approveTx({}, { auth: [] }), { match: /exactly one authorization/ });
await refused("two source-account entries", approveTx({}, { auth: [sourceAuth(T.usdcSac, "approve", approveArgs()), sourceAuth(T.usdcSac, "approve", approveArgs())] }), { match: /exactly one authorization/ });
await refused("an address credential for the source", approveTx({}, { auth: [addressAuth(alice.publicKey(), T.usdcSac, "approve", approveArgs())] }), { match: /not the source account's own/ });
await refused("an address credential for another account", approveTx({}, { auth: [addressAuth(mallory.publicKey(), T.usdcSac, "approve", approveArgs())] }), { match: /not the source account's own/ });
await refused("an entry for another function", approveTx({}, { auth: [sourceAuth(T.usdcSac, "transfer", approveArgs())] }), { match: /another call/ });
await refused("an entry for another contract", approveTx({}, { auth: [sourceAuth(M.usdcSac, "approve", approveArgs())] }), { match: /another call/ });
await refused("an entry for other arguments (a larger amount)", approveTx({}, { auth: [sourceAuth(T.usdcSac, "approve", approveArgs({ amount: i128(50_000_000n) }))] }), { match: /arguments differ/ });
await refused(
  "an entry that also covers a sub-invocation",
  approveTx({}, { auth: [sourceAuth(T.usdcSac, "approve", approveArgs(), [invocation(T.usdcSac, "transfer", [addr(alice.publicKey()), addr(mallory.publicKey()), i128(HALF)])])] }),
  { match: /more than this one call/ },
);
await refused("the simulation needs another account's authorization", approveTx(), { plan: { sim: { auth: [addressAuth(mallory.publicKey(), T.usdcSac, "approve", approveArgs())] } }, match: /other than the source/ });
await refused("the simulation needs a different entry", approveTx(), { plan: { sim: { auth: [sourceAuth(T.usdcSac, "approve", approveArgs({ amount: i128(10_000_000n) }))] } }, match: /differs/ });
await refused("the simulation needs two entries", approveTx(), { plan: { sim: { auth: [sourceAuth(T.usdcSac, "approve", approveArgs()), sourceAuth(T.usdcSac, "approve", approveArgs())] } }, match: /differs/ });

section("9. rule 7: our own simulation, the declared resources and the fee");
{
  const head = `HostError: Error(Contract, #7105)\nEvent log (newest first):\n   0: [Diagnostic Event] ${alice.publicKey()} ${alice.publicKey()}`;
  const v = await verdict(TESTNET, burnTx(), { sim: { error: head } });
  check("a failing simulation is refused before any fee", !v.accepted && v.sends === 0 && /would fail/.test(v.message));
  check("...and the refusal carries the first line only, no full address", v.message.includes("#7105") && !v.message.includes(alice.publicKey()));
}
await refused("a simulation that needs a restore first", approveTx(), { plan: { sim: { restore: true } }, match: /restored/ });
await refused("a simulation that names no resource fee", approveTx(), { plan: { sim: { noFee: true } }, match: /no resource fee/ });
await accepted("declared instructions within 10% of our simulation (3.0M vs 3.3M) pass", approveTx(), { plan: { sim: { data: sorobanData({ instructions: 3_300_000 }) } } });
await refused("declared instructions more than 10% short (3.0M vs 3.4M)", approveTx(), { plan: { sim: { data: sorobanData({ instructions: 3_400_000 }) } }, match: /instructions/ });
await refused("declared read bytes short", approveTx(), { plan: { sim: { data: sorobanData({ read: 2_001 }) } }, match: /read or write bytes/ });
await refused("declared write bytes short", approveTx(), { plan: { sim: { data: sorobanData({ write: 1_001 }) } }, match: /read or write bytes/ });
await refused("the footprint misses an entry the call writes", approveTx(), { plan: { sim: { data: sorobanData({ rw: [...RW, ledgerKey(T.usdcSac, 9)] }) } }, match: /writes/ });
await refused("the footprint misses an entry the call reads", approveTx(), { plan: { sim: { data: sorobanData({ ro: [...RO, ledgerKey(T.usdcSac, 9)] }) } }, match: /reads/ });
await accepted("an entry the call reads, declared as read-write, passes", approveTx(), { plan: { sim: { data: sorobanData({ ro: [...RO, ...RW], rw: RW }) } } });
await accepted("a declared resource fee within 10% of the simulated one passes (20,000 vs 22,000)", approveTx(), { plan: { sim: { minResourceFee: 22_000 } } });
await refused("a declared resource fee more than 10% short (20,000 vs 23,000)", approveTx(), { plan: { sim: { minResourceFee: 23_000 } }, match: /below what the call needs/ });
await refused("an inner fee above what the call needs plus the inclusion headroom", approveTx({}, { inclusion: 2_600_000 }), { match: /exceeds what the call needs/ });
await accepted("the web's own 0.2 XLM inclusion bid passes", approveTx({}, { inclusion: 2_000_000 }));

section("10. rule 8: the day budget, and what goes back when");
{
  const kv = installFakeKv();
  const keys = cctpOutDayKeys(Date.now(), "testnet", alice.publicKey());
  const run = async (tx: Transaction, plan: Plan, signer: SponsorSigner = realSigner) => {
    const f = fakeRpc(plan);
    try {
      const r = await relayCctpBurnHandler(TESTNET, signer, { xdr: tx.toXDR(), sourcePublicKey: tx.source }, { rpc: f.factory, pollMs: 1, maxPolls: 2 });
      return { r, e: null as unknown, f };
    } catch (e) {
      return { r: null, e, f };
    }
  };
  const reset = () => kv.store.clear();
  const counts = () => `${kv.get(keys.txs)}/${kv.get(keys.account)}/${kv.get(keys.usdc)}`;

  reset();
  {
    const { r, f } = await run(burnTx({ hook: HOOK }), { get: ["SUCCESS"] });
    check("happy burn: confirmed, kind burn, 0.5 USDC, forwarded, its max fee in USDC", !!r && r.confirmed && r.kind === "burn" && r.amount === "0.5" && r.burn?.forwarded === true && r.burn?.maxFee === "0.052267", JSON.stringify(r));
    check("happy burn: links to the Stellar transaction and names the status path", !!r && r.links.stellar === `${T.stellarExplorerTx}${r.hash}` && r.burn?.statusPath === `/cctp-burn/status?hash=${r.hash}`);
    const sent = f.calls.sent[0] as FeeBumpTransaction | undefined;
    const inner = sent && "innerTransaction" in sent ? sent.innerTransaction : null;
    check("what was sent is a fee bump paid by the sponsor", !!sent && "feeSource" in sent && sent.feeSource === sponsor.publicKey());
    check("the inner is the recipient's transaction, unchanged, with only the recipient's signature", !!inner && inner.signatures.length === 1 && Keypair.fromPublicKey(alice.publicKey()).verify(inner.hash(), inner.signatures[0]!.signature()));
    check("the sponsor signed the fee bump, once", !!sent && sent.signatures.length === 1 && Keypair.fromPublicKey(sponsor.publicKey()).verify(sent.hash(), sent.signatures[0]!.signature()));
    check("the bid is at most twice the inner fee", !!sent && !!inner && BigInt(sent.fee) <= 2n * BigInt(inner.fee));
    check("a confirmed burn keeps its reservation (1 tx, 1 for the account, 0.5 USDC)", counts() === "1/1/5000000", counts());
  }
  reset();
  {
    const { r } = await run(approveTx(), { get: ["SUCCESS"] });
    check("happy approve: confirmed, its expiration ledger reported", !!r && r.confirmed && r.kind === "approve" && r.approve?.expirationLedger === LATEST + 600);
    check("an allowance counts a transaction and no USDC", counts() === "1/1/0", counts());
  }
  reset();
  {
    const { e } = await run(burnTx(), { send: "ERROR" });
    check("send ERROR: refused, everything goes back", !!e && !isSubmitUnconfirmed(e) && counts() === "0/0/0", counts());
  }
  reset();
  {
    const { e } = await run(burnTx(), { send: "TRY_AGAIN_LATER" });
    check("TRY_AGAIN_LATER: 'busy', everything goes back", isRelayBusy(e) && counts() === "0/0/0", counts());
  }
  reset();
  {
    const { e } = await run(burnTx(), { send: "THROW_REFUSED" });
    check("a send refused outright: everything goes back", !!e && !isSubmitUnconfirmed(e) && counts() === "0/0/0", counts());
  }
  reset();
  {
    const { e } = await run(burnTx(), {}, stub);
    check("the signer threw before anything was sent: everything goes back", !!e && counts() === "0/0/0", counts());
  }
  reset();
  {
    const { e } = await run(burnTx(), { get: ["FAILED"] });
    check("FAILED on the ledger: the fee was spent (the counts stay), the USDC did not move (it goes back)", !!e && /FAILED/.test((e as Error).message) && counts() === "1/1/0", counts());
  }
  reset();
  {
    const { r } = await run(burnTx(), { get: ["NOT_FOUND"] });
    check("not seen within the window: confirmed=false (a 202), everything stays reserved", !!r && r.confirmed === false && counts() === "1/1/5000000", counts());
  }
  reset();
  {
    const { e } = await run(burnTx(), { send: "THROW_UNANSWERED" });
    check("a send that went unanswered: undecided, everything stays reserved", isSubmitUnconfirmed(e) && counts() === "1/1/5000000", counts());
  }
  reset();
  {
    const { e } = await run(burnTx(), { get: ["THROW"] });
    check("an RPC that stopped answering mid-watch: undecided, everything stays reserved", isSubmitUnconfirmed(e) && counts() === "1/1/5000000", counts());
  }

  /* A PLAIN burn is this sponsor's to mint on Base and nobody else's, so its hash is told (the Worker
     lists it for its sweep) as soon as it may be on the network: not after the wait, which a closed tab
     or a slow ledger can cut short. */
  {
    const told = async (tx: Transaction, plan: Plan) => {
      reset();
      const f = fakeRpc(plan);
      const said: Array<{ hash: string; looks: number }> = [];
      await relayCctpBurnHandler(
        TESTNET,
        realSigner,
        { xdr: tx.toXDR(), sourcePublicKey: tx.source },
        { rpc: f.factory, pollMs: 1, maxPolls: 2, onPlainBurnSent: async (hash) => void said.push({ hash, looks: f.calls.get }) },
      ).catch(() => undefined);
      return { said, sent: f.calls.sent[0]?.hash().toString("hex"), sends: f.calls.send };
    };
    const onceAndFirst = (t: Awaited<ReturnType<typeof told>>) => t.said.length === 1 && t.said[0]!.hash === t.sent && t.said[0]!.looks === 0;
    const landed = await told(burnTx(), { get: ["SUCCESS"] });
    check("a plain burn: its hash is told once, before the first look at the ledger", onceAndFirst(landed), JSON.stringify(landed));
    const mayLand: Array<[string, Plan]> = [["not seen within the window", { get: ["NOT_FOUND"] }], ["an RPC that stopped answering", { get: ["THROW"] }], ["a send that went unanswered", { send: "THROW_UNANSWERED" }], ["FAILED on the ledger", { get: ["FAILED"] }]];
    for (const [how, plan] of mayLand) {
      const t = await told(burnTx(), plan);
      check(`...told the same way when it ends in: ${how}`, onceAndFirst(t), JSON.stringify(t));
    }
    const neverOut: Plan[] = [{ send: "ERROR" }, { send: "TRY_AGAIN_LATER" }, { send: "THROW_REFUSED" }];
    const refusedOnes = await Promise.all(neverOut.map((p) => told(burnTx(), p)));
    check("a burn that never reached the network is not told", refusedOnes.every((t) => t.sends === 1 && t.said.length === 0), JSON.stringify(refusedOnes));
    const others = [await told(burnTx({ hook: HOOK }), { get: ["SUCCESS"] }), await told(approveTx(), { get: ["SUCCESS"] })];
    check("nor is a forwarded burn (Circle mints that one) or an allowance", others.every((t) => t.sends === 1 && t.said.length === 0), JSON.stringify(others));
  }

  reset();
  await withEnv({ CCTP_BURN_MAX_DAY_TXS_PER_ACCOUNT: "2" }, async () => {
    const a = await run(approveTx(), { get: ["SUCCESS"] });
    const b = await run(burnTx(), { get: ["SUCCESS"] });
    const c = await run(approveTx(), { get: ["SUCCESS"] });
    check("per account: two sponsored transactions, the third refused in words before any send", !!a.r && !!b.r && isPublicRefusal(c.e) && /this account has used/.test((c.e as Error).message) && c.f.calls.send === 0);
    check("...and the refusal gave its reservation back", counts() === "2/2/5000000", counts());
  });
  reset();
  await withEnv({ CCTP_BURN_MAX_DAY_TXS: "2" }, async () => {
    const bob = Keypair.random();
    const carol = Keypair.random();
    const a = await run(approveTx(), { get: ["SUCCESS"] });
    const b = await run(innerTx({ source: bob, args: approveArgs({ from: bob.publicKey() }) }), { get: ["SUCCESS"] });
    const c = await run(innerTx({ source: carol, args: approveArgs({ from: carol.publicKey() }) }), { get: ["SUCCESS"] });
    check("the day's transactions across accounts: the third account is refused in words", !!a.r && !!b.r && isPublicRefusal(c.e) && /budget for sponsored transfers to Base is spent/.test((c.e as Error).message));
  });
  reset();
  await withEnv({ CCTP_BURN_MAX_DAY_USDC: "1" }, async () => {
    const a = await run(burnTx({ amount: 6_000_000n }), { get: ["SUCCESS"] });
    const b = await run(burnTx({ amount: 6_000_000n }), { get: ["SUCCESS"] });
    const c = await run(approveTx(), { get: ["SUCCESS"] });
    check("the day's USDC: 0.6 passes, another 0.6 is refused in words (1 USDC a day)", !!a.r && isPublicRefusal(b.e) && /daily limit of 1 USDC/.test((b.e as Error).message));
    check("an allowance still passes when the day's USDC is spent (it moves nothing)", !!c.r);
  });
  kv.restore();
}
await withEnv({ CAPS_FAIL_CLOSED: "1" }, () => refused("CAPS_FAIL_CLOSED=1 with no store: refused before any fee", approveTx(), { pub: true, match: /fail-closed/ }));
{
  const failing = installFakeKv({ fail: true });
  await accepted("testnet with the store down and not fail-closed: bounded per isolate, accepted", approveTx());
  failing.restore();
}

section("11. GET /cctp-burn/status: the progress, read from Circle");
const BURN_A = "cba3c955b9610e2e0e64c1fedfa65c85c2a2d1a185a0e0fe5c0f02aba8a24375";
const MSG_A =
  "0x000000010000001b000000063705af0223c2ed247bf34d31e43fe897da00ee0897402cab916a50499aa1ef46da6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b80000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa0000000000000000000000000000000000000000000000000000000000000000000007d0000007d0000000015045cd5ec0729a768fd5ad02505852df4f028dce830e5ac52209ba48483b2f0100000000000000000000000018762f1cb5871147ab83598956f695fa5dc4d03d000000000000000000000000000000000000000000000000000000000007a120177702bb3c2a27a47304719b3da3f30682e074c5317b20497faceca195c43fcc000000000000000000000000000000000000000000000000000000000000cc2b000000000000000000000000000000000000000000000000000000000000cc2b0000000000000000000000000000000000000000000000000000000000000000636374702d666f72776172640000000000000000000000000000000000000000";
const MSG_B =
  "0x000000010000001b00000006b26c076d22e8c691d99db5a8b7a182a61d235fb2f4bf717512b4829103f6adb9da6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b80000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa0000000000000000000000000000000000000000000000000000000000000000000007d0000007d0000000015045cd5ec0729a768fd5ad02505852df4f028dce830e5ac52209ba48483b2f0100000000000000000000000018762f1cb5871147ab83598956f695fa5dc4d03d00000000000000000000000000000000000000000000000000000000000493e0177702bb3c2a27a47304719b3da3f30682e074c5317b20497faceca195c43fcc000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
const BURNER = "GALXOAV3HQVCPJDTARYZWPND6MDIFYDUYUYXWICJP6WOZIMVYQ74ZHZG";
const MINT_A = "0x9c0330b8378fa4e7d216cda15bc6072448670fd2f5ff6eeebf6009a31de9acfd";
const MINT_B = "0xcac18dd00eef3e8ffbaa53e5de8e4f662a56b5deb9f91cfea469be42d4242bf0";
const ATT = `0x${"ab".repeat(130)}`;

function irisFetch(answer: { status?: number; body?: unknown; eth?: string | null }, urls: string[] = []): typeof fetch {
  return (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    urls.push(init?.body ? `${u} ${String(init.body)}` : u);
    if (u.includes("/v2/messages/")) {
      if ((answer.status ?? 200) !== 200) return new Response("{}", { status: answer.status });
      return new Response(JSON.stringify(answer.body), { status: 200 });
    }
    if (answer.eth !== undefined && answer.eth !== null) return new Response(JSON.stringify({ jsonrpc: "2.0", id: 1, result: answer.eth }), { status: 200 });
    return new Response("no", { status: 500 });
  }) as typeof fetch;
}
const complete = (message: string, extra: Record<string, unknown> = {}) => ({ messages: [{ message, attestation: ATT, status: "complete", delayReason: null, ...extra }] });

{
  const m = parseBurnMessage(MSG_A);
  check(
    "golden (the real 2026-12-11 forwarded burn): domains 27 to 6, 0.5 USDC, fee 52267, the hook, the burner",
    m.sourceDomain === 27 && m.destinationDomain === 6 && m.amount === 500_000n && m.maxFee === 52_267n && m.feeExecuted === 52_267n && m.hookData.toString("hex") === CCTP_FORWARD_HOOK_HEX && m.minFinalityThreshold === 2000,
  );
}
{
  const urls: string[] = [];
  const st = await readCctpBurnStatus("testnet", `0x${BURN_A.toUpperCase()}`, { fetchImpl: irisFetch({ status: 404 }, urls), baseRpcUrl: null });
  check("Iris 404, no Stellar RPC: not-found", st.state === "not-found" && !st.steps.burned);
  check("Iris is asked for the plain lowercase hash, no 0x, on the sandbox", urls[0] === `https://iris-api-sandbox.circle.com/v2/messages/27?transactionHash=${BURN_A}`, urls[0]);
}
{
  const f = fakeRpc({ get: ["FAILED"] });
  const st = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ status: 404 }), stellarRpc: f.server });
  check("Iris 404 and the ledger says FAILED: burn-failed", st.state === "burn-failed" && !st.steps.burned);
  const g = fakeRpc({ get: ["SUCCESS"] });
  const st2 = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ status: 404 }), stellarRpc: g.server });
  check("Iris 404 and the ledger says SUCCESS: burned, waiting for the attestation", st2.state === "pending-attestation" && st2.steps.burned);
  const h = fakeRpc({ get: ["NOT_FOUND"] });
  const st3 = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ status: 404 }), stellarRpc: h.server });
  check("Iris 404 and the ledger does not know it: not-found", st3.state === "not-found");
}
{
  const st = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ body: { messages: [{ message: "0x", attestation: "PENDING", status: "pending_confirmations" }] } }), baseRpcUrl: null });
  check("pending: burned, not attested, nothing to submit yet", st.state === "pending-attestation" && st.steps.burned && !st.steps.attested && st.message === undefined);
}
{
  const st = await readCctpBurnStatus("testnet", BURN_A, {
    fetchImpl: irisFetch({ body: complete(MSG_A, { forwardState: "CONFIRMED", forwardTxHash: MINT_A, destinationMintTxHash: MINT_A }) }),
    baseRpcUrl: null,
  });
  check("golden forwarded: minted by the Forwarding Service, its Base link", st.state === "minted" && st.mintedBy === "forwarding-service" && st.mintTxHash === MINT_A && st.links.base === `${T.base.explorerTx}${MINT_A}`);
  check("golden forwarded: 0.5 burned, 0.052267 fee, 0.447733 lands on Base", st.amount === "0.5" && st.maxFee === "0.052267" && st.feeExecuted === "0.052267" && st.received === "0.447733");
  check("golden forwarded: the recipient on Base and the Stellar burner", st.mintRecipient === EVM && st.burner === BURNER && st.forwarded === true);
  check("golden forwarded: all three steps", st.steps.burned && st.steps.attested && st.steps.minted);
}
{
  const st = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ body: complete(MSG_A, { forwardState: "COMPLETE", forwardTxHash: MINT_A }) }), baseRpcUrl: null });
  check("forwardState COMPLETE with forwardTxHash alone also counts as minted by the service", st.state === "minted" && st.mintedBy === "forwarding-service");
}
{
  const st = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ body: complete(MSG_A, { forwardState: "PENDING", forwardTxHash: MINT_A }) }), baseRpcUrl: null });
  check("forwardState PENDING with no observed mint: attested, not yet minted", st.state === "attested" && !st.steps.minted);
}
{
  const st = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ body: complete(MSG_B, { destinationMintTxHash: MINT_B }) }), baseRpcUrl: null });
  check("golden plain: minted by somebody else's receiveMessage, 0.3 lands whole", st.state === "minted" && st.mintedBy === "other" && st.amount === "0.3" && st.received === "0.3" && st.forwarded === false);
}
{
  const urls: string[] = [];
  const st = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ body: complete(MSG_B), eth: `0x${"0".repeat(63)}1` }, urls), baseRpcUrl: "https://base-rpc.test" });
  const selector = toFunctionSelector("usedNonces(bytes32)").slice(2);
  check("attested with no mint hash: usedNonces = 1 on Base says minted (hash unknown)", st.state === "minted" && st.mintTxHash === null && st.mintedBy === "unknown");
  check("...asked of MessageTransmitterV2 with usedNonces(bytes32) and the message's nonce", (urls[1] ?? "").includes(T.base.messageTransmitterV2) && (urls[1] ?? "").includes(`0x${selector}b26c076d22e8c691d99db5a8b7a182a61d235fb2f4bf717512b4829103f6adb9`), urls[1]);
}
{
  const st = await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ body: complete(MSG_B), eth: "0x0" }), baseRpcUrl: "https://base-rpc.test" });
  check("attested, nonce unspent: attested, with the message and attestation anyone may submit", st.state === "attested" && st.message === MSG_B && st.attestation === ATT && st.messageTransmitterV2 === T.base.messageTransmitterV2 && st.nonce === "0xb26c076d22e8c691d99db5a8b7a182a61d235fb2f4bf717512b4829103f6adb9");
}
{
  const notOurs = async (name: string, message: string, extraMessages = 0) => {
    const msgs = [{ message, attestation: ATT, status: "complete" }, ...Array.from({ length: extraMessages }, () => ({ message, attestation: ATT, status: "complete" }))];
    try {
      await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ body: { messages: msgs } }), baseRpcUrl: null });
      check(name, false, "accepted");
    } catch (e) {
      check(name, isPublicRefusal(e) && /not a Stellar to Base USDC burn/.test((e as Error).message), (e as Error).message);
    }
  };
  const patch = (hex: string, byteOffset: number, replacement: string) => `0x${hex.slice(2, 2 + byteOffset * 2)}${replacement}${hex.slice(2 + byteOffset * 2 + replacement.length)}`;
  await notOurs("a burn to another domain (3) is not ours", patch(MSG_A, 8, "00000003"));
  await notOurs("a message from another source domain is not ours", patch(MSG_A, 4, "00000000"));
  await notOurs("a message whose sender is not the pinned TokenMessengerMinter is not ours", patch(MSG_A, 44, "ff"));
  await notOurs("a burn of another token is not ours", patch(MSG_A, 148 + 4, "ff"));
  await notOurs("a header recipient other than Base's TokenMessengerV2 is not ours", patch(MSG_A, 76 + 12, "ff"));
  await notOurs("two messages for one transaction are not ours", MSG_A, 1);
}
{
  let threw = false;
  try {
    await readCctpBurnStatus("testnet", BURN_A, { fetchImpl: irisFetch({ status: 500 }) });
  } catch (e) {
    threw = !isPublicRefusal(e);
  }
  check("Iris answering 500 is an error, never a state", threw);
  const urls: string[] = [];
  await readCctpBurnStatus("mainnet", BURN_A, { fetchImpl: irisFetch({ status: 404 }, urls), baseRpcUrl: null });
  check("mainnet reads Circle's production Iris", urls[0]?.startsWith("https://iris-api.circle.com/v2/messages/27?") === true);
}

section("12. GET /cctp-burn/quote: Circle's fee for the route");
{
  const rows = [
    { finalityThreshold: 1000, minimumFee: 0, forwardFee: { low: 52276, med: 52276, high: 52456 } },
    { finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 52276, med: 52276, high: 52456 } },
  ];
  const urls: string[] = [];
  const quoteFetch = (body: unknown, status = 200) =>
    (async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  const q = await cctpBurnQuote("testnet", { fetchImpl: quoteFetch(rows) });
  check("the fee API is asked for 27 to 6 with forwarding, on the sandbox", urls[0] === "https://iris-api-sandbox.circle.com/v2/burn/USDC/fees/27/6?forward=true", urls[0]);
  check("forward fee in USDC, suggested max_fee = med in Stellar units, inside the policy", q.forwardFee?.med === "0.052276" && q.forwardFee?.high === "0.052456" && q.suggestedMaxFeeStroops === "522760" && q.forwardAllowed);
  check("the quote names the route, the limits and the hook", q.route.destinationDomain === 6 && q.route.minFinalityThreshold === 2000 && q.limits.minUsdc === "0.1" && q.forwardHook === `0x${CCTP_FORWARD_HOOK_HEX}` && q.standardFeeBps === 0);
  await withEnv({ CCTP_FORWARD_MAX_FEE_USDC: "0.05" }, async () => {
    const q2 = await cctpBurnQuote("testnet", { fetchImpl: quoteFetch(rows) });
    check("a forward fee above this Worker's cap: forwardAllowed false (burn plainly, mint on Base)", !q2.forwardAllowed);
  });
  const q3 = await cctpBurnQuote("testnet", { fetchImpl: quoteFetch([{ finalityThreshold: 2000, minimumFee: 0 }]) });
  check("no forwarding quote: forwardFee null, nothing suggested", q3.forwardFee === null && q3.suggestedMaxFeeStroops === null && !q3.forwardAllowed);
  let threw = false;
  try {
    await cctpBurnQuote("testnet", { fetchImpl: quoteFetch([rows[0]]) });
  } catch {
    threw = true;
  }
  check("no Standard row: an error", threw);
  urls.length = 0;
  await cctpBurnQuote("mainnet", { fetchImpl: quoteFetch(rows) });
  check("mainnet quotes from production Iris", urls[0] === "https://iris-api.circle.com/v2/burn/USDC/fees/27/6?forward=true");
}

section("13. the Worker routes");
{
  const worker = (await import("./worker.js")).default as { fetch(r: Request, env: Record<string, unknown>): Promise<Response> };
  const ENV = {
    STELLAR_NETWORK: "testnet",
    SPONSOR_SECRET: sponsor.secret(),
    USDC_ISSUER: USDC_ISSUERS.testnet,
    RATE_CAP: "1000",
    ACCOUNT_RATE_CAP: "1000",
  };
  const realFetch = globalThis.fetch;
  const outside: string[] = [];
  globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    outside.push(u);
    if (u.includes("/v2/burn/USDC/fees/27/6")) return new Response(JSON.stringify([{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 52276, med: 52276, high: 52456 } }]), { status: 200 });
    if (u.includes("/v2/messages/27")) return new Response(JSON.stringify(complete(MSG_A, { forwardState: "CONFIRMED", forwardTxHash: MINT_A, destinationMintTxHash: MINT_A })), { status: 200 });
    return realFetch(url as string, init);
  }) as typeof fetch;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await worker.fetch(
      new Request(`https://sponsor.test${path}`, { method, ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }) }),
      ENV,
    );
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = { raw: text.slice(0, 80) };
    }
    return { status: res.status, json };
  };
  try {
    let r = await call("POST", "/cctp-burn", {});
    check("POST /cctp-burn without xdr and sourcePublicKey: 400", r.status === 400, JSON.stringify(r));
    r = await call("POST", "/cctp-burn", { xdr: "AAAA", sourcePublicKey: "GNOTAKEY" });
    check("POST /cctp-burn with a malformed sourcePublicKey: 400", r.status === 400 && /G\.\.\. account/.test(String(r.json.error)));
    r = await call("POST", "/cctp-burn", { xdr: "AAAA", sourcePublicKey: alice.publicKey() });
    check("POST /cctp-burn with an XDR that does not parse: 400, refused before anything else", r.status === 400 && /does not parse/.test(String(r.json.error)), JSON.stringify(r));
    r = await call("GET", "/cctp-burn/status?hash=nothex");
    check("GET /cctp-burn/status with a bad hash: 400", r.status === 400);
    r = await call("GET", `/cctp-burn/status?hash=${BURN_A}`);
    check("GET /cctp-burn/status: 200, minted, with the Base link", r.status === 200 && r.json.state === "minted" && r.json.mintedBy === "forwarding-service", JSON.stringify(r).slice(0, 200));
    r = await call("GET", "/cctp-burn/quote");
    check("GET /cctp-burn/quote: 200 with Circle's fee", r.status === 200 && (r.json.forwardFee as { med?: string } | null)?.med === "0.052276");
    r = await call("DELETE", "/cctp-burn");
    check("another method on /cctp-burn: 405", r.status === 405);
    await withEnv({ CCTP_BURN_ENABLED: "0" }, async () => {
      const a = await call("POST", "/cctp-burn", { xdr: "AAAA", sourcePublicKey: alice.publicKey() });
      const b = await call("GET", `/cctp-burn/status?hash=${BURN_A}`);
      const c = await call("GET", "/cctp-burn/quote");
      check("switched off: all three routes answer 403 cctp-off", a.status === 403 && a.json.code === "cctp-off" && b.status === 403 && c.status === 403);
    });
    await withEnv({ SPONSOR_HALT: "1" }, async () => {
      const a = await call("POST", "/cctp-burn", { xdr: "AAAA", sourcePublicKey: alice.publicKey() });
      const b = await call("GET", `/cctp-burn/status?hash=${BURN_A}`);
      const c = await call("GET", "/cctp-burn/quote");
      check("halted: POST /cctp-burn is a value route and answers 503", a.status === 503 && /halted/.test(String(a.json.error)));
      check("halted: the status and quote reads stay up", b.status === 200 && c.status === 200);
    });
    check("the routes reached nothing but the (faked) Circle hosts", outside.every((u) => u.startsWith("https://iris-api-sandbox.circle.com/")), outside.join(" "));
  } finally {
    globalThis.fetch = realFetch;
  }
}

console.log(`\n${failed === 0 ? "PASS" : "FAIL"} test-cctp-outbound: ${passed}/${passed + failed}`);
if (failed > 0) process.exitCode = 1;
