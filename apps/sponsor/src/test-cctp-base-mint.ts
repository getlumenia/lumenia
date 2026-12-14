/**
 * Offline suite for the Worker's own mint on Base (lib/cctp-base-mint.ts) and its wiring into the
 * CCTP outbound routes and the 15-minute sweep. SOW 3 D3: when Circle's Forwarding Service does not
 * take a burn (a PLAIN burn: no hook, fee 0), the Worker submits MessageTransmitterV2.receiveMessage
 * on Base from its own key, and GET /cctp-burn/status says it did (`mintedBy: "worker"`).
 *
 * Nothing reaches a network. The Upstash store, Base's JSON-RPC, Iris and the Stellar RPC are fakes
 * behind one global fetch. Every Base transaction the module signs is decoded by the fake Base and
 * its signer recovered before it counts, so "one transaction, signed by the minter key, calling
 * receiveMessage(message, attestation) of THIS burn" is checked on the bytes. A refusal counts only
 * when the fake Base saw no eth_sendRawTransaction. The burn message is the plain one Circle really
 * attested on 2026-12-11 (evidence/sow3/cctp-outbound-testnet.md), with single fields patched.
 *
 *   pnpm --filter @lumenia/sponsor test:cctp-base-mint
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Account, Keypair, Networks, Operation, TransactionBuilder, rpc, xdr } from "@stellar/stellar-sdk";
import { decodeFunctionData, encodeFunctionData, keccak256, parseTransaction, recoverTransactionAddress, toFunctionSelector, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";

// Never a real store or a real key, whatever the shell exports.
const CLEARED = [
  "KV_REST_API_URL",
  "KV_REST_API_TOKEN",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "SPONSOR_HALT",
  "SPONSOR_ACCOUNT_ID",
  "KMS_KEY_ID",
  "LUMENDROP_CONTRACT",
  "PILOT_MODE",
  "CAPS_FAIL_CLOSED",
  "CCTP_IRIS_URL",
  "CCTP_BURN_ENABLED",
  "CCTP_BURN_ONLY_FOR",
  "CCTP_BURN_MIN_USDC",
  "CCTP_BURN_MAX_USDC",
  "CCTP_BURN_MAX_DAY_USDC",
  "CCTP_BURN_MAX_DAY_TXS",
  "CCTP_BURN_MAX_DAY_TXS_PER_ACCOUNT",
  "CCTP_FORWARD_MAX_FEE_USDC",
  "CCTP_BASE_RPC_URL",
  "CCTP_BASE_RPC_FALLBACK_URL",
  "CCTP_BASE_MINTER_KEY",
  "CCTP_BASE_MAX_GAS_PRICE_GWEI",
  "CCTP_BASE_MAX_DAY_MINTS",
  "CCTP_BASE_MAX_DAY_ETH",
  "CCTP_BASE_MIN_FUNDED_MINTS",
  "SOROBAN_RPC_URL",
  "SOROBAN_RPC_FALLBACK_URL",
];
for (const k of CLEARED) delete process.env[k];
process.env.STELLAR_NETWORK = "testnet";

const { USDC_ISSUERS, makeConfig } = await import("./lib/config.js");
const { resetHaltCache, setHalt, clearHalt, isHalted, haltKey, HALT_KEY } = await import("./lib/kill-switch.js");
const { withSubrequestMeter } = await import("./lib/subrequests.js");
const { resetServiceCache } = await import("./lib/service.js");
const { TESTNET_SWEEP_CRON } = await import("./lib/schedule.js");
const { CCTP_OUT_PINS, baseRpcUrlFromEnv, cctpBurnQuote, cctpOutPolicyFromEnv, rateLimitIn, readCctpBurnStatus } = await import("./lib/cctp-outbound.js");
const { BASE_FALLBACKS, __resetFailoverForTests, __setFailoverForTests, endpointsFor } = await import("./lib/failover.js");
const bm = await import("./lib/cctp-base-mint.js");
type CctpBurnStatus = import("./lib/cctp-outbound.js").CctpBurnStatus;
type BaseMintConfig = import("./lib/cctp-base-mint.js").BaseMintConfig;
type BaseMintDeps = import("./lib/cctp-base-mint.js").BaseMintDeps;
type BaseMintOutcome = import("./lib/cctp-base-mint.js").BaseMintOutcome;
type RelayRpc = import("./lib/soroban-relay.js").RelayRpc;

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
async function withEnv<T>(vars: Record<string, string | undefined>, fn: () => Promise<T>): Promise<T> {
  const before: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(vars)) {
    before[k] = process.env[k];
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/* ------------------------------------------ fixtures ------------------------------------------ */

const T = CCTP_OUT_PINS.testnet;
const sponsor = Keypair.random();
const mallory = Keypair.random();
const TESTNET = makeConfig({ network: "testnet", sponsorSecret: sponsor.secret(), usdcIssuer: USDC_ISSUERS.testnet });
const MINTER_KEY = generatePrivateKey();
const MINTER = privateKeyToAccount(MINTER_KEY).address;
const KV_URL = "https://fake-kv.test";
const BASE_URL = "https://base-rpc.test";
/** A second endpoint of the same chain, with a provider's key in its path. */
const BASE_2_URL = "https://base-second.test/v2/SECOND-KEY-0123456789";
const IRIS = "https://iris-api-sandbox.circle.com";
const STELLAR_RPC_URL = "https://stellar-rpc.test";
const CLOCK0 = Date.UTC(2026, 11, 11, 12, 0, 0);
const DAY = "2026-12-11";

// The plain burn Circle attested on 2026-12-11 (run 1, leg B): 0.3 USDC, no hook, fee 0.
const MSG_B =
  "0x000000010000001b00000006b26c076d22e8c691d99db5a8b7a182a61d235fb2f4bf717512b4829103f6adb9da6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b80000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa0000000000000000000000000000000000000000000000000000000000000000000007d0000007d0000000015045cd5ec0729a768fd5ad02505852df4f028dce830e5ac52209ba48483b2f0100000000000000000000000018762f1cb5871147ab83598956f695fa5dc4d03d00000000000000000000000000000000000000000000000000000000000493e0177702bb3c2a27a47304719b3da3f30682e074c5317b20497faceca195c43fcc000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
// The forwarded one (run 1, leg A): it carries the Forwarding Service hook.
const MSG_A =
  "0x000000010000001b000000063705af0223c2ed247bf34d31e43fe897da00ee0897402cab916a50499aa1ef46da6f9ee0786c812344d82817ef19b648b4af120f8bd10bf658e6b99eacff24b80000000000000000000000008fe6b999dc680ccfdd5bf7eb0974218be2542daa0000000000000000000000000000000000000000000000000000000000000000000007d0000007d0000000015045cd5ec0729a768fd5ad02505852df4f028dce830e5ac52209ba48483b2f0100000000000000000000000018762f1cb5871147ab83598956f695fa5dc4d03d000000000000000000000000000000000000000000000000000000000007a120177702bb3c2a27a47304719b3da3f30682e074c5317b20497faceca195c43fcc000000000000000000000000000000000000000000000000000000000000cc2b000000000000000000000000000000000000000000000000000000000000cc2b0000000000000000000000000000000000000000000000000000000000000000636374702d666f72776172640000000000000000000000000000000000000000";
const BURNER = "GALXOAV3HQVCPJDTARYZWPND6MDIFYDUYUYXWICJP6WOZIMVYQ74ZHZG";
const EVM = "0x18762f1cb5871147ab83598956f695fa5dc4d03d";
const NONCE_B = "0xb26c076d22e8c691d99db5a8b7a182a61d235fb2f4bf717512b4829103f6adb9";
const ATT = `0x${"ab".repeat(130)}` as Hex; // two 65-byte signatures
const OTHER_TX = `0x${"77".repeat(32)}`;
const RECEIVE_ABI = [
  {
    name: "receiveMessage",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "message", type: "bytes" },
      { name: "attestation", type: "bytes" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;
const USED_NONCES_SELECTOR = toFunctionSelector("usedNonces(bytes32)");

const u256 = (v: bigint): string => v.toString(16).padStart(64, "0");
const patch = (hex: string, byteOffset: number, replacement: string): string =>
  `0x${hex.slice(2, 2 + byteOffset * 2)}${replacement}${hex.slice(2 + byteOffset * 2 + replacement.length)}`;
interface MsgOpts {
  nonce?: number;
  amount?: bigint;
  maxFee?: bigint;
  feeExecuted?: bigint;
  destCaller?: string;
  finality?: number;
  recipient?: string;
  destDomain?: number;
  hook?: string;
}
/** MSG_B with single fields patched (offsets: header 0..148, body from 148). */
function msg(o: MsgOpts = {}): Hex {
  let m = MSG_B;
  if (o.nonce !== undefined) m = patch(m, 12, u256(0xc0ffee000000n + BigInt(o.nonce)));
  if (o.destDomain !== undefined) m = patch(m, 8, o.destDomain.toString(16).padStart(8, "0"));
  if (o.destCaller !== undefined) m = patch(m, 108, o.destCaller);
  if (o.finality !== undefined) m = patch(m, 140, o.finality.toString(16).padStart(8, "0"));
  if (o.recipient !== undefined) m = patch(m, 148 + 36, `${"0".repeat(24)}${o.recipient.replace(/^0x/, "").toLowerCase()}`);
  if (o.amount !== undefined) m = patch(m, 148 + 68, u256(o.amount));
  if (o.maxFee !== undefined) m = patch(m, 148 + 132, u256(o.maxFee));
  if (o.feeExecuted !== undefined) m = patch(m, 148 + 164, u256(o.feeExecuted));
  if (o.hook !== undefined) m = `${m}${o.hook}`;
  return m as Hex;
}
const nonceOf = (message: string): string => `0x${message.slice(2 + 24, 2 + 88)}`;

/* ------------------------------------------ the store ----------------------------------------- */

const kv = {
  strings: new Map<string, string>(),
  zsets: new Map<string, Map<string, number>>(),
  expires: new Map<string, number>(),
  down: false,
  requests: 0,
  /** A pipeline this matches answers HTTP 500 and writes nothing. */
  failWhen: null as null | ((cmds: string[][]) => boolean),
  /** A pipeline this matches is APPLIED, and its answer lost (HTTP 504): the caller cannot know. */
  lostWhen: null as null | ((cmds: string[][]) => boolean),
};
/** Matches a pipeline that carries the given fenced script. */
const evalOf =
  (script: string) =>
  (cmds: string[][]): boolean =>
    cmds.some((c) => c[0] === "EVAL" && c[1] === script);
/** Matches the pipeline that takes an attempt's two locks (the per-nonce record and the sender lock). */
const takesLocks = (cmds: string[][]): boolean => cmds.some((c) => c[0] === "SET" && c[1] === "cctpmint:testnet:sender" && c.includes("NX"));
let clockNow = CLOCK0;
const clock = (): number => clockNow;
function purge(k: string): void {
  const at = kv.expires.get(k);
  if (at !== undefined && at <= clockNow) {
    kv.strings.delete(k);
    kv.zsets.delete(k);
    kv.expires.delete(k);
  }
}
/**
 * The module's four fenced scripts, copied here on purpose: this store runs no Lua, it knows these
 * texts and what each does, so a script reworded in the module answers UNSUPPORTED here instead of
 * passing unread. (cli/fake-kv.ts interprets the literals themselves; the Lua was run once against
 * a real redis-server, see the module's note on the store moves.)
 */
const SCRIPTS = {
  del: "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end",
  set: "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2]); redis.call('expire', KEYS[1], ARGV[3]); return 1 else return 0 end",
  settle:
    "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2]); redis.call('expire', KEYS[1], ARGV[3]); redis.call('incrby', KEYS[2], ARGV[4]); redis.call('expire', KEYS[2], ARGV[5]); return 1 else return 0 end",
  giveBack:
    "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[1]); redis.call('incrby', KEYS[2], -1); redis.call('incrby', KEYS[3], ARGV[2]); redis.call('expire', KEYS[2], ARGV[3]); redis.call('expire', KEYS[3], ARGV[3]); return 1 else return 0 end",
} as const;
/** One fenced script against the fake store: nothing unless KEYS[1] still holds ARGV[1]. */
function kvEval(script: string, keys: string[], argv: string[]): { result?: unknown; error?: string } {
  if (!(Object.values(SCRIPTS) as string[]).includes(script)) return { error: `UNSUPPORTED EVAL ${script.slice(0, 40)}` };
  if (kv.strings.get(keys[0]!) !== argv[0]) return { result: 0 };
  const put = (k: string, v: string, seconds: string): void => {
    kv.strings.set(k, v);
    kv.expires.set(k, clockNow + Number(seconds) * 1000);
  };
  const add = (k: string, by: string, seconds: string): void => put(k, (BigInt(kv.strings.get(k) ?? "0") + BigInt(by)).toString(), seconds);
  const drop = (k: string): void => {
    kv.strings.delete(k);
    kv.expires.delete(k);
  };
  if (script === SCRIPTS.del) drop(keys[0]!);
  if (script === SCRIPTS.set) put(keys[0]!, argv[1]!, argv[2]!);
  if (script === SCRIPTS.settle) {
    put(keys[0]!, argv[1]!, argv[2]!);
    add(keys[1]!, argv[3]!, argv[4]!);
  }
  if (script === SCRIPTS.giveBack) {
    drop(keys[0]!);
    add(keys[1]!, "-1", argv[2]!);
    add(keys[2]!, argv[1]!, argv[2]!);
  }
  return { result: 1 };
}
function kvExec(cmd: string[]): { result?: unknown; error?: string } {
  const op = (cmd[0] ?? "").toUpperCase();
  const a = cmd.slice(1);
  for (const k of op === "EVAL" ? a.slice(2, 2 + Number(a[1])) : op === "MGET" || op === "DEL" ? a : a.slice(0, 1)) purge(k);
  switch (op) {
    case "GET":
      return { result: kv.strings.get(a[0]!) ?? null };
    case "MGET":
      return { result: a.map((k) => kv.strings.get(k) ?? null) };
    case "SET": {
      const [k, v, ...flags] = a;
      const up = flags.map((f) => f.toUpperCase());
      const exists = kv.strings.has(k!);
      if (up.includes("NX") && exists) return { result: null };
      if (up.includes("XX") && !exists) return { result: null };
      kv.strings.set(k!, v!);
      const ex = up.indexOf("EX");
      if (ex >= 0) kv.expires.set(k!, clockNow + Number(flags[ex + 1]) * 1000);
      else if (!up.includes("KEEPTTL")) kv.expires.delete(k!);
      return { result: "OK" };
    }
    case "DEL": {
      let n = 0;
      for (const k of a) {
        if (kv.strings.delete(k) || kv.zsets.delete(k)) n++;
        kv.expires.delete(k); // a deleted key takes its expiry with it
      }
      return { result: n };
    }
    case "INCR":
    case "INCRBY": {
      const k = a[0]!;
      const next = BigInt(kv.strings.get(k) ?? "0") + (op === "INCR" ? 1n : BigInt(a[1]!));
      kv.strings.set(k, next.toString());
      return { result: Number(next) }; // Upstash answers integers as JSON numbers
    }
    case "EXPIRE":
    case "PEXPIRE": {
      const k = a[0]!;
      if (!kv.strings.has(k) && !kv.zsets.has(k)) return { result: 0 };
      kv.expires.set(k, clockNow + Number(a[1]) * (op === "EXPIRE" ? 1000 : 1));
      return { result: 1 };
    }
    case "ZADD": {
      const k = a[0]!;
      let i = 1;
      const nx = (a[i] ?? "").toUpperCase() === "NX";
      if (nx) i++;
      const z = kv.zsets.get(k) ?? new Map<string, number>();
      let added = 0;
      for (; i + 1 < a.length; i += 2) {
        const member = a[i + 1]!;
        if (z.has(member)) {
          if (!nx) z.set(member, Number(a[i]));
          continue;
        }
        z.set(member, Number(a[i]));
        added++;
      }
      kv.zsets.set(k, z);
      return { result: added };
    }
    case "ZREM": {
      const z = kv.zsets.get(a[0]!);
      let n = 0;
      if (z) for (const m of a.slice(1)) if (z.delete(m)) n++;
      return { result: n };
    }
    case "ZRANGEBYSCORE": {
      const [k, min, max, ...rest] = a;
      const z = kv.zsets.get(k!) ?? new Map<string, number>();
      const lo = min === "-inf" ? -Infinity : Number(min);
      const hi = max === "+inf" ? Infinity : Number(max);
      let rows = [...z.entries()].filter(([, s]) => s >= lo && s <= hi).sort((x, y) => x[1] - y[1]);
      const up = rest.map((r) => r.toUpperCase());
      const li = up.indexOf("LIMIT");
      if (li >= 0) rows = rows.slice(Number(rest[li + 1]), Number(rest[li + 1]) + Number(rest[li + 2]));
      return { result: rows.flatMap(([m, s]) => (up.includes("WITHSCORES") ? [m, String(s)] : [m])) };
    }
    case "EVAL": {
      const [script, nk, ...rest] = a;
      return kvEval(String(script), rest.slice(0, Number(nk)), rest.slice(Number(nk)));
    }
    default:
      return { error: `unexpected ${op}` };
  }
}
const recordKey = (nonce: string): string => `cctpmint:testnet:nonce:${nonce.replace(/^0x/, "")}`;
const SENDER_KEY = "cctpmint:testnet:sender";
const PENDING_KEY = "cctpmint:testnet:pending";
const OWED_KEY = "cctpmint:testnet:owed";
const DAY_MINTS = `cctpmint:testnet:day:${DAY}:mints`;
const DAY_WEI = `cctpmint:testnet:day:${DAY}:wei`;
const notNowKey = (nonce: string): string => `cctpmint:testnet:notnow:${nonce.replace(/^0x/, "")}`;
const rec = (nonce: string): Record<string, unknown> | null => {
  purge(recordKey(nonce));
  const v = kv.strings.get(recordKey(nonce));
  return v ? (JSON.parse(v) as Record<string, unknown>) : null;
};
const senderHeld = (): boolean => {
  purge(SENDER_KEY);
  return kv.strings.has(SENDER_KEY);
};

/* ------------------------------------------ fake Base ------------------------------------------ */

/**
 * How the fake Base answers eth_sendRawTransaction:
 *   ok              takes it, answers its hash          known            takes it, "already known"
 *   refuse          does not take it, "insufficient funds"
 *   underpriced     does not take it, "replacement transaction underpriced"
 *   unanswered      takes it, the connection drops      lost             never sees it, the connection drops
 *   gateway-timeout takes it, and a gateway in front answers an error of its own with id null
 *   oddly           takes it, and answers an error text no node is known to use
 *   nonce-low       takes it (a gateway sent it twice: the first copy is in), "nonce too low"
 *   stale           does not take it, "nonce too low" (the count it was signed from was stale)
 */
type SendMode = "ok" | "refuse" | "underpriced" | "unanswered" | "lost" | "known" | "gateway-timeout" | "oddly" | "nonce-low" | "stale";
interface Sent {
  raw: Hex;
  hash: Hex;
  from: string;
  type: string;
  chainId: number;
  nonce: number;
  to: string;
  value: bigint;
  data: Hex;
  gas: bigint;
  maxFeePerGas: bigint;
  maxPriorityFeePerGas: bigint;
  cctpNonce: string;
}
interface Pooled {
  sent: Sent;
  mined: boolean;
  status: number;
}
const base = {
  chainId: 84532,
  baseFee: 5_000_000n,
  tip: 1_000_000n,
  balance: 10_000_000_000_000_000n, // 0.01 ETH
  latest: 7,
  pending: 7,
  used: new Set<string>(),
  estimate: 156_978n as bigint | null,
  l1: 584n as bigint | null,
  send: "ok" as SendMode,
  receiptAfter: 0,
  receiptStatus: 1,
  down: false,
  gasUsed: 154_584n,
  price: 6_000_000n,
  l1Fee: 324n,
  requests: 0,
  log: [] as string[][],
  sends: [] as Sent[],
  pool: new Map<string, Pooled>(),
  receiptReads: new Map<string, number>(),
  /** Runs while a batch of reads is out: what another request did to the store meanwhile. */
  onBatch: null as null | (() => void),
  /** CCTP nonces whose mint Base says would revert (a recipient the token refuses, say). */
  blocked: new Set<string>(),
  /** Batch answers carry their ids as text ("1") instead of numbers. */
  stringIds: false,
  /** A method whose answer is left out of every batch. */
  omit: null as null | string,
  /** eth_getTransactionReceipt answers an error instead of a receipt (or of "none yet"). */
  receiptFails: false,
  /** The HTTP status the endpoint answers an eth_sendRawTransaction with instead of passing it on (429, 503, ...). */
  sendHttp: 0,
  /** With `sendHttp`: the node behind the endpoint DOES take the transaction, and these are its words under that status. */
  sendHttpSays: null as null | string,
  /** Every batch is answered with ONE error object and HTTP 200: a rate limit in front of the node. */
  batchLimited: false,
  /** Which requests the first endpoint (BASE_URL) and the second one (BASE_2_URL) turn away, as Base's own did on 2026-12-14. */
  turnsAway: { first: "none", second: "none" } as Record<"first" | "second", "none" | "all" | "sends" | "some" | "sends-in-a-200">,
  /** The first endpoint is behind the chain: it answers "no receipt yet" whatever was mined. */
  firstIsBehind: false,
  /** What each endpoint was asked, request by request: the methods joined, served or not. */
  asked: { first: [] as string[], second: [] as string[] },
  /** A transaction count of its own for an address (lowercase), instead of `latest` and `pending`: a second key. */
  countOf: new Map<string, number>(),
  /** The addresses a transaction count was asked for, in order. */
  countAsked: [] as string[],
};
const qty = (n: bigint | number): string => `0x${BigInt(n).toString(16)}`;
const word = (n: bigint): string => `0x${u256(n)}`;

async function decodeSent(raw: Hex): Promise<Sent> {
  const tx = parseTransaction(raw);
  const from = await recoverTransactionAddress({ serializedTransaction: raw as Parameters<typeof recoverTransactionAddress>[0]["serializedTransaction"] });
  const data = (tx.data ?? "0x") as Hex;
  let cctpNonce = "";
  try {
    const d = decodeFunctionData({ abi: RECEIVE_ABI, data });
    cctpNonce = nonceOf(d.args[0]);
  } catch {
    cctpNonce = "";
  }
  return {
    raw,
    hash: keccak256(raw),
    from,
    type: String(tx.type),
    chainId: Number(tx.chainId ?? 0),
    nonce: Number(tx.nonce ?? -1),
    to: String(tx.to ?? "").toLowerCase(),
    value: tx.value ?? 0n,
    data,
    gas: tx.gas ?? 0n,
    maxFeePerGas: (tx as { maxFeePerGas?: bigint }).maxFeePerGas ?? 0n,
    maxPriorityFeePerGas: (tx as { maxPriorityFeePerGas?: bigint }).maxPriorityFeePerGas ?? 0n,
    cctpNonce,
  };
}

class Unanswered extends Error {}

async function baseCall(method: string, params: unknown[]): Promise<{ id?: null; result?: unknown; error?: { code: number; message: string } }> {
  switch (method) {
    case "eth_chainId":
      return { result: qty(base.chainId) };
    case "eth_getBlockByNumber":
      return { result: { number: "0x10", baseFeePerGas: qty(base.baseFee), timestamp: "0x1" } };
    case "eth_maxPriorityFeePerGas":
      return { result: qty(base.tip) };
    case "eth_getTransactionCount": {
      const who = String(params[0]).toLowerCase();
      base.countAsked.push(who);
      return { result: qty(base.countOf.get(who) ?? (params[1] === "pending" ? base.pending : base.latest)) };
    }
    case "eth_getBalance":
      return { result: qty(base.balance) };
    case "eth_call": {
      const call = params[0] as { to: string; data: string };
      if (call.to.toLowerCase() === T.base.messageTransmitterV2 && call.data.startsWith(USED_NONCES_SELECTOR)) {
        return { result: word(base.used.has(`0x${call.data.slice(10)}`) ? 1n : 0n) };
      }
      if (call.to.toLowerCase() === bm.GAS_PRICE_ORACLE) {
        return base.l1 === null ? { error: { code: -32000, message: "execution reverted" } } : { result: word(base.l1) };
      }
      return { error: { code: -32000, message: "unexpected eth_call" } };
    }
    case "eth_estimateGas": {
      const data = String((params[0] as { data?: string }).data ?? "");
      if ([...base.blocked].some((n) => data.includes(n.slice(2)))) return { error: { code: 3, message: "execution reverted: Blacklistable: account is blacklisted" } };
      return base.estimate === null ? { error: { code: 3, message: "execution reverted: Nonce already used" } } : { result: qty(base.estimate) };
    }
    case "eth_sendRawTransaction": {
      const s = await decodeSent(params[0] as Hex);
      base.sends.push(s);
      if (base.send === "refuse") return { error: { code: -32000, message: "insufficient funds for gas * price + value" } };
      if (base.send === "underpriced") return { error: { code: -32000, message: "replacement transaction underpriced" } };
      if (base.send === "stale") return { error: { code: -32000, message: `nonce too low: next nonce ${s.nonce + 1}, tx nonce ${s.nonce}` } };
      if (base.send === "lost") throw new Unanswered("the connection dropped before the node saw it");
      if (!base.pool.has(s.hash)) base.pool.set(s.hash, { sent: s, mined: false, status: 0 });
      base.pending = Math.max(base.pending, s.nonce + 1);
      if (base.send === "unanswered") throw new Unanswered("the connection dropped after the node saw it");
      if (base.send === "known") return { error: { code: -32000, message: "already known" } };
      if (base.send === "gateway-timeout") return { id: null, error: { code: -32603, message: "upstream request timeout" } };
      if (base.send === "oddly") return { error: { code: -32000, message: "internal error: please retry" } };
      if (base.send === "nonce-low") return { error: { code: -32000, message: `nonce too low: next nonce ${s.nonce + 1}, tx nonce ${s.nonce}` } };
      return { result: s.hash };
    }
    case "eth_getTransactionReceipt": {
      if (base.receiptFails) return { error: { code: -32000, message: "header not found" } };
      const h = String(params[0]);
      const n = (base.receiptReads.get(h) ?? 0) + 1;
      base.receiptReads.set(h, n);
      const p = base.pool.get(h);
      if (!p || (!p.mined && n <= base.receiptAfter)) return { result: null };
      if (!p.mined) {
        p.mined = true;
        p.status = base.receiptStatus;
        if (p.status === 1) base.used.add(p.sent.cctpNonce);
        base.latest = Math.max(base.latest, p.sent.nonce + 1);
      }
      return {
        result: {
          transactionHash: h,
          status: p.status === 1 ? "0x1" : "0x0",
          gasUsed: qty(base.gasUsed),
          effectiveGasPrice: qty(base.price),
          l1Fee: qty(base.l1Fee),
          blockNumber: "0x10",
        },
      };
    }
    default:
      return { error: { code: -32601, message: `the fake Base does not know ${method}` } };
  }
}

async function baseHandle(body: string): Promise<Response> {
  base.requests++;
  if (base.down) return new Response("down", { status: 503 });
  const parsed = JSON.parse(body) as { id: number; method: string; params: unknown[] } | Array<{ id: number; method: string; params: unknown[] }>;
  const calls = Array.isArray(parsed) ? parsed : [parsed];
  base.log.push(calls.map((c) => c.method));
  if (base.sendHttp && calls.some((c) => c.method === "eth_sendRawTransaction")) {
    let message = "over rate limit";
    if (base.sendHttpSays !== null) {
      for (const c of calls) await baseCall(c.method, c.params ?? []);
      message = base.sendHttpSays;
    }
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32016, message } }), { status: base.sendHttp });
  }
  if (Array.isArray(parsed)) base.onBatch?.();
  if (Array.isArray(parsed) && base.batchLimited) {
    return new Response(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32005, message: "rate limit exceeded" } }), { status: 200, headers: { "content-type": "application/json" } });
  }
  const out: unknown[] = [];
  for (const c of calls) {
    const r = await baseCall(c.method, c.params ?? []);
    if (Array.isArray(parsed) && base.omit === c.method) continue;
    out.push({ jsonrpc: "2.0", id: Array.isArray(parsed) && base.stringIds ? String(c.id) : c.id, ...r });
  }
  return new Response(JSON.stringify(Array.isArray(parsed) ? out : out[0]), { status: 200, headers: { "content-type": "application/json" } });
}

/* --------------------------------------- Iris, the Stellar RPC --------------------------------- */

const iris = new Map<string, unknown>();
/** The burn hashes Iris was asked about, in order. */
let irisAsked: string[] = [];
const PENDING_IRIS = { messages: [{ message: "0x", attestation: "PENDING", status: "pending_confirmations" }] };
const complete = (message: string, extra: Record<string, unknown> = {}) => ({ messages: [{ message, attestation: ATT, status: "complete", delayReason: null, ...extra }] });
const FEE_ROWS = [{ finalityThreshold: 2000, minimumFee: 0, forwardFee: { low: 52276, med: 52276, high: 52456 } }];

/** A burn's Stellar transaction as the provenance read sees it. */
interface EnvOpts {
  /** The account that pays the fee bump (default: the sponsor). */
  feeSource?: Keypair;
  /** Who signs the fee bump (default: its fee source); null leaves it unsigned. */
  signedBy?: Keypair | null;
  innerSource?: string;
  /** A source on the operation itself, other than the transaction's. */
  opSource?: string;
  fn?: string;
  contract?: string;
  notFeeBump?: boolean;
  /** The inner sequence number: what makes two burns of one account two transactions. */
  seq?: number;
}
function burnEnvelope(o: EnvOpts = {}): xdr.TransactionEnvelope {
  const inner = new TransactionBuilder(new Account(o.innerSource ?? BURNER, String(o.seq ?? 1)), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(
      Operation.invokeContractFunction({ contract: o.contract ?? T.tokenMessengerMinter, function: o.fn ?? "deposit_for_burn", args: [], ...(o.opSource ? { source: o.opSource } : {}) }),
    )
    .setTimeout(0) // no time bound: the same options always build the same transaction
    .build();
  if (o.notFeeBump) return inner.toEnvelope();
  const payer = o.feeSource ?? sponsor;
  const fb = TransactionBuilder.buildFeeBumpTransaction(payer, "200", inner, Networks.TESTNET);
  const signer = o.signedBy === undefined ? payer : o.signedBy;
  if (signer) fb.sign(signer);
  return fb.toEnvelope();
}
/** A transaction's own hash, as the network computes it. */
const envHash = (env: xdr.TransactionEnvelope): string => TransactionBuilder.fromXDR(env, Networks.TESTNET).hash().toString("hex");
/** Burn n's Stellar transaction (a fee bump paid and signed by the sponsor), made once, and every transaction made so far by its hash. */
const burnTxs = new Map<number, { env: xdr.TransactionEnvelope; hash: string }>();
const knownTxs = new Map<string, xdr.TransactionEnvelope>();
function txOf(n: number): { env: xdr.TransactionEnvelope; hash: string } {
  let tx = burnTxs.get(n);
  if (!tx) {
    const env = burnEnvelope({ seq: n + 1 });
    tx = { env, hash: envHash(env) };
    burnTxs.set(n, tx);
    knownTxs.set(tx.hash, env);
  }
  return tx;
}
/** The hash of burn n's Stellar transaction: what Iris, the status route and the sweep know the burn by. */
function hashOf(n: number): string {
  return txOf(n).hash;
}
type ProvStatus = "SUCCESS" | "FAILED" | "NOT_FOUND" | "THROW";
/** What a client's error text can carry: the endpoint's URL, with a provider key in its path. */
const PROVIDER_KEY = "PROVIDER-KEY-0123456789";
/**
 * The Stellar RPC of the provenance read. With no envelope it is the honest one: each hash this
 * suite made answers with its own transaction, any other hash is not found. With an envelope it
 * answers THAT envelope whatever hash is asked for, which is what a lying endpoint would do.
 */
function provRpc(env?: xdr.TransactionEnvelope, status: ProvStatus = "SUCCESS") {
  const calls = { get: 0 };
  const server = {
    async getTransaction(hash: string) {
      calls.get++;
      if (status === "THROW") throw new Error(`request to https://rpc.example/v1/${PROVIDER_KEY} failed, reason: socket hang up`);
      const served = env ?? knownTxs.get(hash);
      const st: ProvStatus = served ? status : "NOT_FOUND";
      return {
        status: rpc.Api.GetTransactionStatus[st],
        txHash: hash,
        latestLedger: 1,
        latestLedgerCloseTime: 0,
        oldestLedger: 1,
        oldestLedgerCloseTime: 0,
        ...(st === "SUCCESS" && served ? { envelopeXdr: served } : {}),
      } as unknown as rpc.Api.GetTransactionResponse;
    },
  } as unknown as RelayRpc;
  return { server, calls };
}
/** The Stellar RPC over HTTP, for the Worker routes (they build their own client). */
const stellarTxs = new Map<string, xdr.TransactionEnvelope>();
const RESULT_XDR = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString("100"), result: xdr.TransactionResultResult.txSuccess([]), ext: new xdr.TransactionResultExt(0) }).toXDR("base64");
const META_XDR = new xdr.TransactionMeta(0, []).toXDR("base64");
function stellarHandle(body: string): Response {
  const req = JSON.parse(body) as { id: number; method: string; params?: { hash?: string } };
  const head = { latestLedger: 100, latestLedgerCloseTime: "0", oldestLedger: 1, oldestLedgerCloseTime: "0" };
  if (req.method !== "getTransaction") return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: { code: -32601, message: "no" } }), { status: 200 });
  const env = stellarTxs.get(String(req.params?.hash));
  const result = env
    ? { status: "SUCCESS", txHash: req.params?.hash, ...head, ledger: 99, createdAt: "0", applicationOrder: 1, feeBump: true, envelopeXdr: env.toXDR("base64"), resultXdr: RESULT_XDR, resultMetaXdr: META_XDR }
    : { status: "NOT_FOUND", txHash: req.params?.hash, ...head };
  return new Response(JSON.stringify({ jsonrpc: "2.0", id: req.id, result }), { status: 200, headers: { "content-type": "application/json" } });
}

/* ------------------------------------------ the router ---------------------------------------- */

const outside: string[] = [];
const realFetch = globalThis.fetch;
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  const body = typeof init?.body === "string" ? init.body : input instanceof Request ? await input.text() : "";
  if (url.startsWith(KV_URL)) {
    kv.requests++;
    if (kv.down) return new Response("down", { status: 500 });
    const cmds = JSON.parse(body || "[]") as string[][];
    if (kv.failWhen?.(cmds)) return new Response("down", { status: 500 });
    const rows = cmds.map(kvExec);
    if (kv.lostWhen?.(cmds)) return new Response("gateway timeout", { status: 504 });
    return new Response(JSON.stringify(rows), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (url.startsWith(BASE_URL) || url.startsWith(BASE_2_URL)) {
    const at = url.startsWith(BASE_2_URL) ? "second" : "first";
    const asked = JSON.parse(body) as { method: string } | Array<{ method: string }>;
    const methods = (Array.isArray(asked) ? asked : [asked]).map((c) => c.method).join(",");
    base.asked[at].push(methods);
    if (base.turnsAway[at] === "all" || (base.turnsAway[at] === "sends" && methods.includes("eth_sendRawTransaction"))) {
      base.requests++;
      return new Response(JSON.stringify({ code: -32007, message: "25/second request limit reached" }), { status: 429, headers: { "content-type": "application/json" } });
    }
    const overLimit = (id: number) => ({ jsonrpc: "2.0", id, error: { code: -32007, message: "25/second request limit reached" } });
    if (base.turnsAway[at] === "sends-in-a-200" && methods === "eth_sendRawTransaction") {
      base.requests++;
      return new Response(JSON.stringify(overLimit(1)), { status: 200, headers: { "content-type": "application/json" } });
    }
    try {
      if (at === "first" && base.firstIsBehind && methods.includes("eth_getTransactionReceipt")) {
        const answered = (await (await baseHandle(body)).json()) as { id: number } | Array<{ id: number }>;
        const behind = <R extends { id: number }>(r: R, i: number): R => (methods.split(",")[i] === "eth_getTransactionReceipt" ? { ...r, result: null } : r);
        return new Response(JSON.stringify(Array.isArray(answered) ? answered.map(behind) : behind(answered, 0)), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (base.turnsAway[at] === "some" && Array.isArray(asked)) {
        // As Base's own endpoint answered a batch that crossed its limit: HTTP 200, the second call refused.
        const rows = (await (await baseHandle(body)).json()) as Array<{ id: number }>;
        return new Response(JSON.stringify(rows.map((r) => (r.id === 2 ? overLimit(2) : r))), { status: 200, headers: { "content-type": "application/json" } });
      }
      return await baseHandle(body);
    } catch (e) {
      if (e instanceof Unanswered) throw new TypeError(`fetch failed: ${e.message}`);
      throw e;
    }
  }
  if (url.startsWith(`${IRIS}/v2/messages/27`)) {
    const hash = new URL(url).searchParams.get("transactionHash") ?? "";
    irisAsked.push(hash);
    return iris.has(hash) ? new Response(JSON.stringify(iris.get(hash)), { status: 200 }) : new Response("{}", { status: 404 });
  }
  if (url.startsWith(`${IRIS}/v2/burn/USDC/fees/27/6`)) return new Response(JSON.stringify(FEE_ROWS), { status: 200 });
  if (url.startsWith(STELLAR_RPC_URL)) return stellarHandle(body);
  outside.push(url);
  throw new Error(`unexpected fetch ${url}`);
}) as typeof fetch;

/* ------------------------------------------- the world ----------------------------------------- */

process.env.KV_REST_API_URL = KV_URL;
process.env.KV_REST_API_TOKEN = "t";
process.env.CCTP_BASE_MINTER_KEY = MINTER_KEY;
process.env.CCTP_BASE_RPC_URL = BASE_URL;

let prov = provRpc();
/** A fresh store, Base, Iris and clock, with the key set and every guard open. */
function world(): void {
  kv.strings.clear();
  kv.zsets.clear();
  kv.expires.clear();
  kv.down = false;
  kv.requests = 0;
  kv.failWhen = null;
  kv.lostWhen = null;
  Object.assign(base, {
    chainId: 84532,
    baseFee: 5_000_000n,
    tip: 1_000_000n,
    balance: 10_000_000_000_000_000n,
    latest: 7,
    pending: 7,
    estimate: 156_978n,
    l1: 584n,
    send: "ok",
    receiptAfter: 0,
    receiptStatus: 1,
    down: false,
    requests: 0,
    onBatch: null,
    stringIds: false,
    omit: null,
    receiptFails: false,
    sendHttp: 0,
    sendHttpSays: null,
    batchLimited: false,
    turnsAway: { first: "none", second: "none" },
    firstIsBehind: false,
    asked: { first: [], second: [] },
  });
  base.used.clear();
  base.blocked.clear();
  base.log = [];
  base.sends = [];
  base.pool.clear();
  base.receiptReads.clear();
  base.countOf.clear();
  base.countAsked = [];
  iris.clear();
  irisAsked = [];
  stellarTxs.clear();
  clockNow = CLOCK0;
  prov = provRpc();
  resetHaltCache();
  bm.__resetBaseMintForTests();
  __resetFailoverForTests(); // no endpoint is cooling down...
  __setFailoverForTests({ now: clock }); // ...and one that is, is for as long as THIS clock says
}
const noSleep = async (): Promise<void> => {};
function cfg(over: Partial<BaseMintConfig> = {}): BaseMintConfig {
  return { ...bm.baseMintConfigFromEnv("testnet"), ...over };
}
function deps(over: Partial<BaseMintDeps> = {}): BaseMintDeps {
  return { stellarRpc: prov.server, cfg: cfg(), now: clock, sleep: noSleep, receiptPollMs: 0, receiptPolls: 3, ...over };
}
const burn = (n: number, message: string = msg({ nonce: n }), attestation: string = ATT) => ({ burnTxHash: hashOf(n), message, attestation });
/** Burn n's message, said to be the burn of THIS Stellar transaction (the hash asked for is the envelope's own). */
const burnIn = (env: xdr.TransactionEnvelope, n: number) => ({ ...burn(n), burnTxHash: envHash(env) });
async function readStatus(hash: string): Promise<CctpBurnStatus> {
  return readCctpBurnStatus("testnet", hash, { baseRpcUrl: BASE_URL, stellarRpc: prov.server });
}
/** An attested status for burn n, read through the real status reader from the fake Iris. */
async function attested(n: number, message: string = msg({ nonce: n })): Promise<CctpBurnStatus> {
  iris.set(hashOf(n), complete(message));
  return readStatus(hashOf(n));
}
const realCost = (): bigint => base.gasUsed * base.price + base.l1Fee;
const gasLimitFor = (estimate: bigint): bigint => (estimate * 6n + 4n) / 5n;

/** JSON for a check's detail: bigints as decimal strings. */
const js = (v: unknown): string => JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x));

/* ============================================ tests ============================================ */

section("1. the switch and the numbers");
await withEnv({ CCTP_BASE_MINTER_KEY: undefined, CCTP_BASE_RPC_URL: undefined }, async () => {
  const c = bm.baseMintConfigFromEnv("testnet");
  check("no key: the feature is off", c.key === null && !c.keyMalformed && !bm.baseMintEnabled("testnet"));
  check(
    "testnet defaults: 1 gwei ceiling, 200 mints and 0.05 ETH a day, 3 mints funded, the pinned Base Sepolia endpoint",
    c.maxGasPriceWei === 1_000_000_000n && c.maxDayMints === 200 && c.maxDayWei === 50_000_000_000_000_000n && c.minFundedMints === 3 && c.rpcUrl === T.base.rpcUrl && c.pins.base.chainId === 84532,
  );
  const m = bm.baseMintConfigFromEnv("mainnet");
  check(
    "mainnet defaults: 0.1 gwei ceiling, 10 mints and 0.002 ETH a day, Base (chain 8453)",
    m.maxGasPriceWei === 100_000_000n && m.maxDayMints === 10 && m.maxDayWei === 2_000_000_000_000_000n && m.pins.base.chainId === 8453 && m.rpcUrl === "https://mainnet.base.org",
  );
});
check("the minter key: 0x + 64 hex or 64 bare hex, lowercased", bm.normalizeMinterKey(`0x${MINTER_KEY.slice(2).toUpperCase()}`) === MINTER_KEY && bm.normalizeMinterKey(MINTER_KEY.slice(2)) === MINTER_KEY);
check(
  "the minter key: short, non-hex, all-zero and empty are refused",
  ["0x1234", `0x${"g".repeat(64)}`, `0x${"0".repeat(64)}`, "", undefined].every((k) => bm.normalizeMinterKey(k) === null),
);
await withEnv({ CCTP_BASE_MINTER_KEY: "not-a-key" }, async () => {
  const c = bm.baseMintConfigFromEnv("testnet");
  check("a malformed key: off, and flagged as malformed", c.key === null && c.keyMalformed && !bm.baseMintEnabled("testnet"));
});
{
  // 64 hex characters are not always a key: a secp256k1 key is a number from 1 to one below the curve order.
  const ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;
  const hex32 = (n: bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;
  check(
    "the minter key: the curve order, anything above it and 2^256 - 1 are refused; 1 and the order minus one are keys",
    [ORDER, ORDER + 1n, 2n ** 256n - 1n].every((n) => bm.normalizeMinterKey(hex32(n)) === null) && [1n, ORDER - 1n].every((n) => bm.normalizeMinterKey(hex32(n)) === hex32(n)),
  );
  await withEnv({ CCTP_BASE_MINTER_KEY: hex32(ORDER) }, async () => {
    const c = bm.baseMintConfigFromEnv("testnet");
    check("a key at the curve order: off, and flagged as malformed", c.key === null && c.keyMalformed && !bm.baseMintEnabled("testnet"));
  });
  // A config built by hand can still carry such a value. Nothing may throw, and nothing may quote it.
  world();
  const unusable = ORDER + 5n;
  const bad = cfg({ key: hex32(unusable) });
  const said: string[] = [];
  const real = { error: console.error, warn: console.warn, log: console.log };
  console.error = console.warn = console.log = (...a: unknown[]): void => void said.push(a.map(String).join(" "));
  let quote: unknown;
  let out: unknown;
  let view: unknown;
  try {
    const status = await attested(77);
    quote = await (async () => bm.workerMintsAvailable(TESTNET, { cfg: bad, now: CLOCK0 }))().catch((e: unknown) => `threw ${String(e)}`);
    out = await bm.mintOnBase(TESTNET, burn(77), deps({ cfg: bad })).catch((e: unknown) => `threw ${String(e)}`);
    view = (await bm.withWorkerMint(TESTNET, status, deps({ cfg: bad }))).workerMint;
  } finally {
    Object.assign(console, real);
  }
  const quoted = (s: string): boolean => s.includes(hex32(unusable).slice(2, 18)) || s.includes(unusable.toString().slice(0, 12));
  check("a value no account derives from, in a config built by hand: the address is null and the quote answers false, it does not throw", bm.minterAddress(bad) === null && quote === false, js(quote));
  check(
    "...the mint is declined like a switch that is off, nothing is sent, and no log line or answer quotes the value",
    js(out) === js({ kind: "declined", reason: "the Worker does not mint on this network" }) && js(view) === js({ state: "declined", reason: "the Worker does not mint on this network" }) && base.sends.length === 0 && !said.some(quoted) && !quoted(js([quote, out, view])),
    `${js(out)} ${js(view)} said=${js(said)}`,
  );
}
await withEnv({ CCTP_BASE_MAX_GAS_PRICE_GWEI: "0.05", CCTP_BASE_MAX_DAY_ETH: "0.01", CCTP_BASE_MAX_DAY_MINTS: "4", CCTP_BASE_MIN_FUNDED_MINTS: "5" }, async () => {
  const c = bm.baseMintConfigFromEnv("testnet");
  check("overrides read as exact decimals: 0.05 gwei, 0.01 ETH, 4 mints, 5 funded", c.maxGasPriceWei === 50_000_000n && c.maxDayWei === 10_000_000_000_000_000n && c.maxDayMints === 4 && c.minFundedMints === 5);
});
await withEnv({ CCTP_BASE_MAX_GAS_PRICE_GWEI: "1e9", CCTP_BASE_MAX_DAY_ETH: "-1", CCTP_BASE_MAX_DAY_MINTS: "0" }, async () => {
  const c = bm.baseMintConfigFromEnv("testnet");
  check("garbage overrides fall back to the defaults", c.maxGasPriceWei === 1_000_000_000n && c.maxDayWei === 50_000_000_000_000_000n && c.maxDayMints === 200);
});
{
  const c = cfg();
  check("one mint's most = the largest gas limit at the ceiling + the L1 fee fallback", bm.perMintMaxWei(c) === bm.MINT_GAS_LIMIT_MAX * c.maxGasPriceWei + bm.L1_FEE_FALLBACK_WEI);
  check("the minter's Base address is the key's", bm.minterAddress(c) === MINTER && c.rpcUrl === BASE_URL);
}

section("2. guard 4: the message, refused before the store, the provenance or Base is asked");
async function declinedUntouched(name: string, message: string, attestation: string, match: RegExp): Promise<void> {
  world();
  const out = await bm.mintOnBase(TESTNET, burn(1, message, attestation), deps());
  const ok = out.kind === "declined" && match.test(out.reason) && base.requests === 0 && kv.requests === 0 && prov.calls.get === 0;
  check(name, ok, `${js(out)} base=${base.requests} kv=${kv.requests} provenance=${prov.calls.get}`);
}
await declinedUntouched("a forwarded burn (the Forwarding Service hook) is not the Worker's", MSG_A, ATT, /Forwarding Service/);
await declinedUntouched("a hook of any other kind is not the Worker's either", msg({ hook: "deadbeef" }), ATT, /Forwarding Service/);
await declinedUntouched("a plain burn that offers a fee is not the Worker's", msg({ maxFee: 100n }), ATT, /no fee/);
await declinedUntouched("a fee taken (feeExecuted) is not the Worker's", msg({ feeExecuted: 1n }), ATT, /no fee/);
await declinedUntouched("a burn naming a destination caller is only that caller's to mint", msg({ destCaller: "11".repeat(32) }), ATT, /destination caller/);
await declinedUntouched("a Fast transfer (finality 1000) is not the Worker's", msg({ finality: 1000 }), ATT, /Standard/);
await declinedUntouched("a mint to Circle's MessageTransmitterV2 is refused", msg({ recipient: T.base.messageTransmitterV2 }), ATT, /Circle's own contracts/);
await declinedUntouched("a mint to the zero address is refused", msg({ recipient: "0x0000000000000000000000000000000000000000" }), ATT, /empty or a reserved/);
await declinedUntouched("an amount above the outbound policy is refused", msg({ amount: 1_000_000_000_000n }), ATT, /limits/);
await declinedUntouched("a burn to another domain (3) is not a Stellar to Base burn", msg({ destDomain: 3 }), ATT, /not a Stellar to Base/);
await declinedUntouched("another source domain is not a Stellar to Base burn", patch(MSG_B, 4, "00000000"), ATT, /not a Stellar to Base/);
await declinedUntouched("a sender other than the pinned TokenMessengerMinter is not ours", patch(MSG_B, 44, "ff"), ATT, /not a Stellar to Base/);
await declinedUntouched("a message that is not hex is not a burn", "0xzz", ATT, /not a CCTP burn/);
await declinedUntouched("a message too short is not a burn", MSG_B.slice(0, 200), ATT, /not a CCTP burn/);
await declinedUntouched("an attestation that is not 65-byte signatures is refused", msg(), `0x${"ab".repeat(64)}`, /65-byte/);
await declinedUntouched("an empty attestation is refused", msg(), "0x", /65-byte/);
{
  const p = bm.checkPlainBurnForMint(MSG_B, ATT, T, cctpOutPolicyFromEnv("testnet"));
  check("the golden plain burn passes: its burner, its Base recipient, 0.3 USDC, its nonce", p.burner === BURNER && p.mintRecipient === EVM && p.amountMicro === 300_000n && p.nonce === NONCE_B);
}

section("3. the switch off: every answer is what it was before");
await withEnv({ CCTP_BASE_MINTER_KEY: undefined }, async () => {
  world();
  const st = await attested(2);
  const before = js(st);
  const reads = base.requests + kv.requests;
  const after = await bm.withWorkerMint(TESTNET, st, { stellarRpc: prov.server, now: clock, sleep: noSleep });
  check("no key: the status answer is returned exactly as read", js(after) === before && after.workerMint === undefined && after.state === "attested");
  const out = await bm.mintOnBase(TESTNET, burn(2), { stellarRpc: prov.server, now: clock, sleep: noSleep });
  check("no key: mintOnBase declines", out.kind === "declined");
  check("no key: workerMints is false", (await bm.workerMintsAvailable(TESTNET)) === false);
  const q = await cctpBurnQuote("testnet", { workerMints: () => bm.workerMintsAvailable(TESTNET) });
  check("no key: the quote carries workerMints false", q.workerMints === false);
  await bm.notePlainBurn("testnet", hashOf(2));
  check("no key: a relayed plain burn is not listed for the sweep", !kv.zsets.has(PENDING_KEY));
  const sw = await bm.runBaseMintSweep(TESTNET, { stellarRpc: prov.server });
  check("no key: the sweep is skipped", sw.skipped === "the minter key is not set" && sw.looked === 0);
  check("no key: nothing asked of the store or Base by any of it", base.requests + kv.requests === reads && base.sends.length === 0);
});
{
  world();
  const st = await readCctpBurnStatus("testnet", hashOf(3), { baseRpcUrl: BASE_URL, stellarRpc: null }).catch(() => null);
  check("a hash Iris does not know: not-found, left alone", st !== null && st.state === "not-found");
  const after = await bm.withWorkerMint(TESTNET, st!, deps());
  check("...and the Worker does nothing with it", js(after) === js(st) && base.requests === 0);
  iris.set(hashOf(4), { messages: [{ message: "0x", attestation: "PENDING", status: "pending_confirmations" }] });
  const pending = await readStatus(hashOf(4));
  const after2 = await bm.withWorkerMint(TESTNET, pending, deps());
  check("a burn waiting for its attestation: left alone, no mint attempted", after2.state === "pending-attestation" && after2.workerMint === undefined && base.sends.length === 0);
  iris.set(hashOf(5), complete(MSG_A, { forwardState: "PENDING" }));
  const fwd = await readStatus(hashOf(5));
  const after3 = await bm.withWorkerMint(TESTNET, fwd, deps());
  check("an attested FORWARDED burn: left to the Forwarding Service, no mint attempted", after3.state === "attested" && after3.workerMint === undefined && base.sends.length === 0);
}

section("4. the mint: one batch of reads, one signed transaction, the receipt, the record");
{
  world();
  const st0 = await attested(10);
  check("before: attested, plain, the nonce unspent on Base", st0.state === "attested" && st0.forwarded === false && st0.steps.attested && !st0.steps.minted);
  base.log = [];
  const st1 = await bm.withWorkerMint(TESTNET, st0, deps());
  check("exactly one transaction sent", base.sends.length === 1, String(base.sends.length));
  const tx = base.sends[0]!;
  const nonce10 = nonceOf(msg({ nonce: 10 }));
  check("signed by the minter key (recovered from the raw transaction)", tx.from.toLowerCase() === MINTER.toLowerCase(), tx.from);
  check("EIP-1559, chain 84532, to MessageTransmitterV2, no value", tx.type === "eip1559" && tx.chainId === 84532 && tx.to === T.base.messageTransmitterV2 && tx.value === 0n);
  check("the call is receiveMessage(message, attestation) of THIS burn", tx.data === encodeFunctionData({ abi: RECEIVE_ABI, functionName: "receiveMessage", args: [msg({ nonce: 10 }), ATT] }) && tx.cctpNonce === nonce10);
  check("the EVM nonce is the key's pending nonce", tx.nonce === 7);
  check("gas limit = the estimate plus a fifth", tx.gas === gasLimitFor(156_978n), String(tx.gas));
  check("tip = Base's suggestion; max fee = twice the base fee plus the tip", tx.maxPriorityFeePerGas === 1_000_000n && tx.maxFeePerGas === 11_000_000n, `${tx.maxPriorityFeePerGas} ${tx.maxFeePerGas}`);
  check(
    "every read before the send was ONE request: chain, block, tip, nonce, balance, usedNonces, estimate, L1 fee",
    js(base.log[0]) ===
      js(["eth_chainId", "eth_getBlockByNumber", "eth_maxPriorityFeePerGas", "eth_getTransactionCount", "eth_getBalance", "eth_call", "eth_estimateGas", "eth_call"]) &&
      js(base.log[1]) === js(["eth_sendRawTransaction"]),
    js(base.log),
  );
  check(
    "the answer: minted, by the worker, both links, every step",
    st1.state === "minted" &&
      st1.mintedBy === "worker" &&
      st1.mintTxHash === tx.hash &&
      st1.links.base === `${T.base.explorerTx}${tx.hash}` &&
      st1.links.stellar.endsWith(hashOf(10)) &&
      st1.steps.burned &&
      st1.steps.attested &&
      st1.steps.minted &&
      st1.workerMint?.state === "minted" &&
      st1.workerMint.txHash === tx.hash,
    js(st1).slice(0, 300),
  );
  const r = rec(nonce10);
  check("the record: minted, the transaction, its real cost", r?.s === "minted" && r.tx === tx.hash && r.c === realCost().toString(), js(r));
  check("the day: one mint, its wei settled to the receipt's real cost", kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString(), `${kv.strings.get(DAY_MINTS)} ${kv.strings.get(DAY_WEI)}`);
  check("the sender lock is free again", !senderHeld());
  check("on Base the nonce is spent now (the fake mined it)", base.used.has(nonce10));

  const reads = base.requests;
  const again = await bm.withWorkerMint(TESTNET, st0, deps());
  check("asked again with the same stale attested answer: minted from the record, nothing sent, Base not asked", again.state === "minted" && again.mintedBy === "worker" && again.mintTxHash === tx.hash && base.sends.length === 1 && base.requests === reads);

  const spent = await readStatus(hashOf(10));
  check("the reader alone now: minted (usedNonces), Base hash unknown, mintedBy unknown", spent.state === "minted" && spent.mintTxHash === null && spent.mintedBy === "unknown");
  const spent2 = await bm.withWorkerMint(TESTNET, spent, deps());
  check("...with the Worker's record: mintedBy worker, its Base hash and link", spent2.mintedBy === "worker" && spent2.mintTxHash === tx.hash && spent2.links.base === `${T.base.explorerTx}${tx.hash}`);
  iris.set(hashOf(10), complete(msg({ nonce: 10 }), { destinationMintTxHash: tx.hash }));
  const seen = await readStatus(hashOf(10));
  const seen2 = await bm.withWorkerMint(TESTNET, seen, deps());
  check("Iris reports the mint: the reader says other, the answer says worker", seen.mintedBy === "other" && seen2.mintedBy === "worker" && seen2.mintTxHash === tx.hash);
  iris.set(hashOf(10), complete(msg({ nonce: 10 }), { destinationMintTxHash: OTHER_TX }));
  const theirs = await bm.withWorkerMint(TESTNET, await readStatus(hashOf(10)), deps());
  check("Iris names another transaction: the answer keeps mintedBy other and that hash", theirs.mintedBy === "other" && theirs.mintTxHash === OTHER_TX);
}

section("5. a nonce already spent on Base");
{
  world();
  const st = await attested(20);
  base.used.add(nonceOf(msg({ nonce: 20 })));
  const out = await bm.mintOnBase(TESTNET, burn(20), deps());
  check("usedNonces = 1 in the batch: already minted, nothing sent", out.kind === "already-minted" && base.sends.length === 0);
  check("...the record and the sender lock released, no day counter moved", rec(nonceOf(msg({ nonce: 20 }))) === null && !senderHeld() && !kv.strings.has(DAY_MINTS) && !kv.strings.has(DAY_WEI));
  const folded = bm.applyOutcome(st, out, T);
  check("...and the answer: minted, mintedBy unknown", folded.state === "minted" && folded.mintedBy === "unknown" && folded.steps.minted);
  const read = await readStatus(hashOf(20));
  const after = await bm.withWorkerMint(TESTNET, read, deps());
  check("the reader sees it spent first: minted, unknown, the Worker sends nothing", after.state === "minted" && after.mintedBy === "unknown" && base.sends.length === 0);
}

section("6. the day caps");
{
  world();
  kv.strings.set(DAY_MINTS, "1");
  kv.strings.set(DAY_WEI, "5");
  const out = await bm.mintOnBase(TESTNET, burn(30), deps({ cfg: cfg({ maxDayMints: 1 }) }));
  check("a second mint on a one-a-day cap: waiting (caps), nothing sent", out.kind === "waiting" && out.reason === bm.MINT_WAIT.caps && base.sends.length === 0, js(out));
  check("...the reservation given back: the day still reads 1 mint and 5 wei", kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === "5");
  check("...the record and the sender lock released", rec(nonceOf(msg({ nonce: 30 }))) === null && !senderHeld());
  const soon = await bm.mintOnBase(TESTNET, burn(30), deps());
  check("...and the burn is left alone for half a minute: asked again at once, the same answer, Base not asked", soon.kind === "waiting" && soon.reason === bm.MINT_WAIT.caps && base.sends.length === 0);
  clockNow += 31_000;
  const later = await bm.mintOnBase(TESTNET, burn(30), deps());
  check("the same burn mints once a cap allows it (the refusal kept nothing else)", later.kind === "minted" && base.sends.length === 1);

  world();
  const out2 = await bm.mintOnBase(TESTNET, burn(31), deps({ cfg: cfg({ maxDayWei: 1_000_000_000n }) }));
  check("a reservation above the day's ETH cap: waiting (caps), nothing sent", out2.kind === "waiting" && out2.reason === bm.MINT_WAIT.caps && base.sends.length === 0);
  check("...the counters back to zero", kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0");

  // The reservation comes before the record of the signed transaction: a refusal never leaves bytes a later read could broadcast.
  world();
  kv.strings.set(DAY_MINTS, "1");
  kv.failWhen = evalOf(SCRIPTS.giveBack);
  const one = cfg({ maxDayMints: 1 });
  const n32 = nonceOf(msg({ nonce: 32 }));
  const capped = await bm.mintOnBase(TESTNET, burn(32), deps({ cfg: one }));
  kv.failWhen = null;
  const left32 = rec(n32);
  check(
    "the cap refuses and the store fails on the give-back: nothing sent, and no signed transaction was ever stored",
    capped.kind === "waiting" && capped.reason === bm.MINT_WAIT.caps && base.sends.length === 0 && left32?.s === "minting" && left32.raw === undefined,
    js(left32),
  );
  check("...the day keeps that reservation (the stricter side), it is not lost track of", kv.strings.get(DAY_MINTS) === "2");
  clockNow += 901_000; // past the attempt's record and its sender lock
  const capped2 = await bm.mintOnBase(TESTNET, burn(32), deps({ cfg: one }));
  check("...and a later read is refused the same way: no mint above the cap is ever broadcast", capped2.kind === "waiting" && capped2.reason === bm.MINT_WAIT.caps && base.sends.length === 0 && rec(n32) === null);

  world();
  kv.failWhen = evalOf(SCRIPTS.set);
  const n33 = nonceOf(msg({ nonce: 33 }));
  const unrecorded = await bm.mintOnBase(TESTNET, burn(33), deps());
  kv.failWhen = null;
  check("the store fails on the record of the signed transaction: nothing is sent", unrecorded.kind === "waiting" && unrecorded.reason === bm.MINT_WAIT.storeDown && base.sends.length === 0, js(unrecorded));
  check("...and the reservation went back with the record that carried it", rec(n33) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0" && !senderHeld());

  world();
  kv.lostWhen = evalOf(SCRIPTS.set);
  const n34 = nonceOf(msg({ nonce: 34 }));
  const unheard = await bm.mintOnBase(TESTNET, burn(34), deps());
  kv.lostWhen = null;
  const r34 = rec(n34);
  check(
    "that write lands but its answer is lost: nothing is sent now, and the give-back leaves a record it no longer matches",
    unheard.kind === "waiting" && base.sends.length === 0 && r34?.s === "sent" && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === String(r34.w) && !senderHeld(),
    js(r34),
  );
  clockNow += 61_000;
  const later34 = await bm.mintOnBase(TESTNET, burn(34), deps());
  const done34 = await bm.mintOnBase(TESTNET, burn(34), deps());
  check(
    "...a later read broadcasts those bytes and the next settles them: one transaction, one mint counted, its real cost",
    later34.kind === "submitted" && done34.kind === "minted" && base.sends.length === 1 && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString(),
    `${js(later34)} ${js(done34)} sends=${base.sends.length} wei=${kv.strings.get(DAY_WEI)}`,
  );
}

section("7. the gas ceiling");
async function gasRefused(name: string, setup: () => void, c: BaseMintConfig = cfg()): Promise<void> {
  world();
  setup();
  const out = await bm.mintOnBase(TESTNET, burn(40), deps({ cfg: c }));
  check(
    name,
    out.kind === "waiting" && out.reason === bm.MINT_WAIT.gas && base.sends.length === 0 && rec(nonceOf(msg({ nonce: 40 }))) === null && !senderHeld() && !kv.strings.has(DAY_MINTS),
    js(out),
  );
}
await gasRefused("a base fee above the 1 gwei ceiling: waiting (gas), nothing signed, nothing reserved", () => {
  base.baseFee = 2_000_000_000n;
});
await gasRefused("a tip above the ceiling is clamped to it, and base fee + tip still above it: refused", () => {
  base.tip = 3_000_000_000n;
});
await gasRefused(
  "a 0.05 gwei ceiling and a 0.06 gwei base fee: refused",
  () => {
    base.baseFee = 60_000_000n;
  },
  cfg({ maxGasPriceWei: 50_000_000n }),
);
{
  world();
  base.baseFee = 600_000_000n; // 0.6 gwei: under the ceiling, but twice it plus the tip is not
  const out = await bm.mintOnBase(TESTNET, burn(41), deps());
  const tx = base.sends[0];
  check("under the ceiling: sent, with maxFeePerGas capped AT the ceiling", out.kind === "minted" && tx?.maxFeePerGas === 1_000_000_000n && tx.maxPriorityFeePerGas === 1_000_000n, `${js(out)} ${tx?.maxFeePerGas}`);
}

section("8. every other refusal spends nothing");
async function waits(name: string, setup: () => void | Promise<void>, reason: string, o: { baseUntouched?: boolean; n?: number; c?: BaseMintConfig } = {}): Promise<void> {
  world();
  await setup();
  const n = o.n ?? 50;
  const out = await bm.mintOnBase(TESTNET, burn(n), deps(o.c ? { cfg: o.c } : {}));
  const ok =
    out.kind === "waiting" &&
    out.reason === reason &&
    base.sends.length === 0 &&
    (!o.baseUntouched || base.requests === 0) &&
    rec(nonceOf(msg({ nonce: n }))) === null &&
    !senderHeld() &&
    !kv.strings.has(DAY_MINTS);
  check(name, ok, `${js(out)} base=${base.requests} sends=${base.sends.length}`);
}
await waits("Base on another chain (8453 for a testnet Worker): waiting, nothing sent", () => void (base.chainId = 8453), bm.MINT_WAIT.wrongChain);
await waits("a batch that leaves the chain id out: Base did not answer, which is not 'the wrong chain'", () => void (base.omit = "eth_chainId"), bm.MINT_WAIT.baseDown);
await waits("a rate-limited batch (ONE error object for all eight calls): Base did not answer, not 'the wrong chain'", () => void (base.batchLimited = true), bm.MINT_WAIT.baseDown);
await waits("the gas estimate fails (the call would revert today): waiting", () => void (base.estimate = null), bm.MINT_WAIT.wouldRevert);
await waits("a gas estimate no USDC mint needs (400,000): waiting", () => void (base.estimate = 400_000n), bm.MINT_WAIT.wouldRevert);
await waits("a gas estimate no USDC mint can run in (21,000): waiting, not a transaction sized to run out of gas", () => void (base.estimate = 21_000n), bm.MINT_WAIT.wouldRevert);
await waits("an estimate one below the floor (99,999): waiting", () => void (base.estimate = bm.MINT_GAS_ESTIMATE_MIN - 1n), bm.MINT_WAIT.wouldRevert);
await waits("an L1 data fee bound above the most one mint may pay: waiting (gas), nothing reserved", () => void (base.l1 = bm.MINT_L1_FEE_MAX_WEI + 1n), bm.MINT_WAIT.gas);
{
  world();
  base.estimate = bm.MINT_GAS_ESTIMATE_MIN;
  base.l1 = bm.MINT_L1_FEE_MAX_WEI;
  base.receiptAfter = 99;
  const edge = await bm.mintOnBase(TESTNET, burn(64), deps({ receiptPolls: 1, cfg: cfg({ maxGasPriceWei: 11_000_000n }) }));
  const r64 = rec(nonceOf(msg({ nonce: 64 })));
  check(
    "an estimate AT the floor and an L1 bound AT its ceiling: sent, and the reservation is within the most one mint can cost",
    edge.kind === "submitted" && r64?.s === "sent" && BigInt(String(r64.w)) <= bm.perMintMaxWei(cfg({ maxGasPriceWei: 11_000_000n })) && BigInt(String(r64.w)) === gasLimitFor(bm.MINT_GAS_ESTIMATE_MIN) * 11_000_000n + bm.MINT_L1_FEE_MAX_WEI,
    `${js(edge)} ${js(r64)}`,
  );
}
await waits("the key's balance below gas limit x max fee + L1 fee: waiting (low ETH)", () => void (base.balance = 1_000n), bm.MINT_WAIT.lowEth);
await waits("Base answering 503: waiting, the record and the lock released", () => void (base.down = true), bm.MINT_WAIT.baseDown);
await withEnv({ SPONSOR_HALT: "1" }, () => waits("SPONSOR_HALT=1: waiting (paused), Base never asked", () => {}, bm.MINT_WAIT.paused, { baseUntouched: true }));
await waits(
  "the store's halt key: waiting (paused), Base never asked",
  async () => {
    await setHalt("testnet", "test");
  },
  bm.MINT_WAIT.paused,
  { baseUntouched: true },
);
await clearHalt("testnet");
resetHaltCache();
{
  // The kill switch reads a failing store as "not halted" and keeps that for five seconds (the request
  // path must stay up). A spend must not ride on that: the halt keys are read fresh beside the record.
  const haltReadFails = (cmds: string[][]): boolean => cmds.some((c) => c[0] === "GET" && c[1] === "sponsor:halt:testnet:reason");
  for (const [key, what] of [
    [haltKey("testnet"), "this network's halt key"],
    [HALT_KEY, "the legacy halt key for both networks"],
  ] as const) {
    world();
    kv.strings.set(key, "1");
    kv.failWhen = haltReadFails; // the kill switch's own read fails once...
    const cached = await isHalted();
    kv.failWhen = null; // ...and the store answers again
    const out = await bm.mintOnBase(TESTNET, burn(59), deps());
    check(
      `${what} is set and the kill switch's read of it failed (cached "not halted"): still waiting (paused), Base never asked`,
      cached === false && out.kind === "waiting" && out.reason === bm.MINT_WAIT.paused && base.requests === 0 && prov.calls.get === 0 && rec(nonceOf(msg({ nonce: 59 }))) === null,
      `cached=${cached} ${js(out)}`,
    );
    check("...the quote says workerMints false on the same stale verdict", (await bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 })) === false);
    await bm.notePlainBurn("testnet", hashOf(59), CLOCK0);
    iris.set(hashOf(59), complete(msg({ nonce: 59 })));
    const swept = await bm.runBaseMintSweep(TESTNET, { ...deps() });
    check("...and the sweep is skipped without a look", swept.skipped === "the sponsor is halted" && swept.looked === 0 && irisAsked.length === 0 && base.sends.length === 0, js(swept));
  }
  world();
  base.send = "lost";
  const n63 = nonceOf(msg({ nonce: 63 }));
  await bm.mintOnBase(TESTNET, burn(63), deps()); // the kill switch now holds "not halted" in its cache
  kv.strings.set(haltKey("testnet"), "1"); // an operator halts, through the store
  clockNow += 61_000; // the transaction is old enough to be broadcast again
  const stillCached = await isHalted();
  const haltedLater = await bm.mintOnBase(TESTNET, burn(63), deps());
  check(
    "a transaction signed before a halt is not broadcast again under it, while the kill switch's cache still says 'not halted'",
    stillCached === false && haltedLater.kind === "waiting" && haltedLater.reason === bm.MINT_WAIT.paused && base.sends.length === 1 && rec(n63)?.s === "sent",
    `cached=${stillCached} ${js(haltedLater)}`,
  );
}
resetHaltCache();
await withEnv({ KV_REST_API_URL: undefined, KV_REST_API_TOKEN: undefined }, () => waits("no store: waiting, Base never asked", () => {}, bm.MINT_WAIT.noStore, { baseUntouched: true }));
await waits("the store answering 500: waiting, Base never asked", () => void (kv.down = true), bm.MINT_WAIT.storeDown, { baseUntouched: true });
{
  world();
  const out = await withSubrequestMeter(() => bm.mintOnBase(TESTNET, burn(51), deps()), 5);
  check("a request with 5 subrequests left: waiting (budget), Base never asked", out.kind === "waiting" && out.reason === bm.MINT_WAIT.budget && base.requests === 0);
  world();
  base.receiptAfter = 99;
  let used = 0;
  const out2 = await withSubrequestMeter(async () => {
    const o = await bm.mintOnBase(TESTNET, burn(52), deps({ receiptPolls: 40 }));
    used = (await import("./lib/subrequests.js")).subrequestsUsed();
    return o;
  }, 18);
  check("receipt polls stop inside the request's budget: submitted, at most 18 subrequests", out2.kind === "submitted" && used <= 18 && base.sends.length === 1, `${js(out2)} used=${used}`);
}
{
  world();
  base.l1 = null;
  base.receiptAfter = 99;
  const out = await bm.mintOnBase(TESTNET, burn(53), deps({ receiptPolls: 1 }));
  const r = rec(nonceOf(msg({ nonce: 53 })));
  const tx = base.sends[0];
  check(
    "the L1 fee oracle not answering: the reservation assumes the fallback, and the mint goes",
    out.kind === "submitted" && r?.s === "sent" && tx !== undefined && r.w === (tx.gas * tx.maxFeePerGas + bm.L1_FEE_FALLBACK_WEI).toString(),
    js(r),
  );
}
{
  // A burn that cannot be minted right now is left alone for a while: the reason is kept under its
  // nonce, and a poll inside that window costs one store read.
  world();
  base.estimate = null;
  const n54 = nonceOf(msg({ nonce: 54 }));
  const first = await bm.mintOnBase(TESTNET, burn(54), deps());
  const baseBefore = base.requests;
  const kvBefore = kv.requests;
  clockNow += 5_000;
  const again = await bm.mintOnBase(TESTNET, burn(54), deps());
  check(
    "a burn Base says would fail: the next poll answers the same reason from ONE store read (no Stellar read, no lock, no Base call)",
    first.kind === "waiting" && again.kind === "waiting" && again.reason === bm.MINT_WAIT.wouldRevert && base.requests === baseBefore && prov.calls.get === 1 && kv.requests - kvBefore === 1 && !senderHeld() && rec(n54) === null,
    `${js(again)} base=${base.requests - baseBefore} kv=${kv.requests - kvBefore} provenance=${prov.calls.get}`,
  );
  clockNow += 26_000; // 31 s after the refusal
  base.estimate = 156_978n;
  const third = await bm.mintOnBase(TESTNET, burn(54), deps());
  check("...half a minute after the refusal it is tried again, and mints", third.kind === "minted" && base.sends.length === 1, js(third));

  world();
  base.down = true;
  await bm.mintOnBase(TESTNET, burn(55), deps());
  base.down = false;
  clockNow += 5_000;
  const stillLeft = await bm.mintOnBase(TESTNET, burn(55), deps());
  clockNow += 6_000;
  const back = await bm.mintOnBase(TESTNET, burn(55), deps());
  check("Base not answering is left alone for ten seconds only", stillLeft.kind === "waiting" && stillLeft.reason === bm.MINT_WAIT.baseDown && back.kind === "minted" && base.sends.length === 1, `${js(stillLeft)} ${js(back)}`);

  world();
  const n56 = nonceOf(msg({ nonce: 56 }));
  kv.strings.set(notNowKey(n56), "gas");
  kv.strings.set(recordKey(n56), js({ s: "minted", t: CLOCK0, tx: OTHER_TX, c: "5" }));
  const recorded = await bm.mintOnBase(TESTNET, burn(56), deps());
  check("a record always wins over a pause", recorded.kind === "minted" && recorded.txHash === OTHER_TX, js(recorded));

  world();
  kv.strings.set(notNowKey(nonceOf(msg({ nonce: 57 }))), "inFlight"); // not a reason this module pauses for
  const unknownPause = await bm.mintOnBase(TESTNET, burn(57), deps());
  check("a value under the pause key that is not one of the pausing reasons is ignored", unknownPause.kind === "minted", js(unknownPause));
}
/** `env` is what the Stellar RPC answers, and the hash asked for is that envelope's own: only the property under test can refuse it. */
async function provenanceRefused(
  name: string,
  env: xdr.TransactionEnvelope,
  kind: "declined" | "waiting",
  match: RegExp,
  o: { status?: ProvStatus; config?: typeof TESTNET; sponsorKeys?: string[]; asked?: string } = {},
): Promise<void> {
  world();
  const p = provRpc(env, o.status ?? "SUCCESS");
  const asked = { ...burnIn(env, 60), ...(o.asked ? { burnTxHash: o.asked } : {}) };
  const out = await bm.mintOnBase(o.config ?? TESTNET, asked, deps({ stellarRpc: p.server, ...(o.sponsorKeys ? { sponsorKeys: o.sponsorKeys } : {}) }));
  const reason = out.kind === "declined" || out.kind === "waiting" ? out.reason : "";
  check(name, out.kind === kind && match.test(reason) && base.requests === 0 && rec(nonceOf(msg({ nonce: 60 }))) === null && p.calls.get === 1, js(out));
}
/** The same read, accepted: the burn mints. */
async function provenanceAccepted(name: string, env: xdr.TransactionEnvelope, o: { config?: typeof TESTNET; sponsorKeys?: string[] } = {}): Promise<void> {
  world();
  const p = provRpc(env);
  const out = await bm.mintOnBase(o.config ?? TESTNET, burnIn(env, 60), deps({ stellarRpc: p.server, ...(o.sponsorKeys ? { sponsorKeys: o.sponsorKeys } : {}) }));
  check(name, out.kind === "minted" && base.sends.length === 1, js(out));
}
const NOT_RELAYED = /not relayed by this sponsor/;
await provenanceAccepted("the sponsor's own fee bump around the burner's deposit_for_burn, asked for by its hash: accepted", burnEnvelope());
await provenanceRefused("a burn that was not fee-bumped: not this sponsor's, declined, Base never asked", burnEnvelope({ notFeeBump: true }), "declined", NOT_RELAYED);
await provenanceRefused("a fee bump paid by another account: declined", burnEnvelope({ feeSource: mallory }), "declined", NOT_RELAYED);
await provenanceRefused("an inner transaction sourced by another account than the message's burner: declined", burnEnvelope({ innerSource: mallory.publicKey() }), "declined", NOT_RELAYED);
await provenanceRefused("a burn_with_hook call: declined", burnEnvelope({ fn: "deposit_for_burn_with_hook" }), "declined", NOT_RELAYED);
await provenanceRefused("a call on another contract: declined", burnEnvelope({ contract: T.usdcSac, fn: "approve" }), "declined", NOT_RELAYED);
await provenanceRefused("an operation sourced by another account than its transaction: declined", burnEnvelope({ opSource: mallory.publicKey() }), "declined", NOT_RELAYED);
// The endpoint is not taken at its word: the envelope must be the transaction asked for, signed by the sponsor.
await provenanceRefused(
  "the endpoint answers ANOTHER burn's envelope (a real sponsor fee bump of the same burner) for the hash asked: declined",
  burnEnvelope({ seq: 9001 }),
  "declined",
  NOT_RELAYED,
  { asked: envHash(burnEnvelope({ feeSource: mallory, seq: 9002 })) },
);
await provenanceRefused("a fee bump that names the sponsor and carries no signature: declined", burnEnvelope({ signedBy: null }), "declined", NOT_RELAYED);
await provenanceRefused("a fee bump that names the sponsor, signed by somebody else: declined", burnEnvelope({ signedBy: mallory }), "declined", NOT_RELAYED);
{
  // KMS mode: the account stays the same and another key signs for it. The config carries no secret.
  const kmsKey = Keypair.random();
  const KMS_MODE = { ...TESTNET, sponsorSecret: "" };
  const byKms = burnEnvelope({ signedBy: kmsKey });
  await provenanceAccepted("KMS mode, the route names its live signer: a fee bump signed by that key is accepted", byKms, { config: KMS_MODE, sponsorKeys: [kmsKey.publicKey()] });
  await provenanceAccepted("...and one the account's own key signed before the cutover still is", burnEnvelope(), { config: KMS_MODE, sponsorKeys: [kmsKey.publicKey()] });
  await provenanceRefused("...one signed by a key that is neither: declined", burnEnvelope({ signedBy: mallory }), "declined", NOT_RELAYED, { config: KMS_MODE, sponsorKeys: [kmsKey.publicKey()] });
  await provenanceAccepted("KMS mode with no signer named (a signer outage): the hash alone binds the envelope to the burn", byKms, { config: KMS_MODE });
  await provenanceRefused("...where an envelope with no signature at all is still declined", burnEnvelope({ signedBy: null }), "declined", NOT_RELAYED, { config: KMS_MODE });
  await provenanceRefused("...and so is another burn's envelope under the hash asked", byKms, "declined", NOT_RELAYED, { config: KMS_MODE, asked: hashOf(60) });
  await provenanceRefused("outside KMS mode a key the caller did not name and the config does not hold signs for nobody: declined", byKms, "declined", NOT_RELAYED);
  // The stand-in service of a signer outage answers "" for its key: that names nobody, it does not name a wrong key.
  await provenanceAccepted("KMS mode, the only name given is not a public key: as with no name, the hash alone binds the envelope", byKms, { config: KMS_MODE, sponsorKeys: [""] });
  await provenanceRefused("...and outside KMS mode such a name opens nothing: the config's own key still has to have signed", byKms, "declined", NOT_RELAYED, { sponsorKeys: ["", "not a key"] });
}
{
  // A stranger's burn is remembered for a minute: polls of it cost a store read, not a Stellar read each.
  world();
  const theirEnv = burnEnvelope({ feeSource: mallory });
  const theirs = provRpc(theirEnv);
  const n61 = nonceOf(msg({ nonce: 61 }));
  const d1 = await bm.mintOnBase(TESTNET, burnIn(theirEnv, 61), deps({ stellarRpc: theirs.server }));
  const kvBefore = kv.requests;
  clockNow += 5_000;
  const d2 = await bm.mintOnBase(TESTNET, burnIn(theirEnv, 61), deps({ stellarRpc: theirs.server }));
  check(
    "a burn this sponsor did not relay, polled again: declined from ONE store read, the Stellar RPC not asked again",
    d1.kind === "declined" && d2.kind === "declined" && d2.reason === d1.reason && theirs.calls.get === 1 && kv.requests - kvBefore === 1 && base.requests === 0 && rec(n61) === null && !senderHeld(),
    `${js(d2)} provenance=${theirs.calls.get} kv=${kv.requests - kvBefore}`,
  );
  clockNow += 56_000; // 61 s after the first read
  await bm.mintOnBase(TESTNET, burnIn(theirEnv, 61), deps({ stellarRpc: theirs.server }));
  check("...and a minute later the Stellar RPC is asked once more", theirs.calls.get === 2);
  world();
  const failedBurn = provRpc(burnEnvelope(), "FAILED");
  await bm.mintOnBase(TESTNET, burn(62), deps({ stellarRpc: failedBurn.server }));
  check("no other refusal of the provenance is remembered", !kv.strings.has(notNowKey(nonceOf(msg({ nonce: 62 })))));
}
await provenanceRefused("a burn that FAILED on Stellar: declined", burnEnvelope(), "declined", /failed on Stellar/, { status: "FAILED" });
await provenanceRefused("a burn the Stellar RPC does not know yet: waiting (tried again later)", burnEnvelope(), "waiting", /does not know/, { status: "NOT_FOUND" });
await provenanceRefused("the Stellar RPC not answering: waiting, in fixed words", burnEnvelope(), "waiting", /^the Stellar RPC did not answer; the Worker will try again$/, { status: "THROW" });
{
  world();
  const p = provRpc(burnEnvelope(), "THROW");
  const view = await bm.withWorkerMint(TESTNET, await attested(61), deps({ stellarRpc: p.server }));
  check(
    "...and nothing of the Stellar client's error text (its endpoint, a key in its URL) reaches the public answer",
    view.workerMint?.state === "waiting" && !JSON.stringify(view).includes(PROVIDER_KEY) && !/rpc\.example|socket/.test(JSON.stringify(view)),
    js(view.workerMint),
  );
}

section("9. once per nonce, one key in flight");
{
  world();
  const [a, b] = await Promise.all([bm.mintOnBase(TESTNET, burn(70), deps()), bm.mintOnBase(TESTNET, burn(70), deps())]);
  const minted = [a, b].filter((o) => o.kind === "minted");
  check("two reads of one burn at once: exactly one transaction", base.sends.length === 1, String(base.sends.length));
  check(
    "...one says minted, the other is told it is in flight (or reads the same mint)",
    minted.length >= 1 && [a, b].every((o) => o.kind === "minted" ? o.txHash === base.sends[0]!.hash : o.kind === "waiting" || o.kind === "submitted"),
    `${js(a)} ${js(b)}`,
  );
  world();
  kv.strings.set(recordKey(nonceOf(msg({ nonce: 71 }))), js({ s: "minting", t: CLOCK0, o: "another-isolate" }));
  const out = await bm.mintOnBase(TESTNET, burn(71), deps());
  check("a record another isolate holds (between its lock and its send): waiting (in flight), Base never asked", out.kind === "waiting" && out.reason === bm.MINT_WAIT.inFlight && base.requests === 0 && prov.calls.get === 0);
  world();
  kv.strings.set(SENDER_KEY, "another-mint");
  kv.expires.set(SENDER_KEY, CLOCK0 + 90_000);
  const busy = await bm.mintOnBase(TESTNET, burn(72), deps());
  check("the minter key busy with another mint: waiting (busy), nothing sent", busy.kind === "waiting" && busy.reason === bm.MINT_WAIT.busy && base.sends.length === 0 && base.requests === 0);
  check("...the burn's record released, the other mint's lock untouched", rec(nonceOf(msg({ nonce: 72 }))) === null && kv.strings.get(SENDER_KEY) === "another-mint");
  clockNow += 91_000; // the other mint's lock expires
  const next = await bm.mintOnBase(TESTNET, burn(72), deps());
  check("once that lock expires, the burn mints", next.kind === "minted" && base.sends.length === 1);

  world();
  base.baseFee = 2_000_000_000n; // refused for gas, after the batch of reads
  const n73 = nonceOf(msg({ nonce: 73 }));
  const foreign = js({ s: "sent", t: CLOCK0, o: "another-attempt", tx: OTHER_TX, raw: "0x02", n: 7, w: "5", d: DAY });
  base.onBatch = () => {
    // While this attempt was reading Base its record and its lock ran out, and another attempt took both.
    kv.strings.set(recordKey(n73), foreign);
    kv.strings.set(SENDER_KEY, "another-attempt");
  };
  const lostBoth = await bm.mintOnBase(TESTNET, burn(73), deps());
  check(
    "an attempt whose record and lock passed to another while it read Base frees neither on its way out",
    lostBoth.kind === "waiting" && kv.strings.get(recordKey(n73)) === foreign && kv.strings.get(SENDER_KEY) === "another-attempt",
    js(lostBoth),
  );
}

{
  // The "minting" record lasts a minute. An attempt that outlives it (a stall between its locks and
  // its record) must send nothing and must not leave its reservation in the day's count.
  world();
  const n182 = nonceOf(msg({ nonce: 182 }));
  base.onBatch = () => void (clockNow += 61_000);
  const outlived = await bm.mintOnBase(TESTNET, burn(182), deps());
  base.onBatch = null;
  check(
    "an attempt whose minting record ran out before it could record its transaction: nothing sent, the reservation returned, the sender lock freed",
    outlived.kind === "waiting" && base.sends.length === 0 && rec(n182) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0" && !senderHeld(),
    `${js(outlived)} mints=${kv.strings.get(DAY_MINTS)} wei=${kv.strings.get(DAY_WEI)} sender=${senderHeld()}`,
  );
  const afterOutlived = await bm.mintOnBase(TESTNET, burn(182), deps());
  check("...and the next read mints it, counted once", afterOutlived.kind === "minted" && base.sends.length === 1 && kv.strings.get(DAY_MINTS) === "1", js(afterOutlived));

  // The same stall on a day whose cap is already spent: the refusal returns what it reserved.
  const oneADay = cfg({ maxDayMints: 1 });
  base.onBatch = () => void (clockNow += 61_000);
  const cappedLate = await bm.mintOnBase(TESTNET, burn(183), deps({ cfg: oneADay }));
  base.onBatch = null;
  check(
    "...and one refused by the day's cap after its minting record ran out still returns its reservation: the day reads 1 mint, not 2",
    cappedLate.kind === "waiting" && cappedLate.reason === bm.MINT_WAIT.caps && base.sends.length === 1 && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString() && !senderHeld(),
    `${js(cappedLate)} mints=${kv.strings.get(DAY_MINTS)} wei=${kv.strings.get(DAY_WEI)}`,
  );
}

{
  // An attempt that dies between its locks and its send must not hold the burn, or the key, for long.
  world();
  const n74 = nonceOf(msg({ nonce: 74 }));
  kv.lostWhen = takesLocks;
  const unheardLocks = await bm.mintOnBase(TESTNET, burn(74), deps());
  kv.lostWhen = null;
  check(
    "the two locks are written but the store's answer is lost: nothing sent, and both are taken back at once",
    unheardLocks.kind === "waiting" && unheardLocks.reason === bm.MINT_WAIT.storeDown && base.requests === 0 && rec(n74) === null && !senderHeld(),
    `${js(unheardLocks)} record=${js(rec(n74))} sender=${senderHeld()}`,
  );
  const rightAfter = await bm.mintOnBase(TESTNET, burn(74), deps());
  check("...so the very next read mints it", rightAfter.kind === "minted" && base.sends.length === 1);

  world();
  const n75 = nonceOf(msg({ nonce: 75 }));
  kv.lostWhen = takesLocks;
  kv.failWhen = evalOf(SCRIPTS.del); // the take-back fails too: a request cancelled right there leaves the same
  await bm.mintOnBase(TESTNET, burn(75), deps());
  kv.lostWhen = null;
  kv.failWhen = null;
  check("an attempt abandoned between its locks and its send leaves a minting record and the sender lock", rec(n75)?.s === "minting" && senderHeld());
  clockNow += 59_000;
  const held59 = await bm.mintOnBase(TESTNET, burn(75), deps());
  clockNow += 2_000; // 61 s after the abandoned attempt
  const held61 = await bm.mintOnBase(TESTNET, burn(75), deps());
  check(
    "...its record is gone after a minute (not a quarter of an hour): the burn is no longer 'in flight', only the key is still busy",
    held59.kind === "waiting" && held59.reason === bm.MINT_WAIT.inFlight && held61.kind === "waiting" && held61.reason === bm.MINT_WAIT.busy && base.sends.length === 0,
    `${js(held59)} ${js(held61)}`,
  );
  clockNow += 30_000; // 91 s: the sender lock has run out as well
  const freed = await bm.mintOnBase(TESTNET, burn(75), deps());
  check("...and once the sender lock has run out too (91 s), it mints", freed.kind === "minted" && base.sends.length === 1, js(freed));
}

section("10. the send, and what a later read does");
{
  world();
  base.send = "refuse";
  const out = await bm.mintOnBase(TESTNET, burn(80), deps());
  check("Base refuses the transaction: waiting (refused)", out.kind === "waiting" && out.reason === bm.MINT_WAIT.refused && base.sends.length === 1);
  check("...the record gone, the day's counters back to zero, the lock free", rec(nonceOf(msg({ nonce: 80 }))) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0" && !senderHeld());

  world();
  base.send = "underpriced";
  const under = await bm.mintOnBase(TESTNET, burn(81), deps());
  check(
    "'replacement transaction underpriced' is the pool's own refusal too: waiting (refused), everything given back",
    under.kind === "waiting" && under.reason === bm.MINT_WAIT.refused && rec(nonceOf(msg({ nonce: 81 }))) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0" && !senderHeld(),
    js(under),
  );

  world();
  base.send = "known";
  const known = await bm.mintOnBase(TESTNET, burn(81), deps());
  check("'already known' is a sent transaction: watched to its receipt, minted", known.kind === "minted" && base.sends.length === 1);

  // An error answer is not proof that nothing was broadcast: only the pool's own refusal frees a burn.
  for (const [mode, what] of [
    ["gateway-timeout", "a gateway answers an error of its own (id null) for a transaction the node took"],
    ["oddly", "the node took the transaction and answers an error text nobody knows"],
  ] as const) {
    world();
    base.send = mode;
    base.receiptAfter = 99;
    const n = nonceOf(msg({ nonce: 160 }));
    const first = await bm.mintOnBase(TESTNET, burn(160), deps());
    const kept = rec(n);
    check(`${what}: still sent, the record and the reservation kept`, first.kind === "submitted" && kept?.s === "sent" && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === String(kept.w), `${js(first)} ${js(kept)}`);
    base.send = "ok";
    base.receiptAfter = 0;
    clockNow += 5_000;
    const second = await bm.mintOnBase(TESTNET, burn(160), deps());
    check(
      "...the next read settles THAT transaction: one transaction for the burn, never a second",
      second.kind === "minted" && base.sends.length === 1 && second.txHash === base.sends[0]!.hash && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString(),
      `${js(second)} sends=${base.sends.length}`,
    );
  }

  world();
  base.send = "nonce-low";
  const n161 = nonceOf(msg({ nonce: 161 }));
  const twice = await bm.mintOnBase(TESTNET, burn(161), deps());
  check(
    "'nonce too low' for a transaction that DID land (a gateway sent it twice): its receipt decides, minted by the Worker, counted once at its real cost",
    twice.kind === "minted" && twice.txHash === base.sends[0]!.hash && rec(n161)?.s === "minted" && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString() && !senderHeld(),
    `${js(twice)} mints=${kv.strings.get(DAY_MINTS)} wei=${kv.strings.get(DAY_WEI)}`,
  );

  world();
  base.send = "stale";
  const n162 = nonceOf(msg({ nonce: 162 }));
  const staleCount = await bm.mintOnBase(TESTNET, burn(162), deps());
  check(
    "'nonce too low' and no receipt of ours in the whole window: this transaction can never land, waiting (retry), everything given back",
    staleCount.kind === "waiting" && staleCount.reason === bm.MINT_WAIT.retry && rec(n162) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0" && !senderHeld(),
    js(staleCount),
  );
  base.send = "ok";
  base.pending = 8; // the count the endpoint should have answered
  base.latest = 8;
  const resigned = await bm.mintOnBase(TESTNET, burn(162), deps());
  check("...and the next read signs afresh at the next EVM nonce, and mints", resigned.kind === "minted" && base.sends.length === 2 && base.sends[1]!.nonce === 8, js(resigned));

  world();
  base.send = "stale";
  const n163 = nonceOf(msg({ nonce: 163 }));
  const cut = await withSubrequestMeter(() => bm.mintOnBase(TESTNET, burn(163), deps({ receiptPolls: 40 })), 18);
  check(
    "'nonce too low' with the receipt window cut short by the request's budget: nothing is concluded, the record stays sent",
    cut.kind === "submitted" && rec(n163)?.s === "sent" && kv.strings.get(DAY_MINTS) === "1",
    js(cut),
  );

  world();
  base.sendHttp = 429; // the endpoint turns the request away before any node sees it
  const n171 = nonceOf(msg({ nonce: 171 }));
  const limited = await bm.mintOnBase(TESTNET, burn(171), deps());
  check(
    "the send answered HTTP 429: turned away, nothing broadcast: waiting (refused), the record, the reservation and the sender lock given back",
    limited.kind === "waiting" && limited.reason === bm.MINT_WAIT.refused && base.sends.length === 0 && rec(n171) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0" && !senderHeld(),
    `${js(limited)} record=${js(rec(n171))} sender=${senderHeld()}`,
  );
  base.sendHttp = 0;
  const other171 = await bm.mintOnBase(TESTNET, burn(172), deps());
  check("...so another burn is not kept waiting behind it", other171.kind === "minted", js(other171));
  clockNow += 31_000;
  const after429 = await bm.mintOnBase(TESTNET, burn(171), deps());
  check("...and the burn itself mints after its half-minute pause", after429.kind === "minted" && base.sends.length === 2, js(after429));

  for (const [words, what] of [
    ["already known", "'already known'"],
    ["nonce too low: next nonce 8, tx nonce 7", "'nonce too low' for a transaction the node holds"],
  ] as const) {
    // An endpoint that reports a node's own errors under a 4xx: the node HAS the transaction.
    world();
    base.sendHttp = 400;
    base.sendHttpSays = words;
    const n = words.startsWith("already") ? 179 : 180;
    const said = await bm.mintOnBase(TESTNET, burn(n), deps());
    check(
      `the send answered HTTP 400 with the node's ${what}: not a refusal, the transaction is watched and settles as the one mint`,
      said.kind === "minted" && base.sends.length === 1 && said.txHash === base.sends[0]!.hash && rec(nonceOf(msg({ nonce: n })))?.s === "minted" && kv.strings.get(DAY_MINTS) === "1",
      `${js(said)} sends=${base.sends.length} record=${js(rec(nonceOf(msg({ nonce: n }))))}`,
    );
  }

  world();
  base.sendHttp = 503; // a gateway error: the node behind it may hold the transaction
  const n173 = nonceOf(msg({ nonce: 173 }));
  const gatewayDown = await bm.mintOnBase(TESTNET, burn(173), deps());
  check("the send answered HTTP 503: that says nothing about the node, so it stays sent with its reservation", gatewayDown.kind === "submitted" && rec(n173)?.s === "sent" && kv.strings.get(DAY_MINTS) === "1", js(gatewayDown));

  {
    // What https://sepolia.base.org really answered on 2026-12-14 (reth/v2.5.2, base/v1.5.6), one
    // transaction per refusal (spike13-base-endpoint.ts). Every other text in this file is ours.
    const said = (error: Record<string, unknown>): string => JSON.stringify({ jsonrpc: "2.0", id: 1, error });
    const node = (message: string): string => said({ code: -32000, message });
    const recorded: Array<[what: string, status: number, body: string, verdict: string, heard: boolean]> = [
      ["a used EVM nonce", 200, node("nonce too low: next nonce 15, tx nonce 14"), "taken", true],
      ["a key with no ETH", 200, node("insufficient funds for gas * price + value: have 0 want 311230836000"), "rejected", true],
      ["a gas limit under 21,000", 200, node("intrinsic gas too low"), "rejected", true],
      ["a gas limit above a block's", 200, node("exceeds block gas limit"), "rejected", true],
      ["another chain's id", 200, node("invalid chain ID"), "rejected", true],
      ["130 KB of data", 200, node("oversized data: transaction size 131316, limit 131072"), "rejected", true],
      ["the same bytes again", 200, node("already known"), "accepted", true],
      ["another transaction for a waiting nonce at the same price", 200, node("replacement transaction underpriced"), "rejected", true],
      ["a price under the base fee", 200, node("transaction underpriced"), "rejected", true],
      ["the rate limit, whose body is not shaped like a JSON-RPC answer", 429, JSON.stringify({ code: -32007, message: "25/second request limit reached" }), "rejected", false],
      ["a method the endpoint does not serve", 401, said({ code: -32611, message: "rejected due to request filter settings" }), "rejected", false],
      ["a body it cannot read", 400, JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32601, message: "failed to parse request" } }), "rejected", false],
    ];
    const through = globalThis.fetch;
    const wrong: string[] = [];
    try {
      for (const [what, status, body, verdict, heard] of recorded) {
        globalThis.fetch = (async () => new Response(body, { status, headers: { "content-type": "application/json" } })) as typeof fetch;
        const got = await bm.broadcast("https://base.invalid", "0x02");
        if (got.verdict !== verdict || got.heard !== heard) wrong.push(`${what}: ${got.verdict}/${got.heard}`);
      }
    } finally {
      globalThis.fetch = through;
    }
    check(`the ${recorded.length} refusals a real Base Sepolia endpoint gave are read as what they were`, wrong.length === 0, wrong.join("; "));
  }

  world();
  base.stringIds = true;
  const textIds = await bm.mintOnBase(TESTNET, burn(164), deps());
  check("a batch answered with its ids as text is read like one with numbers", textIds.kind === "minted" && base.sends.length === 1, js(textIds));
  world();
  base.omit = "eth_estimateGas";
  const noEstimate = await bm.mintOnBase(TESTNET, burn(165), deps());
  check(
    "a batch that leaves the gas estimate out: Base did not answer (not 'this mint would fail'), nothing is signed",
    noEstimate.kind === "waiting" && noEstimate.reason === bm.MINT_WAIT.baseDown && base.sends.length === 0 && rec(nonceOf(msg({ nonce: 165 }))) === null && !senderHeld(),
    js(noEstimate),
  );

  world();
  base.send = "unanswered";
  base.receiptAfter = 99;
  const n82 = nonceOf(msg({ nonce: 82 }));
  const lost = await bm.mintOnBase(TESTNET, burn(82), deps());
  const sentRec = rec(n82);
  check("the send gets no answer: submitted, with the transaction's hash", lost.kind === "submitted" && lost.txHash === base.sends[0]?.hash);
  check(
    "...the record says sent, and the day keeps its reservation",
    sentRec?.s === "sent" && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === String(sentRec.w),
    js(sentRec),
  );
  const view = bm.applyOutcome(await attested(82), lost, T);
  check("...the answer: workerMint submitted, the hash to watch, not yet minted", view.workerMint?.state === "submitted" && view.workerMint.txHash === base.sends[0]?.hash && view.state === "attested");
  base.receiptAfter = 0;
  base.send = "ok";
  clockNow += 20_000;
  const settled = await bm.mintOnBase(TESTNET, burn(82), deps());
  check("a later read finds the receipt: minted, the same hash, nothing sent again", settled.kind === "minted" && settled.txHash === base.sends[0]?.hash && base.sends.length === 1);
  check("...the day's wei settled to the real cost, the record minted", kv.strings.get(DAY_WEI) === realCost().toString() && rec(n82)?.s === "minted");

  {
    // A "sent" record outlives its day's counters (a week against two days). A move that late must
    // not leave a counter that never expires.
    const lateMove = async (n: number, arrange: () => void): Promise<BaseMintOutcome> => {
      world();
      base.receiptAfter = 99;
      await bm.mintOnBase(TESTNET, burn(n), deps({ receiptPolls: 1 }));
      clockNow += 3 * 86_400_000;
      arrange();
      return bm.mintOnBase(TESTNET, burn(n), deps());
    };
    const ttlOf = (k: string): number => ((kv.expires.get(k) ?? 0) - clockNow) / 1000;
    const lateReceipt = await lateMove(174, () => void (base.receiptAfter = 0));
    check(
      "a receipt found three days later (the day's counters have expired): minted, and the wei counter it moves expires in two days",
      lateReceipt.kind === "minted" && kv.strings.has(DAY_WEI) && ttlOf(DAY_WEI) === 172_800,
      `${js(lateReceipt)} wei=${kv.strings.get(DAY_WEI)} ttl=${ttlOf(DAY_WEI)}`,
    );
    const lateDead = await lateMove(175, () => {
      base.pool.clear(); // dropped from the pool, and the slot went to another transaction
      base.latest = 8;
      base.pending = 8;
    });
    check(
      "a dead transaction given back three days later: both counters it moves expire in two days",
      lateDead.kind === "waiting" && lateDead.reason === bm.MINT_WAIT.retry && rec(nonceOf(msg({ nonce: 175 }))) === null && ttlOf(DAY_MINTS) === 172_800 && ttlOf(DAY_WEI) === 172_800,
      `${js(lateDead)} mints=${kv.strings.get(DAY_MINTS)} ttl=${ttlOf(DAY_MINTS)}/${ttlOf(DAY_WEI)}`,
    );
  }

  {
    // A "sent" record names the key that signed it. After the minter key is replaced, the slot its
    // transaction waits for is still the OLD key's: the new key's count says nothing about it.
    const OLD_KEY = generatePrivateKey();
    const OLD = privateKeyToAccount(OLD_KEY).address.toLowerCase();
    const NEW = MINTER.toLowerCase();
    const sendWithOldKey = async (n: number): Promise<string> => {
      world();
      base.receiptAfter = 99;
      await bm.mintOnBase(TESTNET, burn(n), deps({ cfg: cfg({ key: OLD_KEY }), receiptPolls: 1 }));
      base.countAsked = [];
      return nonceOf(msg({ nonce: n }));
    };
    const n176 = await sendWithOldKey(176);
    check("the sent record names the address that signed its transaction", rec(n176)?.a === OLD && base.sends[0]?.from.toLowerCase() === OLD && rec(n176)?.n === 7, js(rec(n176)));
    base.countOf.set(OLD, 7); // its transaction is still pending: the slot is free
    base.countOf.set(NEW, 12); // the new key has a history of its own
    clockNow += 200_000;
    const pendingOld = await bm.mintOnBase(TESTNET, burn(176), deps());
    check(
      "the key replaced, the old key's transaction still pending: the OLD key's count is the one asked, it is not declared dead, no second mint is signed",
      pendingOld.kind === "submitted" && js(base.countAsked) === js([OLD]) && rec(n176)?.s === "sent" && base.sends.every((s) => s.hash === base.sends[0]!.hash) && kv.strings.get(DAY_MINTS) === "1",
      `${js(pendingOld)} asked=${js(base.countAsked)} sends=${base.sends.length}`,
    );
    base.receiptAfter = 0;
    const landedOld = await bm.mintOnBase(TESTNET, burn(176), deps());
    check("...and when it lands it is settled as this Worker's mint", landedOld.kind === "minted" && landedOld.txHash === base.sends[0]!.hash && rec(n176)?.s === "minted", js(landedOld));

    const n177 = await sendWithOldKey(177);
    base.pool.clear(); // dropped, and the old key's slot went to another transaction of that key
    base.countOf.set(OLD, 8);
    base.countOf.set(NEW, 3); // below the record's nonce: read as the signer's count, the dead one would wait a week
    clockNow += 200_000;
    const deadOld = await bm.mintOnBase(TESTNET, burn(177), deps());
    check(
      "the key replaced, the old key's slot taken by another transaction: dead by the OLD key's count, the reservation given back",
      deadOld.kind === "waiting" && deadOld.reason === bm.MINT_WAIT.retry && rec(n177) === null && kv.strings.get(DAY_MINTS) === "0" && js(base.countAsked) === js([OLD]),
      `${js(deadOld)} asked=${js(base.countAsked)}`,
    );
    base.receiptAfter = 0;
    const resignedNew = await bm.mintOnBase(TESTNET, burn(177), deps());
    check(
      "...and the next read signs afresh with the NEW key at its own nonce, and mints",
      resignedNew.kind === "minted" && base.sends.at(-1)?.from.toLowerCase() === NEW && base.sends.at(-1)?.nonce === 3 && rec(n177)?.s === "minted",
      `${js(resignedNew)} from=${base.sends.at(-1)?.from} nonce=${base.sends.at(-1)?.nonce}`,
    );

    // A record written before the field existed is read as this isolate's key's, as it always was.
    const n178 = await sendWithOldKey(178);
    const old178 = rec(n178)!;
    delete old178.a;
    kv.strings.set(recordKey(n178), JSON.stringify(old178));
    clockNow += 20_000;
    await bm.mintOnBase(TESTNET, burn(178), deps());
    check("a record without the field (written before it existed): this isolate's key is asked, as before", js(base.countAsked) === js([NEW]), js(base.countAsked));
  }

  world();
  base.send = "lost";
  const n83 = nonceOf(msg({ nonce: 83 }));
  const out83 = await bm.mintOnBase(TESTNET, burn(83), deps());
  check("a send that never reached a node: submitted (unknown is not refused)", out83.kind === "submitted" && rec(n83)?.s === "sent");
  base.send = "ok";
  clockNow += 30_000;
  await bm.mintOnBase(TESTNET, burn(83), deps());
  check("30 s later, no receipt, the slot free: not broadcast again yet", base.sends.length === 1);
  clockNow += 31_000;
  const re = await bm.mintOnBase(TESTNET, burn(83), deps());
  check("61 s later, the slot still free: the SAME signed bytes broadcast again (same hash)", re.kind === "submitted" && base.sends.length === 2 && base.sends[1]!.hash === base.sends[0]!.hash);
  const done83 = await bm.mintOnBase(TESTNET, burn(83), deps());
  check("...and the next read finds it mined", done83.kind === "minted" && done83.txHash === base.sends[0]!.hash && base.sends.length === 2);

  // The bytes are broadcast again only for a burn still unminted, and once a minute however many reads arrive.
  world();
  base.send = "lost";
  const n167 = nonceOf(msg({ nonce: 167 }));
  await bm.mintOnBase(TESTNET, burn(167), deps());
  base.used.add(n167); // somebody else's receiveMessage landed meanwhile
  clockNow += 61_000;
  const doomed = await bm.mintOnBase(TESTNET, burn(167), deps());
  check("61 s later with the burn minted by somebody else: the doomed transaction is NOT broadcast again", doomed.kind === "already-minted" && base.sends.length === 1 && rec(n167)?.s === "sent", js(doomed));

  world();
  base.send = "lost";
  await bm.mintOnBase(TESTNET, burn(168), deps());
  clockNow += 61_000;
  await Promise.all([1, 2, 3, 4, 5].map(() => bm.mintOnBase(TESTNET, burn(168), deps())));
  check("five reads of one unlanded transaction at 61 s: broadcast again ONCE", base.sends.length === 2 && base.sends[1]!.hash === base.sends[0]!.hash, String(base.sends.length));
  clockNow += 30_000;
  await bm.mintOnBase(TESTNET, burn(168), deps());
  check("...not again half a minute later", base.sends.length === 2);
  clockNow += 31_000;
  await bm.mintOnBase(TESTNET, burn(168), deps());
  check("...and once more a minute after that broadcast", base.sends.length === 3 && base.sends[2]!.hash === base.sends[0]!.hash, String(base.sends.length));

  world();
  base.send = "lost";
  const n166 = nonceOf(msg({ nonce: 166 }));
  await bm.mintOnBase(TESTNET, burn(166), deps());
  base.send = "refuse"; // the key's balance fell meanwhile: the pool will not take these bytes
  clockNow += 61_000;
  const refusedAgain = await bm.mintOnBase(TESTNET, burn(166), deps());
  check(
    "the bytes broadcast again are refused by the pool: that transaction is not out there, its reservation goes back, waiting (retry)",
    refusedAgain.kind === "waiting" && refusedAgain.reason === bm.MINT_WAIT.retry && base.sends.length === 2 && rec(n166) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0",
    js(refusedAgain),
  );

  world();
  base.send = "unanswered"; // the node took it, the answer was lost, and it stays unmined
  base.receiptAfter = 99;
  const n181 = nonceOf(msg({ nonce: 181 }));
  await bm.mintOnBase(TESTNET, burn(181), deps());
  base.send = "ok";
  base.sendHttp = 429; // the endpoint is rate limiting by the time the bytes are sent again
  base.pending = 7; // (an endpoint whose pending count does not show the transaction)
  clockNow += 61_000;
  const limitedAgain = await bm.mintOnBase(TESTNET, burn(181), deps());
  check(
    "the bytes sent again are turned away with HTTP 429: that says nothing about the copy a node already holds, so it stays sent with its reservation",
    limitedAgain.kind === "submitted" && rec(n181)?.s === "sent" && kv.strings.get(DAY_MINTS) === "1" && base.pool.size === 1,
    `${js(limitedAgain)} record=${js(rec(n181))}`,
  );
  base.sendHttp = 0;
  base.receiptAfter = 0;
  const landed181 = await bm.mintOnBase(TESTNET, burn(181), deps());
  check("...and when it lands it is the one transaction for the burn", landed181.kind === "minted" && landed181.txHash === base.sends[0]!.hash && new Set(base.sends.map((s) => s.hash)).size === 1, js(landed181));

  world();
  base.send = "lost";
  const n84 = nonceOf(msg({ nonce: 84 }));
  await bm.mintOnBase(TESTNET, burn(84), deps());
  base.latest = 8; // another transaction of this key took EVM nonce 7
  base.pending = 8;
  base.send = "ok";
  clockNow += 121_000;
  const dead = await bm.mintOnBase(TESTNET, burn(84), deps());
  check("the EVM nonce taken by another transaction: ours is dead, waiting (retry)", dead.kind === "waiting" && dead.reason === bm.MINT_WAIT.retry);
  check("...its record and reservation given back", rec(n84) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0");
  const fresh = await bm.mintOnBase(TESTNET, burn(84), deps());
  check("the next read mints afresh, at EVM nonce 8", fresh.kind === "minted" && base.sends.length === 2 && base.sends[1]!.nonce === 8);

  // Somebody else mints first. What happens to OUR transaction decides its reservation, not their mint.
  world();
  base.send = "lost";
  const n85 = nonceOf(msg({ nonce: 85 }));
  await bm.mintOnBase(TESTNET, burn(85), deps());
  base.used.add(n85); // somebody else's receiveMessage landed meanwhile
  clockNow += 121_000;
  const theirs = await bm.mintOnBase(TESTNET, burn(85), deps());
  check(
    "the burn minted by somebody else while our EVM nonce slot is still free: already minted, the reservation KEPT (ours may still be in a pool)",
    theirs.kind === "already-minted" && rec(n85)?.s === "sent" && kv.strings.get(DAY_MINTS) === "1" && base.sends.length === 1,
    `${js(theirs)} mints=${kv.strings.get(DAY_MINTS)}`,
  );
  base.latest = 8; // our slot went to another transaction of this key: ours can never land now
  base.pending = 8;
  const theirsDead = await bm.mintOnBase(TESTNET, burn(85), deps());
  check(
    "...once that slot is taken, ours is dead: already minted, and now the reservation goes back",
    theirsDead.kind === "already-minted" && rec(n85) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0",
    `${js(theirsDead)} mints=${kv.strings.get(DAY_MINTS)}`,
  );

  world();
  base.receiptAfter = 99; // ours is in the pool, unmined
  const n169 = nonceOf(msg({ nonce: 169 }));
  await bm.mintOnBase(TESTNET, burn(169), deps({ receiptPolls: 1 }));
  base.used.add(n169); // somebody else's mint lands first
  clockNow += 121_000;
  const racing = await bm.mintOnBase(TESTNET, burn(169), deps());
  check("ours still pending when somebody else's mint lands: the reservation stays with it", racing.kind === "already-minted" && rec(n169)?.s === "sent" && kv.strings.get(DAY_MINTS) === "1", js(racing));
  base.receiptAfter = 0;
  base.receiptStatus = 0; // ...and then ours lands too, and reverts
  const paidFor = await bm.mintOnBase(TESTNET, burn(169), deps());
  check(
    "...and when ours lands after all (a revert), the gas it burned is in the day's count",
    paidFor.kind === "reverted" && rec(n169)?.s === "reverted" && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString(),
    `${js(paidFor)} wei=${kv.strings.get(DAY_WEI)}`,
  );

  world();
  base.send = "unanswered"; // the node took it; the Worker never heard
  const n170 = nonceOf(msg({ nonce: 170 }));
  await bm.mintOnBase(TESTNET, burn(170), deps());
  base.pool.get(base.sends[0]!.hash)!.mined = true; // mined (a mint), on a node whose receipt call is failing
  base.pool.get(base.sends[0]!.hash)!.status = 1;
  base.used.add(n170);
  base.latest = 8;
  base.receiptFails = true;
  clockNow += 121_000;
  const blind = await bm.mintOnBase(TESTNET, burn(170), deps());
  check(
    "our transaction mined but the receipt call itself fails: nothing is decided (not 'somebody else minted'), the record and reservation stay",
    blind.kind === "submitted" && rec(n170)?.s === "sent" && kv.strings.get(DAY_MINTS) === "1",
    `${js(blind)} record=${js(rec(n170))}`,
  );
  base.receiptFails = false;
  const seen170 = await bm.mintOnBase(TESTNET, burn(170), deps());
  check(
    "...and once the receipt can be read it is the Worker's mint, at its real cost",
    seen170.kind === "minted" && rec(n170)?.s === "minted" && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString(),
    js(seen170),
  );

  world();
  base.receiptStatus = 0;
  const n86 = nonceOf(msg({ nonce: 86 }));
  const st86 = await attested(86);
  const rev = await bm.withWorkerMint(TESTNET, st86, deps());
  check("a receipt with status 0: workerMint reverted, the burn still attested (anyone may submit it)", rev.workerMint?.state === "reverted" && rev.state === "attested" && rev.message !== undefined);
  check("...the record reverted, the day charged the gas actually spent", rec(n86)?.s === "reverted" && kv.strings.get(DAY_WEI) === realCost().toString());
  const rev2 = await bm.mintOnBase(TESTNET, burn(86), deps());
  check("...and a later read does not try again (no gas burned in a loop)", rev2.kind === "reverted" && base.sends.length === 1);

  // Two requests, one record: each move is fenced on the record's bytes, so the day is settled (or given back) once.
  world();
  base.receiptAfter = 99;
  await bm.mintOnBase(TESTNET, burn(87), deps({ receiptPolls: 1 }));
  base.receiptAfter = 0;
  clockNow += 5_000;
  const pair = await Promise.all([bm.mintOnBase(TESTNET, burn(87), deps()), bm.mintOnBase(TESTNET, burn(87), deps())]);
  check(
    "two reads find one receipt at once: both say minted, the day is settled once to the real cost",
    pair.every((o) => o.kind === "minted") && base.sends.length === 1 && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString(),
    `${js(pair)} wei=${kv.strings.get(DAY_WEI)} cost=${realCost()}`,
  );

  world();
  base.receiptAfter = 1;
  let naps = 0;
  let wake!: () => void;
  const asleep = new Promise<void>((r) => {
    wake = r;
  });
  const nap = async (): Promise<void> => {
    naps++;
    if (naps === 2) await asleep;
  };
  const tick = () =>
    new Promise<void>((r) => {
      setTimeout(r, 1);
    });
  const sending = bm.mintOnBase(TESTNET, burn(88), deps({ sleep: nap, receiptPolls: 5 }));
  // Bounded: a sender that stops watching early must fail the check below, not hang the suite.
  for (let spins = 0; naps < 2 && spins < 5_000; spins++) await tick();
  const other88 = await bm.mintOnBase(TESTNET, burn(88), deps());
  wake();
  const own88 = await sending;
  check(
    "the request that sent it is still watching while another read settles it: both minted, settled once",
    own88.kind === "minted" && other88.kind === "minted" && base.sends.length === 1 && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString(),
    `${js(own88)} ${js(other88)} wei=${kv.strings.get(DAY_WEI)}`,
  );

  world();
  base.send = "lost";
  await bm.mintOnBase(TESTNET, burn(89), deps());
  base.latest = 8; // another transaction of this key took EVM nonce 7
  base.pending = 8;
  base.send = "ok";
  clockNow += 121_000;
  const five = await Promise.all([1, 2, 3, 4, 5].map(() => bm.mintOnBase(TESTNET, burn(89), deps())));
  check(
    "five reads find one dead transaction at once: its reservation goes back once, never below zero",
    five.every((o) => o.kind === "waiting" && o.reason === bm.MINT_WAIT.retry) && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0" && rec(nonceOf(msg({ nonce: 89 }))) === null,
    `${js(five.map((o) => o.kind))} mints=${kv.strings.get(DAY_MINTS)} wei=${kv.strings.get(DAY_WEI)}`,
  );
}

section("11. GET /cctp-burn/quote's workerMints");
{
  const one = bm.perMintMaxWei(cfg());
  const avail = async (setup: () => void | Promise<void>, now = CLOCK0): Promise<boolean> => {
    world();
    await setup();
    return bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now });
  };
  check("key set, store up, caps open, the pinned chain, a funded key: true", (await avail(() => {})) === true);
  check("a balance one wei short of 3 mints at the ceiling: false", (await avail(() => void (base.balance = one * 3n - 1n))) === false);
  check("a balance of exactly 3 mints at the ceiling: true", (await avail(() => void (base.balance = one * 3n))) === true);
  check("Base on another chain: false", (await avail(() => void (base.chainId = 8453))) === false);
  check("Base down: false", (await avail(() => void (base.down = true))) === false);
  {
    // The quote must not say yes while the Worker's own gas ceiling says no.
    world();
    base.baseFee = 2_000_000_000n; // twice the 1 gwei ceiling
    const offered = await bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 });
    const tried = await bm.mintOnBase(TESTNET, burn(58), deps());
    check(
      "a base fee above the Worker's gas ceiling: false, as a mint tried right now is refused for gas",
      offered === false && tried.kind === "waiting" && tried.reason === bm.MINT_WAIT.gas,
      `offered=${offered} ${js(tried)}`,
    );
    check("a base fee that leaves no room for the tip under the ceiling: false", (await avail(() => void (base.baseFee = 999_500_000n))) === false);
    check("a base fee and tip exactly at the ceiling: true", (await avail(() => void (base.baseFee = 999_000_000n))) === true);
    check(
      "the price is read in the SAME single Base request as the chain id and the balance",
      (await avail(() => {})) === true && base.requests === 1 && js(base.log[0]) === js(["eth_chainId", "eth_getBalance", "eth_getBlockByNumber", "eth_maxPriorityFeePerGas", "eth_call"]),
      js(base.log),
    );
    check("an L1 data fee bound above the most one mint may pay: false, as a mint tried now would wait for gas", (await avail(() => void (base.l1 = bm.MINT_L1_FEE_MAX_WEI + 1n))) === false);
    check("the L1 fee oracle not answering: assumed at the fallback, as a mint assumes it: true", (await avail(() => void (base.l1 = null))) === true);
  }
  check("today's mints at the cap: false", (await avail(() => void kv.strings.set(DAY_MINTS, "200"))) === false);
  check("today's ETH too close to the cap for one more mint: false", (await avail(() => void kv.strings.set(DAY_WEI, (50_000_000_000_000_000n - one + 1n).toString()))) === false);
  check("the store down: false", (await avail(() => void (kv.down = true))) === false);
  check("halted: false", (await withEnv({ SPONSOR_HALT: "1" }, () => avail(() => {}))) === false);
  check("no store: false", (await withEnv({ KV_REST_API_URL: undefined }, () => avail(() => {}))) === false);
  world();
  await bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 });
  const first = base.requests;
  await bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 + 4_000 });
  check("read once per isolate for 5 s: a second ask in that window costs nothing", base.requests === first && first === 1);
  await bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 + 6_000 });
  check("...and is read again after it", base.requests === 2);
  world();
  const q = await cctpBurnQuote("testnet", { workerMints: () => bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 }) });
  check("the quote carries workerMints: true, a boolean, beside forwardAllowed", q.workerMints === true && typeof q.forwardAllowed === "boolean");
  const q2 = await cctpBurnQuote("testnet", { workerMints: () => Promise.reject(new Error("boom")) });
  check("a failing workerMints read: false, and the quote still answers", q2.workerMints === false && q2.forwardFee?.med === "0.052276");
}

section("12. the sweep (POST /cctp-burn lists, the 15-minute run mints)");
{
  world();
  await bm.notePlainBurn("testnet", hashOf(90).toUpperCase(), CLOCK0);
  check("a relayed plain burn is listed for the sweep (lowercase hash, scored by time)", kv.zsets.get(PENDING_KEY)?.get(hashOf(90)) === CLOCK0);
  await bm.notePlainBurn("testnet", hashOf(90), CLOCK0 + 5);
  check("...once (a second note keeps the first time)", kv.zsets.get(PENDING_KEY)?.get(hashOf(90)) === CLOCK0);
  iris.set(hashOf(90), complete(msg({ nonce: 90 })));
  await bm.notePlainBurn("testnet", hashOf(91), CLOCK0);
  iris.set(hashOf(91), { messages: [{ message: "0x", attestation: "PENDING", status: "pending_confirmations" }] });
  await bm.notePlainBurn("testnet", hashOf(92), CLOCK0);
  iris.set(hashOf(92), complete(MSG_A, { forwardState: "CONFIRMED", forwardTxHash: OTHER_TX, destinationMintTxHash: OTHER_TX }));
  await bm.notePlainBurn("testnet", hashOf(93), CLOCK0 - 4 * 86_400_000);
  clockNow = CLOCK0 + 60_000;
  const report = await bm.runBaseMintSweep(TESTNET, { ...deps() });
  const left = [...(kv.zsets.get(PENDING_KEY)?.keys() ?? [])];
  check("the attested plain burn: minted by the sweep", report.minted === 1 && base.sends.length === 1 && rec(nonceOf(msg({ nonce: 90 })))?.s === "minted", js(report));
  check("forgotten: the minted one, the forwarded one, the one older than three days", report.forgotten === 3 && !left.includes(hashOf(90)) && !left.includes(hashOf(92)) && !left.includes(hashOf(93)), js(left));
  check("kept: the one Circle has not attested yet", left.length === 1 && left[0] === hashOf(91) && report.looked === 3);

  world();
  for (const n of [94, 95, 96]) {
    await bm.notePlainBurn("testnet", hashOf(n), CLOCK0 + n);
    iris.set(hashOf(n), complete(msg({ nonce: n })));
  }
  const r2 = await bm.runBaseMintSweep(TESTNET, { ...deps() });
  check("at most two mints per run: two sent, the third kept for the next run", r2.minted === 2 && base.sends.length === 2 && r2.stopped === "2 mints this run" && kv.zsets.get(PENDING_KEY)?.size === 1, js(r2));
  const r3 = await withEnv({ SPONSOR_HALT: "1" }, () => bm.runBaseMintSweep(TESTNET, { ...deps() }));
  check("halted: the sweep is skipped, nothing read", r3.skipped === "the sponsor is halted" && r3.looked === 0 && base.sends.length === 2);

  {
    // Listed when it was sent, landed later (the relay's 202): nothing to do at first, minted once it is attested.
    world();
    await bm.notePlainBurn("testnet", hashOf(98), CLOCK0);
    clockNow = CLOCK0 + 60_000;
    const early = await bm.runBaseMintSweep(TESTNET, { ...deps() });
    check("a burn Circle does not know yet stays listed", early.looked === 1 && early.forgotten === 0 && kv.zsets.get(PENDING_KEY)?.has(hashOf(98)) === true, js(early));
    iris.set(hashOf(98), complete(msg({ nonce: 98 })));
    const landed = await bm.runBaseMintSweep(TESTNET, { ...deps() });
    check("...and is minted once it landed and is attested", landed.minted === 1 && base.sends.length === 1 && !kv.zsets.get(PENDING_KEY)?.has(hashOf(98)), js(landed));
    // Listed when it was sent, and never a burn (it failed on the ledger, or was never included).
    await bm.notePlainBurn("testnet", hashOf(99), CLOCK0);
    clockNow = CLOCK0 + 86_400_000 + 60_000;
    const never = await bm.runBaseMintSweep(TESTNET, { ...deps({ stellarRpc: provRpc(undefined, "NOT_FOUND").server }) });
    check("a hash that never became a burn is forgotten after a day, with nothing sent", never.forgotten === 1 && base.sends.length === 1 && !kv.zsets.get(PENDING_KEY)?.has(hashOf(99)), js(never));
    // Without the minter key there is nobody to mint it, and nothing is listed.
    await withEnv({ CCTP_BASE_MINTER_KEY: undefined }, () => bm.notePlainBurn("testnet", hashOf(102), CLOCK0));
    check("nothing is listed without the minter key", !kv.zsets.get(PENDING_KEY)?.has(hashOf(102)));
  }

  {
    // KMS mode: the sweep names its live signer (worker.ts), so a listed burn is held to that key's
    // signature, as on the status route. It used to rest on the burn's hash alone.
    const kmsKey = Keypair.random();
    const KMS_MODE = { ...TESTNET, sponsorSecret: "" };
    const sweepOf = async (signedBy: Keypair): Promise<{ report: Awaited<ReturnType<typeof bm.runBaseMintSweep>>; listed: number }> => {
      world();
      const env = burnEnvelope({ signedBy, seq: 103 });
      iris.set(envHash(env), complete(msg({ nonce: 103 })));
      await bm.notePlainBurn("testnet", envHash(env), CLOCK0);
      const report = await bm.runBaseMintSweep(KMS_MODE, { ...deps({ stellarRpc: provRpc(env).server }), sponsorKeys: [kmsKey.publicKey()] });
      return { report, listed: kv.zsets.get(PENDING_KEY)?.size ?? 0 };
    };
    const ours = await sweepOf(kmsKey);
    check("KMS mode: a listed burn that the named signer's key relayed is minted by the sweep", ours.report.minted === 1 && base.sends.length === 1 && ours.listed === 0, js(ours));
    const strange = await sweepOf(mallory);
    check("...and one signed by another key is not: nothing sent, forgotten", strange.report.minted === 0 && base.sends.length === 0 && strange.listed === 0, js(strange));
  }

  world();
  const st97 = await bm.withWorkerMint(TESTNET, await attested(97), deps());
  await bm.notePlainBurn("testnet", hashOf(97), CLOCK0);
  const r4 = await bm.runBaseMintSweep(TESTNET, { ...deps() });
  check(
    "a burn the status read already minted: forgotten by the sweep, not counted as a mint, nothing sent again",
    st97.mintedBy === "worker" && r4.looked === 1 && r4.minted === 0 && r4.forgotten === 1 && base.sends.length === 1 && !kv.zsets.get(PENDING_KEY)?.size,
    js(r4),
  );

  // The looks take turns: burns that cannot be finished yet never hold up the ones listed behind them.
  const listed = (): string[] => [...(kv.zsets.get(PENDING_KEY)?.keys() ?? [])];
  world();
  for (let n = 110; n < 118; n++) {
    await bm.notePlainBurn("testnet", hashOf(n), CLOCK0 + n);
    iris.set(hashOf(n), PENDING_IRIS);
  }
  await bm.notePlainBurn("testnet", hashOf(118), CLOCK0 + 118);
  iris.set(hashOf(118), complete(msg({ nonce: 118 })));
  clockNow = CLOCK0 + 60_000;
  const t1 = await bm.runBaseMintSweep(TESTNET, { ...deps() });
  clockNow += 900_000;
  const t2 = await bm.runBaseMintSweep(TESTNET, { ...deps() });
  check(
    "eight burns Circle has not attested yet, listed first: the next run goes on after them and mints the ninth",
    t1.looked === bm.SWEEP_MAX_LOOKS && t1.minted === 0 && base.sends.length === 1 && t2.minted === 1 && !listed().includes(hashOf(118)) && listed().length === 8,
    `${js(t1)} ${js(t2)}`,
  );
  irisAsked = [];
  clockNow += 900_000;
  const t3 = await bm.runBaseMintSweep(TESTNET, { ...deps() });
  check("...and the run after that wraps around to the eight that are still waiting", t3.looked === 8 && new Set(irisAsked).size === 8 && !irisAsked.includes(hashOf(118)), js(irisAsked.map((h) => h.slice(-3))));

  world();
  for (let n = 120; n < 125; n++) {
    await bm.notePlainBurn("testnet", hashOf(n), CLOCK0 + n);
    iris.set(hashOf(n), complete(msg({ nonce: n })));
    base.blocked.add(nonceOf(msg({ nonce: n })));
  }
  await bm.notePlainBurn("testnet", hashOf(125), CLOCK0 + 125);
  iris.set(hashOf(125), complete(msg({ nonce: 125 })));
  clockNow = CLOCK0 + 60_000;
  const metered = (): Promise<Awaited<ReturnType<typeof bm.runBaseMintSweep>>> => withSubrequestMeter(() => bm.runBaseMintSweep(TESTNET, { ...deps() }), 45);
  const m1 = await metered();
  clockNow += 900_000;
  const m2 = await metered();
  check(
    "five burns Base refuses for now, listed first, under an invocation's 45 subrequests: the sixth is minted by the second run",
    m1.minted === 0 && m1.looked >= 1 && m2.minted === 1 && base.sends.length === 1 && base.sends[0]?.cctpNonce === nonceOf(msg({ nonce: 125 })) && !listed().includes(hashOf(125)),
    `${js(m1)} ${js(m2)}`,
  );

  world();
  base.receiptAfter = 1e9; // nothing is mined in this scenario
  for (const n of [130, 131]) {
    await bm.notePlainBurn("testnet", hashOf(n), CLOCK0 + n);
    iris.set(hashOf(n), complete(msg({ nonce: n })));
    await bm.mintOnBase(TESTNET, burn(n), deps({ receiptPolls: 1 }));
    clockNow += 91_000; // the unmined transaction's sender lock runs out
  }
  await bm.notePlainBurn("testnet", hashOf(132), CLOCK0 + 132);
  iris.set(hashOf(132), complete(msg({ nonce: 132 })));
  const stuck = await bm.runBaseMintSweep(TESTNET, { ...deps({ receiptPolls: 1 }) });
  const distinct = new Set(base.sends.map((s) => s.hash));
  check(
    "two transactions of earlier reads, still unmined, are followed up without using up the run: the third burn is sent in the same run",
    stuck.looked === 3 && stuck.stopped === undefined && distinct.size === 3 && base.sends.some((s) => s.cctpNonce === nonceOf(msg({ nonce: 132 }))) && rec(nonceOf(msg({ nonce: 132 })))?.s === "sent",
    `${js(stuck)} distinct=${distinct.size}`,
  );

  world();
  const pairOfBurns = [hashOf(140), hashOf(141)].sort();
  for (const h of pairOfBurns) {
    await bm.notePlainBurn("testnet", h, CLOCK0); // listed in the same millisecond
    iris.set(h, PENDING_IRIS);
  }
  clockNow = CLOCK0 + 60_000;
  const turns: string[] = [];
  for (let run = 0; run < 3; run++) {
    irisAsked = [];
    resetHaltCache(); // so each run spends the same two subrequests before its first look
    await withSubrequestMeter(() => bm.runBaseMintSweep(TESTNET, { ...deps() }), bm.SWEEP_SUBREQUESTS_PER_LOOK + 3); // room for exactly one look
    turns.push(irisAsked.join(","));
    clockNow += 900_000;
  }
  check(
    "with room for one look a run, two burns listed at the same instant take turns (the cursor names the burn, not just its time)",
    js(turns) === js([pairOfBurns[0], pairOfBurns[1], pairOfBurns[0]]),
    js(turns.map((t) => t.slice(-3))),
  );
}

section("13. the Worker routes and the cron");
{
  // The routes build their own service from the environment; the Stellar RPC is the fake one over HTTP.
  const ENV: Record<string, string> = {
    STELLAR_NETWORK: "testnet",
    SPONSOR_SECRET: sponsor.secret(),
    USDC_ISSUER: USDC_ISSUERS.testnet,
    RATE_CAP: "1000",
    ACCOUNT_RATE_CAP: "1000",
    KV_REST_API_URL: KV_URL,
    KV_REST_API_TOKEN: "t",
    CCTP_BASE_MINTER_KEY: MINTER_KEY,
    CCTP_BASE_RPC_URL: BASE_URL,
    SOROBAN_RPC_URL: STELLAR_RPC_URL,
    SOROBAN_RPC_FALLBACK_URL: "none",
  };
  for (const [k, v] of Object.entries(ENV)) process.env[k] = v;
  resetServiceCache();
  world();
  const worker = (await import("./worker.js")).default as {
    fetch(r: Request, env: Record<string, unknown>): Promise<Response>;
    scheduled(event: unknown, env: Record<string, unknown>, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void>;
  };
  const call = async (path: string) => {
    const res = await worker.fetch(new Request(`https://sponsor.test${path}`), ENV);
    return { status: res.status, json: (await res.json()) as Record<string, unknown> };
  };
  const plainBurnOnChain = (n: number) => {
    iris.set(hashOf(n), complete(msg({ nonce: n })));
    stellarTxs.set(hashOf(n), txOf(n).env);
  };

  let r = await call("/cctp-burn/quote");
  check("GET /cctp-burn/quote: 200 with workerMints true (a boolean)", r.status === 200 && r.json.workerMints === true, js(r.json).slice(0, 200));
  plainBurnOnChain(100);
  r = await call(`/cctp-burn/status?hash=${hashOf(100)}`);
  const tx = base.sends[0];
  check(
    "GET /cctp-burn/status on an attested plain burn: 200, minted, mintedBy worker, both links",
    r.status === 200 && r.json.state === "minted" && r.json.mintedBy === "worker" && tx !== undefined && r.json.mintTxHash === tx.hash && (r.json.links as { base?: string }).base === `${T.base.explorerTx}${tx.hash}`,
    js(r.json).slice(0, 300),
  );
  check("...the steps burned, attested, minted, and the transaction signed by the minter key", js(r.json.steps) === js({ burned: true, attested: true, minted: true }) && tx?.from.toLowerCase() === MINTER.toLowerCase());
  r = await call(`/cctp-burn/status?hash=${hashOf(100)}`);
  check("polled again: the same answer, nothing sent again", r.json.mintedBy === "worker" && base.sends.length === 1);

  const relayedElsewhere = burnEnvelope({ feeSource: mallory, seq: 101 });
  iris.set(envHash(relayedElsewhere), complete(msg({ nonce: 101 })));
  stellarTxs.set(envHash(relayedElsewhere), relayedElsewhere);
  r = await call(`/cctp-burn/status?hash=${envHash(relayedElsewhere)}`);
  check("a plain burn another fee payer relayed: attested, workerMint declined, nothing sent", r.json.state === "attested" && (r.json.workerMint as { state?: string }).state === "declined" && base.sends.length === 1);
  // The Stellar endpoint answers a real sponsor-relayed envelope for a stranger's hash: the hash does not match, declined.
  const strangers = envHash(burnEnvelope({ feeSource: mallory, seq: 106 }));
  iris.set(strangers, complete(msg({ nonce: 106 })));
  stellarTxs.set(strangers, txOf(100).env);
  r = await call(`/cctp-burn/status?hash=${strangers}`);
  check(
    "a Stellar endpoint that answers one of this sponsor's envelopes for a stranger's burn hash: declined, nothing sent",
    r.json.state === "attested" && (r.json.workerMint as { state?: string }).state === "declined" && base.sends.length === 1,
    js(r.json.workerMint),
  );

  plainBurnOnChain(102);
  await withEnv({ SPONSOR_HALT: "1" }, async () => {
    bm.__resetBaseMintForTests();
    const s = await call(`/cctp-burn/status?hash=${hashOf(102)}`);
    const q = await call("/cctp-burn/quote");
    check("halted: the status read stays up, says attested and paused, sends nothing", s.status === 200 && s.json.state === "attested" && (s.json.workerMint as { reason?: string }).reason === bm.MINT_WAIT.paused && base.sends.length === 1);
    check("halted: the quote says workerMints false", q.status === 200 && q.json.workerMints === false);
  });
  await withEnv({ CCTP_BASE_MINTER_KEY: undefined }, async () => {
    bm.__resetBaseMintForTests();
    const s = await call(`/cctp-burn/status?hash=${hashOf(102)}`);
    const q = await call("/cctp-burn/quote");
    check("no minter key: the status answer as before (attested, no workerMint)", s.json.state === "attested" && s.json.workerMint === undefined && base.sends.length === 1);
    check("no minter key: workerMints false", q.json.workerMints === false);
  });

  // The cron: the return-sweep trigger runs the Worker's mint sweep after the return sweep.
  bm.__resetBaseMintForTests();
  plainBurnOnChain(103);
  await bm.notePlainBurn("testnet", hashOf(103));
  clockNow = Date.now(); // the fake store's TTLs follow the test clock; the module reads the real one here
  const pendingWork: Promise<unknown>[] = [];
  const ctx = { waitUntil: (p: Promise<unknown>) => void pendingWork.push(p) };
  await worker.scheduled({ cron: TESTNET_SWEEP_CRON, scheduledTime: Date.UTC(2026, 11, 11, 10, 3) }, ENV, ctx);
  await Promise.allSettled(pendingWork);
  check("the 15-minute return-sweep trigger mints a listed plain burn", base.sends.length === 2 && base.sends[1]?.cctpNonce === nonceOf(msg({ nonce: 103 })), String(base.sends.length));
  check("...and takes it off the list", !kv.zsets.get(PENDING_KEY)?.has(hashOf(103)));
  plainBurnOnChain(104);
  await bm.notePlainBurn("testnet", hashOf(104));
  await withEnv({ SPONSOR_HALT: "1" }, async () => {
    await worker.scheduled({ cron: TESTNET_SWEEP_CRON, scheduledTime: Date.UTC(2026, 11, 11, 10, 18) }, ENV, ctx);
  });
  check("halted: the cron mints nothing and keeps the burn listed", base.sends.length === 2 && kv.zsets.get(PENDING_KEY)?.has(hashOf(104)) === true);

  const src = readFileSync(fileURLToPath(new URL("./worker.ts", import.meta.url)), "utf8");
  check(
    "worker.ts: POST /cctp-burn has a plain burn listed for the sweep as soon as it is sent (test-cctp-outbound.ts says when and which)",
    /relayCctpBurnHandler\(config, signer, \{ xdr: body\.xdr, sourcePublicKey: body\.sourcePublicKey \}, \{\s*onPlainBurnSent: \(hash\) => notePlainBurn\(config\.network, hash\),\s*\}\)/.test(src),
  );
  check(
    "worker.ts: the status route answers through withWorkerMint and names its live signer's key, the quote answers with workerMintsAvailable",
    /withWorkerMint\(config, status, \{ sponsorKeys: \[signer\.publicKey\(\)\] \}\)/.test(src) && /workerMints: \(\) => workerMintsAvailable\(config\)/.test(src),
  );
  check(
    "worker.ts: the sweep names its live signer's key as well, and nobody while the signer cannot be built",
    /const signerKey = await getServiceAsync\(\)\.then\(\s*\(svc\) => svc\.signer\.publicKey\(\),\s*\(\) => undefined,\s*\);[\s\S]{0,160}runBaseMintSweep\(config, signerKey \? \{ sponsorKeys: \[signerKey\] \} : \{\}\)/.test(src),
  );
  {
    // A claim screen that closes mid-request: the mint is the platform's to finish (ctx.waitUntil), not the connection's
    // (test-cancelled-request.ts cuts the connection in the real runtime).
    bm.__resetBaseMintForTests();
    plainBurnOnChain(105);
    const held: Promise<unknown>[] = [];
    const sendsBefore = base.sends.length;
    const asked = (worker.fetch as unknown as (r: Request, env: Record<string, unknown>, ctx: { waitUntil(p: Promise<unknown>): void }) => Promise<Response>)(
      new Request(`https://sponsor.test/cctp-burn/status?hash=${hashOf(105)}`),
      ENV,
      { waitUntil: (p) => void held.push(p) },
    );
    const heldAtOnce = held.length;
    const res = await asked;
    const body = (await res.json()) as Record<string, unknown>;
    check(
      "GET /cctp-burn/status: the request's whole work is held by ctx.waitUntil before anything is awaited, and it is the work that mints",
      heldAtOnce === 1 && res.status === 200 && body.mintedBy === "worker" && base.sends.length === sendsBefore + 1 && (await Promise.allSettled(held)).every((h) => h.status === "fulfilled"),
      `held=${heldAtOnce} ${js(body).slice(0, 160)}`,
    );
  }
  {
    // A signer outage in KMS mode: the read routes run on a stand-in service whose signer names no
    // key (worker.ts `degradedService`). The mint on Base needs no Stellar signature, so a burn this
    // sponsor relayed is still minted on the strength of its hash (as in the sweep), never called a
    // stranger's and remembered as one.
    const kmsKey = Keypair.random();
    const byKms = burnEnvelope({ signedBy: kmsKey, seq: 107 });
    iris.set(envHash(byKms), complete(msg({ nonce: 107 })));
    stellarTxs.set(envHash(byKms), byKms);
    const sendsBefore = base.sends.length;
    const outage = {
      KMS_KEY_ID: "arn:aws:kms:eu-central-1:000000000000:key/outage",
      SPONSOR_ACCOUNT_ID: sponsor.publicKey(),
      // No Region and no access pair: the signer cannot be built, and nothing is asked of KMS.
      KMS_REGION: undefined,
      AWS_REGION: undefined,
      AWS_ACCESS_KEY_ID: undefined,
      AWS_SECRET_ACCESS_KEY: undefined,
    };
    const said: string[] = [];
    const real = { error: console.error, warn: console.warn, log: console.log };
    let s: { status: number; json: Record<string, unknown> } | undefined;
    await withEnv(outage, async () => {
      resetServiceCache();
      bm.__resetBaseMintForTests();
      console.error = console.warn = console.log = (...a: unknown[]): void => void said.push(a.map(String).join(" "));
      try {
        s = await call(`/cctp-burn/status?hash=${envHash(byKms)}`);
      } finally {
        Object.assign(console, real);
      }
    });
    resetServiceCache();
    check(
      "a signer outage in KMS mode (the stand-in service names no key): the status read still mints a burn this sponsor relayed",
      said.some((l) => /the signer could not be built, read routes only/.test(l)) && s?.status === 200 && s.json.mintedBy === "worker" && base.sends.length === sendsBefore + 1,
      `${js(s?.json.workerMint)} mintedBy=${String(s?.json.mintedBy)} said=${js(said.map((l) => l.slice(0, 90)))}`,
    );
    check("...and no pause calls it a stranger's burn", !kv.strings.has(notNowKey(nonceOf(msg({ nonce: 107 })))));
  }
  check("the routes and the cron reached nothing but the fakes", outside.length === 0, outside.join(" "));
}

section("14. Base's endpoint turns the Worker away: the one behind it answers the read and takes the send");
{
  // Base's public endpoints count requests per address, and a Worker shares its address with others:
  // https://mainnet.base.org answered 28 of 30 requests from Cloudflare's network with this 429 on
  // 2026-12-14 (lib/failover.ts). Until then this module asked it alone, and the quote said "no mint".
  process.env.CCTP_BASE_RPC_URL = BASE_URL;
  process.env.CCTP_BASE_RPC_FALLBACK_URL = BASE_2_URL;
  const lines: string[] = [];
  const listening = async <X>(fn: () => Promise<X>): Promise<X> => {
    const real = { error: console.error, warn: console.warn, log: console.log };
    const hear = (...a: unknown[]): void => void lines.push(a.map(String).join(" "));
    console.error = console.warn = console.log = hear;
    __setFailoverForTests({ log: hear });
    try {
      return await fn();
    } finally {
      Object.assign(console, real);
    }
  };
  const READS = "eth_chainId,eth_getBlockByNumber";
  const SEND = "eth_sendRawTransaction";

  world();
  base.turnsAway.first = "all";
  const offered = await listening(() => bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 }));
  check(
    "the quote: the first endpoint answers 429, the second the same batch whole: workerMints true",
    offered === true && base.asked.first.length === 1 && base.asked.second.join(" ") === base.asked.first[0],
    js(base.asked),
  );

  world();
  base.turnsAway.first = "all";
  const n200 = nonceOf(msg({ nonce: 200 }));
  const through = await listening(() => bm.mintOnBase(TESTNET, burn(200), deps()));
  check(
    "a mint with the first endpoint turning everything away: read, sent and seen mined through the second, one transaction, the cost settled",
    through.kind === "minted" && base.sends.length === 1 && base.sends[0]!.cctpNonce === n200 && rec(n200)?.s === "minted" && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString(),
    `${js(through)} ${js(base.asked)}`,
  );
  check(
    "...and the first is asked once, then left alone while it cools down",
    base.asked.first.length === 1 && base.asked.first[0]!.startsWith(READS) && base.asked.second.length === 3 && base.asked.second[1] === SEND,
    js(base.asked),
  );
  clockNow += 10_001;
  await listening(() => bm.mintOnBase(TESTNET, burn(201), deps()));
  check("...for the ten seconds of a rate limit, and then asked first again", base.asked.first.length === 2, js(base.asked.first));

  world();
  base.turnsAway.first = "all";
  base.used.add(nonceOf(msg({ nonce: 202 })));
  iris.set(hashOf(202), complete(msg({ nonce: 202 })));
  const seen = await listening(() => readCctpBurnStatus("testnet", hashOf(202), { baseRpcUrl: baseRpcUrlFromEnv("testnet"), stellarRpc: prov.server }));
  check("the status read learns from the second endpoint that the burn is minted", seen.state === "minted" && base.asked.first.length === 1 && base.asked.second.join(" ") === "eth_call", `${seen.state} ${js(base.asked)}`);

  world();
  base.turnsAway.first = "sends";
  const n203 = nonceOf(msg({ nonce: 203 }));
  const resent = await listening(() => bm.mintOnBase(TESTNET, burn(203), deps()));
  check(
    "only the send turned away: the SAME signed bytes go to the second endpoint, one hash, one reservation",
    resent.kind === "minted" && base.sends.length === 1 && resent.txHash === base.sends[0]!.hash && base.asked.first.filter((m) => m === SEND).length === 1 && base.asked.second[0] === SEND && kv.strings.get(DAY_MINTS) === "1" && rec(n203)?.s === "minted",
    `${js(resent)} ${js(base.asked)}`,
  );

  // The limit counts calls, so a batch can cross it halfway: HTTP 200, some calls served, the others refused.
  world();
  base.turnsAway.first = "some";
  const half = await listening(() => bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 }));
  check(
    "the quote: one call of the batch refused inside a 200: the whole batch is asked of the second endpoint, workerMints true",
    half === true && base.asked.first.length === 1 && base.asked.second.join(" ") === base.asked.first[0],
    js(base.asked),
  );

  world();
  base.turnsAway.first = "some";
  const n208 = nonceOf(msg({ nonce: 208 }));
  const halfMint = await listening(() => bm.mintOnBase(TESTNET, burn(208), deps()));
  check(
    "a mint whose batch came back half refused: read again whole from the second, one transaction",
    halfMint.kind === "minted" && base.sends.length === 1 && rec(n208)?.s === "minted" && base.asked.first.length === 1 && base.asked.second[0] === base.asked.first[0],
    `${js(halfMint)} ${js(base.asked)}`,
  );

  world();
  base.turnsAway.first = "sends-in-a-200";
  const n209 = nonceOf(msg({ nonce: 209 }));
  const sentOn = await listening(() => bm.mintOnBase(TESTNET, burn(209), deps()));
  check(
    "a send refused inside a 200: the same signed bytes go to the second endpoint, one hash",
    sentOn.kind === "minted" && base.sends.length === 1 && sentOn.txHash === base.sends[0]!.hash && base.asked.first.filter((m) => m === SEND).length === 1 && base.asked.second[0] === SEND && rec(n209)?.s === "minted",
    `${js(sentOn)} ${js(base.asked)}`,
  );

  world();
  base.turnsAway = { first: "sends-in-a-200", second: "sends-in-a-200" };
  const n210 = nonceOf(msg({ nonce: 210 }));
  const sentNowhere = await listening(() => bm.mintOnBase(TESTNET, burn(210), deps()));
  check(
    "...refused like that by both: nothing is out there, the record and the reservation go back",
    sentNowhere.kind === "waiting" && sentNowhere.reason === bm.MINT_WAIT.refused && base.sends.length === 0 && rec(n210) === null && kv.strings.get(DAY_MINTS) === "0",
    `${js(sentNowhere)} ${js(base.asked)}`,
  );

  world();
  base.turnsAway = { first: "some", second: "some" };
  lines.length = 0;
  const halfEverywhere = await listening(() => bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 }));
  check(
    "both half refusing: workerMints false, and the log names the rate limit, not a missing answer",
    halfEverywhere === false && lines.some((l) => l === "[base-mint] the quote offers no mint by this Worker: Base turned calls away for its rate limit"),
    js(lines.filter((l) => l.includes("base-mint"))),
  );
  {
    const rows = (message: string, code = -32007): string => js([{ jsonrpc: "2.0", id: 1, result: "0x14a34" }, { jsonrpc: "2.0", id: 2, error: { code, message } }]);
    const said = "25/second request limit reached";
    check("a refusal inside a 200 is read from the words of a call's error, in a batch or alone", rateLimitIn(rows(said)) === said && rateLimitIn(js({ jsonrpc: "2.0", id: null, error: { code: -32016, message: "over rate limit" } })) === "over rate limit" && rateLimitIn(js({ error: "Too Many Requests" })) === "Too Many Requests");
    check(
      "a contract's revert, a gas limit, a result that merely holds the word, and a body that is no JSON are not",
      [rows("execution reverted: rate limit exceeded", 3), rows("intrinsic gas too low: gas limit 20000", -32000), rows("execution reverted: daily limit reached", -32000), js([{ id: 1, result: "rate limit" }]), "rate limit, please wait", ""].every((b) => rateLimitIn(b) === null),
    );
  }

  // One batch, two nodes: the count says our slot is taken, the receipt call "none yet". It was OUR mint.
  world();
  base.firstIsBehind = true;
  const n211 = nonceOf(msg({ nonce: 211 }));
  const unseen = await listening(() => bm.mintOnBase(TESTNET, burn(211), deps({ receiptPolls: 1 })));
  clockNow += 121_000;
  const seenAfter = await listening(() => bm.mintOnBase(TESTNET, burn(211), deps()));
  check(
    "an endpoint that is behind hides our receipt while our slot reads as taken: the second endpoint has it, so the mint is settled at its real cost, not written off",
    unseen.kind === "submitted" && seenAfter.kind === "minted" && rec(n211)?.s === "minted" && kv.strings.get(DAY_MINTS) === "1" && kv.strings.get(DAY_WEI) === realCost().toString() && base.sends.length === 1,
    `${js(unseen)} ${js(seenAfter)} mints=${kv.strings.get(DAY_MINTS)} wei=${kv.strings.get(DAY_WEI)} ${js(base.asked)}`,
  );

  world();
  base.send = "lost"; // our transaction never reached a node
  const n212 = nonceOf(msg({ nonce: 212 }));
  await listening(() => bm.mintOnBase(TESTNET, burn(212), deps()));
  base.latest = 8; // and another one took its slot
  base.pending = 8;
  clockNow += 121_000;
  base.asked.first.length = 0;
  base.asked.second.length = 0;
  const gone = await listening(() => bm.mintOnBase(TESTNET, burn(212), deps()));
  check(
    "a transaction is called dead only after every endpoint was asked for its receipt by itself",
    gone.kind === "waiting" && rec(n212) === null && kv.strings.get(DAY_MINTS) === "0" && base.asked.first.at(-1) === "eth_getTransactionReceipt" && base.asked.second.join(" ") === "eth_getTransactionReceipt",
    `${js(gone)} ${js(base.asked)}`,
  );

  world();
  base.send = "unanswered"; // the first endpoint's node takes it, and the connection drops
  const n204 = nonceOf(msg({ nonce: 204 }));
  const undecided = await listening(() => bm.mintOnBase(TESTNET, burn(204), deps()));
  check(
    "a send whose connection dropped may be out there: not sent to the second endpoint, the record stays sent",
    undecided.kind === "submitted" && base.sends.length === 1 && !base.asked.second.includes(SEND) && rec(n204)?.s === "sent",
    `${js(undecided)} ${js(base.asked)}`,
  );
  const followed = await listening(() => bm.mintOnBase(TESTNET, burn(204), deps()));
  check("...and the next read finds it mined, through the second endpoint while the first cools down", followed.kind === "minted" && base.sends.length === 1 && base.asked.second.length === 1, `${js(followed)} ${js(base.asked)}`);

  world();
  base.turnsAway = { first: "sends", second: "sends" };
  const n205 = nonceOf(msg({ nonce: 205 }));
  const refused = await listening(() => bm.mintOnBase(TESTNET, burn(205), deps()));
  check(
    "a send every endpoint turned away: nothing is out there, the record and the reservation go back",
    refused.kind === "waiting" && refused.reason === bm.MINT_WAIT.refused && base.sends.length === 0 && rec(n205) === null && kv.strings.get(DAY_MINTS) === "0" && kv.strings.get(DAY_WEI) === "0" && base.asked.first.includes(SEND) && base.asked.second.includes(SEND),
    `${js(refused)} ${js(base.asked)}`,
  );

  world();
  base.turnsAway = { first: "all", second: "all" };
  lines.length = 0;
  const blind = await listening(() => bm.mintOnBase(TESTNET, burn(206), deps()));
  check("every endpoint turning every read away: Base did not answer, nothing is signed", blind.kind === "waiting" && blind.reason === bm.MINT_WAIT.baseDown && base.sends.length === 0 && kv.strings.get(DAY_MINTS) === undefined, js(blind));
  clockNow += 10_001;
  const none = await listening(() => bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: clockNow }));
  check(
    "...the quote says workerMints false, and the log says that Base answered HTTP 429",
    none === false && lines.some((l) => l === "[base-mint] the quote offers no mint by this Worker: Base answered HTTP 429"),
    js(lines.filter((l) => l.includes("base-mint"))),
  );
  check("no log line carries an endpoint's path, where a provider's key sits", lines.length > 0 && !lines.some((l) => l.includes("SECOND-KEY")), String(lines.find((l) => l.includes("SECOND-KEY"))));

  world();
  base.balance = 1n;
  lines.length = 0;
  await listening(() => bm.workerMintsAvailable(TESTNET, { cfg: cfg(), now: CLOCK0 }));
  check("a minter short of ETH: the quote's log line names the address to top up", lines.some((l) => l.includes(`the minter ${MINTER} holds 1 wei`) && l.includes("top it up")), js(lines));

  world();
  lines.length = 0;
  await listening(() => bm.workerMintsAvailable(TESTNET, { cfg: cfg({ rpcUrl: "https://base.provider.test/v2/OWN-KEY" }), now: CLOCK0 }));
  outside.length = 0; // that endpoint is none of the fakes, and the error it ends in quotes its url
  check("an error that quotes the endpoint's url is logged without it", lines.some((l) => l.endsWith("Base did not answer: unexpected fetch the endpoint")) && !lines.some((l) => l.includes("OWN-KEY")), js(lines));

  world();
  base.turnsAway.first = "all";
  base.receiptAfter = 99;
  let spent = 0;
  const cramped = await listening(() =>
    withSubrequestMeter(async () => {
      const o = await bm.mintOnBase(TESTNET, burn(207), deps({ receiptPolls: 40 }));
      spent = (await import("./lib/subrequests.js")).subrequestsUsed();
      return o;
    }, bm.MINT_SUBREQUESTS + 1),
  );
  check(
    "with the least room a mint starts in, the detours included, it stays inside the budget and keeps its record",
    cramped.kind === "submitted" && spent <= bm.MINT_SUBREQUESTS + 1 && base.sends.length === 1 && rec(nonceOf(msg({ nonce: 207 })))?.s === "sent",
    `${js(cramped)} spent=${spent}`,
  );

  // Which endpoints stand behind which, as an operator sets them.
  await withEnv({ CCTP_BASE_RPC_URL: undefined, CCTP_BASE_RPC_FALLBACK_URL: undefined }, async () => {
    for (const network of ["testnet", "mainnet"] as const) {
      __resetFailoverForTests();
      const pinned = CCTP_OUT_PINS[network].base.rpcUrl;
      const list = endpointsFor(baseRpcUrlFromEnv(network));
      check(
        `${network}, nothing set: the pinned endpoint first, then the two behind it`,
        baseRpcUrlFromEnv(network) === pinned && list.length === 3 && list[0] === `${pinned}/` && BASE_FALLBACKS[pinned]!.every((f, i) => new URL(f).href === new URL(list[i + 1]!).href),
        js(list),
      );
    }
    check("every pinned Base endpoint has others behind it, and nothing else is in that table", js(Object.keys(BASE_FALLBACKS).sort()) === js([CCTP_OUT_PINS.mainnet.base.rpcUrl, CCTP_OUT_PINS.testnet.base.rpcUrl].sort()));
  });
  await withEnv({ CCTP_BASE_RPC_FALLBACK_URL: "none", CCTP_BASE_RPC_URL: undefined }, async () => {
    __resetFailoverForTests();
    check('CCTP_BASE_RPC_FALLBACK_URL="none": the pinned endpoint alone', endpointsFor(baseRpcUrlFromEnv("testnet")).length === 1);
  });
  await withEnv({ CCTP_BASE_RPC_URL: " https://base.provider.test/v2/OWN-KEY ", CCTP_BASE_RPC_FALLBACK_URL: undefined }, async () => {
    __resetFailoverForTests();
    const own = baseRpcUrlFromEnv("mainnet");
    check("an operator's own endpoint gets no public one behind it unless they name one", own === "https://base.provider.test/v2/OWN-KEY" && endpointsFor(own).length === 1, js(endpointsFor(own)));
  });
  const workerSrc = readFileSync(fileURLToPath(new URL("./worker.ts", import.meta.url)), "utf8");
  check("worker.ts: the status route reads Base through the same endpoints as the mint", /readCctpBurnStatus\(config\.network, hash, \{[^}]*baseRpcUrl: baseRpcUrlFromEnv\(config\.network\),/.test(workerSrc));
  check("nothing outside the fakes was reached", outside.length === 0, outside.join(" "));
}

section("15. who notices: the burns still owed, and the minter as the watchdog reads it");
{
  const listed = (): string[] => [...(kv.zsets.get(PENDING_KEY)?.keys() ?? [])];
  const owed = (): Record<string, number> => {
    purge(OWED_KEY);
    return Object.fromEntries(kv.zsets.get(OWED_KEY) ?? []);
  };
  const list = async (n: number, answer: unknown, at = CLOCK0): Promise<void> => {
    await bm.notePlainBurn("testnet", hashOf(n), at);
    if (answer !== null) iris.set(hashOf(n), answer);
  };
  const sweep = (over: Partial<BaseMintDeps> = {}) => bm.runBaseMintSweep(TESTNET, { ...deps(over) });

  // What the sweep writes down about a burn it could not finish.
  world();
  await list(300, PENDING_IRIS, CLOCK0); // on the ledger, not attested
  await list(301, complete(msg({ nonce: 301 })), CLOCK0 + 1); // attested, and Base says its mint would revert
  base.blocked.add(nonceOf(msg({ nonce: 301 })));
  await list(302, null, CLOCK0 + 2); // a hash nothing knows
  await list(303, complete(MSG_A, { forwardState: "PENDING" }), CLOCK0 + 3); // Circle's to mint, and not minted yet
  await list(304, complete(msg({ nonce: 304, finality: 1000 })), CLOCK0 + 4); // attested, and never the Worker's to mint
  clockNow = CLOCK0 + 60_000;
  const first = await sweep({ stellarRpc: provRpc(undefined, "NOT_FOUND").server });
  check(
    "owed: the burn not attested yet, the one refused for now and the one the Worker declines, each at the time it was listed",
    js(owed()) === js({ [hashOf(300)]: CLOCK0, [hashOf(301)]: CLOCK0 + 1, [hashOf(304)]: CLOCK0 + 4 }),
    `${js(owed())} ${js(first)}`,
  );
  check("not owed: a hash that nothing knows, and a burn Circle has yet to forward", !(hashOf(302) in owed()) && !(hashOf(303) in owed()));
  check("...and the forwarded one leaves the sweep's own list", !listed().includes(hashOf(303)) && listed().includes(hashOf(302)), js(listed()));
  check("a burn the Worker declines leaves the sweep's own list and stays owed", !listed().includes(hashOf(304)) && listed().includes(hashOf(300)) && listed().includes(hashOf(301)), js(listed()));
  check("the owed list lives seven days past its last change", kv.expires.get(OWED_KEY) === clockNow + 7 * 86_400_000);

  clockNow += 900_000;
  iris.set(hashOf(300), complete(msg({ nonce: 300 })));
  base.blocked.clear();
  const second = await sweep();
  check("minted by a later run: no longer owed", second.minted === 2 && js(owed()) === js({ [hashOf(304)]: CLOCK0 + 4 }), `${js(second)} ${js(owed())}`);

  await list(304, null, clockNow); // relayed again, or asked again: it is on the sweep's list a second time
  await sweep();
  check("listed a second time: owed since the first", owed()[hashOf(304)] === CLOCK0 + 4 && !listed().includes(hashOf(304)), js(owed()));

  world();
  await list(305, complete(msg({ nonce: 305 })));
  base.receiptStatus = 0;
  clockNow = CLOCK0 + 60_000;
  await sweep();
  check("a mint that reverted: the Worker does not try it again, and the burn stays owed", !listed().includes(hashOf(305)) && hashOf(305) in owed(), `${js(listed())} ${js(owed())}`);

  world();
  await list(306, PENDING_IRIS);
  clockNow = CLOCK0 + 60_000;
  await sweep();
  clockNow = CLOCK0 + 3 * 86_400_000 + 1_000;
  await sweep();
  check("too old for the sweep (three days): dropped from its list, still owed", listed().length === 0 && hashOf(306) in owed(), `${js(listed())} ${js(owed())}`);

  world();
  base.receiptAfter = 1e9; // sent, and not in a block yet
  await list(307, complete(msg({ nonce: 307 })));
  await sweep({ receiptPolls: 1 });
  check("a mint sent and not yet in a block: owed until it is", hashOf(307) in owed() && listed().includes(hashOf(307)));
  base.receiptAfter = 0;
  clockNow += 900_000;
  await sweep();
  check("...and not after", js(owed()) === "{}" && listed().length === 0, js(owed()));

  // What the watchdog reads.
  const read = (over: Partial<BaseMintConfig> = {}) => bm.readMinter(TESTNET, cfg(over), MINTER, clockNow);
  const put = (n: number, at: number): void => {
    const z = kv.zsets.get(OWED_KEY) ?? new Map<string, number>();
    z.set(hashOf(n), at);
    kv.zsets.set(OWED_KEY, z);
  };
  const needed = bm.perMintMaxWei(cfg()) * 3n;

  world();
  const well = await read();
  check("a funded key on the right chain: a mint could be made, what it holds, what it needs, nothing owed", js(well) === js({ why: null, balance: base.balance, unread: null, needed, owed: [] }), js(well));
  check("...read in one store request and one Base request", kv.requests === 1 && base.requests === 1, `kv=${kv.requests} base=${base.requests}`);

  world();
  clockNow = CLOCK0 + 10 * 86_400_000;
  put(310, clockNow - bm.OWED_AFTER_MS + 1);
  put(311, clockNow - bm.OWED_AFTER_MS);
  put(312, clockNow - 2 * bm.OWED_AFTER_MS);
  put(313, clockNow - 7 * 86_400_000 - 1);
  const window = await read();
  check("owed for an hour or more and for seven days at most, the oldest first", js(window.owed) === js([{ hash: hashOf(312), at: clockNow - 2 * bm.OWED_AFTER_MS }, { hash: hashOf(311), at: clockNow - bm.OWED_AFTER_MS }]), js(window.owed));
  for (let n = 320; n < 345; n++) put(n, clockNow - 3 * bm.OWED_AFTER_MS - n);
  check("at most twenty are read", (await read()).owed.length === bm.OWED_READ_MAX && bm.OWED_READ_MAX === 20);

  world();
  put(314, clockNow - 2 * bm.OWED_AFTER_MS);
  base.down = true;
  const dark = await read();
  check(
    "Base does not answer: the balance is unknown, worth asking again, and the owed burns are named all the same",
    dark.balance === null && dark.unread?.busy === true && dark.unread.why === "Base answered HTTP 503" && dark.why === "Base answered HTTP 503" && dark.owed.length === 1,
    js(dark),
  );
  base.down = false;
  base.omit = "eth_getBalance";
  const half = await read();
  check("Base leaves the balance out: unknown, worth asking again", half.balance === null && half.unread?.busy === true && half.owed.length === 1, js(half));
  base.omit = null;
  base.chainId = 8453;
  const other = await read();
  check("an endpoint on another chain: its balance is not the minter's, and asking again does not help", other.balance === null && other.unread?.busy === false && /on chain 8453, not 84532/.test(other.unread.why) && other.why === other.unread.why, js(other));

  world();
  put(315, clockNow - 2 * bm.OWED_AFTER_MS);
  kv.strings.set(haltKey("testnet"), "1");
  const paused = await read();
  check("halted: that is why no mint could be made, and the balance and the owed burns are read all the same", paused.why === "the sponsor is halted" && paused.balance === base.balance && paused.owed.length === 1, js(paused));
  kv.strings.delete(haltKey("testnet"));
  const byEnv = await withEnv({ SPONSOR_HALT: "1" }, () => read());
  check("...by the Worker's own variable too", byEnv.why === "the sponsor is halted" && byEnv.owed.length === 1, js(byEnv));

  world();
  kv.down = true;
  check("a store that does not answer: thrown, never read as nothing owed", await read().then(() => false, (e: Error) => /the mint store returned 500/.test(e.message)));
  check("no store: no mint, and nothing to read", js(await withEnv({ KV_REST_API_URL: undefined }, () => read())).includes("no store is configured"));
  check("nothing outside the fakes was reached by this section", outside.length === 0, outside.join(" "));
}

globalThis.fetch = realFetch;
console.log(`\n${failed === 0 ? "PASS" : "FAIL"} test-cctp-base-mint: ${passed}/${passed + failed}`);
if (failed > 0) process.exitCode = 1;
