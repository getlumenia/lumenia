/**
 * WATCHDOG TESTS, OFFLINE: every tripwire in lib/watchdog.ts driven against a fake Horizon, a fake
 * Soroban RPC, a fake Upstash store and a fake Resend, so the heartbeat, the auto-halt scope and
 * the namespaced kill switch are proven in CI with no network and no keys (SOW 2, D3 item f).
 *
 * The live smoke test (test-watchdog.ts, `test:watchdog`) still exists, is read-only, and still
 * needs testnet; this suite is the one the CI gate runs. What it pins:
 *   - the heartbeat stamp `watchdog:<net>:lastrun` is written at the end of EVERY scheduled run,
 *     including a run where every check threw, and `watchdog:<net>:lastfull` only when every check
 *     completed;
 *   - the sponsor halts ITSELF on exactly two conditions, a sponsor-sourced forbidden operation from
 *     the last day and a changed escrow wasm hash that a second read confirms, through
 *     `sponsor:halt:<net>` of the CONFIG's network (never the bare key, never the shell's network,
 *     never on float, capacity, state expiry, a governance event, an older operation, an
 *     unconfirmed read or a failed check), because a halt also blocks the exit routes;
 *   - halting and every store write are opt-in: a run without `autoHalt` and `heartbeat` (the
 *     smoke test, an operator's script) halts nothing, writes nothing and mails nothing;
 *   - a NEW halt (an operator deleted the key and the next run halted again) is mailed whatever the
 *     cooldown says, and a wasm halt's page says to pin the new hash BEFORE resuming;
 *   - the forbidden-operation scan reads the newest operations on a cold start, pages through a
 *     backlog, says when it is behind, and keeps its cursor short of a tripwire whose halt failed;
 *   - the governance scan does not skip the events past a full getEvents page;
 *   - the alert cooldown is per network and starts only once Resend has accepted the email;
 *   - a one-shot event alert (a governance event, a forbidden operation) is held only as a repeat of the SAME event;
 *   - the sponsor's channel accounts are held to the same allowlist, ten a run, inside the run's subrequests;
 *   - the escrow's balance moves by exactly what its events say (less is CRITICAL once a second reading agrees),
 *     and no link is paid more than was paid into it;
 *   - the Worker's own key on Base is watched where it is set: short of ETH pages, and so does a transfer that
 *     left Stellar an hour ago and has not been minted, while Base is down or the sponsor halted included;
 *   - the kill switch honours the env flag, the namespaced key and the legacy key, clears cleanly,
 *     and fails OPEN on a store error (decided and disclosed, not an accident);
 *   - the Worker's scheduled handler scans the sponsor ACCOUNT, not the signer, and stamps the heartbeat.
 *
 * The `[watchdog:page]` lines in the output are the watchdog's own console log of what it found.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:watchdog-offline
 */
import { readFileSync } from "node:fs";
import { Address, Asset, Keypair, Networks, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { makeConfig, USDC_ISSUERS } from "./lib/config.js";
import {
  AUTO_HALT_FAILED_TITLE,
  BLIND_GRACE_MS,
  AUTO_HALT_SKIPPED_TITLE,
  AUTO_HALT_TITLE,
  BASE_MINTER_INFO_TITLE,
  BASE_MINTER_KEY_TITLE,
  BASE_MINTER_LOW_TITLE,
  BASE_MINTS_OWED_TITLE,
  BOOKS_INFO_TITLE,
  BOOKS_OVERPAID_TITLE,
  BOOKS_SHORT_TITLE,
  BOOKS_UNCONFIRMED_TITLE,
  BOOKS_UNREADABLE_TITLE,
  CODE_MISSING_TITLE,
  EVENTS_MAX_CALLS,
  EVENTS_MISSED_TITLE,
  EVENTS_PAGE_SIZE,
  EVENTS_SCAN_BEHIND_TITLE,
  FORBIDDEN_OP_OLD_TITLE,
  OPS_MAX_PAGES,
  OPS_PAGE_SIZE,
  OPS_SCAN_BEHIND_TITLE,
  OWNER_ACCOUNT_MISSING_TITLE,
  OWNER_CHANGED_TITLE,
  OWNER_INFO_TITLE,
  OWNER_PIN_INVALID_TITLE,
  OWNER_SIGNERS_CHANGED_TITLE,
  OWNER_UNREAD_TITLE,
  RETURNS_INFO_TITLE,
  RETURNS_OVERDUE_AFTER_SECONDS,
  RETURNS_OVERDUE_TITLE,
  RETURNS_PARKED_HOLD_MS,
  RETURNS_PARKED_TITLE,
  RETURNS_WAIT_FOR_UPGRADE_TITLE,
  RETURN_SWEEP_STALE_AFTER_SECONDS,
  SPONSOR_ALLOWED_OPS,
  STATE_EXPIRY_TITLE,
  STORE_UNAVAILABLE_TITLE,
  TRIPWIRE_FORBIDDEN_OP,
  TRIPWIRE_WASM_CHANGED,
  WASM_INSTALLED_AS_ANNOUNCED,
  UPGRADE_PROPOSED_EVENT,
  LIMITS_PROPOSED_EVENT,
  LINK_ACCOUNT_TTL_SECONDS,
  USDC_BALANCE_INFO_TITLE,
  USDC_BALANCE_MISSING_TITLE,
  USDC_CLAWBACK_TITLE,
  USDC_FLAGS_UNREAD_TITLE,
  USDC_FROZEN_TITLE,
  WASM_CONFIRM_DELAY_MS,
  WASM_UNCONFIRMED_TITLE,
  alertingStatus,
  cooldownSlug,
  escrowBooksKey,
  eventsCursorLedger,
  forbiddenSponsorOp,
  isAutoHaltTripwire,
  lastFullRunKey,
  lastRunKey,
  linkAccountKey,
  markAlerted,
  ownerBaselineKey,
  resetWatchdogMemory,
  runWatchdog,
  sacBalanceOf,
  watchdogAge,
  watchdogLastRun,
  watchdogStamps,
  withoutRepeats,
  type Alert,
  type WatchdogOptions,
} from "./lib/watchdog.js";
import { baseMintKeys } from "./lib/cctp-base-mint.js";
import { CCTP_TESTNET_FORWARDER } from "./lib/cctp-relay.js";
import { __resetFailoverForTests } from "./lib/failover.js";
import { MONEY_EVENTS, keepBooks, linkOf, moneyMoved, parseBooks, unaccounted, writeBooks, type Books } from "./lib/escrow-books.js";
import { SWEEP_STOPPED_UNSUPPORTED, dueKey, parkedKey, sweepStampKey } from "./lib/return-index.js";
import { STORE_TIMEOUT_MS } from "./lib/store-fetch.js";
import { SUBREQUEST_BUDGET, withSubrequestMeter } from "./lib/subrequests.js";
import {
  HALT_KEY,
  clearHalt,
  haltKey,
  haltReasonKey,
  haltStatus,
  isHalted,
  resetHaltCache,
  setHalt,
  storeHaltIsSet,
} from "./lib/kill-switch.js";
import { feeDayKey } from "./lib/caps.js";
import { ownerMailKey } from "./lib/mail-budget.js";
import worker from "./worker.js";

let pass = 0,
  fail = 0;
const check = (n: string, ok: boolean, d = "") => {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${n}${d ? `  (${d})` : ""}`);
  ok ? pass++ : fail++;
};

const CONTRACT = "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3";
const WASM = "4b5780ebf4848913c4f1557df1468391e3c26f4106ef0ff23ec1e3caf79cb68b";
const OTHER_WASM = "ab".repeat(32);
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const sponsor = Keypair.random();
const stranger = Keypair.random();

const config = makeConfig({
  network: "testnet",
  sponsorSecret: sponsor.secret(),
  usdcIssuer: USDC_ISSUERS.testnet,
  lumendropContract: CONTRACT,
  horizonUrl: "https://horizon.fake",
  sorobanRpcUrl: "https://rpc.fake",
});
const mainnetConfig = makeConfig({
  network: "mainnet",
  sponsorSecret: sponsor.secret(),
  usdcIssuer: USDC_ISSUERS.mainnet,
  lumendropContract: CONTRACT,
  horizonUrl: "https://horizon.fake",
  sorobanRpcUrl: "https://rpc.fake",
});
const SPONSOR = sponsor.publicKey();
const OPS_CURSOR = `watchdog:ops:${SPONSOR}`;

/** A key for the Worker's own mints on Base, the address it has there, and three endpoints that know it. */
const BASE_KEY = `0x${"11".repeat(32)}`;
const BASE_ADDRESS = "0x19E7E376E7C213B7E7e7e46cc70A5dD086DAff2A";
const BASE_ENV = { CCTP_BASE_MINTER_KEY: BASE_KEY, CCTP_BASE_RPC_URL: "https://base.fake", CCTP_BASE_RPC_FALLBACK_URL: "https://base2.fake,https://base3.fake" };

/** What the Worker's scheduled handler passes, with the wasm confirmation pause shortened (its default is pinned in [25]). */
const WORKER: WatchdogOptions = { autoHalt: true, heartbeat: true, confirmDelayMs: 5 };

/* ------------------------------- the fake world ------------------------------- */

interface Op {
  type: string;
  source_account: string;
  transaction_hash: string;
  paging_token: string;
  created_at: string;
  /** The fields Horizon adds per type, as the allowlist reads them: starting_balance, function, parameters, asset_balance_changes. */
  [extra: string]: unknown;
}

interface World {
  xlm: string;
  sponsoring: number;
  /** Horizon answers the account without a native balance. */
  accountUnreadable: boolean;
  ops: Op[];
  /** Accounts with operations of their own (null: Horizon has no such account, a 404). Every other account reads `ops`. */
  opsOf: Map<string, Op[] | null>;
  /** `fromCall`: the node leaves the event out of every getEvents answer before that one (the first is 1). */
  events: Array<{ topic: string[]; ledger: number; txHash: string; value?: string; fromCall?: number; inSuccessfulContractCall?: boolean }>;
  runningWasm: string;
  /** Per-read answers for the escrow instance, used up in order; null = no instance entry on that read. */
  wasmReads: Array<string | null>;
  /** The escrow instance does not exist (archived, or a wrong id). */
  instanceMissing: boolean;
  latest: number;
  /** The first ledger whose events the RPC still keeps (a window of 120,960, seven days, as the public nodes have). */
  oldest: number;
  /** How many ledgers the node that answers getEvents is behind the one that names the newest. */
  eventsLag: number;
  /** getEvents answers without a cursor (a version of the RPC that names none). */
  eventsNoCursor: boolean;
  /** getEvents fails from this call on (the first is 1), with Cloudflare's throttle; null: never. */
  eventsFailFrom: number | null;
  instanceUntil: number;
  codeUntil: number;
  /** The RPC has no live entry for the escrow's code (archived). */
  codeMissing: boolean;
  /** The escrow's USDC balance entry on the SAC: its expiry, and whether the RPC has no live entry for it. */
  balanceUntil: number;
  balanceMissing: boolean;
  /**
   * Who controls the escrow: the owner its instance names (null = no Owner key, "odd" = an Owner key
   * holding something that is no address), and that owner's account entry (master weight, the low,
   * medium and high thresholds, the signers), which the RPC leaves out when `ownerAccountMissing`
   * and answers with another account's entry when `ownerAccountWrong`.
   */
  owner: string | null | "odd";
  ownerMaster: number;
  ownerThresholds: [number, number, number];
  ownerSigners: Array<[string, number]>;
  ownerAccountMissing: boolean;
  ownerAccountWrong: boolean;
  /** What that entry holds: the issuer's two flags on the escrow's balance, and a value of another shape altogether. */
  balanceAuthorized: boolean;
  balanceClawback: boolean;
  balanceOddShape: boolean;
  /** How much it holds, the ledger it last changed in, and how many ledgers the node that answers getLedgerEntries is behind. */
  balanceAmount: bigint;
  balanceSince: number;
  entriesLag: number;
  /**
   * Fail these upstreams: "horizon" a 502, "rpc" Cloudflare's throttle (429, "error code: 1015"), "kv" a
   * 500 for every store request, "kv-throw" a store that cannot be reached at all (fetch rejects).
   * Answers about the request, never busy: "horizon-404" (no such account), "rpc-answer" (a JSON-RPC
   * error object), "rpc-refused" (a 403 firewall block). "kv-set": the store reads, and refuses every
   * plain /set/. "resend": the mail provider cannot be reached. "base": every Base endpoint turns the
   * Worker away as the public ones did on 2026-12-14 (429, "25/second request limit reached").
   */
  down: Set<"horizon" | "horizon-404" | "rpc" | "rpc-answer" | "rpc-refused" | "kv" | "kv-throw" | "kv-set" | "resend" | "base">;
  /** Base as the minter's reading sees it: what the key holds (wei), the chain the endpoint is on, the base fee. */
  baseWei: bigint;
  baseChain: number;
  baseFee: bigint;
  /** The Retry-After header the RPC throttle sends, or null for none. */
  retryAfter: string | null;
  /** The fee counter the caps module keeps, in stroops. */
  feeSpent: bigint | null;
  /** Every SET inside a store pipeline fails (a store refusing the halt write); plain /set/ still works. */
  pipelineSetFails: boolean;
  /** The same for matching keys only (a store that refuses one write while the rest works). */
  setFails: RegExp | null;
  /** Reads of matching keys fail, plain or in a pipeline (a store that fails one read while the rest works). */
  getFails: RegExp | null;
  /** Pipelines that start with a GET answer this many ms late (a read still in flight). */
  readDelayMs: number;
  /** Pipelines that start with a GET never answer until the caller aborts them (a hung read). */
  readHangs: boolean;
  /** Pipelines that start with a SET never answer until the caller aborts them (a hung halt write). */
  writeHangs: boolean;
  /** The status Resend answers with. */
  resendStatus: number;
  /** The store answers every sorted-set read of the return index with an error (the rest of the store works). */
  returnIndexFails: boolean;
}

/** The escrow's owner in the fake world and its two co-signers: a two-of-three, as both live escrows have. */
const ownerKey = (seed: number): string => Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed)).publicKey();
const OWNER = ownerKey(201);
const OWNER_SIGNER_A = ownerKey(202);
const OWNER_SIGNER_B = ownerKey(203);
const OWNER_LINE = `v1 owner=${OWNER} master=1 thresholds=2/2/2 signers=${[OWNER_SIGNER_A, OWNER_SIGNER_B].sort().map((k) => `${k}:1`).join(",")}`;

const world: World = {
  xlm: "100.0000000",
  sponsoring: 10,
  accountUnreadable: false,
  ops: [],
  opsOf: new Map(),
  events: [],
  runningWasm: WASM,
  wasmReads: [],
  instanceMissing: false,
  latest: 1_000_000,
  oldest: 1_000_000 - 120_959,
  eventsLag: 0,
  eventsNoCursor: false,
  eventsFailFrom: null,
  instanceUntil: 1_000_000 + 1_000_000,
  codeUntil: 1_000_000 + 1_000_000,
  codeMissing: false,
  balanceUntil: 1_000_000 + 1_000_000,
  balanceMissing: false,
  owner: OWNER,
  ownerMaster: 1,
  ownerThresholds: [2, 2, 2],
  ownerSigners: [
    [OWNER_SIGNER_A, 1],
    [OWNER_SIGNER_B, 1],
  ],
  ownerAccountMissing: false,
  ownerAccountWrong: false,
  balanceAuthorized: true,
  balanceClawback: false,
  balanceOddShape: false,
  balanceAmount: 15_000_000n,
  balanceSince: 400_000,
  entriesLag: 0,
  down: new Set(),
  baseWei: 4_900_000_000_000_000n,
  baseChain: 84532,
  baseFee: 5_000_000n,
  retryAfter: null,
  feeSpent: 0n,
  pipelineSetFails: false,
  setFails: null,
  getFails: null,
  readDelayMs: 0,
  readHangs: false,
  writeHangs: false,
  resendStatus: 200,
  returnIndexFails: false,
};

const kv = new Map<string, string>();
/** The seconds each key was last written to live for, when a SET in a pipeline named any. */
const livesFor = new Map<string, number>();
/** The store's sorted sets (the return index): key -> member -> score. Only the reads the watchdog makes are faked. */
const zsets = new Map<string, Map<string, number>>();
/** A score bound as the store reads it: a number, or -inf / +inf. */
const zBound = (raw: string | undefined): number => (raw === "-inf" ? Number.NEGATIVE_INFINITY : raw === "+inf" ? Number.POSITIVE_INFINITY : Number(raw));
/** How many pipelines reached the store (the halt read's one-read-per-burst rule counts them). */
let storePipelines = 0;
const resend: Array<{ subject: string; text: string }> = [];
/** Every Horizon URL requested, and the operations URLs on their own. */
const horizonRequests: string[] = [];
const opsRequests: string[] = [];
/** When each read of the escrow instance happened (ms). */
const instanceReads: number[] = [];
/** Every account entry the run asked the RPC for. */
const accountReads: string[] = [];
/** Every request the run made, in order, as a short label (the early-halt section reads the order). */
const trace: string[] = [];
/** Each reason a halt write carried, in order. */
const haltReasons: string[] = [];
/** Whether the halt key was already set when the run's first Soroban RPC request left. */
let haltedAtFirstRpc: boolean | null = null;
/** Every Soroban RPC request, answered or not. */
let rpcRequests = 0;
/** Where each getEvents call asked to start: a ledger, or the cursor it was given. */
const eventsAsked: Array<number | string> = [];
/** Every request of any kind, answered or not: what a run spends of the Worker's subrequests. */
let requests = 0;
/** The addresses whose balance Base was asked for, one per batch, and the endpoints asked, served or not. */
const baseBalanceOf: string[] = [];
const baseAsked: string[] = [];

function instanceEntryXdr(hashHex: string): string {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: Address.fromString(CONTRACT).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.from(hashHex, "hex")),
          // As OpenZeppelin's Ownable stores it: the one-symbol vector ["Owner"] holding the owner's address.
          storage:
            world.owner === null
              ? null
              : [
                  new xdr.ScMapEntry({
                    key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Owner")]),
                    val: world.owner === "odd" ? nativeToScVal(7, { type: "u32" }) : Address.fromString(world.owner).toScVal(),
                  }),
                ],
        }),
      ),
    }),
  ).toXDR("base64");
}

/** An account entry as the RPC returns it, with the world's master weight, thresholds and signers. */
function accountEntryXdr(accountId: string): string {
  return xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(accountId)),
      balance: xdr.Int64.fromString("1000000000"),
      seqNum: xdr.Int64.fromString("42"),
      numSubEntries: world.ownerSigners.length,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: Buffer.from([world.ownerMaster, ...world.ownerThresholds]),
      signers: world.ownerSigners.map(
        ([key, weight]) => new xdr.Signer({ key: xdr.SignerKey.signerKeyTypeEd25519(StrKey.decodeEd25519PublicKey(key)), weight }),
      ),
      ext: new xdr.AccountEntryExt(0),
    }),
  ).toXDR("base64");
}

const topic = (name: string) => nativeToScVal(name, { type: "symbol" }).toXDR("base64");

/** The escrow's USDC balance entry as the RPC returns it: contract data on the SAC, holding the amount. */
function balanceEntryXdr(sac: string): string {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: Address.fromString(sac).toScAddress(),
      key: xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(CONTRACT).toScVal()]),
      durability: xdr.ContractDataDurability.persistent(),
      val: world.balanceOddShape
        ? nativeToScVal(world.balanceAmount, { type: "i128" }) // a bare amount: not the map the host writes
        : xdr.ScVal.scvMap([
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("amount"), val: nativeToScVal(world.balanceAmount, { type: "i128" }) }),
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("authorized"), val: xdr.ScVal.scvBool(world.balanceAuthorized) }),
            new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("clawback"), val: xdr.ScVal.scvBool(world.balanceClawback) }),
          ]),
    }),
  ).toXDR("base64");
}

/**
 * One Horizon operation record; `ageMs` sets its created_at relative to the real clock, `extra` adds
 * the per-type fields Horizon carries (a create_account's starting_balance, an invoke_host_function's
 * function, parameters and asset_balance_changes).
 */
function op(type: string, source: string, token: number, ageMs = 60_000, extra: Record<string, unknown> = {}): Op {
  return {
    type,
    source_account: source,
    transaction_hash: token.toString(16).padStart(64, "0"),
    paging_token: String(token),
    created_at: new Date(Date.now() - ageMs).toISOString(),
    // The shapes the sponsor really sources carry these fields on Horizon; a bare create_account is a 0-XLM one.
    ...(type === "create_account" ? { starting_balance: "0.0000000" } : {}),
    ...extra,
  };
}

/** A Horizon invoke_host_function record's type-specific fields: a call of `fn` on `contract`, with its balance changes. */
function invoke(
  contract: string,
  fn = "claim",
  changes: Array<{ from: string; to: string; amount: string; asset_code?: string; asset_type?: string }> = [],
): Record<string, unknown> {
  return {
    function: "HostFunctionTypeHostFunctionTypeInvokeContract",
    parameters: [
      { type: "Address", value: Address.fromString(contract).toScVal().toXDR("base64") },
      { type: "Sym", value: nativeToScVal(fn, { type: "symbol" }).toXDR("base64") },
    ],
    asset_balance_changes: changes.map((c) => ({ type: "transfer", asset_type: c.asset_type ?? "credit_alphanum4", ...c })),
  };
}

function json(body: unknown, status = 200): Response {
  return { ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) } as unknown as Response;
}
function text(body: string, status = 500, headers: Record<string, string> = {}): Response {
  return {
    ok: status < 400,
    status,
    headers: { get: (name: string) => headers[name.toLowerCase()] ?? null },
    json: async () => JSON.parse(body),
    text: async () => body,
  } as unknown as Response;
}

/** Routes every fetch the watchdog, the caps reader and the kill switch make. */
async function fakeFetch(url: string | URL, init?: { method?: string; body?: string }): Promise<Response> {
  const u = String(url);
  requests++;

  if (u.startsWith("https://horizon.fake/")) {
    horizonRequests.push(u);
    trace.push(/\/operations\?/.test(u) ? "horizon:ops" : "horizon:account");
    if (world.down.has("horizon")) return text("error code: 502", 502);
    if (world.down.has("horizon-404")) return json({ title: "Resource Missing", status: 404 }, 404);
    if (/\/operations\?/.test(u)) {
      opsRequests.push(u);
      const own = world.opsOf.get(u.split("/")[4]!);
      if (own === null) return json({ title: "Resource Missing", status: 404 }, 404);
      // Horizon's paging: asc returns the records AFTER the cursor, desc the records BEFORE it
      // (newest first without one), at most `limit` of them.
      const q = new URL(u).searchParams;
      const limit = Number(q.get("limit") ?? "10");
      const cursor = q.get("cursor");
      const sorted = [...(own ?? world.ops)].sort((a, b) => Number(a.paging_token) - Number(b.paging_token));
      const records =
        q.get("order") === "desc"
          ? sorted.filter((o) => !cursor || Number(o.paging_token) < Number(cursor)).reverse().slice(0, limit)
          : sorted.filter((o) => !cursor || Number(o.paging_token) > Number(cursor)).slice(0, limit);
      return json({ _embedded: { records } });
    }
    return json({
      balances: world.accountUnreadable ? [] : [{ asset_type: "native", balance: world.xlm }],
      subentry_count: 0,
      num_sponsoring: world.sponsoring,
    });
  }

  if (u.startsWith("https://rpc.fake")) {
    rpcRequests++;
    if (haltedAtFirstRpc === null) haltedAtFirstRpc = kv.get(haltKey("testnet")) === "1";
    // How the public RPC's Cloudflare front answered on 2026-10-10.
    if (world.down.has("rpc")) return text("error code: 1015", 429, world.retryAfter === null ? {} : { "retry-after": world.retryAfter });
    if (world.down.has("rpc-refused")) return text("error code: 1020", 403);
    // A considered JSON-RPC answer (not a busy source): the RPC refused the request itself.
    if (world.down.has("rpc-answer")) return json({ jsonrpc: "2.0", id: 1, error: { message: "startLedger must be within the ledger range" } });
    const req = JSON.parse(String(init?.body ?? "{}")) as {
      method: string;
      params?: { keys?: string[]; startLedger?: number; pagination?: { limit?: number; cursor?: string } };
    };
    /* Which entry a getLedgerEntries asks for: the escrow instance, the wasm code, or the escrow's USDC
     * balance entry on the SAC (contract data too, but its key is the ["Balance", escrow] vector). */
    const kindOf = (b64: string): "instance" | "code" | "balance" | "account" => {
      const key = xdr.LedgerKey.fromXDR(b64, "base64");
      if (key.switch().name === "account") return "account";
      if (key.switch().name !== "contractData") return "code";
      return key.contractData().key().switch().name === "scvLedgerKeyContractInstance" ? "instance" : "balance";
    };
    const firstKey = req.params?.keys?.[0];
    trace.push(req.method === "getLedgerEntries" && firstKey ? `rpc:getLedgerEntries:${kindOf(firstKey)}` : `rpc:${req.method}`);
    if (req.method === "getLatestLedger") return json({ jsonrpc: "2.0", id: 1, result: { sequence: world.latest } });
    if (req.method === "getHealth") return json({ jsonrpc: "2.0", id: 1, result: { status: "healthy", latestLedger: world.latest, oldestLedger: world.oldest, ledgerRetentionWindow: 120_960 } });
    if (req.method === "getEvents") {
      /* As stellar-rpc answers (read live on both networks, 2026-12-14): ascending, from startLedger or
       * from just past the cursor, at most `limit` events and never more than 10,000 ledgers in one
       * call; a start outside the window is refused. The cursor is the last event of a full page and
       * the end of the ledgers looked through otherwise: the ledger in its high 32 bits, here with the
       * event's place in `world.events` below it. */
      const { cursor, limit = 100 } = req.params?.pagination ?? {};
      eventsAsked.push(cursor ?? req.params?.startLedger ?? Number.NaN);
      if (world.eventsFailFrom !== null && eventsAsked.length >= world.eventsFailFrom) return text("error code: 1015", 429);
      const tip = world.latest - world.eventsLag;
      const at = cursor === undefined ? null : BigInt(cursor.split("-")[0]!);
      const start = at === null ? (req.params?.startLedger ?? 0) : Number(at >> 32n);
      if (start < world.oldest || start > tip) {
        return json({ jsonrpc: "2.0", id: 1, error: { code: -32600, message: `startLedger must be within the ledger range: ${world.oldest} - ${tip}` } });
      }
      const end = Math.min(start + 10_000, tip + 1); // exclusive
      const place = (ledger: number, i: number): bigint => (BigInt(ledger) << 32n) | (BigInt(i) << 12n);
      const found = world.events
        .map((e, i) => ({ e, at: place(e.ledger, i) }))
        .filter((x) => x.e.ledger >= start && x.e.ledger < end && (at === null || x.at > at) && (x.e.fromCall ?? 1) <= eventsAsked.length)
        .slice(0, limit);
      const full = found.length === limit;
      return json({
        jsonrpc: "2.0",
        id: 1,
        result: {
          events: found.map((x) => x.e),
          latestLedger: tip,
          ...(world.eventsNoCursor ? {} : { cursor: `${full ? found[limit - 1]!.at : place(end - 1, 0xfffff)}-0000000001` }),
        },
      });
    }
    if (req.method === "getLedgerEntries") {
      // The real RPC echoes each entry's key and leaves out the entries it has no live copy of.
      const entries = (req.params?.keys ?? []).flatMap((k) => {
        const kind = kindOf(k);
        if (kind === "instance") {
          instanceReads.push(Date.now());
          const hex = world.wasmReads.length > 0 ? world.wasmReads.shift()! : world.instanceMissing ? null : world.runningWasm;
          return hex === null ? [] : [{ key: k, xdr: instanceEntryXdr(hex), liveUntilLedgerSeq: world.instanceUntil }];
        }
        if (kind === "balance") {
          const sac = Address.fromScAddress(xdr.LedgerKey.fromXDR(k, "base64").contractData().contract()).toString();
          return world.balanceMissing ? [] : [{ key: k, xdr: balanceEntryXdr(sac), liveUntilLedgerSeq: world.balanceUntil, lastModifiedLedgerSeq: world.balanceSince }];
        }
        if (kind === "account") {
          // An account entry has no expiry. The asked account, or (a misbehaving RPC) somebody else's.
          const asked = StrKey.encodeEd25519PublicKey(xdr.LedgerKey.fromXDR(k, "base64").account().accountId().ed25519());
          accountReads.push(asked);
          return world.ownerAccountMissing ? [] : [{ key: k, xdr: accountEntryXdr(world.ownerAccountWrong ? OWNER_SIGNER_A : asked) }];
        }
        return world.codeMissing ? [] : [{ key: k, xdr: "AAAA", liveUntilLedgerSeq: world.codeUntil }];
      });
      return json({ jsonrpc: "2.0", id: 1, result: { latestLedger: world.latest - world.entriesLag, entries } });
    }
    return json({ jsonrpc: "2.0", id: 1, error: { message: `unknown method ${req.method}` } });
  }

  if (u.startsWith("https://fake-kv.test/")) {
    if (world.down.has("kv")) return text("store down", 500);
    if (world.down.has("kv-throw")) throw new Error("fetch failed: ECONNREFUSED");
    const path = u.slice("https://fake-kv.test".length);
    if (path === "/pipeline") {
      const cmds = JSON.parse(String(init?.body ?? "[]")) as string[][];
      storePipelines++;
      trace.push(`kv:pipeline ${cmds.map(([op, key]) => `${op} ${key}`).join(", ")}`);
      for (const [op, key, value] of cmds) if (op === "SET" && key === haltReasonKey("testnet")) haltReasons.push(String(value));
      if ((cmds[0]?.[0] === "GET" && world.readHangs) || (cmds[0]?.[0] === "SET" && world.writeHangs)) {
        // Settles only when the caller's deadline aborts it, with the reason `fetch` would give (a TimeoutError).
        const signal = (init as { signal?: AbortSignal } | undefined)?.signal;
        await new Promise((_, reject) => signal?.addEventListener("abort", () => reject(signal.reason ?? new Error("aborted"))));
      }
      if (cmds[0]?.[0] === "GET" && world.readDelayMs > 0) await new Promise((r) => setTimeout(r, world.readDelayMs));
      return json(
        cmds.map(([op, key, value, ex, seconds]) => {
          if (op === "GET") return world.getFails?.test(key!) ? { error: "ERR the key could not be read" } : { result: kv.has(key!) ? kv.get(key!) : null };
          if (op === "SET") {
            if (world.pipelineSetFails || world.setFails?.test(key!)) return { error: "READONLY You can't write against a read only replica." };
            kv.set(key!, String(value));
            if (ex === "EX") livesFor.set(key!, Number(seconds));
            return { result: "OK" };
          }
          if (op === "DEL") return { result: kv.delete(key!) ? 1 : 0 };
          if (op === "MGET") return { result: cmds.find((c) => c[0] === "MGET" && c[1] === key)!.slice(1).map((k) => kv.get(k) ?? null) };
          if (op === "INCRBY") {
            const next = BigInt(kv.get(key!) ?? "0") + BigInt(value!);
            kv.set(key!, next.toString());
            return { result: next.toString() };
          }
          if (op === "EXPIRE") return { result: 1 };
          if (world.returnIndexFails && (op === "ZCARD" || op === "ZCOUNT" || op === "ZRANGEBYSCORE")) return { error: "ERR the sorted set could not be read" };
          const set = zsets.get(key!) ?? new Map<string, number>();
          if (op === "ZCARD") return { result: set.size };
          if (op === "ZCOUNT") {
            const [, , min, max] = cmds.find((c) => c[0] === op && c[1] === key)!;
            return { result: [...set.values()].filter((score) => score >= zBound(min) && score <= zBound(max)).length };
          }
          if (op === "ZRANGEBYSCORE") {
            // ZRANGEBYSCORE key min max WITHSCORES LIMIT offset count, as the Upstash REST API answers it: a flat list.
            const [, , min, max, , , offset, count] = cmds.find((c) => c[0] === op && c[1] === key)!;
            return {
              result: [...set.entries()]
                .filter(([, score]) => score >= zBound(min) && score <= zBound(max))
                .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]))
                .slice(Number(offset), Number(offset) + Number(count))
                .flatMap(([member, score]) => [member, String(score)]),
            };
          }
          throw new Error(`fake kv: unexpected command ${op}`);
        }),
      );
    }
    const get = path.match(/^\/get\/(.+)$/);
    if (get) {
      const key = decodeURIComponent(get[1]!);
      trace.push(`kv:get ${key}`);
      if (world.getFails?.test(key)) return text("store blip", 500);
      if (key === feeDayKey(Date.now())) {
        // `null` in the world means "the store cannot answer for this key", not "zero".
        if (world.feeSpent === null) return text("store down", 500);
        return json({ result: world.feeSpent.toString() });
      }
      return json({ result: kv.has(key) ? kv.get(key) : null });
    }
    const set = path.match(/^\/set\/([^/]+)\/(.*)$/);
    if (set) {
      trace.push(`kv:set ${decodeURIComponent(set[1]!)}`);
      if (world.down.has("kv-set")) return json({ error: "OOM command not allowed when used memory > 'maxmemory'." }, 400);
      kv.set(decodeURIComponent(set[1]!), decodeURIComponent(set[2]!));
      return json({ result: "OK" });
    }
    throw new Error(`fake kv: unexpected path ${path}`);
  }

  if (u.startsWith("https://base.fake") || u.startsWith("https://base2.fake") || u.startsWith("https://base3.fake")) {
    trace.push("base");
    baseAsked.push(new URL(u).host);
    // Real Responses: the reader takes the body's bytes to see whether calls were refused inside a 200.
    const say = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (world.down.has("base")) return say({ code: -32007, message: "25/second request limit reached" }, 429);
    const hex = (n: bigint | number): string => `0x${BigInt(n).toString(16)}`;
    const calls = JSON.parse(String(init?.body ?? "[]")) as Array<{ id: number; method: string; params: unknown[] }>;
    return say(
      calls.map(({ id, method, params }) => {
        if (method === "eth_getBalance") baseBalanceOf.push(String(params[0]));
        const result =
          method === "eth_chainId" ? hex(world.baseChain)
          : method === "eth_getBalance" ? hex(world.baseWei)
          : method === "eth_getBlockByNumber" ? { number: "0x10", baseFeePerGas: hex(world.baseFee) }
          : method === "eth_maxPriorityFeePerGas" ? hex(1_000_000n)
          : hex(6_200_000_000n); // the L1 fee oracle
        return { jsonrpc: "2.0", id, result };
      }),
    );
  }

  if (u.startsWith("https://near.fake")) return json({ jsonrpc: "2.0", id: 1, result: { amount: "10000000000000000000000000" } });

  if (u === "https://api.resend.com/emails") {
    if (world.down.has("resend")) throw new Error("fetch failed: ECONNRESET");
    const body = JSON.parse(String(init?.body ?? "{}")) as { subject: string; text: string };
    resend.push(body);
    return world.resendStatus < 400 ? json({ id: "mail" }, world.resendStatus) : text("resend refused", world.resendStatus);
  }

  throw new Error(`unexpected fetch ${u}`);
}

globalThis.fetch = fakeFetch as typeof fetch;

/** A quiet world: nothing to page about. */
function quiet(): void {
  world.xlm = "100.0000000";
  world.sponsoring = 10;
  world.accountUnreadable = false;
  world.ops = [];
  world.opsOf.clear();
  world.events = [];
  world.runningWasm = WASM;
  world.wasmReads = [];
  world.instanceMissing = false;
  world.latest = 1_000_000;
  world.oldest = world.latest - 120_959;
  world.eventsLag = 0;
  world.eventsNoCursor = false;
  world.eventsFailFrom = null;
  eventsAsked.length = 0;
  world.instanceUntil = world.latest + 1_000_000;
  world.codeUntil = world.latest + 1_000_000;
  world.codeMissing = false;
  world.balanceUntil = world.latest + 1_000_000;
  world.balanceMissing = false;
  world.owner = OWNER;
  world.ownerMaster = 1;
  world.ownerThresholds = [2, 2, 2];
  world.ownerSigners = [
    [OWNER_SIGNER_A, 1],
    [OWNER_SIGNER_B, 1],
  ];
  world.ownerAccountMissing = false;
  world.ownerAccountWrong = false;
  world.balanceAuthorized = true;
  world.balanceClawback = false;
  world.balanceOddShape = false;
  world.balanceAmount = 15_000_000n;
  world.balanceSince = 400_000;
  world.entriesLag = 0;
  world.down.clear();
  world.baseWei = 4_900_000_000_000_000n;
  world.baseChain = 84532;
  world.baseFee = 5_000_000n;
  baseBalanceOf.length = 0;
  baseAsked.length = 0;
  __resetFailoverForTests(); // no endpoint is being skipped
  world.retryAfter = null;
  world.feeSpent = 0n;
  world.pipelineSetFails = false;
  world.setFails = null;
  world.getFails = null;
  world.readDelayMs = 0;
  world.readHangs = false;
  world.writeHangs = false;
  world.resendStatus = 200;
  world.returnIndexFails = false;
  kv.clear();
  livesFor.clear();
  zsets.clear();
  resend.length = 0;
  horizonRequests.length = 0;
  opsRequests.length = 0;
  instanceReads.length = 0;
  accountReads.length = 0;
  trace.length = 0;
  haltReasons.length = 0;
  haltedAtFirstRpc = null;
  rpcRequests = 0;
  requests = 0;
  resetHaltCache();
  resetWatchdogMemory(); // the outage clock and the mailed stamps this process keeps between runs
  delete process.env.SPONSOR_HALT;
  delete process.env.RESEND_API_KEY;
  delete process.env.ALERT_NOTIFY_TO;
  delete process.env.FEEDBACK_NOTIFY_TO;
  delete process.env.LUMENDROP_WASM_HASH;
  delete process.env.LUMENDROP_OWNER_PIN;
  delete process.env.MAX_DAY_FEE_XLM;
  for (const name of ["CCTP_BASE_MINTER_KEY", "CCTP_BASE_RPC_URL", "CCTP_BASE_RPC_FALLBACK_URL", "CCTP_BASE_MIN_FUNDED_MINTS", "CCTP_BASE_MAX_GAS_PRICE_GWEI", "CCTP_BASE_MAX_DAY_MINTS", "CCTP_BASE_MAX_DAY_ETH"]) delete process.env[name];
  // The store's fallback names, in case the shell running this exports a real store under them.
  delete process.env.UPSTASH_REDIS_REST_URL;
  delete process.env.UPSTASH_REDIS_REST_TOKEN;
  process.env.STELLAR_NETWORK = "testnet";
  process.env.WATCHDOG_RETRY_BASE_MS = "1"; // the 1 s and 3 s pauses between retries, shrunk for the suite
  process.env.KV_REST_API_URL = "https://fake-kv.test";
  process.env.KV_REST_API_TOKEN = "t";
  process.env.SPONSOR_MIN_XLM = "50";
  process.env.SPONSOR_MIN_RECIPIENTS = "25";
  process.env.SPONSOR_MIN_TTL_DAYS = "21";
}

function mailOn(): void {
  process.env.RESEND_API_KEY = "re_test";
  process.env.ALERT_NOTIFY_TO = "owner@example.test";
}

const titles = (alerts: Alert[], severity?: Alert["severity"]) =>
  alerts.filter((a) => !severity || a.severity === severity).map((a) => a.title);
const has = (alerts: Alert[], title: string) => alerts.some((a) => a.title === title);
const detail = (alerts: Alert[], title: string) => alerts.find((a) => a.title === title)?.detail ?? "";
const halted = () => kv.get(haltKey("testnet")) === "1";

async function main() {
  console.log("============================================================");
  console.log(" WATCHDOG TESTS (offline: fake Horizon, RPC, store and mail)");
  console.log("============================================================\n");

  console.log("[1] a quiet scheduled run: every check runs, nothing pages, both heartbeat stamps are written");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "all five checks ran",
      ["sponsor-account", "escrow-governance", "escrow-wasm", "escrow-ttl", "fee-budget"].every((c) => r.checked.includes(c)),
      r.checked.join(","),
    );
    const pages = titles(r.alerts, "page").filter((t) => t !== "Watchdog cannot deliver alerts");
    check("no page other than the unconfigured-alerting one", pages.length === 0, pages.join(" | "));
    check("the heartbeat stamp was written under watchdog:<net>:lastrun", /^\d{4}-\d{2}-\d{2}T/.test(kv.get(lastRunKey("testnet")) ?? ""), kv.get(lastRunKey("testnet")));
    check("the report carries the same stamp", r.lastRun === kv.get(lastRunKey("testnet")));
    check("watchdogLastRun() reads it back", (await watchdogLastRun("testnet")) === r.lastRun);
    check("every check completed, so watchdog:<net>:lastfull carries the same stamp", r.lastFullRun === r.lastRun && kv.get(lastFullRunKey("testnet")) === r.lastRun);
    const stamps = await watchdogStamps("testnet");
    check("watchdogStamps() returns both stamps for /health", stamps.lastRun === r.lastRun && stamps.lastFullRun === r.lastRun, JSON.stringify(stamps));
    check("nothing auto-halted and the halt key is absent", !r.autoHalted && !halted());
    check("the fee budget check reports an info line with the day's spend", has(r.alerts, "Sponsor fee budget"));
    check("the state expiry check reports an info line", has(r.alerts, "Escrow contract state expiry"));
  }

  console.log("[2] float under the floor: a page, never a halt (halt blocks the exits)");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.xlm = "20.0000000";
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("pages 'Sponsor float below the floor'", has(r.alerts, "Sponsor float below the floor"));
    check("does NOT halt", !r.autoHalted && !halted());
  }

  console.log("[3] onboarding capacity under the floor: a page, never a halt");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.xlm = "60.0000000";
  world.sponsoring = 100; // minimum = (2 + 100) * 0.5 = 51 XLM -> 9 XLM spendable -> 6 recipients
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    const a = r.alerts.find((x) => x.title === "Sponsor onboarding capacity below the floor");
    check("pages the capacity floor", !!a);
    check("names how many recipients are left, computed from the sponsored entries", /Only 6 more recipients/.test(a?.detail ?? ""), a?.detail.slice(0, 60));
    check("does NOT halt", !r.autoHalted && !halted());
  }

  console.log("[4] the sponsor SOURCED a forbidden operation: a CRITICAL page AND an auto-halt through sponsor:halt:<net>");
  quiet();
  mailOn();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.ops = [op("create_account", SPONSOR, 1), op("set_options", SPONSOR, 2)];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("pages the forbidden-op tripwire", has(r.alerts, TRIPWIRE_FORBIDDEN_OP));
    check("graded CRITICAL, and so is the halt notice", titles(r.alerts, "critical").includes(TRIPWIRE_FORBIDDEN_OP) && titles(r.alerts, "critical").includes(AUTO_HALT_TITLE), titles(r.alerts, "critical").join(" | "));
    check("one mail, and its subject starts with CRITICAL and names the tripwire", resend.length === 1 && /^CRITICAL: Lumenia testnet alert: Sponsor SOURCED a forbidden operation/.test(resend[0]!.subject), resend.map((m) => m.subject).join(" / "));
    check("the page names the transaction", detail(r.alerts, TRIPWIRE_FORBIDDEN_OP).includes(op("set_options", SPONSOR, 2).transaction_hash));
    check("the run reports autoHalted", r.autoHalted);
    check("sponsor:halt:testnet is now '1' in the store", halted());
    check("the reason is stored next to it, stamped and naming the tripwire", /^\d{4}-.*watchdog auto-halt: Sponsor SOURCED a forbidden operation/.test(kv.get(haltReasonKey("testnet")) ?? ""), kv.get(haltReasonKey("testnet")));
    check("the bare legacy key was NOT written (a testnet halt must never reach mainnet)", !kv.has(HALT_KEY));
    check("an AUTO-HALTED page tells the operator how to resume", has(r.alerts, AUTO_HALT_TITLE) && /del\/sponsor:halt:testnet/.test(detail(r.alerts, AUTO_HALT_TITLE)));
    check("the kill switch now reads halted from the store", (resetHaltCache(), await isHalted()) === true);
    check("haltStatus names the store and the reason", await haltStatus().then((h) => h.source === "store" && /auto-halt/.test(h.reason ?? "")));
    check("the ops cursor advanced past the scanned page", kv.get(OPS_CURSOR) === "2");
    const again = await runWatchdog(config, SPONSOR, WORKER);
    check("the next run, with no new operations, pages nothing new and does not re-halt", !has(again.alerts, TRIPWIRE_FORBIDDEN_OP) && !again.autoHalted);
  }

  console.log("[5] the same operations sourced by somebody else: nothing");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.ops = [op("payment", stranger.publicKey(), 3), op("set_options", stranger.publicKey(), 4)];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("no forbidden-op page", !has(r.alerts, TRIPWIRE_FORBIDDEN_OP));
    check("no halt", !r.autoHalted && !halted());
  }

  console.log("[6] an escrow governance event: a page, never a halt (the owner may well have meant it)");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.events = [{ topic: [topic("paused")], ledger: 999_990, txHash: "ee".repeat(32) }];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("pages 'Escrow governance event: paused'", has(r.alerts, "Escrow governance event: paused"));
    check("does NOT halt", !r.autoHalted && !halted());
    check("the ledger cursor advanced to the latest ledger", kv.get(`watchdog:ledger:${CONTRACT}`) === String(world.latest));
  }

  console.log("[7] the escrow wasm hash changed and a second read agrees: a CRITICAL page AND an auto-halt");
  quiet();
  mailOn();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.runningWasm = OTHER_WASM;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("pages the wasm tripwire", has(r.alerts, TRIPWIRE_WASM_CHANGED));
    check("graded CRITICAL, as the governance runbook's table says, and so is the halt notice", titles(r.alerts, "critical").includes(TRIPWIRE_WASM_CHANGED) && titles(r.alerts, "critical").includes(AUTO_HALT_TITLE), titles(r.alerts, "critical").join(" | "));
    check("one mail, and its subject starts with CRITICAL and names the change", resend.length === 1 && /^CRITICAL: Lumenia testnet alert: Escrow WASM CHANGED/.test(resend[0]!.subject), resend.map((m) => m.subject).join(" / "));
    check("the page names both hashes", /(ab){32}.*expected 4b5780eb/.test(detail(r.alerts, TRIPWIRE_WASM_CHANGED).replace(/\n/g, " ")));
    check("the mismatch was read twice before anything halted", instanceReads.length === 2, `${instanceReads.length} reads`);
    check("auto-halted through the namespaced key", r.autoHalted && halted());
    check("the reason names the wasm tripwire", /Escrow WASM CHANGED/.test(kv.get(haltReasonKey("testnet")) ?? ""));
    const page = detail(r.alerts, AUTO_HALT_TITLE);
    check(
      "the AUTO-HALTED page says to pin the new hash and deploy FIRST, then resume",
      page.includes(`LUMENDROP_WASM_HASH = "${OTHER_WASM}"`) && /FIRST/.test(page) && /THEN resume/.test(page) && page.indexOf("LUMENDROP_WASM_HASH") < page.indexOf("To resume:"),
      page.slice(0, 120),
    );
  }

  console.log("[8] the wasm hash matches, or there is no pin yet");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("a matching pin pages nothing", !has(r.alerts, TRIPWIRE_WASM_CHANGED) && !r.autoHalted);
  }
  quiet();
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("with no pin the first sighting becomes the baseline in the store", kv.get(`watchdog:wasm:${CONTRACT}`) === WASM && !has(r.alerts, TRIPWIRE_WASM_CHANGED));
    world.runningWasm = OTHER_WASM;
    const next = await runWatchdog(config, SPONSOR, WORKER);
    check("and a later change against that baseline pages and halts", has(next.alerts, TRIPWIRE_WASM_CHANGED) && next.autoHalted);
    check(
      "whose page says to record the new baseline in the store FIRST",
      detail(next.alerts, AUTO_HALT_TITLE).includes(`/set/watchdog:wasm:${CONTRACT}/${OTHER_WASM}`),
    );
  }

  quiet();
  process.env.LUMENDROP_WASM_HASH = ` ${WASM.toUpperCase()} `;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("a pin pasted in capitals, with a space, is the same hash: it must not halt the sponsor", WASM !== WASM.toUpperCase() && !r.autoHalted && !halted() && !has(r.alerts, TRIPWIRE_WASM_CHANGED) && r.checked.includes("escrow-wasm"), titles(r.alerts).join(","));
  }

  console.log("[9] state expiry: a page inside the floor, an info line outside, never a halt");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.codeUntil = world.latest + 100_000; // 5.8 days at 5 s per ledger
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    const a = r.alerts.find((x) => x.title === "Escrow contract state expiry approaching");
    check("pages the expiry floor", !!a);
    check("the page says which entry and carries the extend commands", /The code entry archives/.test(a?.detail ?? "") && /stellar contract extend --wasm-hash/.test(a?.detail ?? ""));
    check("does NOT halt", !r.autoHalted && !halted());
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("far from expiry the check reports an info line", has(r.alerts, "Escrow contract state expiry") && !has(r.alerts, "Escrow contract state expiry approaching"));
  }

  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.codeMissing = true;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    const page = detail(r.alerts, CODE_MISSING_TITLE);
    check("no live code entry: a page of its own, where the run used to report the days of the other two", titles(r.alerts, "page").includes(CODE_MISSING_TITLE), titles(r.alerts).join(","));
    check(
      "it names the hash and carries the restore command, then the extend one",
      page.includes(`stellar contract restore --wasm-hash ${WASM} --durability persistent`) && page.includes(`stellar contract extend --wasm-hash ${WASM} --ledgers-to-extend 3000000`),
      page,
    );
    check("the instance and the balance are still reported, and nothing says the code has days left", /instance until ledger/.test(detail(r.alerts, "Escrow contract state expiry")) && !/code until ledger/.test(detail(r.alerts, "Escrow contract state expiry")));
    check("never a halt, and the run is a full run: the check did its job", !r.autoHalted && !halted() && r.lastFullRun !== null);
  }

  console.log("[10] a check that cannot run reports its own failure, never halts, never stops the others");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.down.add("horizon");
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("reports 'Watchdog check failed: sponsor account'", has(r.alerts, "Watchdog check failed: sponsor account"));
    check("a busy source on its first run is an info line, not a page", !titles(r.alerts, "page").includes("Watchdog check failed: sponsor account") && titles(r.alerts, "info").includes("Watchdog check failed: sponsor account"));
    check("the failure names the host and the status, not a parser error", /horizon\.fake answered 502/.test(r.alerts.find((a) => a.title.endsWith("sponsor account"))?.detail ?? ""));
    check("the other checks still ran", r.checked.includes("escrow-governance") && r.checked.includes("escrow-wasm") && r.checked.includes("fee-budget"));
    check("no halt", !r.autoHalted && !halted());
    check("the heartbeat was still written", !!kv.get(lastRunKey("testnet")));
    check("but not the full-run stamp: a check failed", r.lastFullRun === null && !kv.has(lastFullRunKey("testnet")));
  }

  console.log("[11] the fee budget: a page at 75 percent, an info line below, an info line when unreadable");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  process.env.MAX_DAY_FEE_XLM = "10";
  world.feeSpent = 85_000_000n; // 8.5 XLM of 10
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    const a = r.alerts.find((x) => x.title === "Sponsor fee budget nearly spent");
    check("pages 'Sponsor fee budget nearly spent'", !!a);
    check("the page carries the numbers in XLM", /8\.5 of 10 XLM/.test(a?.detail ?? ""), a?.detail.slice(0, 40));
    check("does NOT halt", !r.autoHalted && !halted());
  }
  world.feeSpent = 76_000_000n;
  check("and it pages before the four fifths at which new links are refused", has((await runWatchdog(config, SPONSOR, WORKER)).alerts, "Sponsor fee budget nearly spent"));
  world.feeSpent = 30_000_000n;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("below 75 percent only the info line", has(r.alerts, "Sponsor fee budget") && !has(r.alerts, "Sponsor fee budget nearly spent"));
  }
  world.feeSpent = null;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("an unreadable counter is an info line, not a page", has(r.alerts, "Sponsor fee budget unreadable") && !has(r.alerts, "Sponsor fee budget nearly spent"));
  }

  console.log("[12] delivery: unconfigured sends nothing; configured sends once, per-network cooldown, started only by a delivered mail");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.xlm = "20.0000000";
  {
    check("alertingStatus names what is missing", !alertingStatus().configured && alertingStatus().missing.includes("RESEND_API_KEY"));
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("unconfigured: pages 'Watchdog cannot deliver alerts'", has(r.alerts, "Watchdog cannot deliver alerts"));
    check("unconfigured: no mail was sent", resend.length === 0);
    check("unconfigured: no cooldown key was stamped (so the first configured run still mails)", ![...kv.keys()].some((k) => k.includes(":alerted:")));
  }
  mailOn();
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("configured: the unconfigured page is gone", !has(r.alerts, "Watchdog cannot deliver alerts"));
    check("configured: exactly one mail, naming the float page", resend.length === 1 && /float below the floor/i.test(resend[0]!.subject + resend[0]!.text));
    check("the cooldown keys are namespaced by network", [...kv.keys()].some((k) => k.startsWith("watchdog:testnet:alerted:")) && ![...kv.keys()].some((k) => k.startsWith("watchdog:alerted:")));
    await runWatchdog(config, SPONSOR, WORKER);
    check("a second run inside the cooldown sends no second mail", resend.length === 1);
    const mainnetDue = await withoutRepeats([{ severity: "page", title: "Sponsor float below the floor", detail: "x" }], "mainnet");
    check("the same title on MAINNET is not silenced by testnet's cooldown", mainnetDue.length === 1);
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.xlm = "20.0000000";
  mailOn();
  world.resendStatus = 500;
  {
    await runWatchdog(config, SPONSOR, WORKER);
    check("Resend answered 500: the mail was attempted and no cooldown was started", resend.length === 1 && ![...kv.keys()].some((k) => k.includes(":alerted:")));
    world.resendStatus = 200;
    await runWatchdog(config, SPONSOR, WORKER);
    check(
      "so the next run sends the same page again, and only that delivered mail starts the cooldown",
      resend.length === 2 && Number(kv.get("watchdog:testnet:alerted:sponsor-float-below-the-floor") ?? "0") > 0,
    );
    await runWatchdog(config, SPONSOR, WORKER);
    check("after which the page is held", resend.length === 2);
  }
  quiet();
  {
    const one: Alert[] = [{ severity: "page", title: "A test page", detail: "first" }];
    check("withoutRepeats: a new page is due", (await withoutRepeats(one, "testnet")).length === 1);
    check("and withoutRepeats alone starts no cooldown", (await withoutRepeats(one, "testnet")).length === 1);
    await markAlerted(one, "testnet");
    check("once marked delivered, the same title is held", (await withoutRepeats([{ severity: "page", title: "A test page", detail: "other numbers" }], "testnet")).length === 0);
    check("unless it is forced through", (await withoutRepeats(one, "testnet", { force: () => true })).length === 1);
    await withoutRepeats([], "testnet"); // a run where the condition cleared
    check("a page that cleared and came back is due again", (await withoutRepeats(one, "testnet")).length === 1);
  }

  console.log("[12b] what became of the last mail to the owner is kept for /health, and read with the stamps in one request");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  mailOn();
  {
    const kept = () => JSON.parse(kv.get(ownerMailKey("testnet")) ?? "null") as Record<string, unknown> | null;
    await runWatchdog(config, SPONSOR, WORKER);
    check("a run that mails nothing keeps nothing", resend.length === 0 && kept() === null && (await watchdogStamps("testnet")).lastOwnerMail === null);
    world.xlm = "20.0000000";
    world.resendStatus = 403;
    await runWatchdog(config, SPONSOR, WORKER);
    check("a page the provider refuses is kept as refused, with its HTTP status and the time", kept()?.accepted === false && kept()?.status === 403 && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(String(kept()?.at)), kv.get(ownerMailKey("testnet")));
    check("and nothing else is: no address, no subject, nothing the provider said", Object.keys(kept() ?? {}).sort().join(",") === "accepted,at,status", kv.get(ownerMailKey("testnet")));
    const from = trace.length;
    const stamps = await watchdogStamps("testnet");
    check("both stamps and the outcome come back from ONE store request", trace.length === from + 1 && stamps.lastRun !== null && stamps.lastFullRun !== null && stamps.lastOwnerMail?.status === 403, trace.slice(from).join(" | "));
    world.down.add("resend");
    await runWatchdog(config, SPONSOR, WORKER);
    check("a provider that does not answer is a refusal with no status", kept()?.accepted === false && kept()?.status === null, kv.get(ownerMailKey("testnet")));
    world.down.delete("resend");
    world.resendStatus = 200;
    await runWatchdog(config, SPONSOR, WORKER);
    check("the next run mails the page again, and the accepted mail clears it", kept()?.accepted === true && kept()?.status === 200, kv.get(ownerMailKey("testnet")));
    kv.set(ownerMailKey("testnet"), "not json");
    check("a value this code did not write reads as none", (await watchdogStamps("testnet")).lastOwnerMail === null);
    await runWatchdog(config, SPONSOR, { autoHalt: false, heartbeat: false, confirmDelayMs: 5 });
    check("a read-only run mails nothing and keeps nothing", kv.get(ownerMailKey("testnet")) === "not json");
  }

  console.log("[13] the heartbeat is written even when every upstream is down");
  quiet();
  world.down.add("horizon");
  world.down.add("rpc");
  {
    const t0 = Date.now();
    await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 }); // the outage begins
    kv.delete(lastRunKey("testnet"));
    const r = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + BLIND_GRACE_MS + 60_000 });
    check("once the outage has lasted the grace, every check pages its own failure", titles(r.alerts, "page").filter((t) => t.startsWith("Watchdog check failed")).length >= 4, titles(r.alerts, "page").join(" | "));
    check("no halt from failures", !r.autoHalted && !halted());
    check("the heartbeat stamp is there", !!kv.get(lastRunKey("testnet")));
    check("and the full-run stamp is not", !kv.has(lastFullRunKey("testnet")));
  }

  console.log("[13b] a busy source pages only once it has lasted the grace; an answer, an operator's run or an unreadable store page at once");
  quiet();
  mailOn();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.down.add("rpc");
  {
    const BLIND = "watchdog:testnet:blind";
    // The owner check rests on the same RPC (its account entry rides with the expiry check's balance read), so it is blind with them.
    const RPC_CHECKS = ["Watchdog check failed: escrow governance", "Watchdog check failed: escrow wasm hash", "Watchdog check failed: escrow state expiry", "Watchdog check failed: escrow owner"];
    const t0 = Date.now();
    const first = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 });
    check("first throttled run: the four RPC checks are info lines", RPC_CHECKS.every((t) => titles(first.alerts, "info").includes(t)), titles(first.alerts).join(" | "));
    check("first throttled run: none of them pages", RPC_CHECKS.every((t) => !titles(first.alerts, "page").includes(t)));
    check("first throttled run: no mail about them", !resend.some((m) => /Watchdog check failed/.test(`${m.subject}\n${m.text}`)));
    check("the info line says when it will page", /pages if this lasts 45 minutes/.test(detail(first.alerts, RPC_CHECKS[0]!)), detail(first.alerts, RPC_CHECKS[0]!).slice(-160));
    const ledger = JSON.parse(kv.get(BLIND) ?? "{}") as Record<string, number>;
    check("the blind ledger records when each RPC check began failing", Object.keys(ledger).length === RPC_CHECKS.length && Object.values(ledger).every((v) => v === t0), kv.get(BLIND));
    check("the full-run stamp stays stale while blind", first.lastFullRun === null);

    const mid = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 30 * 60_000 });
    check("30 minutes in: still info lines, still no page", RPC_CHECKS.every((t) => titles(mid.alerts, "info").includes(t) && !titles(mid.alerts, "page").includes(t)));
    check("30 minutes in: the line counts the minutes", /for 30 minutes so far/.test(detail(mid.alerts, RPC_CHECKS[1]!)), detail(mid.alerts, RPC_CHECKS[1]!).slice(-160));
    check("30 minutes in: the start time is kept, not reset", (JSON.parse(kv.get(BLIND) ?? "{}") as Record<string, number>)[Object.keys(ledger)[0]!] === t0);

    const late = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 46 * 60_000 });
    check("46 minutes in: all four page", RPC_CHECKS.every((t) => titles(late.alerts, "page").includes(t)), titles(late.alerts, "page").join(" | "));
    check("46 minutes in: the page says how long and since when", /Every run for 46 minutes \(since \d{4}-/.test(detail(late.alerts, RPC_CHECKS[2]!)), detail(late.alerts, RPC_CHECKS[2]!).slice(-120));
    check("46 minutes in: the page was mailed", resend.some((m) => /Watchdog check failed: escrow governance/.test(`${m.subject}\n${m.text}`)));

    world.down.delete("rpc");
    const back = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 60 * 60_000 });
    check("the source answers again: no check-failed line at all", !titles(back.alerts).some((t) => t.startsWith("Watchdog check failed")));
    check("and the blind ledger is emptied", kv.get(BLIND) === "{}", kv.get(BLIND));
    check("and the run is a full run again", back.lastFullRun !== null);
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.down.add("rpc");
  {
    const r = await runWatchdog(config, SPONSOR, { autoHalt: false, heartbeat: false, confirmDelayMs: 5 });
    check("an operator's run (no heartbeat) pages a busy source at once", titles(r.alerts, "page").includes("Watchdog check failed: escrow governance"));
    check("and writes no blind ledger", !kv.has("watchdog:testnet:blind"));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.down.add("rpc-answer");
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("a considered RPC answer (an error object) pages at once, no grace", titles(r.alerts, "page").includes("Watchdog check failed: escrow governance"), titles(r.alerts).join(" | "));
    check("and it is not recorded as blind", !(kv.get("watchdog:testnet:blind") ?? "{}").includes("governance"));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.down.add("rpc");
  world.down.add("kv");
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "with the store unreadable there is no memory, so a busy source pages at once (the wasm check, which reached the RPC)",
      titles(r.alerts, "page").includes("Watchdog check failed: escrow wasm hash") && titles(r.alerts, "page").includes("Watchdog check failed: escrow state expiry"),
      titles(r.alerts).join(" | "),
    );
    check(
      "while the governance scan, skipped at its unreadable cursor before it could be busy, is in the store line",
      !has(r.alerts, "Watchdog check failed: escrow governance") && /escrow governance \(the ledger cursor could not be read/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE)),
      detail(r.alerts, STORE_UNAVAILABLE_TITLE),
    );
  }

  console.log("[13c] the grace rests on a record the store keeps, a refusal is no busy source, a late cron start costs no run, and a tripwire missed while blind still halts");
  {
    const GOV = "Watchdog check failed: escrow governance";
    const WASM_CHECK = "Watchdog check failed: escrow wasm hash";
    const ACCOUNT = "Watchdog check failed: sponsor account";
    const BLIND = "watchdog:testnet:blind";
    const mailed = (title: string) => resend.some((m) => `${m.subject}\n${m.text}`.includes(title));

    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    delete process.env.KV_REST_API_URL;
    world.down.add("rpc");
    {
      const t0 = Date.now();
      const first = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 });
      const later = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 3 * HOUR });
      check(
        "with no store at all nothing carries a start time between runs, so a busy source pages at once, on every run",
        [first, later].every((r) => titles(r.alerts, "page").includes(GOV)),
        titles(first.alerts).join(" | "),
      );
    }
    process.env.KV_REST_API_URL = "https://fake-kv.test";

    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.down.add("rpc");
    world.down.add("kv-set");
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check(
        "a store that reads but refuses the write: no later run could count the grace, so the busy checks page now",
        titles(r.alerts, "page").includes(GOV) && titles(r.alerts, "page").includes(WASM_CHECK) && !titles(r.alerts, "info").includes(GOV),
        titles(r.alerts).join(" | "),
      );
      check("the page says why it did not wait", /could not save when this began/.test(detail(r.alerts, GOV)), detail(r.alerts, GOV).slice(-110));
      check("and it was mailed", mailed(GOV));
    }
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.down.add("rpc");
    world.down.add("kv-set");
    {
      // An outage already 15 minutes old, kept by an earlier run; this run's write (the sponsor
      // account check cleared) is refused, but the RPC checks' start is in the store already.
      const t0 = Date.now();
      kv.set(BLIND, JSON.stringify({ "watchdog-check-failed-escrow-governance": t0 - 15 * 60_000, "watchdog-check-failed-sponsor-account": t0 - 15 * 60_000 }));
      const r = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 });
      check("a refused write does not page a failure whose start an earlier run already kept", titles(r.alerts, "info").includes(GOV), titles(r.alerts).join(" | "));
      check("while one whose start rested on this write does", titles(r.alerts, "page").includes(WASM_CHECK), titles(r.alerts).join(" | "));
    }

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.down.add("rpc-refused");
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check(
        "the RPC refusing the request (403, a firewall block) is an answer, not a busy source: it pages at once",
        titles(r.alerts, "page").includes(GOV) && titles(r.alerts, "page").includes(WASM_CHECK),
        titles(r.alerts).join(" | "),
      );
      check("unretried: one request each for getLatestLedger and the instance read, plus the protocol tripwire's own getLatestLedger (testnet Worker)", rpcRequests === 3, `${rpcRequests} requests`);
      check("and nothing is recorded as blind", !kv.has(BLIND), kv.get(BLIND));
      check("the page names the status and the body", /HTTP 403, and the body was not JSON: error code: 1020/.test(detail(r.alerts, GOV)), detail(r.alerts, GOV));
    }
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.down.add("horizon-404");
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check(
        "Horizon answering 404 for the sponsor account (merged, or a wrong id) pages at once, unretried",
        titles(r.alerts, "page").includes(ACCOUNT) && /horizon\.fake answered 404/.test(detail(r.alerts, ACCOUNT)) && horizonRequests.length === 1,
        `${horizonRequests.length} requests: ${detail(r.alerts, ACCOUNT)}`,
      );
    }

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.down.add("rpc");
    {
      // Cron runs start some seconds after their minute, by a different amount each time.
      const t0 = Date.now();
      const at = (minutes: number, lateSeconds: number) => runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + minutes * 60_000 + lateSeconds * 1000 });
      await at(0, 20);
      await at(15, 5);
      const thirty = await at(30, 9);
      check("the run 30 minutes on still waits", titles(thirty.alerts, "info").includes(GOV) && !titles(thirty.alerts, "page").includes(GOV));
      const fortyFive = await at(45, 1);
      check(
        "the run 45 minutes on pages although it started less late than the first did (44 min 41 s apart)",
        titles(fortyFive.alerts, "page").includes(GOV),
        titles(fortyFive.alerts).join(" | "),
      );
    }

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    process.env.WATCHDOG_RETRY_BASE_MS = "50"; // pauses of 50 and 150 ms, at most 200 ms each
    world.down.add("rpc");
    world.retryAfter = "3600";
    {
      const t = Date.now();
      await runWatchdog(config, SPONSOR, { autoHalt: false, heartbeat: false, confirmDelayMs: 5 });
      const took = Date.now() - t;
      // getLatestLedger and the instance read, three attempts each: four pauses, 400 ms without the header.
      check("the throttle's Retry-After is honoured up to the cap (four pauses of 200 ms)", took >= 700, `${took} ms`);
      check("and never past it: an hour asked is not an hour waited", took < 5_000, `${took} ms`);
    }

    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    kv.set(OPS_CURSOR, "100");
    world.down.add("horizon");
    {
      const t0 = Date.now();
      const blind1 = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 });
      world.ops = [op("create_account", SPONSOR, 101), op("payment", SPONSOR, 102)]; // the theft, while the scan cannot see
      const blind2 = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 15 * 60_000 });
      check(
        "while Horizon is busy the scan waits as an info line and its cursor stays put",
        [blind1, blind2].every((r) => titles(r.alerts, "info").includes(ACCOUNT) && !r.autoHalted) && kv.get(OPS_CURSOR) === "100",
      );
      world.down.delete("horizon");
      const back = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 30 * 60_000 });
      check(
        "the first run Horizon answers walks on from the old cursor, finds the operation and halts, grace or not",
        has(back.alerts, TRIPWIRE_FORBIDDEN_OP) && back.autoHalted && halted() && kv.get(OPS_CURSOR) === "102",
        kv.get(OPS_CURSOR),
      );
      check("and that halt is mailed", resend.some((m) => /AUTO-HALTED/.test(m.text)));
    }
  }

  console.log("[14] the kill switch: env flag, namespaced key, legacy key, clear, explicit network, and fail-open on a store error");
  quiet();
  {
    check("not halted by default", !(await isHalted()));
    resetHaltCache();
    kv.set(haltKey("testnet"), "1");
    kv.set(haltReasonKey("testnet"), "2026-10-07T00:00:00.000Z by hand");
    check("sponsor:halt:testnet = 1 halts, source 'store', with the reason", await haltStatus().then((h) => h.halted && h.source === "store" && h.reason === "2026-10-07T00:00:00.000Z by hand"));
    resetHaltCache();
    kv.set(haltKey("mainnet"), "1");
    kv.delete(haltKey("testnet"));
    kv.delete(haltReasonKey("testnet"));
    check("sponsor:halt:mainnet does NOT halt the testnet sponsor", !(await isHalted()));
    check("but an explicit mainnet read sees it", await isHalted(Date.now(), "mainnet"));
    kv.delete(haltKey("mainnet"));
    resetHaltCache();
    kv.set(HALT_KEY, "1");
    check("the legacy bare key still halts, source 'store-legacy'", await haltStatus().then((h) => h.halted && h.source === "store-legacy"));
    kv.delete(HALT_KEY);
    resetHaltCache();
    process.env.SPONSOR_HALT = "1";
    check("SPONSOR_HALT=1 halts with no store read, source 'env'", await haltStatus().then((h) => h.halted && h.source === "env"));
    delete process.env.SPONSOR_HALT;
    resetHaltCache();
    {
      // A burst that finds the cache stale shares ONE store read (per isolate and network), instead
      // of each request starting its own while the first is still out.
      const before = storePipelines;
      const burst = await Promise.all(Array.from({ length: 25 }, () => haltStatus()));
      check(
        "25 concurrent halt reads on a stale cache cost ONE store read, and all get the same verdict",
        storePipelines - before === 1 && burst.every((h) => !h.halted),
        `${storePipelines - before} reads`,
      );
      const again = storePipelines;
      await haltStatus();
      check("and the next read inside 5 s is served from the cache (no store read)", storePipelines === again);
      resetHaltCache();
    }
    {
      /* A read in flight must not overwrite a halt written meanwhile, whatever time the halt was
         stamped with: the watchdog stamps it with its run's START, older than the read. */
      world.readDelayMs = 50;
      const inFlight = haltStatus(); // the store still says "not halted"
      await new Promise((r) => setTimeout(r, 5));
      await setHalt("testnet", "auto-halt during a read", Date.now() - 10_000);
      await inFlight;
      world.readDelayMs = 0;
      check("a halt written while a read was in flight survives that read's answer", await isHalted());
      await clearHalt("testnet");
      resetHaltCache();
      world.readHangs = true;
      // Node's AbortSignal.timeout timer does not hold the event loop open (a Worker request does).
      const keepAlive = setTimeout(() => {}, 10_000);
      const t0 = Date.now();
      const hung = await haltStatus();
      const took = Date.now() - t0;
      clearTimeout(keepAlive);
      world.readHangs = false;
      check("a read that never answers fails OPEN after about 2 s instead of holding every request", !hung.halted && took >= 1_500 && took < 4_000, `${took} ms`);
      resetHaltCache();
      world.writeHangs = true;
      const keepAlive2 = setTimeout(() => {}, 10_000);
      const t1 = Date.now();
      let writeError = "";
      try {
        await setHalt("testnet", "a halt into a stalled store");
      } catch (e) {
        writeError = (e as Error).message;
      }
      const wrote = Date.now() - t1;
      clearTimeout(keepAlive2);
      world.writeHangs = false;
      check(
        `a halt WRITE that never answers fails at the store deadline (${STORE_TIMEOUT_MS} ms) and says so, instead of hanging the run`,
        new RegExp(`did not answer within ${STORE_TIMEOUT_MS} ms`).test(writeError) && wrote >= 1_500 && wrote < 4_000 && !halted(),
        `${wrote} ms: ${writeError}`,
      );
      resetHaltCache();
    }
    check("setHalt writes the key and the stamped reason", (await setHalt("testnet", "rehearsal")) && halted() && /rehearsal$/.test(kv.get(haltReasonKey("testnet")) ?? ""));
    check("and the verdict is halted at once (cache updated)", await isHalted());
    check("storeHaltIsSet reads the key past the cache", (await storeHaltIsSet("testnet")) === true && (await storeHaltIsSet("mainnet")) === false);
    check("clearHalt removes both and resumes", (await clearHalt("testnet")) && !halted() && !kv.has(haltReasonKey("testnet")) && !(await isHalted()));
    kv.set(haltKey("mainnet"), "1");
    await clearHalt("testnet");
    check("clearHalt never touches another network's key", kv.get(haltKey("mainnet")) === "1");
    kv.delete(haltKey("mainnet"));
    resetHaltCache();
    check(
      "setHalt halts the network it is GIVEN, whatever the environment says",
      (await setHalt("mainnet", "explicit")) && kv.get(haltKey("mainnet")) === "1" && !halted() && !(await isHalted()) && (await isHalted(Date.now(), "mainnet")),
    );
    await clearHalt("mainnet");
    resetHaltCache();
    world.down.add("kv");
    check("a store error fails OPEN (decided and disclosed): not halted", !(await isHalted()));
    check("and storeHaltIsSet says it cannot tell", (await storeHaltIsSet("testnet")) === null);
    world.down.delete("kv");
    delete process.env.KV_REST_API_URL;
    resetHaltCache();
    check("setHalt with no store returns false (the page is then the only answer)", (await setHalt("testnet", "x")) === false);
    process.env.KV_REST_API_URL = "https://fake-kv.test";
  }

  console.log("[15] the auto-halt scope is exactly two titles");
  {
    check("the forbidden-op tripwire halts", isAutoHaltTripwire(TRIPWIRE_FORBIDDEN_OP));
    check("the wasm tripwire halts", isAutoHaltTripwire(TRIPWIRE_WASM_CHANGED));
    for (const t of [
      "Sponsor float below the floor",
      "Sponsor onboarding capacity below the floor",
      "Sponsor account unreadable",
      "Escrow contract state expiry approaching",
      "Escrow contract instance not found",
      "Escrow governance event: paused",
      `Escrow governance event: ${UPGRADE_PROPOSED_EVENT}`,
      "Escrow governance event: ownership_transfer",
      "Watchdog check failed: sponsor account",
      "Sponsor fee budget nearly spent",
      "Watchdog cannot deliver alerts",
      STATE_EXPIRY_TITLE,
      USDC_BALANCE_MISSING_TITLE,
      USDC_FROZEN_TITLE,
      USDC_CLAWBACK_TITLE,
      USDC_FLAGS_UNREAD_TITLE,
      OWNER_CHANGED_TITLE,
      OWNER_SIGNERS_CHANGED_TITLE,
      OWNER_ACCOUNT_MISSING_TITLE,
      OWNER_PIN_INVALID_TITLE,
      OWNER_UNREAD_TITLE,
      "Watchdog check failed: escrow owner",
      RETURNS_PARKED_TITLE,
      RETURNS_OVERDUE_TITLE,
      RETURNS_WAIT_FOR_UPGRADE_TITLE,
      "Watchdog check failed: return sweep",
      STORE_UNAVAILABLE_TITLE,
      FORBIDDEN_OP_OLD_TITLE,
      OPS_SCAN_BEHIND_TITLE,
      EVENTS_SCAN_BEHIND_TITLE,
      EVENTS_MISSED_TITLE,
      CODE_MISSING_TITLE,
      WASM_UNCONFIRMED_TITLE,
      AUTO_HALT_FAILED_TITLE,
      AUTO_HALT_SKIPPED_TITLE,
    ]) {
      check(`'${t}' never halts`, !isAutoHaltTripwire(t));
    }
  }

  console.log("[16] the heartbeat age rule the dead-man workflow applies");
  {
    const now = Date.UTC(2026, 9, 7, 12, 0, 0);
    check("no stamp is null", watchdogAge(null, now) === null);
    check("a stamp from this instant is 0 s", watchdogAge(new Date(now).toISOString(), now) === 0);
    check("a stamp from 45 minutes ago is 2700 s", watchdogAge(new Date(now - 45 * 60_000).toISOString(), now) === 2700);
    check("garbage is null, never 0", watchdogAge("yesterday-ish", now) === null);
    check("a stamp 10 minutes in the FUTURE is -600 s, not a fresh 0", watchdogAge(new Date(now + 10 * 60_000).toISOString(), now) === -600);
  }

  console.log("[17] the escrow instance is missing: a page, never a halt");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.instanceMissing = true;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("pages 'Escrow contract instance not found'", has(r.alerts, "Escrow contract instance not found"));
    check("the page names the contract", detail(r.alerts, "Escrow contract instance not found").includes(CONTRACT));
    check("does NOT halt (an archived instance or a wrong id is not a theft)", !r.autoHalted && !halted() && !has(r.alerts, TRIPWIRE_WASM_CHANGED));
    check("and no check reported itself broken over it", !titles(r.alerts).some((t) => t.startsWith("Watchdog check failed")));
  }

  console.log("[18] Horizon answers the sponsor account without a native balance: a page, never a halt, not a full run");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.accountUnreadable = true;
  world.ops = [op("payment", SPONSOR, 5)];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("pages 'Sponsor account unreadable'", has(r.alerts, "Sponsor account unreadable"));
    check("does NOT halt", !r.autoHalted && !halted());
    check("the forbidden-operation scan did not run", opsRequests.length === 0 && !has(r.alerts, TRIPWIRE_FORBIDDEN_OP));
    check("so the run is not a full run", !r.checked.includes("sponsor-account") && r.lastFullRun === null && !kv.has(lastFullRunKey("testnet")));
    check("while the heartbeat itself is written", !!r.lastRun && kv.get(lastRunKey("testnet")) === r.lastRun);
  }

  console.log("[19] a wasm halt, resumed WITHOUT re-pinning: the next run halts again, and that new halt is mailed at once");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.runningWasm = OTHER_WASM;
  mailOn();
  {
    const t0 = Date.now();
    const r1 = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 });
    check("run 1 halts and mails the halt", r1.autoHalted && halted() && resend.length === 1 && /AUTO-HALTED/.test(resend[0]!.text));
    check("the mail names the hash to pin", resend[0]!.text.includes(`LUMENDROP_WASM_HASH = "${OTHER_WASM}"`));
    await clearHalt("testnet"); // the operator resumes as the page used to say, without the re-pin
    const r2 = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 15 * 60_000 });
    check("run 2, fifteen minutes later, halts again: the pin still names the old hash", r2.autoHalted && halted());
    check("and that NEW halt is mailed although its titles are inside the cooldown", resend.length === 2 && /AUTO-HALTED/.test(resend[1]!.text));
    const r3 = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 30 * 60_000 });
    check("run 3, with the halt still in place, keeps it without a third mail", r3.autoHalted && halted() && resend.length === 2);
    process.env.LUMENDROP_WASM_HASH = OTHER_WASM; // pinned and deployed first...
    await clearHalt("testnet"); // ...then resumed
    const r4 = await runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + 45 * 60_000 });
    check("pinned first, then resumed: the next run neither pages the wasm nor halts", !has(r4.alerts, TRIPWIRE_WASM_CHANGED) && !r4.autoHalted && !halted());
  }

  console.log("[20] the config says testnet, the shell says mainnet: everything the run writes follows the CONFIG");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  process.env.STELLAR_NETWORK = "mainnet";
  world.ops = [op("set_options", SPONSOR, 6)];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("the halt is written to sponsor:halt:testnet", r.autoHalted && halted());
    check("and NOT to sponsor:halt:mainnet", !kv.has(haltKey("mainnet")) && !kv.has(haltReasonKey("mainnet")));
    const page = detail(r.alerts, AUTO_HALT_TITLE);
    check("the page names the key that was written, and only that one", page.includes("del/sponsor:halt:testnet") && !page.includes("sponsor:halt:mainnet"));
    check("the heartbeat lands under watchdog:testnet:lastrun", kv.has(lastRunKey("testnet")) && !kv.has(lastRunKey("mainnet")));
    check("a Worker serving mainnet does not read itself halted", (resetHaltCache(), !(await isHalted())));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.ops = [op("account_merge", SPONSOR, 7)];
  {
    const r = await runWatchdog(mainnetConfig, SPONSOR, WORKER);
    check("and the other way round: a mainnet config in a testnet shell halts mainnet only", r.autoHalted && kv.get(haltKey("mainnet")) === "1" && !halted());
    check("with its page and heartbeat under mainnet", detail(r.alerts, AUTO_HALT_TITLE).includes("del/sponsor:halt:mainnet") && kv.has(lastRunKey("mainnet")) && !kv.has(lastRunKey("testnet")));
  }

  console.log("[21] halting and writing are opt-in: a run without autoHalt and heartbeat changes nothing");
  const bothTripwires = () => {
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.runningWasm = OTHER_WASM;
    world.ops = [op("payment", SPONSOR, 8)];
    world.events = [{ topic: [topic("paused")], ledger: 999_990, txHash: "ab".repeat(32) }];
    mailOn();
  };
  bothTripwires();
  {
    const r = await runWatchdog(config, SPONSOR, { confirmDelayMs: 5 });
    check("both tripwires still page", has(r.alerts, TRIPWIRE_FORBIDDEN_OP) && has(r.alerts, TRIPWIRE_WASM_CHANGED));
    check("but nothing halts", !r.autoHalted && !halted() && !kv.has(haltReasonKey("testnet")));
    check("and the report says the halt was not attempted", has(r.alerts, AUTO_HALT_SKIPPED_TITLE));
    check("no heartbeat: none written, none reported", r.lastRun === null && r.lastFullRun === null);
    check("no mail", resend.length === 0);
    check("nothing at all was written to the store (no stamp, cursor, cooldown)", kv.size === 0, [...kv.keys()].join(","));
  }
  quiet();
  {
    await runWatchdog(config, SPONSOR, { confirmDelayMs: 5 });
    check("with no pin, a read-only run records no wasm baseline either", kv.size === 0, [...kv.keys()].join(","));
  }
  bothTripwires();
  {
    const r = await runWatchdog(config, SPONSOR, { heartbeat: true, confirmDelayMs: 5 });
    check("heartbeat alone: the stamps are written and the run mails, but nothing halts", !!r.lastRun && kv.has(lastRunKey("testnet")) && resend.length === 1 && !r.autoHalted && !halted());
  }
  bothTripwires();
  {
    const r = await runWatchdog(config, SPONSOR, { autoHalt: true, confirmDelayMs: 5 });
    check("autoHalt alone: halted, but no stamp and no mail", r.autoHalted && halted() && r.lastRun === null && !kv.has(lastRunKey("testnet")) && resend.length === 0);
  }

  console.log("[22] a cold start (no cursor): the newest operations, and nothing older than a day halts");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.ops = [op("set_options", SPONSOR, 10, 3 * DAY), op("create_account", SPONSOR, 11, 2 * DAY)];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    const url = opsRequests[0] ?? "";
    check(
      `the scan reads the newest ${OPS_PAGE_SIZE} (order=desc, no cursor), not the oldest`,
      opsRequests.length === 1 && url.includes("order=desc") && url.includes(`limit=${OPS_PAGE_SIZE}`) && !url.includes("cursor="),
      url,
    );
    check("a forbidden operation three days old pages without halting", has(r.alerts, FORBIDDEN_OP_OLD_TITLE) && !has(r.alerts, TRIPWIRE_FORBIDDEN_OP) && !r.autoHalted && !halted());
    check("the cursor is set to the newest operation", kv.get(OPS_CURSOR) === "11");
    opsRequests.length = 0;
    const next = await runWatchdog(config, SPONSOR, WORKER);
    check("from then on the scan walks forward from it", (opsRequests[0] ?? "").includes("order=asc") && (opsRequests[0] ?? "").includes("cursor=11") && !has(next.alerts, FORBIDDEN_OP_OLD_TITLE));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.ops = [op("create_account", SPONSOR, 20, 3 * DAY), op("set_options", SPONSOR, 21, HOUR)];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("one from the last hour still halts on a cold start", has(r.alerts, TRIPWIRE_FORBIDDEN_OP) && r.autoHalted && halted());
  }
  /* The leniency is for a cold start ONLY. A forward scan halts on what it reaches however late:
     an operation buried under incoming traffic, or one whose halt write kept failing, must not be
     downgraded once it is a day old (the review buried one under ~97,000 payments and it only paged). */
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  kv.set(OPS_CURSOR, "30");
  world.ops = [op("create_account", SPONSOR, 30, 3 * DAY), op("set_options", SPONSOR, 31, 2 * DAY)];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "WITH a cursor, a forbidden operation reached two days late still halts (never downgraded on a forward scan)",
      has(r.alerts, TRIPWIRE_FORBIDDEN_OP) && !has(r.alerts, FORBIDDEN_OP_OLD_TITLE) && r.autoHalted && halted(),
    );
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  delete process.env.KV_REST_API_URL;
  world.ops = Array.from({ length: 150 }, (_, i) => op("create_account", SPONSOR, i + 1));
  {
    await runWatchdog(config, SPONSOR, WORKER);
    await runWatchdog(config, SPONSOR, WORKER);
    check(
      "with no store at all every run reads the newest page, never the account's oldest",
      opsRequests.length === 2 && opsRequests.every((u) => u.includes("order=desc") && !u.includes("cursor=")),
      opsRequests.join(" | "),
    );
  }
  process.env.KV_REST_API_URL = "https://fake-kv.test";

  console.log("[22b] a cursor the store cannot read is not a missing cursor: the scan is skipped, never restarted, and the store is one line");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  kv.set(OPS_CURSOR, "40");
  world.ops = [op("create_account", SPONSOR, 40, 2 * DAY), op("create_account", SPONSOR, 41, HOUR), op("create_account", SPONSOR, 42, 60_000)];
  world.getFails = /^watchdog:ops:/;
  opsRequests.length = 0;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "an unreadable ops cursor is the one 'Watchdog store unavailable' line (info on its first run), naming the skipped scan and the cursor, not a page per check",
      titles(r.alerts, "info").includes(STORE_UNAVAILABLE_TITLE) &&
        !has(r.alerts, "Watchdog check failed: sponsor account") &&
        /sponsor account \(the operations scan cursor could not be read/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE)),
      detail(r.alerts, STORE_UNAVAILABLE_TITLE),
    );
    check("no operations page was read (not restarted from the newest page)", opsRequests.length === 0, opsRequests.join(" | "));
    check("the cursor is untouched (no jump written down)", kv.get(OPS_CURSOR) === "40", kv.get(OPS_CURSOR));
    check("and it is not a full run: the heartbeat is stamped, the full-run stamp is not", r.lastRun !== null && r.lastFullRun === null);
    world.getFails = null;
    opsRequests.length = 0;
    const next = await runWatchdog(config, SPONSOR, WORKER);
    check("the next run with a readable store walks forward from the same cursor", (opsRequests[0] ?? "").includes("cursor=40") && kv.get(OPS_CURSOR) === "42", opsRequests[0]);
    check("and says nothing about the store", !has(next.alerts, STORE_UNAVAILABLE_TITLE) && next.lastFullRun !== null);
    world.getFails = /^watchdog:ops:/;
    const operator = await runWatchdog(config, SPONSOR, { autoHalt: false, heartbeat: false, confirmDelayMs: 5 });
    check(
      "an operator's run (no heartbeat) still pages the failed check at once, by its own title",
      titles(operator.alerts, "page").includes("Watchdog check failed: sponsor account") && !has(operator.alerts, STORE_UNAVAILABLE_TITLE),
      titles(operator.alerts).join(" | "),
    );
    world.getFails = null;
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  kv.set(`watchdog:ledger:${CONTRACT}`, String(world.latest - 5000));
  world.getFails = /^watchdog:ledger:/;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "an unreadable ledger cursor: the store line names the governance scan, the cursor stays, not a full run",
      titles(r.alerts, "info").includes(STORE_UNAVAILABLE_TITLE) &&
        /escrow governance \(the ledger cursor could not be read/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE)) &&
        kv.get(`watchdog:ledger:${CONTRACT}`) === String(world.latest - 5000) &&
        r.lastFullRun === null,
      kv.get(`watchdog:ledger:${CONTRACT}`),
    );
    world.getFails = null;
  }
  quiet();
  delete process.env.LUMENDROP_WASM_HASH;
  kv.set(`watchdog:wasm:${CONTRACT}`, WASM);
  world.runningWasm = OTHER_WASM;
  world.getFails = /^watchdog:wasm:/;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "an unreadable store pin is not 'no pin yet': no re-pin to the running wasm, the store line names the wasm check instead",
      kv.get(`watchdog:wasm:${CONTRACT}`) === WASM &&
        titles(r.alerts, "info").includes(STORE_UNAVAILABLE_TITLE) &&
        /escrow wasm hash \(the pinned wasm hash could not be read/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE)),
      kv.get(`watchdog:wasm:${CONTRACT}`),
    );
    world.getFails = null;
    resetHaltCache();
    const next = await runWatchdog(config, SPONSOR, WORKER);
    check("and the next readable run still sees the mismatch against the old pin", has(next.alerts, TRIPWIRE_WASM_CHANGED));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;

  console.log("[23] a tripwire whose halt write fails: the cursor stays short of it, and the next run retries");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  mailOn();
  kv.set(OPS_CURSOR, "100");
  world.ops = [op("create_account", SPONSOR, 100), op("payment", SPONSOR, 101)];
  world.pipelineSetFails = true;
  {
    const r1 = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "the tripwire fired, the write failed: a FAILED page, never an AUTO-HALTED one",
      has(r1.alerts, TRIPWIRE_FORBIDDEN_OP) && has(r1.alerts, AUTO_HALT_FAILED_TITLE) && !has(r1.alerts, AUTO_HALT_TITLE) && !r1.autoHalted && !halted(),
    );
    check("the page names the store error and how to halt by hand", /READONLY/.test(detail(r1.alerts, AUTO_HALT_FAILED_TITLE)) && /SPONSOR_HALT=1/.test(detail(r1.alerts, AUTO_HALT_FAILED_TITLE)));
    check("the scan cursor did NOT move past the operation", kv.get(OPS_CURSOR) === "100");
    check("the failure was mailed", resend.length === 1 && /auto-halt FAILED/.test(resend[0]!.text));
    check("a tripwire with the sponsor STILL running is CRITICAL, in the grade and in the subject", titles(r1.alerts, "critical").includes(AUTO_HALT_FAILED_TITLE) && /^CRITICAL: /.test(resend[0]!.subject), resend[0]!.subject);
    world.pipelineSetFails = false;
    const r2 = await runWatchdog(config, SPONSOR, WORKER);
    check("the next run finds the same operation again and halts", has(r2.alerts, TRIPWIRE_FORBIDDEN_OP) && r2.autoHalted && halted());
    check("only now does the cursor move past it", kv.get(OPS_CURSOR) === "101");
    check("and the halt that finally landed is mailed at once", resend.length === 2 && /AUTO-HALTED/.test(resend[1]!.text));
  }

  console.log("[24] a backlog of operations: read page after page, and a page when the scan is still behind");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  kv.set(OPS_CURSOR, "0");
  world.ops = [...Array.from({ length: 250 }, (_, i) => op("payment", stranger.publicKey(), i + 1)), op("set_options", SPONSOR, 251)];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("251 operations are read in one run, three pages", opsRequests.length === 3, `${opsRequests.length} pages`);
    check("so a forbidden operation behind 250 incoming payments is found and halts", has(r.alerts, TRIPWIRE_FORBIDDEN_OP) && r.autoHalted);
    check("and the cursor reaches the newest", kv.get(OPS_CURSOR) === "251");
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  kv.set(OPS_CURSOR, "0");
  world.ops = [...Array.from({ length: 1200 }, (_, i) => op("payment", stranger.publicKey(), i + 1)), op("account_merge", SPONSOR, 1201)];
  {
    const r1 = await runWatchdog(config, SPONSOR, WORKER);
    check(`one run reads at most ${OPS_MAX_PAGES} pages`, opsRequests.length === OPS_MAX_PAGES, `${opsRequests.length} pages`);
    check("and says the scan is behind, without halting", has(r1.alerts, OPS_SCAN_BEHIND_TITLE) && !r1.autoHalted && !halted());
    check("having moved the cursor on by what it read", kv.get(OPS_CURSOR) === String(OPS_MAX_PAGES * OPS_PAGE_SIZE));
    opsRequests.length = 0;
    const r2 = await runWatchdog(config, SPONSOR, WORKER);
    check("the next run catches up and halts on the buried operation", has(r2.alerts, TRIPWIRE_FORBIDDEN_OP) && r2.autoHalted && !has(r2.alerts, OPS_SCAN_BEHIND_TITLE));
  }

  console.log("[25] a wasm mismatch the confirming read does not repeat: a page, never a halt");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.wasmReads = [OTHER_WASM, WASM]; // a lagging node, then the truth
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("pages 'not confirmed' and not the tripwire", has(r.alerts, WASM_UNCONFIRMED_TITLE) && !has(r.alerts, TRIPWIRE_WASM_CHANGED));
    check("does NOT halt", !r.autoHalted && !halted());
    check("after exactly two reads", instanceReads.length === 2, `${instanceReads.length} reads`);
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.wasmReads = [OTHER_WASM, null]; // the confirming read finds no instance
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("a confirming read that returns nothing does not halt either", has(r.alerts, WASM_UNCONFIRMED_TITLE) && !r.autoHalted && !halted());
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.runningWasm = OTHER_WASM;
  {
    const r = await runWatchdog(config, SPONSOR, { autoHalt: true, heartbeat: true }); // the Worker's own pause
    const gap = (instanceReads[1] ?? 0) - (instanceReads[0] ?? 0);
    check(`by default the confirming read comes ${WASM_CONFIRM_DELAY_MS / 1000} s after the first`, WASM_CONFIRM_DELAY_MS === 2_000 && gap >= 1_900, `${gap} ms`);
    check("and a mismatch both reads agree on halts", r.autoHalted && has(r.alerts, TRIPWIRE_WASM_CHANGED));
  }

  console.log("[26] the governance scan goes on from where the last answer stopped READING: a full page, a long outage, a window the RPC no longer keeps");
  const LEDGER_CURSOR = `watchdog:ledger:${CONTRACT}`;
  const governance = (alerts: Alert[]) => titles(alerts).filter((t) => t.startsWith("Escrow governance event"));
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    const base = world.latest - 600; // inside the cold-start lookback of 720 ledgers
    world.events = Array.from({ length: 250 }, (_, i) => ({ topic: [topic("claimed")], ledger: base + i, txHash: "cd".repeat(32) }));
    world.events[230] = { topic: [topic("paused")], ledger: base + 230, txHash: "f0".repeat(32) };
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(`a full page of ${EVENTS_PAGE_SIZE} is read on in the same run: the 231st event pages`, has(r.alerts, "Escrow governance event: paused"));
    check("with the cursor the answer gave, in two calls, and the scan is on time", eventsAsked.length === 2 && typeof eventsAsked[1] === "string" && kv.get(LEDGER_CURSOR) === String(world.latest) && !has(r.alerts, EVENTS_SCAN_BEHIND_TITLE), eventsAsked.join());
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    const many = EVENTS_MAX_CALLS * EVENTS_PAGE_SIZE;
    const base = world.latest - 700;
    world.events = Array.from({ length: many + 50 }, (_, i) => ({ topic: [topic("claimed")], ledger: base + i, txHash: "cd".repeat(32) }));
    world.events[many + 20] = { topic: [topic("paused")], ledger: base + many + 20, txHash: "f0".repeat(32) };
    const r1 = await runWatchdog(config, SPONSOR, WORKER);
    check(`${EVENTS_MAX_CALLS} full pages are the most one run reads`, eventsAsked.length === EVENTS_MAX_CALLS && governance(r1.alerts).length === 0, `${eventsAsked.length} calls`);
    check("the cursor then stops at the last event returned, not at the latest ledger", kv.get(LEDGER_CURSOR) === String(base + many - 1), kv.get(LEDGER_CURSOR));
    check("and the run says it is behind, as a page that never halts", titles(r1.alerts, "page").includes(EVENTS_SCAN_BEHIND_TITLE) && !r1.autoHalted && !halted(), titles(r1.alerts).join(","));
    const r2 = await runWatchdog(config, SPONSOR, WORKER);
    check("the next run reads on from there and pages the governance event", has(r2.alerts, "Escrow governance event: paused") && !has(r2.alerts, EVENTS_SCAN_BEHIND_TITLE));
    check("then the cursor reaches the latest ledger", kv.get(LEDGER_CURSOR) === String(world.latest));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    // Nothing is wrong and one call is enough: what a run every fifteen minutes does.
    kv.set(LEDGER_CURSOR, String(world.latest - 180));
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("a run on time makes one call, from the ledger the last one stopped in, and asks nothing about the window", eventsAsked.join() === String(world.latest - 180) && !trace.includes("rpc:getHealth") && governance(r.alerts).length === 0, `${eventsAsked.join()} ${trace.filter((t) => t.startsWith("rpc:")).join()}`);
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    /* Seventeen hours without a run. One call looks through 10,000 ledgers, and a page that was not
       full used to be taken as read to the newest one: this proposal was skipped without a word. */
    const from = world.latest - 12_500;
    kv.set(LEDGER_CURSOR, String(from));
    world.events = [{ topic: [topic("upgrade_proposed")], ledger: from + 11_000, txHash: "f1".repeat(32) }];
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("seventeen hours blind: the event past the first 10,000 ledgers is paged in the same run", governance(r.alerts).includes("Escrow governance event: upgrade_proposed"), titles(r.alerts).join(","));
    check("with a second call from the cursor the first one gave", eventsAsked.length === 2 && eventsAsked[0] === from && eventsCursorLedger(eventsAsked[1]) === from + 9_999, eventsAsked.join());
    check("and the scan is on time again", kv.get(LEDGER_CURSOR) === String(world.latest) && !has(r.alerts, EVENTS_SCAN_BEHIND_TITLE) && !has(r.alerts, EVENTS_MISSED_TITLE), kv.get(LEDGER_CURSOR));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    /* Five days without a run, inside the seven the RPC keeps: the start used to be moved to a day back. */
    const from = world.latest - 86_400;
    kv.set(LEDGER_CURSOR, String(from));
    world.events = [
      { topic: [topic("ownership_transfer")], ledger: from + 5, txHash: "f2".repeat(32) },
      { topic: [topic("limits_proposed")], ledger: from + 61_000, txHash: "f3".repeat(32) },
    ];
    mailOn();
    const paged: string[] = [];
    let runs = 0;
    let behind = 0;
    let first: Awaited<ReturnType<typeof runWatchdog>> | null = null;
    while (kv.get(LEDGER_CURSOR) !== String(world.latest) && runs < 10) {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      first ??= r;
      paged.push(...governance(r.alerts));
      if (has(r.alerts, EVENTS_SCAN_BEHIND_TITLE)) behind += 1;
      runs += 1;
    }
    check("five days blind: the scan starts where it stood, a day back is not assumed", eventsAsked[0] === from && trace.includes("rpc:getHealth"), String(eventsAsked[0]));
    check("both events are paged, the one five days old and the one in the middle", paged.includes("Escrow governance event: ownership_transfer") && paged.includes("Escrow governance event: limits_proposed"), paged.join(","));
    check("it catches up in three runs, and says it is behind until it has", runs === 3 && behind === 2, `${runs} runs, behind in ${behind}`);
    check("nothing is reported as lost, and nothing halts", !has(first!.alerts, EVENTS_MISSED_TITLE) && !halted());
    check("the page says how far it got and why it stopped", /up to ledger 943597, 56403 ledgers \(about 78\.3 hours\) short of the newest, 1000000: 3 reads are the most one run makes/.test(detail(first!.alerts, EVENTS_SCAN_BEHIND_TITLE)), detail(first!.alerts, EVENTS_SCAN_BEHIND_TITLE).slice(0, 200));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    /* Longer than the RPC keeps: the start is refused, so the scan begins where the window does and says what it lost. */
    const from = world.oldest - 8_000;
    kv.set(LEDGER_CURSOR, String(from));
    world.events = [{ topic: [topic("paused")], ledger: world.oldest + 20, txHash: "f4".repeat(32) }];
    mailOn();
    const r1 = await runWatchdog(config, SPONSOR, WORKER);
    const page = detail(r1.alerts, EVENTS_MISSED_TITLE);
    check("past the window: the ledgers that cannot be read any more are a page that names them", titles(r1.alerts, "page").includes(EVENTS_MISSED_TITLE) && page.startsWith(`Ledgers ${from} to ${world.oldest + 11}, about 11.1 hours,`), page.slice(0, 120));
    check("with what to read by hand instead", /-- pending_upgrade, and the same for limits, pending_limits, paused and get_owner/.test(page));
    check("the scan goes on from the first ledgers the RPC keeps", eventsAsked[0] === world.oldest + 12 && has(r1.alerts, "Escrow governance event: paused"), String(eventsAsked[0]));
    check("the run is a full run that never halts", r1.checked.includes("escrow-governance") && !r1.autoHalted && !halted());
    const mails = resend.length;
    await runWatchdog(config, SPONSOR, WORKER);
    check("and the gap is mailed once", resend.filter((m) => m.text.includes(EVENTS_MISSED_TITLE)).length === 1 && mails === 1, `${resend.filter((m) => m.text.includes(EVENTS_MISSED_TITLE)).length} of ${resend.length} mails`);
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    // The public endpoint is several nodes: the one that answers getEvents may be a few ledgers behind.
    kv.set(LEDGER_CURSOR, String(world.latest - 180));
    world.eventsLag = 4;
    world.events = [{ topic: [topic("paused")], ledger: world.latest - 2, txHash: "f5".repeat(32) }];
    const r1 = await runWatchdog(config, SPONSOR, WORKER);
    check("a node four ledgers behind: the scan stops where that node stood, without a page or a second call", kv.get(LEDGER_CURSOR) === String(world.latest - 4) && eventsAsked.length === 1 && !has(r1.alerts, EVENTS_SCAN_BEHIND_TITLE), `${kv.get(LEDGER_CURSOR)} ${eventsAsked.join()}`);
    world.latest += 180;
    world.eventsLag = 0;
    const r2 = await runWatchdog(config, SPONSOR, WORKER);
    check("so the event it had not seen yet is paged by the next run", has(r2.alerts, "Escrow governance event: paused"));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    const from = world.latest - 15_000;
    kv.set(LEDGER_CURSOR, String(from));
    world.events = [{ topic: [topic("paused")], ledger: from + 40, txHash: "f6".repeat(32) }];
    world.eventsFailFrom = 2;
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("the RPC stops answering between two calls: what was read is paged and kept", has(r.alerts, "Escrow governance event: paused") && kv.get(LEDGER_CURSOR) === String(from + 9_999), kv.get(LEDGER_CURSOR));
    check("and the run says it is behind, and why", /the RPC did not answer the next read/.test(detail(r.alerts, EVENTS_SCAN_BEHIND_TITLE)) && r.checked.includes("escrow-governance"), detail(r.alerts, EVENTS_SCAN_BEHIND_TITLE));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    kv.set(LEDGER_CURSOR, String(world.latest - 180));
    world.eventsFailFrom = 1;
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("an RPC that answers no call at all: the check did not run, and the cursor stays", !r.checked.includes("escrow-governance") && kv.get(LEDGER_CURSOR) === String(world.latest - 180) && has(r.alerts, "Watchdog check failed: escrow governance"));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    const from = world.latest - 25_000;
    kv.set(LEDGER_CURSOR, String(from));
    const r = await withSubrequestMeter(() => runWatchdog(config, SPONSOR, WORKER), 30);
    check("a run short of requests makes one call and leaves the rest to the next", eventsAsked.length === 1 && kv.get(LEDGER_CURSOR) === String(from + 9_999) && /keeps the requests its other checks need/.test(detail(r.alerts, EVENTS_SCAN_BEHIND_TITLE)), `${eventsAsked.length} calls, ${requests} requests`);
    check("and stays inside its budget with every other check made", requests <= 30 && ["escrow-wasm", "escrow-ttl", "escrow-owner", "fee-budget", "returns"].every((c) => r.checked.includes(c)), `${requests} requests: ${r.checked.join()}`);
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  {
    kv.set(LEDGER_CURSOR, String(world.latest - 180));
    world.eventsNoCursor = true;
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("an answer that names no cursor is read as before: to the newest ledger", kv.get(LEDGER_CURSOR) === String(world.latest) && !has(r.alerts, EVENTS_SCAN_BEHIND_TITLE));
  }
  check(
    "a cursor's ledger is read from its high 32 bits, and anything else is no ledger",
    eventsCursorLedger("0004294967296000000-0000000001") === 1_000_000 && eventsCursorLedger(undefined) === null && eventsCursorLedger("abc") === null && eventsCursorLedger("") === null,
    String(eventsCursorLedger("0004294967296000000-0000000001")),
  );

  console.log("[27] the Worker's scheduled handler scans the sponsor ACCOUNT, not the signer key, and stamps the heartbeat");
  quiet();
  {
    const signer = Keypair.random();
    const account = Keypair.random().publicKey();
    const env: Record<string, string> = {
      STELLAR_NETWORK: "testnet",
      SPONSOR_SECRET: signer.secret(),
      SPONSOR_ACCOUNT_ID: account,
      USDC_ISSUER: USDC_ISSUERS.testnet,
      HORIZON_URL: "https://horizon.fake",
      SOROBAN_RPC_URL: "https://rpc.fake",
      LUMENDROP_CONTRACT: CONTRACT,
      LUMENDROP_WASM_HASH: WASM,
      KV_REST_API_URL: "https://fake-kv.test",
      KV_REST_API_TOKEN: "t",
    };
    Object.assign(process.env, env); // the handler copies its env once per isolate; this run may not be the first
    /* A key-compromise signature in the world: the ACCOUNT sourced a set_options an hour ago. The
       production halt rests on the literal `autoHalt: true` in scheduled(); without it this run
       would page and never halt, so the halt is asserted here, not only the stamps. */
    world.ops = [op("set_options", account, 500, HOUR)];
    const pending: Array<Promise<unknown>> = [];
    await worker.scheduled({}, env, { waitUntil: (p) => void pending.push(p) });
    await Promise.all(pending);
    check("the scheduled run HALTS on the account's own forbidden operation (it must pass autoHalt: true)", kv.get(haltKey("testnet")) === "1");
    check("and its scan moved past the operation once the halt landed", kv.get(`watchdog:ops:${account}`) === "500");
    check("it read the sponsor ACCOUNT on Horizon", horizonRequests.some((u) => u.includes(`/accounts/${account}`)), horizonRequests[0]);
    check("and its operations", horizonRequests.some((u) => u.includes(`/accounts/${account}/operations`)));
    check("never the signer's own address", !horizonRequests.some((u) => u.includes(signer.publicKey())));
    check(
      "the scheduled run wrote both heartbeat stamps (it must call runWatchdog with heartbeat: true)",
      !!kv.get(lastRunKey("testnet")) && !!kv.get(lastFullRunKey("testnet")),
    );
  }

  /* On the Workers Free plan a cron run gets 10 ms of CPU and 50 subrequests, and the run that finds
     a theft is the long one. The halt used to be written after every check, so a run cut off after
     its tripwire wrote nothing; it is now written the moment the tripwire is raised. */
  console.log("[28] a tripwire halts at once, before the run's remaining reads (a run cut off later keeps its halt)");
  const haltWrites = () => trace.map((t, i) => (t.startsWith("kv:pipeline") && t.includes(`SET ${haltKey("testnet")}`) ? i : -1)).filter((i) => i >= 0);
  const indexesOf = (label: string) => trace.map((t, i) => (t === label ? i : -1)).filter((i) => i >= 0);
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  kv.set(OPS_CURSOR, "0");
  world.ops = [op("set_options", SPONSOR, 1), ...Array.from({ length: 299 }, (_, i) => op("payment", stranger.publicKey(), i + 2))];
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    const writes = haltWrites();
    const pages = indexesOf("horizon:ops");
    const firstRpc = trace.findIndex((t) => t.startsWith("rpc:"));
    check("a forbidden operation on the first of several full pages halts the run", r.autoHalted && halted() && pages.length >= 3, `${pages.length} pages`);
    check(
      "the halt is written right after the page that raised it, BEFORE the next page is read",
      writes.length === 1 && writes[0]! > pages[0]! && writes[0]! < pages[1]!,
      `halt at ${writes.join(",")}, pages at ${pages.join(",")}`,
    );
    check("and before any other check reads anything: the halt was in the store when the first RPC read left", writes[0]! < firstRpc && haltedAtFirstRpc === true, `rpc at ${firstRpc}`);
    check("the scan still read on to the newest page and moved its cursor past the operation", kv.get(OPS_CURSOR) === "300", kv.get(OPS_CURSOR));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  world.runningWasm = OTHER_WASM;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    const writes = haltWrites();
    const instance = indexesOf("rpc:getLedgerEntries:instance");
    const code = trace.indexOf("rpc:getLedgerEntries:code");
    const fee = trace.findIndex((t) => t.startsWith("kv:get caps:testnet:fees:"));
    check(
      "a confirmed wasm change halts right after its confirming read, before the expiry check's code read and the fee read",
      r.autoHalted && writes.length === 1 && instance.length === 2 && writes[0]! > instance[1]! && writes[0]! < code && writes[0]! < fee,
      `halt at ${writes.join(",")}, instance ${instance.join(",")}, code ${code}, fee ${fee}`,
    );
  }
  bothTripwires();
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "two tripwires in one run: halted at the first, then the halt's reason rewritten to name both",
      r.autoHalted &&
        haltReasons.length === 2 &&
        /watchdog auto-halt: Sponsor SOURCED a forbidden operation$/.test(haltReasons[0]!) &&
        haltReasons[1]!.includes(TRIPWIRE_FORBIDDEN_OP) &&
        haltReasons[1]!.includes(TRIPWIRE_WASM_CHANGED),
      haltReasons.join(" | "),
    );
    check("the stored reason and the page name both", (kv.get(haltReasonKey("testnet")) ?? "").includes(TRIPWIRE_WASM_CHANGED) && detail(r.alerts, AUTO_HALT_TITLE).includes(TRIPWIRE_WASM_CHANGED));
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  mailOn();
  kv.set(OPS_CURSOR, "0");
  world.ops = [op("set_options", SPONSOR, 1), op("payment", SPONSOR, 2), ...Array.from({ length: 298 }, (_, i) => op("payment", stranger.publicKey(), i + 3))];
  world.pipelineSetFails = true;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check(
      "a store that refuses the halt is asked ONCE per run, not again on every page (the next run retries)",
      haltWrites().length === 1 && !r.autoHalted && has(r.alerts, AUTO_HALT_FAILED_TITLE) && kv.get(OPS_CURSOR) === "0",
      `${haltWrites().length} writes, cursor ${kv.get(OPS_CURSOR)}`,
    );
  }

  console.log("[29] the sponsor-sourced ALLOWLIST: every shape the sponsor really sources stays quiet; anything else pages AND halts");
  {
    const LEGACY = "CDVZN53VEPNE4IFGOUBHOFDYF4N5XJXI5L7LWSN72HPB6ITJCHY4ST6S";
    const legacyConfig = makeConfig({
      network: "testnet",
      sponsorSecret: sponsor.secret(),
      usdcIssuer: USDC_ISSUERS.testnet,
      lumendropContract: CONTRACT,
      lumendropLegacyContracts: [LEGACY],
      horizonUrl: "https://horizon.fake",
      sorobanRpcUrl: "https://rpc.fake",
    });
    const XLM_SAC = Asset.native().contractId(Networks.TESTNET);
    const USDC_SAC = config.usdc.contractId(config.networkPassphrase);
    const other = stranger.publicKey();
    const verdict = (type: string, extra: Record<string, unknown> = {}, cfg = config) =>
      forbiddenSponsorOp(op(type, SPONSOR, 1, 60_000, extra), cfg, SPONSOR);

    check(
      "the allowlist is exactly the six shapes the code builds (a golden: widening it must fail here)",
      [...SPONSOR_ALLOWED_OPS].sort().join(",") ===
        "begin_sponsoring_future_reserves,create_account,end_sponsoring_future_reserves,extend_footprint_ttl,invoke_host_function,restore_footprint",
      [...SPONSOR_ALLOWED_OPS].join(","),
    );
    const quietShapes: Array<[string, string, Record<string, unknown>, typeof config]> = [
      ["begin_sponsoring_future_reserves (the onboarding sandwich)", "begin_sponsoring_future_reserves", {}, config],
      ["end_sponsoring_future_reserves (moves nothing, whoever sources it)", "end_sponsoring_future_reserves", {}, config],
      ["create_account with starting_balance 0.0000000 (the sponsored 0-XLM account)", "create_account", {}, config],
      [
        "invoke_host_function: claim on the escrow, the escrow paying the recipient (the relayed v2 claim with no channel free)",
        "invoke_host_function",
        invoke(CONTRACT, "claim", [{ from: CONTRACT, to: other, amount: "0.0100000", asset_code: "USDC" }]),
        config,
      ],
      ["invoke_host_function: claim_share on the escrow", "invoke_host_function", invoke(CONTRACT, "claim_share"), config],
      [
        "invoke_host_function: return_drop on the escrow, the escrow paying the stored sender (LumenDrop 0.4.0's sweep with no channel free)",
        "invoke_host_function",
        invoke(CONTRACT, "return_drop", [{ from: CONTRACT, to: other, amount: "0.0100000", asset_code: "USDC" }]),
        config,
      ],
      ["invoke_host_function: return_pool on the escrow", "invoke_host_function", invoke(CONTRACT, "return_pool"), config],
      ["invoke_host_function: claim on a legacy escrow the config lists (exit only)", "invoke_host_function", invoke(LEGACY, "claim"), legacyConfig],
      ["invoke_host_function: mint_and_forward on the CCTP forwarder", "invoke_host_function", invoke(CCTP_TESTNET_FORWARDER, "mint_and_forward"), config],
      ["extend_footprint_ttl (rent: the runbook lets any funded key pay, the sponsor hot key included)", "extend_footprint_ttl", {}, config],
      ["restore_footprint (rent)", "restore_footprint", {}, config],
    ];
    for (const [label, type, extra, cfg] of quietShapes) {
      const v = verdict(type, extra, cfg);
      check(`quiet: ${label}`, v === null, v ?? "");
    }
    const loudShapes: Array<[string, string, Record<string, unknown>, RegExp]> = [
      ["create_account with starting_balance 1.0000000 (XLM leaving the sponsor)", "create_account", { starting_balance: "1.0000000" }, /starting balance of 1\.0000000 XLM/],
      ["create_account with starting_balance 0.0000001", "create_account", { starting_balance: "0.0000001" }, /starting balance of 0\.0000001 XLM/],
      ["create_account without a readable starting_balance (strict)", "create_account", { starting_balance: undefined }, /\(unreadable\)/],
      [
        "invoke_host_function: transfer on the XLM Stellar Asset Contract, paid by the sponsor",
        "invoke_host_function",
        invoke(XLM_SAC, "transfer", [{ from: SPONSOR, to: other, amount: "100.0000000", asset_type: "native" }]),
        new RegExp(`on ${XLM_SAC}`),
      ],
      ["invoke_host_function: transfer on the USDC Stellar Asset Contract", "invoke_host_function", invoke(USDC_SAC, "transfer"), new RegExp(`on ${USDC_SAC}`)],
      [
        "invoke_host_function: a call on the escrow whose balance change is paid BY the sponsor",
        "invoke_host_function",
        invoke(CONTRACT, "deposit", [{ from: SPONSOR, to: CONTRACT, amount: "5.0000000", asset_code: "USDC" }]),
        /moved 5\.0000000 USDC out of the sponsor/,
      ],
      ["invoke_host_function: an upload of contract code", "invoke_host_function", { ...invoke(CONTRACT), function: "HostFunctionTypeHostFunctionTypeUploadContractWasm" }, /never uploads or creates/],
      ["invoke_host_function: a legacy escrow the config does NOT list", "invoke_host_function", invoke(LEGACY), new RegExp(`on ${LEGACY}`)],
      ["invoke_host_function: no parameters to read the contract from (strict)", "invoke_host_function", { ...invoke(CONTRACT), parameters: [] }, /unreadable contract/],
      ["liquidity_pool_deposit", "liquidity_pool_deposit", {}, /a liquidity_pool_deposit: the sponsor never sources one/],
      ["liquidity_pool_withdraw", "liquidity_pool_withdraw", {}, /never sources one/],
      ["change_trust", "change_trust", {}, /a change_trust: the sponsor never sources one/],
      ["payment", "payment", {}, /a payment: the sponsor never sources one/],
      ["path_payment_strict_send", "path_payment_strict_send", {}, /never sources one/],
      ["path_payment_strict_receive", "path_payment_strict_receive", {}, /never sources one/],
      ["account_merge", "account_merge", {}, /never sources one/],
      ["set_options (the signer rewrite that precedes a theft; a rotation trips it by design)", "set_options", {}, /a set_options: the sponsor never sources one/],
      ["create_claimable_balance", "create_claimable_balance", {}, /never sources one/],
      ["claim_claimable_balance", "claim_claimable_balance", {}, /never sources one/],
      ["revoke_sponsorship", "revoke_sponsorship", {}, /never sources one/],
      ["manage_data", "manage_data", {}, /never sources one/],
      ["bump_sequence", "bump_sequence", {}, /never sources one/],
      ["manage_sell_offer", "manage_sell_offer", {}, /never sources one/],
      ["manage_buy_offer", "manage_buy_offer", {}, /never sources one/],
      ["create_passive_sell_offer", "create_passive_sell_offer", {}, /never sources one/],
      ["clawback", "clawback", {}, /never sources one/],
      ["set_trust_line_flags", "set_trust_line_flags", {}, /never sources one/],
      ["an operation without a type (strict)", "", {}, /typeless operation/],
    ];
    for (const [label, type, extra, re] of loudShapes) {
      const v = verdict(type, extra);
      check(`loud: ${label}`, typeof v === "string" && re.test(v), v ?? "null");
    }

    /* Through the whole scheduled run, against the fake Horizon: the page, the halt and the cursor. */
    const scan = async (label: string, ops: Op[], expectHalt: boolean, detailRe?: RegExp) => {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      kv.set(OPS_CURSOR, "0");
      world.ops = ops;
      const r = await runWatchdog(config, SPONSOR, WORKER);
      if (expectHalt) {
        check(`${label}: pages the tripwire AND halts`, has(r.alerts, TRIPWIRE_FORBIDDEN_OP) && r.autoHalted && halted(), titles(r.alerts).join(" | "));
        if (detailRe) check(`${label}: the page says why`, detailRe.test(detail(r.alerts, TRIPWIRE_FORBIDDEN_OP)), detail(r.alerts, TRIPWIRE_FORBIDDEN_OP));
      } else {
        check(
          `${label}: no page, no halt, the cursor moves past it`,
          !has(r.alerts, TRIPWIRE_FORBIDDEN_OP) && !has(r.alerts, FORBIDDEN_OP_OLD_TITLE) && !r.autoHalted && !halted() && kv.get(OPS_CURSOR) === String(ops.length),
          `${titles(r.alerts, "page").join(" | ")} cursor ${kv.get(OPS_CURSOR)}`,
        );
      }
    };
    await scan(
      "a scheduled run over every allowed shape at once",
      [
        op("begin_sponsoring_future_reserves", SPONSOR, 1),
        op("create_account", SPONSOR, 2),
        op("invoke_host_function", SPONSOR, 3, 60_000, invoke(CONTRACT, "claim", [{ from: CONTRACT, to: other, amount: "0.5000000", asset_code: "USDC" }])),
        op("extend_footprint_ttl", SPONSOR, 4),
        op("restore_footprint", SPONSOR, 5),
        op("end_sponsoring_future_reserves", SPONSOR, 6),
        op("invoke_host_function", SPONSOR, 7, 60_000, invoke(CCTP_TESTNET_FORWARDER, "mint_and_forward")),
      ],
      false,
    );
    await scan("a sponsor-sourced create_account with a positive starting_balance", [op("create_account", SPONSOR, 1, 60_000, { starting_balance: "2.5000000" })], true, /starting balance of 2\.5000000 XLM/);
    await scan(
      "a sponsor-sourced invoke_host_function on the XLM SAC (a transfer out of the sponsor)",
      [op("invoke_host_function", SPONSOR, 1, 60_000, invoke(XLM_SAC, "transfer", [{ from: SPONSOR, to: other, amount: "50.0000000", asset_type: "native" }]))],
      true,
      new RegExp(`on ${XLM_SAC}`),
    );
    await scan("a sponsor-sourced liquidity_pool_deposit", [op("liquidity_pool_deposit", SPONSOR, 1)], true, /a liquidity_pool_deposit/);
    await scan("a sponsor-sourced change_trust", [op("change_trust", SPONSOR, 1)], true, /a change_trust/);
    await scan("a sponsor-sourced extend_footprint_ttl (routine TTL maintenance paid from the hot key)", [op("extend_footprint_ttl", SPONSOR, 1)], false);
    await scan("a sponsor-sourced restore_footprint", [op("restore_footprint", SPONSOR, 1)], false);
    await scan(
      "the same forbidden shapes sourced by somebody else",
      [
        op("create_account", other, 1, 60_000, { starting_balance: "100.0000000" }),
        op("liquidity_pool_deposit", other, 2),
        op("invoke_host_function", other, 3, 60_000, invoke(XLM_SAC, "transfer", [{ from: other, to: SPONSOR, amount: "1.0000000", asset_type: "native" }])),
      ],
      false,
    );
  }

  console.log("[30] governance events: the names OpenZeppelin 0.7.2 and the timelock really emit page; the names the old list carried do not");
  {
    const event = (name: string, extraTopics: string[] = [], value?: string) => ({
      topic: [topic(name), ...extraTopics],
      ledger: 999_990,
      txHash: "ee".repeat(32),
      ...(value ? { value } : {}),
    });
    const govTitles = (alerts: Alert[]) => titles(alerts).filter((t) => t.startsWith("Escrow governance event"));
    // Spelled out here, never taken from the code's own list: a list that drifts back to wrong names fails.
    const REAL = [
      "paused",
      "unpaused",
      "ownership_transfer",
      "ownership_transfer_completed",
      "ownership_renounced",
      "upgrade_proposed",
      "upgrade_cancelled",
      "upgraded",
      // LumenDrop 0.4.0's limits
      "limits_lowered",
      "limits_proposed",
      "limits_cancelled",
      "limits_applied",
    ];
    const STALE = ["ownership_transfer_started", "owner_set", "role_granted", "role_revoked"];
    // 0.4.0's returns are product events too: anyone may send an expired link home, nobody governs it.
    const PRODUCT = ["deposit", "claim", "reclaim", "newpool", "share", "repool", "returned", "pool_returned"];
    for (const name of REAL) {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      world.events = [event(name)];
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check(`"${name}" pages and never halts`, has(r.alerts, `Escrow governance event: ${name}`) && !r.autoHalted && !halted(), govTitles(r.alerts).join(" | "));
    }
    for (const name of STALE) {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      world.events = [event(name)];
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check(`the old list's "${name}", which no vendored crate emits, is no governance page`, govTitles(r.alerts).length === 0, govTitles(r.alerts).join(" | "));
    }
    for (const name of PRODUCT) {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      world.events = [event(name)];
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check(`the product's own "${name}" event is no governance page`, govTitles(r.alerts).length === 0, govTitles(r.alerts).join(" | "));
    }
    check("upgrade_proposed is the critical name the suite spells", UPGRADE_PROPOSED_EVENT === "upgrade_proposed");

    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.xlm = "20.0000000"; // a float page beside it, raised earlier in the run
    /* The timelock's exact encoding (contracts/lumen-drop 0.3.0): topics ["upgrade_proposed", wasm_hash
     * (BytesN<32>)], data a map {not_before: u64} in ledger seconds; the other two carry the hash the
     * same way and an EMPTY map as data, never void. 1,800,000,000 s is 2027-01-15T08:00:00Z. */
    const hashTopic = nativeToScVal(Buffer.from(OTHER_WASM, "hex"), { type: "bytes" }).toXDR("base64");
    const notBeforeMap = xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("not_before"), val: nativeToScVal(1_800_000_000n, { type: "u64" }) }),
    ]).toXDR("base64");
    const emptyMap = xdr.ScVal.scvMap([]).toXDR("base64");
    world.events = [event("upgrade_proposed", [hashTopic], notBeforeMap)];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const crit = r.alerts.find((a) => a.title === `Escrow governance event: ${UPGRADE_PROPOSED_EVENT}`);
      check("upgrade_proposed is the one CRITICAL alert", crit?.severity === "critical", crit?.severity);
      check(
        "its page names the scheduled wasm hash from the topic and the not_before from the data map, as a date",
        (crit?.detail ?? "").includes(`New bytecode ${OTHER_WASM} is SCHEDULED`) && /installable from 2027-01-15T08:00:00\.000Z \(not_before 1800000000, the 7-day timelock\)|from 2027-01-15T08:00:00\.000Z \(not_before 1800000000/.test(crit?.detail ?? ""),
        crit?.detail,
      );
      check("it says what to do if it was not you", /cancel_upgrade/.test(crit?.detail ?? "") && /7-day timelock/.test(crit?.detail ?? ""));
      check(
        "one mail, CRITICAL in the subject, the upgrade named first although the float and capacity pages were raised first",
        resend.length === 1 && /^CRITICAL: Lumenia testnet alert: Escrow governance event: upgrade_proposed \(\+2 more\)$/.test(resend[0]?.subject ?? ""),
        resend[0]?.subject,
      );
      check("the mail body lists the critical line first", (resend[0]?.text ?? "").startsWith("[CRITICAL] Escrow governance event: upgrade_proposed"));
      check("never a halt", !r.autoHalted && !halted());
    }
    for (const name of ["upgrade_cancelled", "upgraded"]) {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      world.events = [event(name, [hashTopic], emptyMap)];
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const d = detail(r.alerts, `Escrow governance event: ${name}`);
      check(
        `"${name}" with the hash topic and an EMPTY map as data pages, naming the hash (a void is never assumed)`,
        has(r.alerts, `Escrow governance event: ${name}`) && d.includes(`topics: ${OTHER_WASM}`) && /data: \{\}/.test(d) && !r.autoHalted,
        d,
      );
    }
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.events = [event("upgrade_proposed", [hashTopic], emptyMap)];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const d = detail(r.alerts, `Escrow governance event: ${UPGRADE_PROPOSED_EVENT}`);
      check("an upgrade_proposed without a readable not_before still pages critical and says the field was missing", r.alerts.some((a) => a.severity === "critical") && /no readable not_before/.test(d), d);
    }

    /* LumenDrop 0.4.0's limits: data maps with no topic beyond the name. A proposal carries
     * {not_before: u64, per_link: i128, total: i128} (keys sorted, as the SDK writes a struct). */
    check("limits_proposed is the critical name the suite spells", LIMITS_PROPOSED_EVENT === "limits_proposed");
    const limitsMap = (fields: Record<string, xdr.ScVal>) =>
      xdr.ScVal.scvMap(
        Object.keys(fields)
          .sort()
          .map((k) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: fields[k]! })),
      ).toXDR("base64");
    const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.events = [
      event("limits_proposed", [], limitsMap({ per_link: i128(50_000_000n), total: i128(5_000_000_000n), not_before: nativeToScVal(1_800_000_000n, { type: "u64" }) })),
    ];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const crit = r.alerts.find((a) => a.title === `Escrow governance event: ${LIMITS_PROPOSED_EVENT}`);
      check("a limits proposal is a CRITICAL alert", crit?.severity === "critical", crit?.severity);
      check(
        "its page names the new limits in USDC and the date they can be applied",
        /Looser escrow limits are SCHEDULED: 5 USDC per link and 500 USDC for the whole escrow, appliable from 2027-01-15T08:00:00\.000Z \(not_before 1800000000, the 7-day delay\)/.test(crit?.detail ?? ""),
        crit?.detail,
      );
      check("it says what to do if it was not you", /cancel_limits from the owner multisig/.test(crit?.detail ?? ""));
      check("one mail with CRITICAL in the subject", resend.length === 1 && /^CRITICAL: Lumenia testnet alert: Escrow governance event: limits_proposed/.test(resend[0]?.subject ?? ""), resend[0]?.subject);
      check("never a halt", !r.autoHalted && !halted());
    }
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.events = [event("limits_proposed", [], limitsMap({ per_link: xdr.ScVal.scvSymbol("x"), total: i128(1n) }))];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const d = detail(r.alerts, `Escrow governance event: ${LIMITS_PROPOSED_EVENT}`);
      check(
        "a proposal with an unreadable field still pages critical and says which field it could not read",
        r.alerts.some((a) => a.severity === "critical") && /\(no readable per_link\) per link and 0\.0000001 USDC/.test(d) && /no readable not_before/.test(d),
        d,
      );
    }
    for (const name of ["limits_lowered", "limits_cancelled", "limits_applied"]) {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      world.events = [event(name, [], limitsMap({ per_link: i128(10_000_000n), total: i128(1_000_000_000n) }))];
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const d = detail(r.alerts, `Escrow governance event: ${name}`);
      const a = r.alerts.find((x) => x.title === `Escrow governance event: ${name}`);
      check(
        `"${name}" pages (not critical), carrying its limits from the data map`,
        a?.severity === "page" && /data: \{"per_link":"10000000","total":"1000000000"\}/.test(d) && !r.autoHalted,
        d,
      );
    }
  }

  console.log("[31] the escrow's USDC balance entry on the SAC has rent of its own: inside the floor it pages with the --key-xdr command, missing it pages, otherwise it is in the info line");
  {
    const USDC_SAC = config.usdc.contractId(config.networkPassphrase);
    const keyXdr = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(CONTRACT).toScVal()]).toXDR("base64");
    const extendBalance = `stellar contract extend --id ${USDC_SAC} --key-xdr ${keyXdr} --ledgers-to-extend 3000000 --durability persistent --source-account <any funded key> --network testnet`;
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceUntil = world.latest + 100_000; // 5.8 days at 5 s per ledger; instance and code far away
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, STATE_EXPIRY_TITLE);
      check("inside the floor: the expiry page names the USDC balance entry as the soonest", has(r.alerts, STATE_EXPIRY_TITLE) && /^The USDC balance entry archives in 100000 ledgers, about 5\.8 days/.test(page), page.slice(0, 120));
      check("the page carries the extend command for it: the SAC as --id and the Balance key as --key-xdr", page.includes(extendBalance), page);
      check("and still the instance and the code commands", page.includes(`--id ${CONTRACT} --ledgers-to-extend`) && page.includes(`--wasm-hash ${WASM}`));
      check("each entry's days are listed", /instance until ledger 2000000, 57\.9 days/.test(page) && /USDC balance until ledger 1100000, 5\.8 days/.test(page), page);
      check("the entry was read from the SAC by its own key, once", trace.filter((t) => t === "rpc:getLedgerEntries:balance").length === 1, trace.filter((t) => t.startsWith("rpc:getLedgerEntries")).join(","));
      check("never a halt", !r.autoHalted && !halted());
    }
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceMissing = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, USDC_BALANCE_MISSING_TITLE);
      check("no live balance entry: a page, naming the key and the restore command, never a halt", has(r.alerts, USDC_BALANCE_MISSING_TITLE) && page.includes(`stellar contract restore --id ${USDC_SAC} --key-xdr ${keyXdr}`) && !r.autoHalted, page);
      check("the instance and the code are still reported", has(r.alerts, "Escrow contract state expiry") && /instance until ledger/.test(detail(r.alerts, "Escrow contract state expiry")));
      check("the run is still a full run: the check did its job", r.lastFullRun !== null);
    }
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check(
        "far from expiry: the info line counts the USDC balance entry with the other two",
        /USDC balance until ledger 2000000, 57\.9 days/.test(detail(r.alerts, "Escrow contract state expiry")) && !has(r.alerts, STATE_EXPIRY_TITLE) && !has(r.alerts, USDC_BALANCE_MISSING_TITLE),
        detail(r.alerts, "Escrow contract state expiry"),
      );
    }
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceUntil = world.latest + 380_000; // 22.0 days: just outside the 21-day floor
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("22 days left is outside the 21-day floor: an info line", !has(r.alerts, STATE_EXPIRY_TITLE));
    }
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceUntil = world.latest + 354_127; // what the mainnet entry had on 2026-11-08: 20.5 days
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("20.5 days left (the mainnet entry on 2026-11-08) is inside the floor: a page", has(r.alerts, STATE_EXPIRY_TITLE) && /about 20\.5 days/.test(detail(r.alerts, STATE_EXPIRY_TITLE)));
    }
  }

  console.log("[32] a store outage: the skipped scans are ONE line, info until the grace, then ONE page per outage, every other cooldown kept, no mail storm");
  {
    const LEDGER_CURSOR = `watchdog:ledger:${CONTRACT}`;
    const at = (t0: number, minutes: number, mode: "kv" | "kv-throw" | null) => {
      world.down.clear();
      if (mode) world.down.add(mode);
      return runWatchdog(config, SPONSOR, { ...WORKER, now: t0 + minutes * 60_000 });
    };
    const storeInfo = (r: Awaited<ReturnType<typeof runWatchdog>>) => titles(r.alerts, "info").includes(STORE_UNAVAILABLE_TITLE) && !titles(r.alerts, "page").includes(STORE_UNAVAILABLE_TITLE);
    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    kv.set(OPS_CURSOR, "5");
    kv.set(LEDGER_CURSOR, String(world.latest - 100));
    {
      const t0 = Date.now();
      // Six scheduled runs, 15 minutes apart, the store answering 500 or refusing the connection on every call.
      const runs = [await at(t0, 0, "kv"), await at(t0, 15, "kv"), await at(t0, 30, "kv-throw"), await at(t0, 45, "kv-throw"), await at(t0, 60, "kv"), await at(t0, 75, "kv-throw")];
      check(
        "no run pages a check of its own ('Watchdog check failed: ...') for a store error",
        runs.every((r) => !titles(r.alerts).some((t) => t.startsWith("Watchdog check failed"))),
        runs.map((r) => titles(r.alerts, "page").join("|")).join(" / "),
      );
      check("the first three runs carry one info line for the store", runs.slice(0, 3).every(storeInfo), runs.map((r) => titles(r.alerts).join("|")).join(" / "));
      check(
        "the line names the scans it skipped and why, and that nothing was restarted",
        /sponsor account \(the operations scan cursor could not be read \(the store answered 500\)/.test(detail(runs[0]!.alerts, STORE_UNAVAILABLE_TITLE)) &&
          /escrow governance \(the ledger cursor could not be read/.test(detail(runs[0]!.alerts, STORE_UNAVAILABLE_TITLE)) &&
          /SKIPPED, never restarted/.test(detail(runs[0]!.alerts, STORE_UNAVAILABLE_TITLE)) &&
          /ECONNREFUSED/.test(detail(runs[2]!.alerts, STORE_UNAVAILABLE_TITLE)),
        detail(runs[0]!.alerts, STORE_UNAVAILABLE_TITLE),
      );
      check("the first run says when it will page", /pages once if this lasts 45 minutes/.test(detail(runs[0]!.alerts, STORE_UNAVAILABLE_TITLE)));
      check(
        "the 45-minute run pages, once, saying how long",
        titles(runs[3]!.alerts, "page").includes(STORE_UNAVAILABLE_TITLE) && /Every run for 45 minutes \(since \d{4}-/.test(detail(runs[3]!.alerts, STORE_UNAVAILABLE_TITLE)),
        detail(runs[3]!.alerts, STORE_UNAVAILABLE_TITLE).slice(-160),
      );
      check(
        "the runs after it are info lines again, saying it was already paged",
        runs.slice(4).every((r) => storeInfo(r) && /already paged at \d{4}-/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE))),
        runs.slice(4).map((r) => detail(r.alerts, STORE_UNAVAILABLE_TITLE).slice(-80)).join(" / "),
      );
      check("six runs, ONE mail, about the store", resend.length === 1 && (resend[0]?.text ?? "").includes(STORE_UNAVAILABLE_TITLE), `${resend.length} mails`);
      check("no cursor moved and no scan was restarted", kv.get(OPS_CURSOR) === "5" && kv.get(LEDGER_CURSOR) === String(world.latest - 100) && opsRequests.length === 0);
      check("no heartbeat could be written, which is what the dead-man workflow reads", runs.every((r) => r.lastRun === null && r.lastFullRun === null));
      check("never a halt", runs.every((r) => !r.autoHalted) && !halted());

      const back = await at(t0, 90, null);
      check("the store answers again: no store line, a full run, the heartbeat stamped", !has(back.alerts, STORE_UNAVAILABLE_TITLE) && back.lastFullRun !== null && back.lastRun !== null, titles(back.alerts).join(" | "));
      check("and the scans continue from their cursors", opsRequests.length === 1 && (opsRequests[0] ?? "").includes("cursor=5"), opsRequests[0]);

      const second = [await at(t0, 120, "kv"), await at(t0, 135, "kv"), await at(t0, 150, "kv"), await at(t0, 165, "kv")];
      check(
        "a second outage is a new one: info again, then its own single page at 45 minutes",
        second.slice(0, 3).every(storeInfo) && titles(second[3]!.alerts, "page").includes(STORE_UNAVAILABLE_TITLE) && resend.length === 2,
        `${resend.length} mails`,
      );
    }

    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.xlm = "20.0000000"; // a float page alive through the outage
    kv.set(OPS_CURSOR, "5");
    {
      const t0 = Date.now();
      await at(t0, 0, null);
      check("the float page is mailed once while the store answers", resend.length === 1 && /float below the floor/i.test(resend[0]?.text ?? ""));
      const during = [await at(t0, 15, "kv"), await at(t0, 30, "kv"), await at(t0, 45, "kv"), await at(t0, 60, "kv")];
      check("the float page is still raised on every run of the outage", during.every((r) => has(r.alerts, "Sponsor float below the floor")));
      check(
        "but held by the stamp this isolate kept when it mailed: no re-mail on every run, only the store's single page",
        resend.length === 2 && (resend[1]?.text ?? "").includes(STORE_UNAVAILABLE_TITLE) && !/float below the floor/i.test(resend[1]?.text ?? ""),
        `${resend.length} mails: ${resend.map((m) => m.subject).join(" / ")}`,
      );
    }

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.down.add("kv");
    {
      const r = await runWatchdog(config, SPONSOR, { autoHalt: false, heartbeat: false, confirmDelayMs: 5 });
      check(
        "an operator's run (no heartbeat) still pages each store failure at once, by the check's own title",
        titles(r.alerts, "page").includes("Watchdog check failed: sponsor account") && titles(r.alerts, "page").includes("Watchdog check failed: escrow governance") && !has(r.alerts, STORE_UNAVAILABLE_TITLE),
        titles(r.alerts).join(" | "),
      );
    }
  }

  console.log("[33] one page per EVENT: a second, different proposal inside the cooldown is mailed, the same event read twice is mailed once");
  {
    /* 2026-12-11 on testnet: a proposal was mailed at 18:00 UTC; at 18:09 the owner cancelled it and
     * proposed another wasm; the 18:15 run raised both, and the cooldown, which counted by title, held
     * the second "upgrade_proposed" as a repeat. Raised only in the run that scans its ledger, it was
     * never mailed. These are the same three events, with the ids and hashes the RPC returned. */
    const ev = (name: string, id: string, ledger: number, txByte: string) => ({ id, topic: [topic(name)], ledger, txHash: txByte.repeat(32) });
    const first = ev(UPGRADE_PROPOSED_EVENT, "0026618287450263552-0000000000", 999_990, "b3");
    const cancel = ev("upgrade_cancelled", "0026619253817950208-0000000000", 1_000_100, "6e");
    const second = ev(UPGRADE_PROPOSED_EVENT, "0026619262407905280-0000000000", 1_000_102, "d1");
    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    mailOn();
    world.events = [first];
    await runWatchdog(config, SPONSOR, WORKER);
    check("the first proposal is mailed", resend.length === 1 && resend[0]!.text.includes("b3".repeat(32)), resend.map((m) => m.subject).join(" / "));
    world.latest = 1_000_200;
    world.events = [first, cancel, second];
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("the next run raises the cancel and the second proposal", has(r.alerts, "Escrow governance event: upgrade_cancelled") && has(r.alerts, `Escrow governance event: ${UPGRADE_PROPOSED_EVENT}`));
    check(
      "and MAILS the second proposal, although the first one's title is inside the cooldown",
      resend.length === 2 && resend[1]!.text.includes("d1".repeat(32)) && /CRITICAL/.test(resend[1]!.subject),
      resend.map((m) => m.subject).join(" / "),
    );
    check("with the cancel in the same mail", (resend[1]?.text ?? "").includes("6e".repeat(32)));
    check("and without the first proposal, which this run did not read", !(resend[1]?.text ?? "").includes("b3".repeat(32)));
    // The scan reads the same ledgers again (a cursor the store lost): the same three events, no mail.
    kv.delete(`watchdog:ledger:${config.lumendropContract}`);
    const again = await runWatchdog(config, SPONSOR, WORKER);
    check("the same events read again are raised again", titles(again.alerts).filter((t) => t.startsWith("Escrow governance event")).length === 3);
    check("but mailed once: no third mail", resend.length === 2, resend.map((m) => m.subject).join(" / "));
  }
  quiet();
  {
    const page = (key?: string): Alert => ({ severity: "page", title: "A one-shot page", detail: key ?? "none", ...(key ? { key } : {}) });
    check("an alert without a key counts by its title alone, as before", cooldownSlug(page()) === "a-one-shot-page");
    check("an alert with a key counts by its title and the event", cooldownSlug(page("0026619262407905280-0000000000")) === "a-one-shot-page-0026619262407905280-0000000000");
    await markAlerted([page("op-1")], "testnet");
    check("the same event, once mailed, is held", (await withoutRepeats([page("op-1")], "testnet")).length === 0);
    const due = await withoutRepeats([page("op-1"), page("op-2")], "testnet");
    check("a different event under the same title is due inside the cooldown", due.length === 1 && due[0]!.key === "op-2");
    check("and a keyed stamp does not hold the title-only alert", (await withoutRepeats([page()], "testnet")).length === 1);
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  mailOn();
  world.ops = [op("set_options", SPONSOR, 2)];
  {
    await runWatchdog(config, SPONSOR, WORKER);
    check("a forbidden operation pages", resend.length === 1 && resend[0]!.text.includes(op("set_options", SPONSOR, 2).transaction_hash));
    world.ops = [op("set_options", SPONSOR, 2), op("set_options", SPONSOR, 5)];
    await runWatchdog(config, SPONSOR, WORKER);
    check(
      "and a SECOND forbidden operation inside the cooldown is mailed too, by its own transaction",
      resend.length === 2 && resend[1]!.text.includes(op("set_options", SPONSOR, 5).transaction_hash),
      resend.map((m) => m.subject).join(" / "),
    );
  }

  console.log("[34] an announced install (LUMENDROP_WASM_NEXT): one page asking for the re-pin, never a halt; any other hash still halts");
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  process.env.LUMENDROP_WASM_NEXT = OTHER_WASM;
  world.runningWasm = OTHER_WASM;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("the announced hash running: no tripwire", !has(r.alerts, TRIPWIRE_WASM_CHANGED), titles(r.alerts).join(" | "));
    check("and no halt", !r.autoHalted && !halted());
    check("one page asking for the re-pin", titles(r.alerts, "page").includes(WASM_INSTALLED_AS_ANNOUNCED));
    check("the page names the exact pin to set", detail(r.alerts, WASM_INSTALLED_AS_ANNOUNCED).includes(`LUMENDROP_WASM_HASH = "${OTHER_WASM}"`));
    check("it is keyed by the installed hash (mailed once, not every run)", r.alerts.find((a) => a.title === WASM_INSTALLED_AS_ANNOUNCED)?.key === `installed:${OTHER_WASM}`);
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  process.env.LUMENDROP_WASM_NEXT = OTHER_WASM;
  world.runningWasm = "c".repeat(64);
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("a hash that is neither the pin nor the announced one: the tripwire, as before", has(r.alerts, TRIPWIRE_WASM_CHANGED));
    check("and it halts", r.autoHalted && halted());
  }
  quiet();
  process.env.LUMENDROP_WASM_HASH = WASM;
  process.env.LUMENDROP_WASM_NEXT = "not-a-hash";
  world.runningWasm = OTHER_WASM;
  {
    const r = await runWatchdog(config, SPONSOR, WORKER);
    check("a malformed LUMENDROP_WASM_NEXT announces nothing: the tripwire fires", has(r.alerts, TRIPWIRE_WASM_CHANGED) && r.autoHalted);
  }
  delete process.env.LUMENDROP_WASM_NEXT;
  world.runningWasm = WASM;

  console.log("[35] the issuer's flags on the escrow's USDC: a frozen balance is CRITICAL and never a halt, a clawback flag pages, an unread shape pages");
  {
    const USDC_SAC = config.usdc.contractId(config.networkPassphrase);
    /* The two live entries, as `getLedgerEntries` returned them on 2026-12-11 (testnet escrow CAMCI5VP...,
     * mainnet escrow CAC5JYQ2...). The decoder is checked against what the ledger really holds, not
     * only against the entry this suite builds. */
    const LIVE_TESTNET =
      "AAAABgAAAAAAAAABUEXNXsBymnaP1a0CUFhS308Cjc6DDlrFIgm6SEg7LwEAAAAQAAAAAQAAAAIAAAAPAAAAB0JhbGFuY2UAAAAAEgAAAAEYJHaviuFF+PyCl59f4JLqImA4tL7dwN9NXA104sam3QAAAAEAAAARAAAAAQAAAAMAAAAPAAAABmFtb3VudAAAAAAACgAAAAAAAAAAAAAAAAdU1MAAAAAPAAAACmF1dGhvcml6ZWQAAAAAAAAAAAABAAAADwAAAAhjbGF3YmFjawAAAAAAAAAA";
    const LIVE_MAINNET =
      "AAAABgAAAAAAAAABre/OWa7lKWj3YGHUlMJSW3Vln6QpamX0me8p5WR35JYAAAAQAAAAAQAAAAIAAAAPAAAAB0JhbGFuY2UAAAAAEgAAAAEF1OIauQlU94S4vqEbzJgi7opUhqzVSczxQLEKnaTIiwAAAAEAAAARAAAAAQAAAAMAAAAPAAAABmFtb3VudAAAAAAACgAAAAAAAAAAAAAAAADk4cAAAAAPAAAACmF1dGhvcml6ZWQAAAAAAAAAAAABAAAADwAAAAhjbGF3YmFjawAAAAAAAAAA";
    const t = sacBalanceOf(LIVE_TESTNET);
    const m = sacBalanceOf(LIVE_MAINNET);
    check("the live testnet entry decodes: 12.3 USDC, authorized, no clawback", t?.amount === 123_000_000n && t.authorized === true && t.clawback === false, JSON.stringify(t, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)));
    check("the live mainnet entry decodes: 1.5 USDC, authorized, no clawback", m?.amount === 15_000_000n && m.authorized === true && m.clawback === false, JSON.stringify(m, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v)));
    check("an instance entry is not a balance: null", sacBalanceOf(instanceEntryXdr(WASM)) === null);
    check("text that is not XDR: null, never a throw", sacBalanceOf("not base64 xdr") === null && sacBalanceOf("") === null);
    world.balanceOddShape = true;
    check("a bare amount where the map should be: null", sacBalanceOf(balanceEntryXdr(USDC_SAC)) === null);
    world.balanceOddShape = false;

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const line = detail(r.alerts, USDC_BALANCE_INFO_TITLE);
      check("an authorized balance: one info line with the amount, nothing mailed", titles(r.alerts, "info").includes(USDC_BALANCE_INFO_TITLE) && line === "1.5 USDC held by the escrow, authorized by the issuer, not open to clawback.", line);
      check("and no issuer page", !has(r.alerts, USDC_FROZEN_TITLE) && !has(r.alerts, USDC_CLAWBACK_TITLE) && !has(r.alerts, USDC_FLAGS_UNREAD_TITLE));
      check("it cost no request of its own: the balance entry is still read once", trace.filter((x) => x === "rpc:getLedgerEntries:balance").length === 1);
    }

    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceAuthorized = false;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, USDC_FROZEN_TITLE);
      check("authorized = false: a CRITICAL alert", titles(r.alerts, "critical").includes(USDC_FROZEN_TITLE), titles(r.alerts).join(" | "));
      check("it names the escrow, the asset contract and the amount held", page.includes(CONTRACT) && page.includes(USDC_SAC) && page.includes("holding 1.5 USDC"), page);
      check("it says what stops: claims, take-backs, returns and new deposits", /every claim, take-back and automatic return fails/.test(page) && /every new\s+deposit/.test(page), page);
      check("it carries the read-only command that confirms it", page.includes(`stellar contract invoke --id ${USDC_SAC} --network testnet --source-account <any funded account> --send=no -- authorized --id ${CONTRACT}`), page);
      check("NEVER a halt: the sponsor keeps running and the halt key is unset", !r.autoHalted && !halted() && !has(r.alerts, AUTO_HALT_TITLE));
      check("the page says why it did not halt", /has NOT halted the sponsor/.test(page));
      check("it is mailed, with a CRITICAL subject", resend.length === 1 && /^CRITICAL/.test(resend[0].subject) && resend[0].text.includes(USDC_FROZEN_TITLE), resend.map((x) => x.subject).join(" | "));
      check("the run is still a full run: the check did its job", r.lastFullRun !== null);
      check("the expiry line is still reported beside it", has(r.alerts, "Escrow contract state expiry"));
      check("no 'all fine' info line while frozen", !has(r.alerts, USDC_BALANCE_INFO_TITLE));
    }
    {
      // The next scheduled run, fifteen minutes on, the balance still frozen: raised again, mailed once.
      const r = await runWatchdog(config, SPONSOR, { ...WORKER, now: Date.now() + 15 * 60_000 });
      check("still frozen on the next run: raised again", has(r.alerts, USDC_FROZEN_TITLE));
      check("and not mailed a second time inside the cooldown", resend.length === 1, String(resend.length));
    }

    quiet();
    mailOn();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceClawback = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, USDC_CLAWBACK_TITLE);
      check("clawback = true: a page, not critical", titles(r.alerts, "page").includes(USDC_CLAWBACK_TITLE) && !titles(r.alerts, "critical").includes(USDC_CLAWBACK_TITLE));
      check("it names the issuer to check on Horizon", page.includes(`/accounts/${config.usdc.getIssuer()}`) && page.includes("auth_clawback_enabled"), page);
      check("never a halt", !r.autoHalted && !halted());
      check("an authorized balance is not called frozen", !has(r.alerts, USDC_FROZEN_TITLE));
    }

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceAuthorized = false;
    world.balanceClawback = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("frozen AND open to clawback: both are raised", has(r.alerts, USDC_FROZEN_TITLE) && has(r.alerts, USDC_CLAWBACK_TITLE));
    }

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceOddShape = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, USDC_FLAGS_UNREAD_TITLE);
      check("a live entry of another shape: a page that says the flags were not read", titles(r.alerts, "page").includes(USDC_FLAGS_UNREAD_TITLE), titles(r.alerts).join(" | "));
      check("it gives the command to read the flag by hand", page.includes(`-- authorized --id ${CONTRACT}`), page);
      check("it is not reported as fine, and not as frozen", !has(r.alerts, USDC_BALANCE_INFO_TITLE) && !has(r.alerts, USDC_FROZEN_TITLE));
      check("never a halt", !r.autoHalted && !halted());
    }

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    world.balanceMissing = true;
    world.balanceAuthorized = false;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("no live entry: the missing-entry page alone, no flag is guessed", has(r.alerts, USDC_BALANCE_MISSING_TITLE) && !has(r.alerts, USDC_FROZEN_TITLE) && !has(r.alerts, USDC_FLAGS_UNREAD_TITLE) && !has(r.alerts, USDC_BALANCE_INFO_TITLE));
    }
  }

  console.log("[36] the return sweep's backlog: a parked link pages when the count changes and once a week, an overdue link pages until it clears, an escrow older than 0.4.0 is a line");
  {
    const SCOPE = { network: "testnet" as const, contract: CONTRACT };
    const T = Date.parse("2027-01-15T12:00:00.000Z");
    const NOW = Math.floor(T / 1000);
    const link = (n: number, kind: "d" | "p" = "d") => `${kind}:${n.toString(16).padStart(64, "0")}`;
    const waitingAt = (...rows: Array<[string, number]>) => zsets.set(dueKey(SCOPE), new Map(rows));
    const parkedAt = (...rows: Array<[string, number]>) => zsets.set(parkedKey(SCOPE), new Map(rows));
    const stamp = (agoSeconds: number, extra: Record<string, unknown> = {}) =>
      kv.set(sweepStampKey(SCOPE), JSON.stringify({ at: new Date((NOW - agoSeconds) * 1000).toISOString(), looked: 3, returned: 2, unconfirmed: 0, settled: 1, waiting: 0, parked: 0, ...extra }));
    const at = (minutes = 0, options: WatchdogOptions = WORKER) => runWatchdog(config, SPONSOR, { ...options, now: T + minutes * 60_000 });
    const indexReads = () => trace.filter((x) => x.startsWith(`kv:pipeline ZCARD ${dueKey(SCOPE)}`));
    const start = (): void => {
      quiet();
      mailOn();
      process.env.LUMENDROP_WASM_HASH = WASM;
    };
    const OVERDUE = RETURNS_OVERDUE_AFTER_SECONDS;

    check("the bounds: overdue past 6 hours, a sweep stale past an hour, a parked count mailed again after a week", OVERDUE === 21_600 && RETURN_SWEEP_STALE_AFTER_SECONDS === 3_600 && RETURNS_PARKED_HOLD_MS === 604_800_000);

    start();
    {
      const r = await at();
      const line = detail(r.alerts, RETURNS_INFO_TITLE);
      check("an empty index: one info line, no page", titles(r.alerts, "info").includes(RETURNS_INFO_TITLE) && line === "0 waiting, 0 due now, 0 parked; no scheduled sweep has left a stamp.", line);
      check("the check counts toward a full run", r.checked.includes("returns") && r.lastFullRun !== null, r.checked.join(","));
      check("ONE store round trip, and it reads the counts, the stamp and the head", indexReads().length === 1 && /ZCARD .*:due, ZCOUNT .*:due, ZCARD .*:parked, GET .*:lastsweep, ZRANGEBYSCORE .*:due$/.test(indexReads()[0] ?? ""), indexReads().join(" || "));
      check("nothing mailed", resend.length === 0);
    }

    start();
    waitingAt([link(1), NOW + 3_600], [link(2, "p"), NOW - 600]);
    stamp(300);
    {
      const r = await at();
      const line = detail(r.alerts, RETURNS_INFO_TITLE);
      check("a link ten minutes past its time with the sweep running: a line, not a page", !has(r.alerts, RETURNS_OVERDUE_TITLE) && /^2 waiting, 1 due now, 0 parked; the last sweep ran 5 minutes ago \(2027-01-15T11:55:00\.000Z\): looked at 3, returned 2, unconfirmed 0, parked 0\.$/.test(line), line);
    }

    start();
    waitingAt([link(1), NOW - OVERDUE]);
    stamp(300);
    {
      const r = await at();
      check("exactly six hours past its time is not yet overdue", !has(r.alerts, RETURNS_OVERDUE_TITLE) && has(r.alerts, RETURNS_INFO_TITLE));
    }

    start();
    waitingAt([link(1), NOW - OVERDUE - 60], [link(2), NOW - 120], [link(3), NOW + 9_000]);
    stamp(300);
    {
      const r = await at();
      const page = detail(r.alerts, RETURNS_OVERDUE_TITLE);
      check("six hours and a minute past its time: a page", titles(r.alerts, "page").includes(RETURNS_OVERDUE_TITLE), titles(r.alerts).join(" | "));
      check("it counts the due links and says how long the oldest has waited, and since when", /^2 expired links are past their time/.test(page) && page.includes("the oldest has waited 6.0 hours, since 2027-01-15T05:59:00.000Z"), page);
      check("a sweep that runs and ends on time is a queue longer than it drains", page.includes("The sweep runs and the queue is longer than it drains (two returns a run): the last sweep ran 5 minutes ago"), page);
      check("it says nothing is lost and how a sender gets the money meanwhile", page.includes("Nothing is lost: each sender can take their link back themselves"), page);
      check("the counts close it", page.endsWith("(3 waiting, 2 due now, 0 parked.)"), page.slice(-60));
      check("never a halt", !r.autoHalted && !halted());
      check("mailed once", resend.length === 1 && resend[0].text.includes(RETURNS_OVERDUE_TITLE), String(resend.length));
      check("still a full run: the check did its job", r.lastFullRun !== null);
      const again = await at(15);
      check("fifteen minutes on, still overdue: raised again, not mailed again", has(again.alerts, RETURNS_OVERDUE_TITLE) && resend.length === 1, String(resend.length));
      // The sweep catches up: the rows are gone.
      waitingAt([link(3), NOW + 9_000]);
      const cleared = await at(30);
      check("the queue drains: the page is gone and the line is back", !has(cleared.alerts, RETURNS_OVERDUE_TITLE) && has(cleared.alerts, RETURNS_INFO_TITLE));
      waitingAt([link(4), NOW - OVERDUE - 3_600]);
      const back = await at(45);
      check("it falls behind again inside the cooldown: mailed at once, because it had cleared", has(back.alerts, RETURNS_OVERDUE_TITLE) && resend.length === 2, String(resend.length));
    }

    start();
    waitingAt([link(1), NOW - 8 * 3_600]);
    stamp(300, { returned: 0, stopped: "the day's budget is spent" });
    {
      const r = await at();
      const page = detail(r.alerts, RETURNS_OVERDUE_TITLE);
      check("a sweep that ends early: the page carries the run's own reason", /^1 expired link is past its time/.test(page) && page.includes("The sweep runs and ends early: the last sweep ran 5 minutes ago") && page.includes("and stopped early because the day's budget is spent"), page);
    }

    start();
    waitingAt([link(1), NOW - 8 * 3_600]);
    stamp(RETURN_SWEEP_STALE_AFTER_SECONDS + 60);
    {
      const r = await at();
      const page = detail(r.alerts, RETURNS_OVERDUE_TITLE);
      check("a stamp older than an hour: the sweep itself has stopped", page.includes("The sweep itself has stopped: the last sweep ran 61 minutes ago") && page.includes("It is skipped while the sponsor is halted"), page);
    }

    start();
    waitingAt([link(1), NOW - 8 * 3_600]);
    {
      const r = await at();
      check("no stamp at all: the same page, saying no sweep has left one", detail(r.alerts, RETURNS_OVERDUE_TITLE).includes("The sweep itself has stopped: no scheduled sweep has left a stamp"), detail(r.alerts, RETURNS_OVERDUE_TITLE));
    }

    start();
    waitingAt([link(1), NOW - 8 * 3_600]);
    kv.set(sweepStampKey(SCOPE), "{not json");
    {
      const r = await at();
      check("a stamp that does not parse counts as none", detail(r.alerts, RETURNS_OVERDUE_TITLE).includes("no scheduled sweep has left a stamp"));
    }

    start();
    waitingAt([link(1), NOW - 9 * 86_400], [link(2), NOW - 3 * 86_400]);
    stamp(300, { looked: 1, returned: 0, stopped: SWEEP_STOPPED_UNSUPPORTED });
    {
      const r = await at();
      const line = detail(r.alerts, RETURNS_WAIT_FOR_UPGRADE_TITLE);
      check("an escrow older than 0.4.0, with the sweep running and saying so: an info line, never a page", titles(r.alerts, "info").includes(RETURNS_WAIT_FOR_UPGRADE_TITLE) && !has(r.alerts, RETURNS_OVERDUE_TITLE), titles(r.alerts).join(" | "));
      check("the line says who takes a link back meanwhile, and how long the oldest has waited", line.includes("each sender takes an expired link back themselves") && line.includes("the oldest has waited 216.0 hours"), line);
      check("nothing mailed for it", resend.length === 0, String(resend.length));
    }

    start();
    waitingAt([link(1), NOW - 9 * 86_400]);
    stamp(3 * 3_600, { stopped: SWEEP_STOPPED_UNSUPPORTED });
    {
      const r = await at();
      check("the same reason on a STALE stamp is no excuse: the sweep has stopped, a page", has(r.alerts, RETURNS_OVERDUE_TITLE) && !has(r.alerts, RETURNS_WAIT_FOR_UPGRADE_TITLE) && detail(r.alerts, RETURNS_OVERDUE_TITLE).includes("The sweep itself has stopped"));
    }

    start();
    parkedAt([link(7), NOW - 86_400]);
    stamp(300);
    {
      const r = await at();
      const page = detail(r.alerts, RETURNS_PARKED_TITLE);
      check("one parked link: a page", titles(r.alerts, "page").includes(RETURNS_PARKED_TITLE), titles(r.alerts).join(" | "));
      check("it speaks of one link, names the store's set and the route that tries again", /^1 expired link has used up twenty tries at going back to its sender/.test(page) && page.includes(parkedKey(SCOPE)) && page.includes("POST /v2-return {linkHex, kind}"), page);
      check("it says where the money is and that nobody else can be paid", page.includes("The money is still in the escrow for the sender, and nothing can pay it to anybody else"), page);
      check("no 'all quiet' line beside it", !has(r.alerts, RETURNS_INFO_TITLE));
      check("never a halt, and still a full run", !r.autoHalted && !halted() && r.lastFullRun !== null);
      check("mailed once", resend.length === 1 && resend[0].text.includes(RETURNS_PARKED_TITLE), String(resend.length));
      await at(15);
      check("the next run: not mailed again", resend.length === 1, String(resend.length));
      await at(7 * 60);
      check("seven hours on, past the six-hour cooldown every other page has: still held", resend.length === 1, String(resend.length));
      await at(6 * 24 * 60);
      check("six days on: still held", resend.length === 1, String(resend.length));
      parkedAt([link(7), NOW - 86_400], [link(8, "p"), NOW]);
      const two = await at(6 * 24 * 60 + 15);
      check("a second link is parked: mailed at once, and it says two", resend.length === 2 && /^2 expired links have used up twenty tries at going back to their senders/.test(detail(two.alerts, RETURNS_PARKED_TITLE)), `${resend.length} ${detail(two.alerts, RETURNS_PARKED_TITLE).slice(0, 80)}`);
      parkedAt([link(8, "p"), NOW]);
      await at(6 * 24 * 60 + 30);
      check("one comes off (its sender was paid): the count is one again, still inside ITS week, so nothing is mailed", resend.length === 2, String(resend.length));
      await at(7 * 24 * 60 + 15);
      check("a week after the first mail, the count unchanged: mailed again", resend.length === 3, String(resend.length));
      parkedAt();
      const none = await at(7 * 24 * 60 + 30);
      check("nothing parked any more: the page is gone", !has(none.alerts, RETURNS_PARKED_TITLE) && has(none.alerts, RETURNS_INFO_TITLE));
    }

    start();
    parkedAt([link(7), NOW - 86_400]);
    waitingAt([link(1), NOW - 8 * 3_600]);
    stamp(300);
    {
      const r = await at();
      check("parked AND overdue: both pages, each on its own", has(r.alerts, RETURNS_PARKED_TITLE) && has(r.alerts, RETURNS_OVERDUE_TITLE));
    }

    start();
    world.returnIndexFails = true;
    {
      const r = await at();
      check("the index cannot be read on a scheduled run: no page of its own, the store's one line names it", !has(r.alerts, "Watchdog check failed: return sweep") && /return sweep \(the return index could not be read/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE)), titles(r.alerts).join(" | "));
      check("and the run is not a full run", !r.checked.includes("returns") && r.lastFullRun === null);
      check("an unread index is never reported as an empty one", !has(r.alerts, RETURNS_INFO_TITLE));
    }
    start();
    world.returnIndexFails = true;
    {
      const r = await at(0, {});
      check("the same on an operator's read-only run: a page that says what is unobserved", titles(r.alerts, "page").includes("Watchdog check failed: return sweep") && /Parked and overdue returns are unobserved/.test(detail(r.alerts, "Watchdog check failed: return sweep")));
    }

    start();
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    {
      const r = await at(0, {});
      check("with no store there is no index: the check has nothing to read and says nothing", r.checked.includes("returns") && !has(r.alerts, RETURNS_INFO_TITLE) && !has(r.alerts, RETURNS_OVERDUE_TITLE) && !has(r.alerts, RETURNS_PARKED_TITLE));
    }

    // The hold an alert names for itself, on the cooldown's own functions.
    start();
    {
      const own: Alert = { severity: "page", title: "A state that lasts", detail: "d", key: "count-1", holdMs: 3 * 24 * 60 * 60_000 };
      const plain: Alert = { severity: "page", title: "An event", detail: "d", key: "tx-1" };
      await markAlerted([own, plain], "testnet", T);
      const sevenHours = await withoutRepeats([own, plain], "testnet", { now: T + 7 * 60 * 60_000 });
      check("past the default cooldown: the alert with its own hold is still held, the plain event is due", sevenHours.length === 1 && sevenHours[0] === plain, sevenHours.map((a) => a.title).join(","));
      const fourDays = await withoutRepeats([own], "testnet", { now: T + 4 * 24 * 60 * 60_000 });
      check("past its own hold: due again", fourDays.length === 1);
      resetWatchdogMemory();
      const stored = await withoutRepeats([own], "testnet", { now: T + 7 * 60 * 60_000 });
      check("a cold isolate reads the same hold from the store's stamp", stored.length === 0);
    }
  }

  console.log("[37] who controls the escrow: the owner, its signers and its thresholds against a pin; any change is CRITICAL and never a halt");
  {
    const BASELINE = ownerBaselineKey(CONTRACT);
    const STRANGER = ownerKey(210);
    const OWNER_CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 9));
    /** The line the watchdog writes for the fake world as it stands. */
    const lineNow = (owner = OWNER): string =>
      `v1 owner=${owner} master=${world.ownerMaster} thresholds=${world.ownerThresholds.join("/")} signers=${
        world.ownerSigners.length === 0
          ? "-"
          : [...world.ownerSigners]
              .sort((a, b) => (a[0] < b[0] ? -1 : 1))
              .map(([k, w]) => `${k}:${w}`)
              .join(",")
      }`;
    const start = (pin: string | null = OWNER_LINE): void => {
      quiet();
      mailOn();
      process.env.LUMENDROP_WASM_HASH = WASM;
      if (pin !== null) process.env.LUMENDROP_OWNER_PIN = pin;
    };
    const baselineTouches = () => trace.filter((x) => x.includes(BASELINE));
    const OWNER_PAGES = [OWNER_CHANGED_TITLE, OWNER_SIGNERS_CHANGED_TITLE, OWNER_ACCOUNT_MISSING_TITLE, OWNER_PIN_INVALID_TITLE, OWNER_UNREAD_TITLE];
    const noOwnerPage = (alerts: Alert[]) => OWNER_PAGES.every((t) => !has(alerts, t));
    const neverHalted = (r: { autoHalted: boolean; alerts: Alert[] }) => !r.autoHalted && !halted() && !has(r.alerts, AUTO_HALT_TITLE);

    check("the baseline key names the contract", BASELINE === `watchdog:owner:${CONTRACT}`, BASELINE);
    check("the fake world's owner is a two-of-three, as both live escrows are", OWNER_LINE === lineNow() && /master=1 thresholds=2\/2\/2 signers=G[A-Z2-7]{55}:1,G[A-Z2-7]{55}:1$/.test(OWNER_LINE), OWNER_LINE);

    // ---- pinned, and the ledger agrees ----
    start();
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const line = detail(r.alerts, OWNER_INFO_TITLE);
      check("pinned and equal: one info line that says how many keys act", titles(r.alerts, "info").includes(OWNER_INFO_TITLE) && line === `${OWNER_LINE}; 2 keys together act as the owner. As expected (pinned).`, line);
      check("and no owner page", noOwnerPage(r.alerts), titles(r.alerts).join(" | "));
      check("the check counts toward a full run", r.checked.includes("escrow-owner") && r.lastFullRun !== null, r.checked.join(","));
      check("it cost no request of its own: the account entry rode with the balance read", trace.filter((x) => x === "rpc:getLedgerEntries:balance").length === 1 && trace.filter((x) => x === "rpc:getLedgerEntries:account").length === 0, trace.filter((x) => x.startsWith("rpc:getLedgerEntries")).join(","));
      check("the account it asked for is the owner the instance names, once", accountReads.length === 1 && accountReads[0] === OWNER, accountReads.join(","));
      check("with a pin the store is never asked for a baseline, nor given one", baselineTouches().length === 0 && !kv.has(BASELINE), baselineTouches().join(" | "));
      check("nothing mailed", resend.length === 0, resend.map((x) => x.subject).join(" | "));
    }
    start(`  ${OWNER_LINE}\n`);
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("space around the pin is not a difference", has(r.alerts, OWNER_INFO_TITLE) && noOwnerPage(r.alerts));
    }
    start(`v1 owner=${OWNER} master=1 thresholds=2/2/2 signers=${[OWNER_SIGNER_A, OWNER_SIGNER_B].sort().reverse().map((k) => `${k}:1`).join(",")}`);
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("nor is the order the signers are written in", has(r.alerts, OWNER_INFO_TITLE) && noOwnerPage(r.alerts), titles(r.alerts).join(" | "));
    }
    start();
    kv.set(BASELINE, "v1 owner=none");
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("the pin wins over a baseline the store holds, which is not even read", /As expected \(pinned\)\.$/.test(detail(r.alerts, OWNER_INFO_TITLE)) && baselineTouches().length === 0 && kv.get(BASELINE) === "v1 owner=none");
    }

    // ---- a signer is ADDED ----
    start();
    world.ownerSigners.push([STRANGER, 1]);
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_SIGNERS_CHANGED_TITLE);
      check("a signer added: a CRITICAL alert", titles(r.alerts, "critical").includes(OWNER_SIGNERS_CHANGED_TITLE), titles(r.alerts).join(" | "));
      check("it says which key, in words", page.includes(`signer ${STRANGER} was ADDED with weight 1`), page);
      check("it names the escrow and where the expectation came from", page.includes(`Who controls the escrow ${CONTRACT} is not what LUMENDROP_OWNER_PIN expects`), page);
      check("it shows both lines, expected and on the ledger", page.includes(`Expected: ${OWNER_LINE}.`) && page.includes(`On the ledger: ${lineNow()}.`), page);
      check("it says no contract event would have marked it", page.includes("No contract event marks a change of signers, so this reading is the only signal."), page);
      check("it carries the re-pin for a planned change, with the new line ready to paste", page.includes(`If it was you, set LUMENDROP_OWNER_PIN = "${lineNow()}" in wrangler.toml and deploy this Worker.`), page);
      check("and what to do if it was not planned", page.includes("ops/RUNBOOK_SPONSOR_KEY.md section 4") && page.includes("only the owner can cancel it"), page);
      check("an extra key that changes nothing about how many must sign is not dressed up as that", !page.includes("acting as the owner"), page);
      check("NEVER a halt: the sponsor keeps running and the halt key is unset", neverHalted(r));
      check("it is mailed, with a CRITICAL subject", resend.length === 1 && /^CRITICAL/.test(resend[0].subject) && resend[0].text.includes(OWNER_SIGNERS_CHANGED_TITLE), resend.map((x) => x.subject).join(" | "));
      check("the run is still a full run: the check did its job", r.checked.includes("escrow-owner") && r.lastFullRun !== null);
      check("no 'as expected' line beside it", !has(r.alerts, OWNER_INFO_TITLE));
      check("the pin is the operator's to move: the watchdog wrote nothing", baselineTouches().length === 0);
    }
    {
      const r = await runWatchdog(config, SPONSOR, { ...WORKER, now: Date.now() + 15 * 60_000 });
      check("still changed on the next run: raised again", has(r.alerts, OWNER_SIGNERS_CHANGED_TITLE));
      check("and not mailed a second time inside the cooldown", resend.length === 1, String(resend.length));
    }

    // ---- a signer is REMOVED ----
    start();
    world.ownerSigners = [[OWNER_SIGNER_A, 1]];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_SIGNERS_CHANGED_TITLE);
      check("a signer removed: CRITICAL, and it names the key and the weight it had", titles(r.alerts, "critical").includes(OWNER_SIGNERS_CHANGED_TITLE) && page.includes(`signer ${OWNER_SIGNER_B} (weight 1) was REMOVED`), page);
      check("two of the two keys left still have to sign: no claim that fewer do", !page.includes("acting as the owner"), page);
      check("never a halt", neverHalted(r));
    }
    start();
    world.ownerSigners = [];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_SIGNERS_CHANGED_TITLE);
      check("both co-signers removed: the master key alone cannot reach the threshold, and the page says nobody can act", page.includes("took 2 keys together and now takes no set of its keys") && page.includes("signers=-"), page);
    }

    // ---- a weight is RAISED ----
    start();
    world.ownerSigners = [
      [OWNER_SIGNER_A, 2],
      [OWNER_SIGNER_B, 1],
    ];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_SIGNERS_CHANGED_TITLE);
      check("a signer's weight raised to the threshold: CRITICAL", titles(r.alerts, "critical").includes(OWNER_SIGNERS_CHANGED_TITLE) && page.includes(`signer ${OWNER_SIGNER_A} went from weight 1 to 2`), page);
      check("and the page says what that means: ONE key alone now acts as the owner", page.includes("took 2 keys together and now takes ONE key alone"), page);
      check("never a halt", neverHalted(r));
    }

    // ---- a threshold is LOWERED ----
    start();
    world.ownerThresholds = [2, 1, 2];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_SIGNERS_CHANGED_TITLE);
      check("the medium threshold lowered: CRITICAL, named as the one a call on the escrow must meet", titles(r.alerts, "critical").includes(OWNER_SIGNERS_CHANGED_TITLE) && page.includes("the medium threshold, which a call on the escrow must meet, went from 2 to 1"), page);
      check("and ONE key alone now acts", page.includes("took 2 keys together and now takes ONE key alone"), page);
    }
    start();
    world.ownerThresholds = [2, 2, 1];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_SIGNERS_CHANGED_TITLE);
      check("the high threshold lowered: CRITICAL, named as the one changing the signers must meet", titles(r.alerts, "critical").includes(OWNER_SIGNERS_CHANGED_TITLE) && page.includes("the high threshold, which changing the signers must meet, went from 2 to 1") && !page.includes("acting as the owner"), page);
    }
    start();
    world.ownerThresholds = [1, 2, 2];
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("the low threshold alone: still a change, still CRITICAL", detail(r.alerts, OWNER_SIGNERS_CHANGED_TITLE).includes("the low threshold went from 2 to 1"));
    }
    start();
    world.ownerMaster = 0;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_SIGNERS_CHANGED_TITLE);
      check("the master key's weight set to 0: CRITICAL, in words", titles(r.alerts, "critical").includes(OWNER_SIGNERS_CHANGED_TITLE) && page.includes("the master key's weight went from 1 to 0") && page.includes("master=0"), page);
    }

    // ---- the OWNER itself moves ----
    start();
    world.owner = STRANGER;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_CHANGED_TITLE);
      check("ownership transferred to another account: CRITICAL, under the owner's own title", titles(r.alerts, "critical").includes(OWNER_CHANGED_TITLE) && !has(r.alerts, OWNER_SIGNERS_CHANGED_TITLE), titles(r.alerts).join(" | "));
      check("it names the new owner and the expected one", page.includes(`the escrow's owner is now ${STRANGER}, expected ${OWNER}`), page);
      check("the new owner's account is the one read", accountReads.length === 1 && accountReads[0] === STRANGER, accountReads.join(","));
      check("a transfer does emit contract events, so the 'only signal' sentence is not claimed", !page.includes("No contract event marks"), page);
      check("never a halt", neverHalted(r));
      check("mailed as CRITICAL", resend.length === 1 && /^CRITICAL/.test(resend[0].subject));
    }
    start();
    world.owner = null;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_CHANGED_TITLE);
      check("ownership renounced: CRITICAL, and it says nothing can pause or upgrade again", titles(r.alerts, "critical").includes(OWNER_CHANGED_TITLE) && page.includes(`the escrow has NO owner any more (it was ${OWNER}): ownership was renounced, and nothing can pause or upgrade it again`) && page.includes("On the ledger: v1 owner=none."), page);
      check("with no owner there is no account to read", accountReads.length === 0, accountReads.join(","));
      check("never a halt", neverHalted(r));
    }
    start("v1 owner=none");
    world.owner = null;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("a renounced escrow that is pinned as renounced: a line, not a page", detail(r.alerts, OWNER_INFO_TITLE) === "v1 owner=none; nothing can pause or upgrade this escrow. As expected (pinned)." && noOwnerPage(r.alerts), detail(r.alerts, OWNER_INFO_TITLE));
    }
    start("v1 owner=none");
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("an owner where none was expected: CRITICAL", titles(r.alerts, "critical").includes(OWNER_CHANGED_TITLE) && detail(r.alerts, OWNER_CHANGED_TITLE).includes(`the escrow has an owner again, ${OWNER}, where none was expected`), detail(r.alerts, OWNER_CHANGED_TITLE));
    }
    start();
    world.owner = OWNER_CONTRACT;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_CHANGED_TITLE);
      check("ownership moved to a contract: CRITICAL", titles(r.alerts, "critical").includes(OWNER_CHANGED_TITLE) && page.includes(`the escrow's owner is now ${OWNER_CONTRACT}, expected ${OWNER}`) && page.includes(`On the ledger: v1 owner=${OWNER_CONTRACT} contract.`), page);
      check("a contract has no account entry to ask for", accountReads.length === 0, accountReads.join(","));
    }
    start(`v1 owner=${OWNER_CONTRACT} contract`);
    world.owner = OWNER_CONTRACT;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("a contract owner that is pinned: a line that says its rules are not read here", detail(r.alerts, OWNER_INFO_TITLE) === `v1 owner=${OWNER_CONTRACT} contract; the owner is a contract, whose own rules this check does not read. As expected (pinned).` && noOwnerPage(r.alerts), detail(r.alerts, OWNER_INFO_TITLE));
    }

    // ---- the owner's ACCOUNT is gone ----
    start();
    world.ownerAccountMissing = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_ACCOUNT_MISSING_TITLE);
      check("the owner's account is not on the ledger: CRITICAL", titles(r.alerts, "critical").includes(OWNER_ACCOUNT_MISSING_TITLE), titles(r.alerts).join(" | "));
      check("it says what was lost with it: the signers and thresholds, and that a re-created account starts on its master key alone", page.includes("the ledger no longer has that account") && page.includes("starts with its master key ALONE in control") && page.includes(`(${OWNER_LINE}) are gone`), page);
      check("never a halt", neverHalted(r));
      check("the run is still a full run", r.checked.includes("escrow-owner") && r.lastFullRun !== null);
    }
    start();
    world.owner = STRANGER;
    world.ownerAccountMissing = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_CHANGED_TITLE);
      check("a new owner with no account behind it: CRITICAL as an owner change, and it says the address is empty", titles(r.alerts, "critical").includes(OWNER_CHANGED_TITLE) && page.includes(`now names ${STRANGER} as its owner, expected ${OWNER} (LUMENDROP_OWNER_PIN)`) && page.includes("the ledger has no account at the new address"), page);
    }

    // ---- what cannot be read is said, never taken for "no change" ----
    start();
    world.owner = "odd";
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_UNREAD_TITLE);
      check("an Owner key that holds no address: a page, not critical", titles(r.alerts, "page").includes(OWNER_UNREAD_TITLE) && !titles(r.alerts, "critical").includes(OWNER_UNREAD_TITLE), titles(r.alerts).join(" | "));
      check("it carries the read-only command that asks the contract itself", page.includes(`stellar contract invoke --id ${CONTRACT} --network testnet --source-account <any funded account> --send=no -- get_owner`), page);
      check("and no 'as expected' line", !has(r.alerts, OWNER_INFO_TITLE));
      check("never a halt", neverHalted(r));
    }
    start();
    world.ownerAccountWrong = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_UNREAD_TITLE);
      check("the RPC answers with another account's entry: a page that says the signers are unobserved, never a comparison against the wrong account", titles(r.alerts, "page").includes(OWNER_UNREAD_TITLE) && page.includes(`the account entry of the escrow's owner ${OWNER}`) && page.includes(`/accounts/${OWNER}`) && !has(r.alerts, OWNER_SIGNERS_CHANGED_TITLE) && !has(r.alerts, OWNER_INFO_TITLE), page);
    }
    start("two of three, on a cold wallet");
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_PIN_INVALID_TITLE);
      check("a pin that is not a line this check wrote: a page, not critical", titles(r.alerts, "page").includes(OWNER_PIN_INVALID_TITLE) && !titles(r.alerts, "critical").includes(OWNER_PIN_INVALID_TITLE), titles(r.alerts).join(" | "));
      check("it quotes the pin, shows the ledger's line and how to pin it", page.includes('LUMENDROP_OWNER_PIN holds "two of three, on a cold wallet"') && page.includes(`The ledger says: ${OWNER_LINE}.`) && page.includes(`set LUMENDROP_OWNER_PIN = "${OWNER_LINE}" in wrangler.toml and deploy this Worker`), page);
      check("and it does not report the owner as fine", !has(r.alerts, OWNER_INFO_TITLE));
    }
    start();
    world.instanceMissing = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("no instance to read an owner from: the wasm check pages for it and this check adds nothing", noOwnerPage(r.alerts) && !has(r.alerts, OWNER_INFO_TITLE) && accountReads.length === 0, titles(r.alerts).join(" | "));
    }

    // ---- no pin: the store keeps the first sighting as the baseline ----
    start(null);
    {
      const first = await runWatchdog(config, SPONSOR, WORKER);
      const line = detail(first.alerts, OWNER_INFO_TITLE);
      check("no pin, no baseline: the first sighting on a scheduled run becomes the baseline", line === `${OWNER_LINE}. No pin and no baseline yet: this first sighting is now the baseline. Pin it so the store cannot move it: LUMENDROP_OWNER_PIN = "${OWNER_LINE}".`, line);
      check("the store holds exactly the line", kv.get(BASELINE) === OWNER_LINE, String(kv.get(BASELINE)));
      check("written in the request body, never in the URL path (the line holds slashes)", trace.includes(`kv:pipeline SET ${BASELINE}`) && !trace.includes(`kv:set ${BASELINE}`), baselineTouches().join(" | "));
      check("nothing mailed for a first sighting", resend.length === 0);

      trace.length = 0;
      const second = await runWatchdog(config, SPONSOR, { ...WORKER, now: Date.now() + 15 * 60_000 });
      check("the next run agrees with the baseline: the plain line", detail(second.alerts, OWNER_INFO_TITLE) === `${OWNER_LINE}; 2 keys together act as the owner. As expected (the store's baseline).`, detail(second.alerts, OWNER_INFO_TITLE));
      check("at the cost of ONE store read, and no write", baselineTouches().length === 1 && baselineTouches()[0] === `kv:get ${BASELINE}`, baselineTouches().join(" | "));

      world.ownerSigners.push([STRANGER, 1]);
      const third = await runWatchdog(config, SPONSOR, { ...WORKER, now: Date.now() + 30 * 60_000 });
      const page = detail(third.alerts, OWNER_SIGNERS_CHANGED_TITLE);
      check("a signer added after the baseline: CRITICAL, and it names the baseline as what it compared with", titles(third.alerts, "critical").includes(OWNER_SIGNERS_CHANGED_TITLE) && page.includes(`is not what the store's baseline (${BASELINE}) expects`) && page.includes(`signer ${STRANGER} was ADDED with weight 1`), page);
      check("the way back names the store key and recommends the pin", page.includes(`If it was you, SET ${BASELINE} to "${lineNow()}" in the store, or better pin it: LUMENDROP_OWNER_PIN = "${lineNow()}" in wrangler.toml.`), page);
      check("the alert does NOT move the baseline: an attacker's change is never adopted as the new normal", kv.get(BASELINE) === OWNER_LINE, String(kv.get(BASELINE)));
      check("never a halt", neverHalted(third));
      const fourth = await runWatchdog(config, SPONSOR, { ...WORKER, now: Date.now() + 45 * 60_000 });
      check("so the next run raises it again", has(fourth.alerts, OWNER_SIGNERS_CHANGED_TITLE) && kv.get(BASELINE) === OWNER_LINE);
    }
    start(null);
    {
      const r = await runWatchdog(config, SPONSOR, {});
      const line = detail(r.alerts, OWNER_INFO_TITLE);
      check("an operator's read-only run with no baseline: it says what a scheduled run would do, and writes nothing", /this first sighting would be the baseline on a scheduled run\./.test(line) && !kv.has(BASELINE) && !trace.some((x) => x.includes(`SET ${BASELINE}`)), line);
    }
    start(null);
    world.pipelineSetFails = true;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const line = detail(r.alerts, OWNER_INFO_TITLE);
      check("the store refuses the baseline: the line says it could NOT be kept, never that it was", /this first sighting could NOT be kept as the baseline \(no store, or the store refused the write\), so a later change would not be noticed\./.test(line) && !kv.has(BASELINE), line);
    }
    world.pipelineSetFails = false;
    start(null);
    kv.set(BASELINE, "something else");
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      const page = detail(r.alerts, OWNER_PIN_INVALID_TITLE);
      check("a baseline the store holds that is no line of ours: a page naming the store key, and it is not overwritten", titles(r.alerts, "page").includes(OWNER_PIN_INVALID_TITLE) && page.includes(`the store's baseline (${BASELINE}) holds "something else"`) && kv.get(BASELINE) === "something else", page);
    }
    start(null);
    world.getFails = /^watchdog:owner:/;
    {
      const r = await runWatchdog(config, SPONSOR, WORKER);
      check("the baseline cannot be read on a scheduled run: no page of its own, the store's one line names it", !has(r.alerts, "Watchdog check failed: escrow owner") && /escrow owner \(the owner baseline could not be read/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE)), detail(r.alerts, STORE_UNAVAILABLE_TITLE));
      check("and the run is not a full run", !r.checked.includes("escrow-owner") && r.lastFullRun === null, r.checked.join(","));
      check("an unread baseline is NEVER taken for 'no baseline yet': nothing is written over it", !kv.has(BASELINE) && !trace.some((x) => x.includes(`SET ${BASELINE}`)) && !has(r.alerts, OWNER_INFO_TITLE), baselineTouches().join(" | "));
    }
    start(null);
    world.getFails = /^watchdog:owner:/;
    {
      const r = await runWatchdog(config, SPONSOR, {});
      check("the same on an operator's read-only run: a page that says what is unobserved", titles(r.alerts, "page").includes("Watchdog check failed: escrow owner") && /A change of the escrow's owner or of its signers would go unnoticed until this clears/.test(detail(r.alerts, "Watchdog check failed: escrow owner")), detail(r.alerts, "Watchdog check failed: escrow owner"));
    }
    start(null);
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    {
      const r = await runWatchdog(config, SPONSOR, {});
      check("with no store and no pin there is nothing to compare with: a line that shows the owner and asks for the pin", has(r.alerts, OWNER_INFO_TITLE) && detail(r.alerts, OWNER_INFO_TITLE).includes(`LUMENDROP_OWNER_PIN = "${OWNER_LINE}"`) && noOwnerPage(r.alerts), detail(r.alerts, OWNER_INFO_TITLE));
    }
    start();
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
    world.ownerThresholds = [1, 1, 1];
    {
      const r = await runWatchdog(config, SPONSOR, {});
      check("with a pin the check needs no store at all: a lowered threshold is CRITICAL without one", titles(r.alerts, "critical").includes(OWNER_SIGNERS_CHANGED_TITLE), titles(r.alerts).join(" | "));
    }
  }

  /* Each channel account has a key of its own, so a stolen one spends without ever showing in the
     sponsor's operations. A pool of ten is read whole on every run; a longer one takes turns. */
  console.log("[38] the sponsor's CHANNEL accounts: the same allowlist, page and halt, ten a run in turns, inside the run's subrequests");
  {
    const TURN = 15 * 60_000;
    const T0 = Math.floor(Date.now() / (40 * TURN)) * 40 * TURN; // pools of ten and of forty both start at their first channel here
    const funder = stranger.publicKey();
    const poolOf = (n: number) => Array.from({ length: n }, (_, i) => Keypair.fromRawEd25519Seed(Buffer.alloc(32, i + 1)));
    const cursorOf = (c: Keypair) => `watchdog:ops:${c.publicKey()}`;
    /** What a channel's history really holds: its creation, money sent to it, the calls it relays, and rent. */
    const traffic = (c: Keypair): Op[] => {
      const me = c.publicKey();
      const paidOut = [{ from: CONTRACT, to: funder, amount: "0.0100000", asset_code: "USDC" }];
      return [
        op("create_account", funder, 1, 60_000, { starting_balance: "2.0000000" }),
        op("payment", funder, 2),
        op("invoke_host_function", me, 3, 60_000, invoke(CONTRACT, "claim", paidOut)),
        op("invoke_host_function", me, 4, 60_000, invoke(CONTRACT, "claim_share", paidOut)),
        op("invoke_host_function", me, 5, 60_000, invoke(CONTRACT, "return_drop", paidOut)),
        op("invoke_host_function", me, 6, 60_000, invoke(CCTP_TESTNET_FORWARDER, "mint_and_forward")),
        op("extend_footprint_ttl", me, 7),
      ];
    };
    const startPool = (n: number) => {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      process.env.LUMENDROP_OWNER_PIN = OWNER_LINE;
      mailOn();
      const channels = poolOf(n);
      for (const c of channels) world.opsOf.set(c.publicKey(), traffic(c));
      const cfg = makeConfig({
        network: "testnet",
        sponsorSecret: sponsor.secret(),
        usdcIssuer: USDC_ISSUERS.testnet,
        lumendropContract: CONTRACT,
        horizonUrl: "https://horizon.fake",
        sorobanRpcUrl: "https://rpc.fake",
        channelSecrets: channels.map((c) => c.secret()),
      });
      return { channels, run: (at = T0) => runWatchdog(cfg, SPONSOR, { ...WORKER, now: at }) };
    };
    /** The channels whose operations were asked for since the last call, by their place in the pool. */
    const asked = (channels: Keypair[]) =>
      opsRequests.splice(0).map((u) => channels.findIndex((c) => u.includes(`/${c.publicKey()}/`))).filter((i) => i >= 0);

    const UNREADABLE = "Channel account unreadable";
    const roundLine = (r: { alerts: Alert[] }) => detail(r.alerts, "Channel accounts");
    const loud = (alerts: Alert[]) => titles(alerts.filter((a) => a.severity !== "info"));

    {
      const { channels, run } = startPool(10);
      world.ops = [op("create_account", SPONSOR, 1)];
      const r = await run();
      check(
        "a channel's own traffic stays quiet: no page, no halt, and the run is a full run",
        loud(r.alerts).length === 0 && !r.autoHalted && r.checked.includes("channel-accounts") && r.lastFullRun !== null,
        loud(r.alerts).join(" | "),
      );
      check("a pool of ten is read whole, each cursor at its channel's newest operation", asked(channels).length === 10 && channels.every((c) => kv.get(cursorOf(c)) === "7"), roundLine(r));
      const touching = (verb: string) => trace.filter((t) => t.startsWith(`kv:pipeline ${verb} watchdog:ops:`)).map((t) => t.split(", ").length);
      check("at one store request for the ten cursors, and one to write them and the sponsor's", touching("GET").join() === "10" && touching("SET").join() === "11", `read ${touching("GET")}, written ${touching("SET")}`);
    }

    {
      const { channels, run } = startPool(10);
      const thief = channels[3]!;
      for (const c of channels) kv.set(cursorOf(c), "7");
      world.opsOf.get(thief.publicKey())!.push(op("payment", thief.publicKey(), 8));
      const r = await run();
      const page = detail(r.alerts, TRIPWIRE_FORBIDDEN_OP);
      check("a payment SOURCED by a channel is the sponsor's own tripwire: CRITICAL, and it halts", titles(r.alerts, "critical").includes(TRIPWIRE_FORBIDDEN_OP) && r.autoHalted && halted(), titles(r.alerts).join(" | "));
      check("one mail with the sponsor's CRITICAL subject", resend.length === 1 && /^CRITICAL: Lumenia testnet alert: Sponsor SOURCED a forbidden operation/.test(resend[0]!.subject), resend.map((m) => m.subject).join(" / "));
      check("and the page names the channel and what it sourced", page.includes(`The sponsor's channel account ${thief.publicKey()} (one of CHANNEL_SECRETS) sourced a payment`), page);
      const pages = indexesOf("horizon:ops"); // the sponsor's own page, then the channels'
      check("the halt is in the store before the next channel is read", haltWrites().length === 1 && haltWrites()[0]! > pages[4]! && haltWrites()[0]! < pages[5]!, `halt at ${haltWrites().join()}, pages at ${pages.join()}`);
      check("and the scan moved past it once the halt had landed, so a resume does not halt again", kv.get(cursorOf(thief)) === "8" && !(await run(T0 + TURN)).autoHalted);
    }

    {
      const { channels, run } = startPool(10);
      const old = channels[6]!.publicKey();
      world.opsOf.get(old)!.push(op("set_options", old, 8, 3 * DAY));
      const r = await run();
      check("a first read that finds one from three days ago pages, naming the channel, and does not halt", detail(r.alerts, FORBIDDEN_OP_OLD_TITLE).includes(`channel account ${old}`) && !r.autoHalted && !halted(), loud(r.alerts).join(" | "));
    }

    {
      const { channels, run } = startPool(10);
      const thief = channels[3]!;
      for (const c of channels) kv.set(cursorOf(c), "6");
      world.opsOf.get(thief.publicKey())!.push(op("account_merge", thief.publicKey(), 8));
      world.setFails = /^sponsor:halt:/;
      const r1 = await run();
      check(
        "a halt the store refuses leaves THAT channel's cursor in place and moves the other nine",
        has(r1.alerts, AUTO_HALT_FAILED_TITLE) && !halted() && channels.every((c) => kv.get(cursorOf(c)) === (c === thief ? "6" : "7")),
        channels.map((c) => kv.get(cursorOf(c))).join(),
      );
      world.setFails = null;
      const r2 = await run(T0 + TURN);
      check("so the next run finds the operation again and halts", has(r2.alerts, TRIPWIRE_FORBIDDEN_OP) && r2.autoHalted && halted() && kv.get(cursorOf(thief)) === "8");
    }

    {
      const { channels, run } = startPool(40);
      const turns: number[][] = [];
      let last = "";
      for (let i = 0; i < 5; i++) {
        last = roundLine(await run(T0 + i * TURN));
        turns.push(asked(channels));
      }
      check("a pool of forty takes turns: ten a run, every channel once in four runs", turns.every((t) => t.length === 10) && new Set(turns.slice(0, 4).flat()).size === 40, turns.map((t) => `${t[0]}-${t[9]}`).join(", "));
      check("the fifth run reads the first ten again", [...turns[4]!].sort((a, b) => a - b).join() === turns[0]!.join(), turns[4]!.join());
      check("and the run's own line says how long a round takes", last === "10 of this run's 10 read, 40 in the pool; a full round takes 4 runs, 60 minutes.", last);
    }

    {
      const { channels, run } = startPool(40);
      const busy = channels[0]!;
      kv.set(cursorOf(busy), "0");
      world.opsOf.set(busy.publicKey(), Array.from({ length: 250 }, (_, i) => op("payment", funder, i + 1)));
      const behind: boolean[] = [];
      for (let i = 0; i <= 8; i++) behind.push(has((await run(T0 + i * TURN)).alerts, OPS_SCAN_BEHIND_TITLE));
      check("a channel with 250 new operations is read one page a turn: behind at two turns, level at the third", behind.join() === "true,false,false,false,true,false,false,false,false" && kv.get(cursorOf(busy)) === "250", `${behind.join()} cursor ${kv.get(cursorOf(busy))}`);
      check("and is mailed ONCE: the runs that read other channels do not count it as cleared", resend.length === 1 && resend[0]!.text.includes(busy.publicKey()), `${resend.length} mail(s)`);
    }

    {
      const { channels, run } = startPool(10);
      const [gone, next] = [channels[2]!.publicKey(), channels[7]!.publicKey()];
      world.opsOf.set(gone, null);
      const r1 = await run();
      check("a channel Horizon does not know pages by its address, and the other nine are still read", detail(r1.alerts, UNREADABLE).includes(gone) && asked(channels).length === 10 && kv.get(cursorOf(channels[9]!)) === "7", detail(r1.alerts, UNREADABLE));
      check("that run is not a full run, and never halts for it", !r1.checked.includes("channel-accounts") && r1.lastFullRun === null && r1.lastRun !== null && !r1.autoHalted);
      world.opsOf.set(next, null);
      await run(T0 + TURN);
      check("the next run mails the second one that goes, and not the first again", resend.length === 2 && resend[1]!.text.includes(next) && !resend[1]!.text.includes(gone), resend.map((m) => m.text.slice(0, 140)).join(" / "));
    }

    {
      const { channels, run } = startPool(10);
      world.down.add("horizon");
      const r = await run();
      const asks = horizonRequests.filter((u) => channels.some((c) => u.includes(c.publicKey()))).length;
      check("Horizon out of reach is ONE waiting line for all of them, not ten pages", titles(r.alerts, "info").includes("Watchdog check failed: channel accounts") && !has(r.alerts, UNREADABLE) && asks === 2, `${asks} requests for channels`);
    }
    {
      const { channels, run } = startPool(10);
      world.down.add("kv");
      const r = await run();
      check("cursors the store cannot read: the channels are skipped, never restarted, inside the store's one line", /channel accounts \(the channel scan cursors could not be read/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE)) && asked(channels).length === 0, detail(r.alerts, STORE_UNAVAILABLE_TITLE));
    }

    /* The run's budget. The scan is the last check, so it may spend only what the run does not need after it. */
    {
      const { channels, run } = startPool(10);
      const r = await withSubrequestMeter(() => run(), 34);
      const read = asked(channels).length;
      check("a run short of requests stops between two channels, inside its budget", read > 0 && read < 10 && requests <= 34, `${read} read, ${requests} requests`);
      check("it says so, is not a full run, and still writes its heartbeat", roundLine(r).startsWith(`${read} of this run's 10 read`) && !r.checked.includes("channel-accounts") && r.lastFullRun === null && r.lastRun !== null, roundLine(r));
      const seen = new Set<number>();
      for (let i = 1; i <= 10 && seen.size < 10; i++) {
        await withSubrequestMeter(() => run(T0 + i * TURN), 34);
        for (const c of asked(channels)) seen.add(c);
      }
      check("runs that stay short do not keep missing the same channels", seen.size === 10, [...seen].join());
    }
    {
      // How many runs in a row it takes to have read all of them, when each has room for `room` requests.
      const round = async (size: number, room: number): Promise<{ least: number; runs: number }> => {
        const { channels, run } = startPool(size);
        const seen = new Set<number>();
        let least = size;
        let runs = 0;
        while (seen.size < size && runs < 12) {
          await withSubrequestMeter(() => run(T0 + runs * TURN), room);
          const read = asked(channels);
          least = Math.min(least, read.length);
          for (const c of read) seen.add(c);
          runs++;
        }
        return { least, runs: seen.size === size ? runs : Infinity };
      };
      /** The same in the room where a run reads `read` of them, whatever else it has to read. */
      const reading = async (size: number, read: number) => {
        let [room, r] = [40, await round(size, 40)];
        while (r.least > read) r = await round(size, --room);
        return r;
      };
      const [ten, nine] = [await reading(10, 7), await reading(9, 2)];
      check("seven of ten read a run: all ten in two runs", ten.least === 7 && ten.runs === 2, JSON.stringify(ten));
      check("a pool of nine, a count the stride of three divides, is gone round too at two a run", nine.least === 2 && nine.runs <= 9, JSON.stringify(nine));
    }
    {
      const { channels, run } = startPool(10);
      const r = await withSubrequestMeter(() => run(), 20);
      check("with nothing to spare no channel is read, and no request is spent on them", asked(channels).length === 0 && !trace.some((t) => t.includes(cursorOf(channels[0]!))) && r.lastFullRun === null, `${requests} requests`);
    }

    /* Through the Worker's own handler, with the settings each network really has: its wasm and owner
       pins, the mail keys and, on testnet, the Base minter, the NEAR rail and the protocol tripwire. */
    const scheduled = async (network: "testnet" | "mainnet", channels: Keypair[], at = T0) => {
      const env: Record<string, string> = {
        STELLAR_NETWORK: network,
        SPONSOR_SECRET: sponsor.secret(),
        SPONSOR_ACCOUNT_ID: SPONSOR,
        USDC_ISSUER: USDC_ISSUERS[network],
        HORIZON_URL: "https://horizon.fake",
        SOROBAN_RPC_URL: "https://rpc.fake",
        LUMENDROP_CONTRACT: CONTRACT,
        CHANNEL_SECRETS: channels.map((c) => c.secret()).join(","),
        ...(network === "testnet" ? { ...NEAR_ENV, ...BASE_ENV } : {}),
      };
      Object.assign(process.env, env);
      const pending: Array<Promise<unknown>> = [];
      // The handler takes the time itself, and the time decides which channel a run reads first. A run
      // short of requests stops before its last ones, so the clock is held: left to the wall clock, the
      // theft below would sit on a channel such a run leaves out in some quarters of an hour.
      const realNow = Date.now;
      Date.now = () => at;
      try {
        await worker.scheduled({}, env, { waitUntil: (p) => void pending.push(p) });
        await Promise.all(pending);
      } finally {
        Date.now = realNow;
      }
    };
    const NEAR_ENV = { NEAR_NETWORK: "testnet", NEAR_RPC_URL: "https://near.fake", NEAR_ESCROW_ID: "escrow.testnet", NEAR_USDC_ID: "usdc.testnet", NEAR_RELAYER_ACCOUNT_ID: "relayer.testnet" };
    for (const network of ["testnet", "mainnet"] as const) {
      const { channels } = startPool(10);
      await scheduled(network, channels);
      check(
        `the Worker's scheduled run on ${network} reads a pool of ten, is a full run, and spends at most ${SUBREQUEST_BUDGET} requests`,
        asked(channels).length === 10 && !!kv.get(lastFullRunKey(network)) && resend.length === 0 && requests <= SUBREQUEST_BUDGET,
        `${requests} requests, ${resend.length} mails`,
      );
      for (const name of Object.keys(NEAR_ENV)) delete process.env[name];
    }
    {
      const { channels } = startPool(10);
      for (const c of channels) world.opsOf.set(c.publicKey(), null);
      await scheduled("testnet", channels);
      check(
        "ten channels gone at once still fit that budget, the mail and the stamp included (the handler must run the watchdog under the meter)",
        requests <= SUBREQUEST_BUDGET && resend.length === 1 && !!kv.get(lastRunKey("testnet")),
        `${requests} requests, ${asked(channels).length} channels asked for`,
      );
    }
    {
      const { channels } = startPool(10);
      const thief = channels[0]!.publicKey();
      world.opsOf.get(thief)!.push(op("payment", thief, 8));
      world.xlm = "20.0000000"; // the float page and the capacity page
      world.instanceUntil = world.latest + 17_280; // the state-expiry page
      await scheduled("testnet", channels);
      check(
        "a theft by a channel on a day with three other pages: halted, mailed and stamped inside the same budget",
        halted() && resend.length === 1 && /^CRITICAL: /.test(resend[0]!.subject) && !!kv.get(lastRunKey("testnet")) && requests <= SUBREQUEST_BUDGET,
        `${requests} requests, ${asked(channels).length} channels read; ${resend[0]?.subject}`,
      );
    }
    {
      const { channels } = startPool(10);
      const last = channels[9]!.publicKey();
      world.opsOf.get(last)!.push(op("payment", last, 8));
      world.xlm = "20.0000000";
      world.instanceUntil = world.latest + 17_280;
      await scheduled("testnet", channels);
      const first = { halted: halted(), read: asked(channels) };
      await scheduled("testnet", channels, T0 + TURN);
      check(
        "...and a theft by a channel such a day's run leaves out halts on the next run, a quarter of an hour later",
        !first.halted && first.read.length === 7 && !first.read.includes(9) && halted() && asked(channels).includes(9),
        `first run read ${first.read.join()}, halted ${first.halted}; then halted ${halted()}`,
      );
    }
    for (const name of [...Object.keys(NEAR_ENV), ...Object.keys(BASE_ENV), "CHANNEL_SECRETS"]) delete process.env[name];
  }

  console.log("[39] the escrow's books: its USDC balance moves by exactly what its events say, and no link is paid more than it held; either is CRITICAL, and never a halt");
  {
    const BOOKS = escrowBooksKey(CONTRACT);
    const USDC = 10_000_000n;
    const kept = (): Books => parseBooks(kv.get(BOOKS) ?? null)!;
    const line = (alerts: Alert[]): string => detail(alerts, BOOKS_INFO_TITLE);
    const quietBooks = (alerts: Alert[]): boolean => ![BOOKS_SHORT_TITLE, BOOKS_OVERPAID_TITLE, BOOKS_UNCONFIRMED_TITLE, BOOKS_UNREADABLE_TITLE].some((t) => has(alerts, t));
    let n = 0;
    /** A link's id; each call is another link. */
    const link = (): Buffer => Buffer.from((++n).toString(16).padStart(64, "0"), "hex");
    /** An event as LumenDrop publishes it: [name, link], and a map with the amount. Without a link named, it is about one nobody saw before. */
    const event = (name: string, amount: bigint, ledger: number, more: Partial<World["events"][number]> = {}, id = link()): World["events"][number] => ({
      topic: [topic(name), nativeToScVal(id).toXDR("base64")],
      value: nativeToScVal({ amount, sender: SPONSOR }, { type: { amount: ["symbol", "i128"], sender: ["symbol", "address"] } }).toXDR("base64"),
      ledger,
      txHash: (++n).toString(16).padStart(64, "e"),
      ...more,
    });
    /** A quarter of an hour passes and the scheduled run follows. */
    const pass = async (opts: WatchdogOptions = WORKER) => {
      eventsAsked.length = 0;
      return runWatchdog(config, SPONSOR, opts);
    };
    const later = (ledgers = 180): void => {
      world.latest += ledgers;
      world.oldest += ledgers;
    };
    /** USDC that moves through the contract: the balance changes and the event says so. */
    const move = (name: string, amount: bigint, ledger = world.latest - 60, id = link()): void => {
      world.balanceAmount += MONEY_EVENTS.get(name)! * amount;
      world.balanceSince = ledger;
      world.events.push(event(name, amount, ledger, {}, id));
    };
    /** USDC that moves any other way: the balance changes and no event says so. */
    const slip = (amount: bigint, ledger = world.latest - 30): void => {
      world.balanceAmount += amount;
      world.balanceSince = ledger;
    };
    const start = async (): Promise<void> => {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      await pass();
    };
    const paidTwice = (alerts: Alert[]): string => detail(alerts, BOOKS_OVERPAID_TITLE);
    /** What the store says a link holds. */
    const account = (kind: "d" | "p", id: Buffer): string | undefined => kv.get(linkAccountKey(CONTRACT, `${kind}:${id.toString("hex")}`));

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    {
      const r = await pass();
      check("the first run opens the books on the balance it finds and raises nothing", quietBooks(r.alerts) && kept().held === 15_000_000n && kept().at === world.latest && kept().missing === 0n && /^opened at ledger 1000000 on the 1\.5 USDC found there; the next run compares\.$/.test(line(r.alerts)), line(r.alerts));
      later();
      const r2 = await pass();
      check("the next run, with nothing moved, says the balance is what the events account for", quietBooks(r2.alerts) && line(r2.alerts) === "1.5 USDC held at ledger 1000180, exactly what the escrow's events account for since ledger 1000000.", line(r2.alerts));
      const calls = trace.filter((t) => t.startsWith("kv:") && t.includes(BOOKS));
      check("the books travel with the scan's cursor: one read and one write for both", calls.join(" | ") === Array(2).fill(`kv:pipeline GET watchdog:ledger:${CONTRACT}, GET ${BOOKS} | kv:pipeline SET watchdog:ledger:${CONTRACT}, SET ${BOOKS}`).join(" | "), calls.join(" | "));
      trace.length = 0;
      later();
      await pass();
      const rpc = trace.filter((t) => t.startsWith("rpc:"));
      check("and the balance is the one the expiry check reads: no request of its own", rpc.filter((t) => t === "rpc:getLedgerEntries:balance").length === 1 && rpc.filter((t) => t === "rpc:getLedgerEntries:instance").length === 1 && rpc.filter((t) => t === "rpc:getEvents").length === 1, rpc.join());
    }

    await start();
    {
      const seen: string[] = [];
      for (const [name, sign] of MONEY_EVENTS) {
        if (sign > 0n) {
          later();
          move(name, 9n * USDC);
          const r = await pass();
          if (!quietBooks(r.alerts) || !/exactly what/.test(line(r.alerts))) seen.push(`${name}: ${line(r.alerts)}`);
        }
      }
      for (const [name, sign] of MONEY_EVENTS) {
        if (sign < 0n) {
          later();
          move(name, 2n * USDC);
          const r = await pass();
          if (!quietBooks(r.alerts) || !/exactly what/.test(line(r.alerts))) seen.push(`${name}: ${line(r.alerts)}`);
        }
      }
      check("each of the contract's eight money events is counted on its side, alone in a run", seen.length === 0 && world.balanceAmount === 15_000_000n + 6n * USDC, seen.join(" / "));
      later();
      for (let i = 0; i < 250; i++) move(i % 5 === 0 ? "claim" : "deposit", 1_000_000n, world.latest - 170 + Math.floor(i / 2));
      const r = await pass();
      check("250 of them in one quarter of an hour, two a ledger, across more than a page", quietBooks(r.alerts) && /exactly what/.test(line(r.alerts)) && eventsAsked.length === 2, `${eventsAsked.length} calls; ${line(r.alerts)}`);
      const source = readFileSync(new URL("../../../contracts/lumen-drop/src/lib.rs", import.meta.url), "utf8");
      const withAmount = [...source.matchAll(/#\[contractevent\(topics = \["(\w+)"\]\)\][^{]*\{([^}]*)\}/g)].filter((m) => /pub amount: i128/.test(m[2]!)).map((m) => m[1]!);
      check("the list is the contract's own: every event in its source that carries an amount, and no other", withAmount.length === 8 && withAmount.slice().sort().join() === [...MONEY_EVENTS.keys()].sort().join(), withAmount.join());
    }

    await start();
    mailOn();
    {
      const opened = kept().at;
      later();
      slip(-3n * 1_000_000n);
      const r = await pass();
      const text = detail(r.alerts, BOOKS_SHORT_TITLE);
      check("0.3 USDC leaves and no event says so: a CRITICAL page", titles(r.alerts, "critical").includes(BOOKS_SHORT_TITLE) && !has(r.alerts, BOOKS_UNCONFIRMED_TITLE), titles(r.alerts).join(" | "));
      check("after a second reading of the same ledgers, from the last comparison on", eventsAsked.length === 2 && eventsAsked[1] === opened + 1, eventsAsked.join());
      check("it names the amount, the ledgers it left between and what is there now", text.startsWith(`0.3 USDC left the escrow ${CONTRACT} between ledger 1000000 and ledger 1000180 and no event of the escrow accounts for it. It held 1.2 USDC at ledger 1000180.`), text.slice(0, 200));
      check("and what to do: the tool, the pause, the key to delete once it is explained", /escrow-books --network testnet/.test(text) && /owner's pause/.test(text) && text.includes(BOOKS));
      check("mailed as CRITICAL, and nothing halts: the exits stay open", resend.length === 1 && resend[0]!.subject === `CRITICAL: Lumenia testnet alert: ${BOOKS_SHORT_TITLE}` && !r.autoHalted && !halted() && !isAutoHaltTripwire(BOOKS_SHORT_TITLE), resend.map((m) => m.subject).join(" / "));
      later();
      const r2 = await pass();
      check("a run later it is still a page, read once, and not mailed again inside the cooldown", has(r2.alerts, BOOKS_SHORT_TITLE) && eventsAsked.length === 1 && resend.length === 1, `${eventsAsked.length} calls, ${resend.length} mails`);
      later();
      move("deposit", 5n * USDC);
      const r3 = await pass();
      check("links made meanwhile change the balance and not what is missing", detail(r3.alerts, BOOKS_SHORT_TITLE).startsWith("0.3 USDC left") && kept().missing === 3_000_000n);
      later();
      slip(1_000_000n);
      const r4 = await pass();
      check("0.1 USDC paid in to the escrow's address leaves 0.2 missing", detail(r4.alerts, BOOKS_SHORT_TITLE).startsWith("0.2 USDC left") && kept().missing === 2_000_000n, detail(r4.alerts, BOOKS_SHORT_TITLE).slice(0, 80));
      later();
      slip(-5_000_000n);
      const r5 = await pass();
      check("a second loss is added, and the ledgers now reach to it", detail(r5.alerts, BOOKS_SHORT_TITLE).startsWith(`0.7 USDC left the escrow ${CONTRACT} between ledger 1000000 and ledger ${world.latest} `), detail(r5.alerts, BOOKS_SHORT_TITLE).slice(0, 180));
      later();
      slip(7_000_000n);
      const r6 = await pass();
      check("the rest paid in clears it", quietBooks(r6.alerts) && kept().missing === 0n && kept().missingFrom === 0 && kept().missingTo === 0);
      later();
      slip(-1n);
      const r7 = await pass();
      check("and it pages again from scratch, down to the smallest unit of USDC", detail(r7.alerts, BOOKS_SHORT_TITLE).startsWith("0.0000001 USDC left") && resend.length === 2, `${resend.length} mails`);
      kv.delete(BOOKS);
      later();
      const r8 = await pass();
      check("deleting the key starts the books again from the balance found", quietBooks(r8.alerts) && /^opened at ledger/.test(line(r8.alerts)) && kept().missing === 0n, line(r8.alerts));
    }

    await start();
    {
      later();
      slip(2n * USDC);
      const r = await pass();
      check("USDC sent straight to the escrow's address is a line, not a page", quietBooks(r.alerts) && /^3\.5 USDC held at ledger 1000180, 2 USDC more than the escrow's events account for since ledger 1000000: USDC was sent straight/.test(line(r.alerts)), line(r.alerts));
      later();
      slip(-1n * USDC);
      const r2 = await pass();
      check("and it does not cover for money that leaves later", detail(r2.alerts, BOOKS_SHORT_TITLE).startsWith("1 USDC left"), titles(r2.alerts).join(" | "));
    }

    await start();
    {
      later();
      move("claim", 5_000_000n);
      world.events.at(-1)!.fromCall = 2; // the first answer leaves the event out
      const r = await pass();
      check("an answer that left an event out: the second reading has it, and nothing is raised", eventsAsked.length === 2 && quietBooks(r.alerts) && /^1 USDC held at ledger 1000180, exactly what/.test(line(r.alerts)), `${eventsAsked.length} calls; ${line(r.alerts)}`);
      later();
      const r2 = await pass();
      check("and the next run goes on from there", quietBooks(r2.alerts) && eventsAsked.length === 1);
    }

    await start();
    mailOn();
    {
      later();
      move("claim", 5_000_000n);
      world.events.at(-1)!.fromCall = 99;
      world.eventsFailFrom = 2;
      const before = kept();
      const r = await pass();
      const text = detail(r.alerts, BOOKS_UNCONFIRMED_TITLE);
      check("the second reading fails: a page that says seen once, not the CRITICAL one", titles(r.alerts, "page").includes(BOOKS_UNCONFIRMED_TITLE) && !has(r.alerts, BOOKS_SHORT_TITLE) && text.startsWith(`The escrow ${CONTRACT} holds 0.5 USDC less than its balance at ledger 1000000`) && /the second reading failed \(getEvents: HTTP 429/.test(text), text.slice(0, 260));
      check("and the books stay at the last comparison, with the events read kept", kept().at === before.at && kept().held === before.held && kept().through === world.latest && kept().missing === 0n && !halted());
      later();
      world.eventsFailFrom = null;
      world.events.at(-1)!.fromCall = 2; // the node has it now, and it lies before this run's own start
      const r2 = await pass();
      check("the next run compares the same ledgers again, finds the event and raises nothing", quietBooks(r2.alerts) && /exactly what the escrow's events account for since ledger 1000000/.test(line(r2.alerts)), titles(r2.alerts).join(" | ") + line(r2.alerts));
      later();
      slip(-5_000_000n);
      world.eventsFailFrom = 2;
      await pass();
      later();
      world.eventsFailFrom = null;
      const r3 = await pass();
      check("a real loss is confirmed by that next run, and its page is mailed whatever the first one's cooldown says", has(r3.alerts, BOOKS_SHORT_TITLE) && resend.at(-1)!.subject === `CRITICAL: Lumenia testnet alert: ${BOOKS_SHORT_TITLE}`, resend.map((m) => m.subject).join(" / "));
    }

    await start();
    {
      later();
      world.eventsLag = 4;
      move("claim", 5_000_000n, world.latest - 1); // the events' node has not reached the ledger the claim is in
      const r = await pass();
      check("the balance changed in a ledger the events do not reach yet: not compared, no page", quietBooks(r.alerts) && eventsAsked.length === 1 && line(r.alerts) === "not compared on this run: the balance and the events do not meet in one ledger yet; last compared at ledger 1000000.", line(r.alerts));
      later();
      world.eventsLag = 0;
      const r2 = await pass();
      check("the next run compares across both", quietBooks(r2.alerts) && /^1 USDC held at ledger 1000360, exactly what the escrow's events account for since ledger 1000000/.test(line(r2.alerts)), line(r2.alerts));
      later();
      world.entriesLag = 6;
      world.events.push(event("deposit", 2n * USDC, world.latest - 2)); // the balance's node stands before it and shows the old balance
      const r3 = await pass();
      check("the other way round: an event newer than the balance waits for a newer balance", quietBooks(r3.alerts) && /^1 USDC held at ledger 1000534, exactly what/.test(line(r3.alerts)) && kept().net === 2n * USDC, `${line(r3.alerts)} net ${kept().net}`);
      world.balanceAmount += 2n * USDC;
      world.balanceSince = world.latest - 2;
      world.entriesLag = 0;
      later();
      const r4 = await pass();
      check("and is counted once when that comes", quietBooks(r4.alerts) && /^3 USDC held at ledger 1000720, exactly what/.test(line(r4.alerts)) && kept().net === 0n, line(r4.alerts));
      later();
      world.entriesLag = 400; // a node so far behind that it stands before the last comparison
      const r5 = await pass();
      check("a balance from before its own last change is not compared", quietBooks(r5.alerts) && /^not compared/.test(line(r5.alerts)) && kept().at === 1_000_720, line(r5.alerts));
    }

    await start();
    {
      // A claim the events already count, and a node that keeps showing the balance from before it.
      later();
      world.entriesLag = 6;
      world.events.push(event("claim", 5_000_000n, world.latest - 2));
      await pass();
      later(3);
      const r = await pass();
      check("a balance older than the events already counted is not compared with them", kept().net === -5_000_000n && /^not compared/.test(line(r.alerts)) && kept().at === 1_000_174, `${line(r.alerts)} at ${kept().at}`);
      world.entriesLag = 0;
      world.balanceAmount -= 5_000_000n;
      later();
      slip(-3_000_000n);
      const r2 = await pass();
      check("a loss beside such a claim pages the loss alone: the second reading counts the claim once", detail(r2.alerts, BOOKS_SHORT_TITLE).startsWith("0.3 USDC left"), titles(r2.alerts).join(" | "));
    }

    await start();
    {
      // Three days without a run, with links claimed all along: caught up in two runs of three reads each.
      const from = world.latest;
      later(51_840);
      for (let i = 1; i <= 10; i++) move("deposit", USDC, from + i * 5_000);
      const r = await pass();
      check("three days blind: the first run only adds up what it could read", quietBooks(r.alerts) && has(r.alerts, EVENTS_SCAN_BEHIND_TITLE) && /^not compared/.test(line(r.alerts)) && kept().at === 1_000_000 && kept().net === 5n * USDC, `${line(r.alerts)} net ${kept().net}`);
      const r2 = await pass();
      check("and the one that reaches the newest ledger compares the whole stretch", quietBooks(r2.alerts) && /^11\.5 USDC held at ledger 1051840, exactly what the escrow's events account for since ledger 1000000/.test(line(r2.alerts)), line(r2.alerts));
      // Ten days: three of them are gone from the RPC.
      later(172_800);
      slip(4n * USDC, world.latest - 150_000);
      const r3 = await pass();
      check("ledgers nobody can read any more: the books open again and say which, without a false page", quietBooks(r3.alerts) && has(r3.alerts, EVENTS_MISSED_TITLE) && /^opened at ledger \d+ on the 15\.5 USDC found there \(the ledgers from 1051841 to \d+ are missing from the books\)/.test(line(r3.alerts)), line(r3.alerts));
    }

    await start();
    {
      later();
      slip(-3_000_000n);
      await pass();
      later(172_800);
      slip(4n * USDC, world.latest - 150_000);
      let r = await pass();
      for (let i = 0; i < 6 && has(r.alerts, EVENTS_SCAN_BEHIND_TITLE); i++) r = await pass();
      check("a shortage already found is not forgotten when the books open again", kept().missing === 3_000_000n && detail(r.alerts, BOOKS_SHORT_TITLE).startsWith("0.3 USDC left"), titles(r.alerts).join(" | "));
    }

    await start();
    mailOn();
    {
      later();
      const odd = { ...event("claim", 1n, world.latest - 50), value: nativeToScVal({ sum: 5n }, { type: { sum: ["symbol", "i128"] } }).toXDR("base64") };
      world.events.push(odd);
      slip(-5_000_000n);
      const before = kv.get(BOOKS);
      const r = await pass();
      const text = detail(r.alerts, BOOKS_UNREADABLE_TITLE);
      check("a money event without a readable amount is a page that shows it, not a guess", titles(r.alerts, "page").includes(BOOKS_UNREADABLE_TITLE) && !has(r.alerts, BOOKS_SHORT_TITLE) && text.includes(`published "claim" at ledger ${world.latest - 50} (tx ${odd.txHash})`) && text.includes('{"sum":"5"}'), text.slice(0, 260));
      check("and the kept books are not moved", kv.get(BOOKS) === before && !halted());
      world.events.pop();
      later();
      world.events.push(event("claim", 5_000_000n, world.latest - 50, { topic: [topic("claim"), topic("nobody")] }));
      const r1 = await pass({});
      check("nor is one that names no link", has(r1.alerts, BOOKS_UNREADABLE_TITLE) && kv.get(BOOKS) === before, titles(r1.alerts).join(" | "));
      world.events.pop();
      later();
      const r2 = await pass();
      check("the next run starts them again, and the event is mailed once", quietBooks(r2.alerts) && /^opened at ledger/.test(line(r2.alerts)) && resend.length === 1, `${line(r2.alerts)} ${resend.length} mails`);
      later();
      world.events.push(event("claim", 5n * USDC, world.latest - 9, { inSuccessfulContractCall: false }));
      world.events.push({ topic: [topic("paused")], ledger: world.latest - 8, txHash: "f0".repeat(32) }, { topic: [], ledger: world.latest - 7, txHash: "f1".repeat(32) });
      const r3 = await pass();
      check("an event of a call that was rolled back, and events that move no money, count for nothing", quietBooks(r3.alerts) && /exactly what/.test(line(r3.alerts)), line(r3.alerts));
    }

    await start();
    {
      later();
      world.balanceMissing = true;
      const r = await pass();
      check("no balance entry to read: not compared, and the expiry check pages it", quietBooks(r.alerts) && has(r.alerts, USDC_BALANCE_MISSING_TITLE) && line(r.alerts) === "not compared on this run: the balance could not be read; last compared at ledger 1000000.", line(r.alerts));
      world.balanceMissing = false;
      later();
      move("reclaim", USDC);
      const r2 = await pass();
      check("and the run that reads it again compares from the last time", quietBooks(r2.alerts) && /since ledger 1000000\.$/.test(line(r2.alerts)), line(r2.alerts));
      kv.set(BOOKS, '{"v":1,"at":"now"}');
      later();
      const r3 = await pass();
      check("a text that is no books opens them again", quietBooks(r3.alerts) && /^opened at ledger/.test(line(r3.alerts)), line(r3.alerts));
      later();
      slip(-USDC / 10n);
      const before = kv.get(BOOKS);
      const r4 = await pass({});
      check("an operator's run compares with the kept books and writes none", has(r4.alerts, BOOKS_SHORT_TITLE) && kv.get(BOOKS) === before && resend.length === 0);
      world.eventsNoCursor = true;
      world.balanceAmount += USDC / 10n;
      const r5 = await pass();
      check("an answer that does not say how far it read is no basis for a comparison", quietBooks(r5.alerts) && /^not compared/.test(line(r5.alerts)) && kept().at === parseBooks(before!)!.at, line(r5.alerts));
      world.eventsNoCursor = false;
      world.getFails = /^watchdog:books:/;
      later();
      const r6 = await pass();
      check("books the store cannot read are not missing books: the scan is skipped, as for its cursor", !r6.checked.includes("escrow-governance") && !has(r6.alerts, BOOKS_INFO_TITLE) && quietBooks(r6.alerts), titles(r6.alerts).join(" | "));
    }

    await start();
    mailOn();
    {
      const a = link();
      later();
      move("deposit", 5n * USDC, world.latest - 100, a);
      trace.length = 0;
      await pass();
      const key = linkAccountKey(CONTRACT, `d:${a.toString("hex")}`);
      check("a link's account opens with its deposit, for sixty days, and costs the run one request", account("d", a) === "50000000" && livesFor.get(key) === LINK_ACCOUNT_TTL_SECONDS && LINK_ACCOUNT_TTL_SECONDS === 5_184_000 && trace.filter((t) => t.includes("watchdog:link:")).join(" | ") === `kv:pipeline GET ${key} | kv:pipeline SET watchdog:ledger:${CONTRACT}, SET ${BOOKS}, SET ${key}`, trace.filter((t) => t.includes("watchdog:link:")).join(" | "));
      later();
      move("claim", 5n * USDC, world.latest, a); // in the ledger the scan stops in, which the next run reads once more
      const r = await pass();
      later();
      const r2 = await pass();
      check("its claim empties it, and reading that ledger twice does not count it twice", quietBooks(r.alerts) && quietBooks(r2.alerts) && account("d", a) === "0" && resend.length === 0, titles(r2.alerts).join(" | "));
      later();
      move("deposit", 20n * USDC);
      move("claim", 5n * USDC, world.latest - 50, a); // the contract pays the same link again, and says so
      const r3 = await pass();
      const text = paidTwice(r3.alerts);
      check("a link paid a second time is CRITICAL although the balance agrees with the events", titles(r3.alerts, "critical").join() === BOOKS_OVERPAID_TITLE && /exactly what/.test(line(r3.alerts)), titles(r3.alerts).join(" | "));
      check("the page names the transaction, the link, what it paid and what it held, and how to read the record", text.startsWith(`At ledger ${world.latest - 50} (tx ${world.events.at(-1)!.txHash}) the escrow ${CONTRACT} paid 5 USDC out of the link ${a.toString("hex")}, which held 0 USDC by the escrow's own events.`) && text.includes(`--send=no -- get_drop --link ${a.toString("hex")};`), text.slice(0, 330));
      check("it is mailed as CRITICAL and halts nothing", resend.length === 1 && resend[0]!.subject === `CRITICAL: Lumenia testnet alert: ${BOOKS_OVERPAID_TITLE}` && !r3.autoHalted && !halted() && !isAutoHaltTripwire(BOOKS_OVERPAID_TITLE), resend.map((m) => m.subject).join(" / "));
      later();
      move("returned", 1n, world.latest - 50, a);
      const r4 = await pass();
      check("a third payment a run later, a return this time, is mailed inside the cooldown of the second", /^At ledger \d+ \(tx \w+\) the escrow \w+ paid 0\.0000001 USDC/.test(paidTwice(r4.alerts)) && resend.length === 2, `${resend.length} mails`);
      later();
      const r5 = await pass();
      check("each is raised once: the next run has nothing to say", quietBooks(r5.alerts) && resend.length === 2);
    }

    await start();
    {
      const [pool, single] = [link(), link()];
      later();
      move("newpool", 3n * USDC, world.latest - 100, pool);
      for (let i = 0; i < 2; i++) move("share", USDC, world.latest - 90 + i, pool);
      const r = await pass();
      later();
      move("repool", USDC, world.latest - 50, pool);
      const r2 = await pass();
      check("a group link: its shares and the rest that went back add up to what it held", quietBooks(r.alerts) && quietBooks(r2.alerts) && account("p", pool) === "0", titles(r2.alerts).join(" | "));
      later();
      move("pool_returned", USDC, world.latest - 50, pool);
      const r3 = await pass();
      check("one more is a page that says group link and names its getter", /out of the group link /.test(paidTwice(r3.alerts)) && /-- get_pool --link /.test(paidTwice(r3.alerts)), paidTwice(r3.alerts).slice(0, 200));
      later();
      move("deposit", 2n * USDC, world.latest - 100, pool); // the same id as a link: two records in the contract
      move("claim", 2n * USDC, world.latest - 90, pool);
      const r4 = await pass();
      check("a link and a group link with one id are two accounts", quietBooks(r4.alerts) && account("d", pool) === "0" && account("p", pool) === "0");
      later();
      move("newpool", 5n * USDC, world.latest - 100, single);
      for (let i = 0; i < 6; i++) move("share", USDC, world.latest - 90 + i, single);
      move("deposit", 9n * USDC);
      const r5 = await pass();
      check("six shares out of five in one quarter of an hour: the sixth alone is paged", titles(r5.alerts).filter((t) => t === BOOKS_OVERPAID_TITLE).length === 1 && paidTwice(r5.alerts).includes(world.events.at(-2)!.txHash) && /which held 0 USDC/.test(paidTwice(r5.alerts)), paidTwice(r5.alerts).slice(0, 120));
    }

    quiet();
    process.env.LUMENDROP_WASM_HASH = WASM;
    {
      const a = link();
      move("deposit", 2n * USDC, world.latest - 300, a); // inside the hour the first run looks back
      await pass();
      later();
      move("claim", 3n * USDC, world.latest - 100, a);
      const r = await pass();
      check("a link made in the hour the first run looks back has its account, and a first payment past it is seen", /paid 3 USDC out of the link \w+, which held 2 USDC/.test(paidTwice(r.alerts)) && account("d", a) === "0", titles(r.alerts).join(" | "));
    }

    await start();
    {
      const [older, olderPool] = [link(), link()];
      world.balanceAmount += 10n * USDC;
      kv.delete(BOOKS);
      await pass(); // the books open on a balance that holds both
      later();
      move("claim", 5n * USDC, world.latest - 100, older);
      for (let i = 0; i < 3; i++) move("share", USDC, world.latest - 90 + i, olderPool);
      const r = await pass();
      check("links made before the books: their payments are taken as they are", quietBooks(r.alerts) && account("d", older) === "0" && account("p", olderPool) === undefined, titles(r.alerts).join(" | "));
      later();
      move("reclaim", 5n * USDC, world.latest - 100, older);
      const r2 = await pass();
      check("and a second payment of such a link is seen", /paid 5 USDC out of the link \w+, which held 0 USDC/.test(paidTwice(r2.alerts)), titles(r2.alerts).join(" | "));
    }

    await start();
    {
      const a = link();
      later();
      move("deposit", 5n * USDC, world.latest - 100, a);
      await pass();
      later();
      move("claim", 5n * USDC, world.latest - 100, a);
      world.getFails = /^watchdog:link:/;
      const cursor = kv.get(`watchdog:ledger:${CONTRACT}`);
      const before = kv.get(BOOKS);
      const r = await pass();
      check("accounts the store cannot read: the stretch is left for the next run, not guessed", !r.checked.includes("escrow-governance") && has(r.alerts, STORE_UNAVAILABLE_TITLE) && !has(r.alerts, "Watchdog check failed: escrow governance") && quietBooks(r.alerts) && kv.get(`watchdog:ledger:${CONTRACT}`) === cursor && kv.get(BOOKS) === before, titles(r.alerts).join(" | "));
      world.getFails = null;
      later();
      const r2 = await pass();
      check("which then counts it once", quietBooks(r2.alerts) && account("d", a) === "0" && /exactly what/.test(line(r2.alerts)), titles(r2.alerts).join(" | "));
      later();
      move("claim", 5n * USDC, world.latest - 100, a);
      const r3 = await pass({});
      check("an operator's run sees the second payment and writes nothing", paidTwice(r3.alerts) !== "" && account("d", a) === "0" && kv.get(BOOKS) !== before && parseBooks(kv.get(BOOKS)!)!.through < world.latest);
      // The second reading goes back to the last comparison, past movements an earlier run has counted already.
      await start();
      const b = link();
      later();
      move("deposit", 5n * USDC, world.latest - 100, b);
      await pass();
      later();
      world.entriesLag = 6;
      world.events.push(event("claim", 5n * USDC, world.latest - 2, {}, b));
      await pass(); // counts the claim, and has no balance newer than it yet
      world.entriesLag = 0;
      world.balanceAmount -= 5n * USDC;
      later();
      slip(-1n);
      const r4 = await pass();
      check("a second reading counts no link's payment again", has(r4.alerts, BOOKS_SHORT_TITLE) && !has(r4.alerts, BOOKS_OVERPAID_TITLE) && account("d", b) === "0" && eventsAsked.length === 2, titles(r4.alerts).join(" | "));
    }

    await start();
    {
      // One ledger with more events than a run may read: the tail is never seen, so nothing may be concluded from it.
      const full = world.latest + 1;
      later();
      for (let i = 0; i < EVENTS_MAX_CALLS * EVENTS_PAGE_SIZE + 30; i++) move("deposit", 1_000n, full);
      const said: string[] = [];
      for (let i = 0; i < 3; i++) {
        const r = await pass(); // stops in it, reads it once more from its start, then goes past it
        said.push(quietBooks(r.alerts) ? line(r.alerts) : "PAGED");
      }
      check("a ledger fuller than a run can read: not compared, then opened again past it, never a false page", /^not compared/.test(said[0]!) && /^not compared/.test(said[1]!) && /^opened at ledger/.test(said[2]!), said.join(" / "));
    }

    {
      const some: Books = { at: 5, held: 2n ** 100n, net: -(2n ** 90n), through: 9, missing: 7n, missingFrom: 2, missingTo: 4 };
      const back = parseBooks(writeBooks(some))!;
      check("the books survive the store, amounts past what a JSON number holds included", JSON.stringify(Object.entries(back).map(String)) === JSON.stringify(Object.entries(some).map(String)), writeBooks(some));
      const bad = [null, "", "{", "7", "null", '{"v":2}', writeBooks(some).replace('"through":9', '"through":4'), writeBooks({ ...some, missing: -1n }), writeBooks(some).replace('"at":5', '"at":5.5'), writeBooks(some).replace('"net":"', '"net":"x')];
      check("and anything else in their place reads as none", bad.every((t) => parseBooks(t) === null), bad.map((t) => String(parseBooks(t))).join());
      const id = Buffer.alloc(32, 0xab);
      check("an event's link is the 32 bytes of its second topic, and a group link's is told apart", linkOf("claim", id) === `d:${"ab".repeat(32)}` && linkOf("pool_returned", id) === `p:${"ab".repeat(32)}` && linkOf("claim", id.subarray(1)) === null && linkOf("claim", "ab") === null && linkOf("claim", undefined) === null);
      check("an amount that is no whole number above zero is unreadable, never zero", [undefined, null, {}, { amount: 0n }, { amount: -5n }, { amount: 5 }, { amount: "5" }].every((d) => moneyMoved("claim", d) === "unreadable") && moneyMoved("claim", { amount: 5n }) === -5n && moneyMoved("deposit", { amount: 5n }) === 5n && moneyMoved("upgraded", {}) === null);
      const odd = unaccounted(
        [{ tx: "a", amount: 5n }, { tx: "b", amount: -2n }, { tx: "c", amount: -1n }, { tx: "c", amount: -1n }, { tx: "d", amount: 3n }],
        [{ tx: "c", amount: -2n }, { tx: "a", amount: 5n }, { tx: "b", amount: -3n }, { tx: "e", amount: -4n }],
      );
      check("the tool that looks for the movement names each transaction where the two sides differ, and only those", JSON.stringify(odd.map((o) => [o.tx, String(o.said), String(o.moved)])) === '[["b","-2","-3"],["d","3","0"],["e","0","-4"]]', odd.map((o) => `${o.tx} ${o.said}/${o.moved}`).join());
      const first = keepBooks(null, { start: 100, complete: 200 }, [{ ledger: 90, amount: 1n, link: "d:x" }], { amount: 5n, since: 50, at: 98 });
      check("the books do not open on a balance from before the first ledger the scan read", first.kind === "waiting" && first.books === null, first.kind);
    }
  }

  console.log("[40] the Worker's own key on Base: short of ETH pages, a transfer left without its mint for an hour pages whatever the reason, and neither ever halts");
  {
    const ETH = 10n ** 18n;
    const NEEDED = (3n * 37n * ETH) / 100_000n; // three mints at testnet's ceiling: 360,000 gas at 1 gwei and 0.00001 ETH each
    const OWED = baseMintKeys("testnet", Date.now()).owed;
    const burnHash = (n: number) => n.toString(16).padStart(2, "0").repeat(32);
    const T0 = Date.now();
    const start = async (env: Record<string, string> = BASE_ENV) => {
      quiet();
      process.env.LUMENDROP_WASM_HASH = WASM;
      process.env.LUMENDROP_OWNER_PIN = OWNER_LINE;
      mailOn();
      Object.assign(process.env, env);
    };
    const pass = (at = T0, cfg = config) => runWatchdog(cfg, SPONSOR, { ...WORKER, now: at });
    /** A transfer the sweep found on the ledger, listed `ago` ms before T0. */
    const owe = (n: number, ago: number) => {
      const set = zsets.get(OWED) ?? new Map<string, number>();
      set.set(burnHash(n), T0 - ago);
      zsets.set(OWED, set);
    };
    const loud = (alerts: Alert[]) => titles(alerts.filter((a) => a.severity !== "info"));
    const BLIND = "Watchdog check failed: Base minter";

    await start({});
    {
      const r = await pass();
      check("no key on this Worker: Base is not asked, nothing is said of it, and the run is a full run", baseAsked.length === 0 && !r.alerts.some((a) => /base/i.test(a.title)) && r.checked.includes("base-minter") && r.lastFullRun !== null, titles(r.alerts).join(" | "));
    }
    const without = requests;

    await start();
    {
      const r = await pass();
      const line = detail(r.alerts, BASE_MINTER_INFO_TITLE);
      check("a funded key with nothing waiting: one line, no page, a full run", loud(r.alerts).length === 0 && r.lastFullRun !== null && titles(r.alerts, "info").includes(BASE_MINTER_INFO_TITLE), titles(r.alerts).join(" | "));
      check("the line names the account, what it holds and what it needs", line === `${BASE_ADDRESS} holds 0.004900 ETH on Base Sepolia (chain 84532); 3 mints can cost 0.001110 ETH at the gas ceiling (CCTP_BASE_MIN_FUNDED_MINTS). No transfer waits for its mint.`, line);
      check("it is the minter's own balance that was read", baseBalanceOf.join() === BASE_ADDRESS, baseBalanceOf.join());
      check("and it costs the run two requests: one to the store, one to Base", requests === without + 2, `${without} without, ${requests} with`);
    }

    await start();
    {
      world.baseWei = NEEDED;
      check("exactly what three mints can cost is enough", loud((await pass()).alerts).length === 0);
      world.baseWei = NEEDED - 1n;
      const r = await pass(T0 + 15 * 60_000);
      const page = detail(r.alerts, BASE_MINTER_LOW_TITLE);
      check("one wei less pages, and halts nothing", loud(r.alerts).join() === BASE_MINTER_LOW_TITLE && !r.autoHalted && !halted() && r.checked.includes("base-minter"), titles(r.alerts).join(" | "));
      check("the page says where to send ETH, and shows the balance cut, never rounded up", page.startsWith(`${BASE_ADDRESS} holds 0.001109 ETH on Base Sepolia (chain 84532), and 3 mints can cost 0.001110 ETH`) && page.endsWith("Send ETH to that address on Base Sepolia (chain 84532)."), page);
      await pass(T0 + 30 * 60_000);
      check("mailed once, not on every run", resend.length === 1 && resend[0]!.text.includes(BASE_ADDRESS), `${resend.length} mails`);
    }

    await start({ ...BASE_ENV, CCTP_BASE_MIN_FUNDED_MINTS: "1" });
    check("the floor is the one the quote uses (CCTP_BASE_MIN_FUNDED_MINTS)", /; one mint can cost 0\.000370 ETH at the gas ceiling/.test(detail((await pass()).alerts, BASE_MINTER_INFO_TITLE)), detail((await pass()).alerts, BASE_MINTER_INFO_TITLE));

    await start();
    {
      owe(1, 59 * 60_000);
      check("a transfer that left 59 minutes ago is not stuck yet", loud((await pass()).alerts).length === 0);
      const r = await pass(T0 + 60_000);
      const page = detail(r.alerts, BASE_MINTS_OWED_TITLE);
      check("after an hour without its mint it pages, halts nothing, and no line says that nothing waits", loud(r.alerts).join() === BASE_MINTS_OWED_TITLE && !r.autoHalted && !halted() && !has(r.alerts, BASE_MINTER_INFO_TITLE), titles(r.alerts).join(" | "));
      check("the page names the burn, how long ago, and that nothing is lost", page.startsWith(`A transfer to Base Sepolia (chain 84532) left Stellar 1.0 hours ago and has not been minted there. Its burn on Stellar: ${burnHash(1)}. `) && page.includes("Nothing is lost: once Circle has attested a burn anybody can finish it."), page);
      check("how to finish it by hand, on the right contract, and how to take it off the list", page.includes("GET /cctp-burn/status?hash=<burn>") && page.includes("MessageTransmitterV2 (0xe737e5cebeeba77efe34d4aa090756590b1ce275)") && page.endsWith(`ZREM ${OWED} <burn>.`), page);
      check("with nothing in the way of a mint it points at the Worker's log", page.includes("Nothing this check reads stands in the way of a mint now") && page.includes("[base-mint-sweep]"), page);
      zsets.get(OWED)!.clear();
      const after = await pass(T0 + 15 * 60_000);
      check("minted: the page is gone with it", loud(after.alerts).length === 0 && titles(after.alerts, "info").includes(BASE_MINTER_INFO_TITLE), titles(after.alerts).join(" | "));
    }

    await start();
    {
      for (let n = 5; n >= 1; n--) owe(n, n * HOUR + 60_000);
      const page = detail((await pass()).alerts, BASE_MINTS_OWED_TITLE);
      check("five of them: the three oldest are named, in order, and the others counted", page.startsWith(`5 transfers to Base Sepolia (chain 84532) left Stellar more than an hour ago and have not been minted there; the oldest 5.0 hours ago. Their burns on Stellar, oldest first: ${burnHash(5)}, ${burnHash(4)}, ${burnHash(3)} and 2 more. `), page);
      for (let n = 6; n <= 30; n++) owe(n, n * HOUR);
      check("more than the reading takes: at least that many", detail((await pass()).alerts, BASE_MINTS_OWED_TITLE).startsWith("At least 20 transfers to "), detail((await pass()).alerts, BASE_MINTS_OWED_TITLE).slice(0, 80));
    }

    for (const [name, why, setup] of [
      ["gas over the Worker's ceiling", /This Worker offers no mint right now: gas on Base \(base fee 2000000000, tip 1000000\) is above the ceiling/, () => void (world.baseFee = 2_000_000_000n)],
      ["the day's limit spent", /This Worker offers no mint right now: today's limit is spent \(200 mints, 0 wei\)/, () => void kv.set(baseMintKeys("testnet", T0).mints, "200")],
      ["the sponsor halted", /This Worker offers no mint right now: the sponsor is halted/, () => void kv.set(haltKey("testnet"), "1")],
      ["Base turning the Worker away", /This Worker offers no mint right now: Base answered HTTP 429/, () => void world.down.add("base")],
    ] as Array<[string, RegExp, () => void]>) {
      await start();
      owe(7, 2 * HOUR);
      setup();
      const r = await pass();
      const page = detail(r.alerts, BASE_MINTS_OWED_TITLE);
      check(`a transfer waits with ${name}: paged, with that reason`, why.test(page) && titles(r.alerts, "page").includes(BASE_MINTS_OWED_TITLE), page);
    }
    await start();
    {
      world.baseWei = 0n;
      owe(8, 2 * HOUR);
      check("an empty key with a transfer waiting: both pages, in one mail", loud((await pass()).alerts).join() === `${BASE_MINTS_OWED_TITLE},${BASE_MINTER_LOW_TITLE}` && resend.length === 1, resend.map((m) => m.subject).join());
    }
    await start();
    {
      world.baseFee = 2_000_000_000n;
      const r = await pass();
      check("gas over the ceiling and nothing waiting: the line says so, and nobody is mailed", loud(r.alerts).length === 0 && / No transfer waits for its mint\. None would be offered right now: gas on Base /.test(detail(r.alerts, BASE_MINTER_INFO_TITLE)), detail(r.alerts, BASE_MINTER_INFO_TITLE));
    }

    await start();
    {
      world.down.add("base");
      const first = await pass();
      check("Base turns the Worker away: the balance is unobserved, said as a line, and the run is not a full run", titles(first.alerts, "info").includes(BLIND) && loud(first.alerts).length === 0 && !first.checked.includes("base-minter") && first.lastFullRun === null, titles(first.alerts).join(" | "));
      check("after asking each endpoint once", baseAsked.join() === "base.fake,base2.fake,base3.fake", baseAsked.join());
      for (let m = 15; m < 45; m += 15) await pass(T0 + m * 60_000);
      check("nothing is mailed inside the grace", resend.length === 0);
      const later = await pass(T0 + BLIND_GRACE_MS);
      check("and pages once that has lasted 45 minutes", titles(later.alerts, "page").join() === BLIND && resend.length === 1, titles(later.alerts).join(" | "));
    }

    await start();
    {
      world.baseChain = 8453;
      const r = await pass();
      const page = detail(r.alerts, BLIND);
      check("an endpoint on another chain pages at once: waiting does not mend a setting, and its balance is not the minter's", titles(r.alerts, "page").join() === BLIND && page.includes("the Base endpoint is on chain 8453, not 84532") && !has(r.alerts, BASE_MINTER_INFO_TITLE), titles(r.alerts).join(" | "));
    }
    await start();
    {
      world.returnIndexFails = true;
      const r = await pass();
      check("a store that refuses the list is the store's one line, never 'nothing waits'", /Base minter \(the transfers waiting for their mint on Base could not be read/.test(detail(r.alerts, STORE_UNAVAILABLE_TITLE)) && !has(r.alerts, BASE_MINTER_INFO_TITLE) && !r.checked.includes("base-minter"), detail(r.alerts, STORE_UNAVAILABLE_TITLE));
    }

    for (const bad of ["not-a-key-9f3a", `0x${"0".repeat(64)}`, `${"f".repeat(64)}`]) {
      await start({ ...BASE_ENV, CCTP_BASE_MINTER_KEY: bad });
      const r = await pass();
      const page = detail(r.alerts, BASE_MINTER_KEY_TITLE);
      check(`a key that is no key (${bad.slice(0, 6)}...) pages, asks Base nothing, and is never quoted`, loud(r.alerts).join() === BASE_MINTER_KEY_TITLE && baseAsked.length === 0 && !page.includes(bad) && !resend[0]!.text.includes(bad), page);
    }

    await start();
    {
      process.env.STELLAR_NETWORK = "mainnet";
      world.baseChain = 8453;
      world.baseWei = ETH / 1000n;
      zsets.set(OWED, new Map([[burnHash(9), T0 - 3 * HOUR]])); // the testnet list is not mainnet's
      const r = await pass(T0, mainnetConfig);
      check("a mainnet Worker with a key reads Base itself, its own floor and its own list", detail(r.alerts, BASE_MINTER_INFO_TITLE) === `${BASE_ADDRESS} holds 0.001000 ETH on Base (chain 8453); 3 mints can cost 0.000138 ETH at the gas ceiling (CCTP_BASE_MIN_FUNDED_MINTS). No transfer waits for its mint.`, detail(r.alerts, BASE_MINTER_INFO_TITLE));
    }
    quiet();
  }

  console.log("\n============================================================");
  console.log(fail === 0 ? ` WATCHDOG OFFLINE TESTS PASS (${pass}/${pass})` : ` FAIL: ${fail} FAILURES (${pass} passed)`);
  console.log("============================================================");
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error("CRASH:", e);
  process.exit(1);
});
