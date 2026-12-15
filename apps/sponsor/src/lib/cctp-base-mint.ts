/**
 * THE WORKER'S OWN MINT ON BASE (SOW 3 D3, "a second place to land").
 *
 * A Stellar to Base transfer is a burn on Stellar (relayed under lib/cctp-outbound.ts) and a mint on
 * Base: MessageTransmitterV2.receiveMessage(message, attestation), which anyone may submit once
 * Circle has signed the attestation. Circle's Forwarding Service submits it for a burn that carries
 * its hook and pays its fee. Nobody submits it for a PLAIN burn (no hook, max_fee 0), so this module
 * does: the Worker calls receiveMessage from its own Base key and pays the gas in ETH. The recipient
 * pays no fee on either side and needs no ETH. The key is the Worker secret CCTP_BASE_MINTER_KEY;
 * without it this module does nothing at all and every answer is what it was before it existed.
 *
 * WHO TRIGGERS IT. (1) GET /cctp-burn/status, which the claim screen polls: the first read that finds
 * the burn attested and not yet minted submits the mint and, within the request's subrequest budget,
 * watches it into a block. The Worker finishes what a request started (worker.ts, `fetch`), so a
 * screen that closes mid-request does not cancel an attempt between its locks and its send. (2) The
 * 15-minute return-sweep invocation (worker.ts): POST /cctp-burn lists every plain burn as soon as it
 * is sent (`notePlainBurn`), so one whose relay ended undecided is on the list too, and
 * `runBaseMintSweep` mints the ones a closed tab left behind, taking turns through the list so
 * that burns it cannot finish yet never hold up the ones behind them. On top of what the status read
 * costs anyway, a read of somebody else's burn hash costs this Worker a store read and, once a
 * minute, a Stellar read; never gas (see guard 5).
 *
 * THE GUARDS, all of them before any gas is spent:
 *   1. the switch: CCTP_BASE_MINTER_KEY set to a usable key, 32 bytes of hex that are a number from 1
 *      to below the curve order (and the outbound route's own switch, CCTP_BURN_ENABLED, which the
 *      routes check first). Any other value is the switch off, and is never quoted in a log or an
 *      answer;
 *   2. the halt: a halted sponsor mints nothing, from the status route as from the sweep. The kill
 *      switch answers from a short cache and reads a failing store as "not halted", so the store's
 *      halt keys are also read fresh, on a store read each path makes anyway, before anything is
 *      signed, sent or sent again (and before the quote says yes);
 *   3. the store: no store, no mint (the locks and the day caps live there), on every network;
 *   4. the message, re-checked here with lib/cctp-outbound.ts `parseBurnMessage`/`checkBurnMessage`:
 *      source domain 27, destination 6, sender = the pinned TokenMessengerMinter, header recipient =
 *      the pinned TokenMessengerV2, burn token = the pinned USDC; and for this module: no hook,
 *      max_fee 0 and no fee taken, destination caller zero, Standard finality, the mint recipient
 *      rules of `checkMintRecipient`, an amount inside the outbound policy, and an attestation made
 *      of 65-byte signatures;
 *   5. the provenance: the burn's Stellar transaction is a fee bump PAID BY THIS SPONSOR around a
 *      single `deposit_for_burn` on the pinned TokenMessengerMinter, sourced by the message's own
 *      burner (the operation names no other source). The Stellar RPC is not taken at its word: the
 *      envelope it answers must hash to the burn hash that was asked for, and must carry a signature
 *      of a key that signs for the sponsor wherever this isolate can name those keys
 *      (`sponsorSigners`). So the Worker only ever pays Base gas for a burn that already passed the
 *      relay's policy and its day budget, never for a stranger's;
 *   6. one record per CCTP nonce (SET NX): a burn has one attempt at a time, and its transaction is
 *      given up for another attempt only on a definite verdict that it is not out there or can never
 *      land: the pool refused it in its own words, the endpoint turned its first and only send away
 *      (HTTP 4xx, unless the body is a node saying it holds the transaction), or its EVM nonce went
 *      to another transaction. No answer, an answer this module does not know and a gateway's own
 *      error are no such verdict: the transaction stays "sent";
 *   7. one sender lock: one transaction of the minter key in flight at a time, held until the receipt
 *      is seen or for 90 seconds, so two mints do not sign the same EVM nonce while it is held (past
 *      that, see "Not built");
 *   8. one batch of Base reads: the chain id (must be the pinned one; no answer to it is "Base did
 *      not answer", not a wrong chain), the base fee and the tip, the key's nonce and balance,
 *      `usedNonces(nonce)` (spent = already minted, stop), a gas estimate (which also proves the call
 *      would not revert today, and must be what a USDC mint takes: 100,000 to 300,000) and the OP
 *      Stack L1 fee bound;
 *   9. the gas price: base fee + tip at or under CCTP_BASE_MAX_GAS_PRICE_GWEI, and maxFeePerGas never
 *      above it; the L1 fee bound at or under MINT_L1_FEE_MAX_WEI; the balance covers gas limit x max
 *      fee + the L1 fee bound. The quote's `workerMints` is held to the same price rule and the same
 *      L1 bound, so it does not offer a mint this guard would refuse;
 *  10. the day caps: mints per UTC day and wei per UTC day, reserved BEFORE the signed transaction
 *      is written to the store, and refused (and given back) above either. A refusal therefore never
 *      leaves bytes behind that a later read could broadcast.
 * Then: eth_sendRawTransaction, the receipt, and the day's wei settled to the receipt's real cost
 * (gasUsed x effectiveGasPrice + l1Fee).
 *
 * THE RECORD IS THE FENCE. Per CCTP nonce the store holds "minting" (an attempt between its locks and
 * its send, a minute at most), then "sent" (the signed bytes, the EVM nonce and the address that
 * signed it, the reservation), then "minted" or "reverted". Each move from one to the next, and each
 * give-back of a reservation, is ONE store script that acts only while the record still holds the
 * exact bytes the caller read or wrote. Two requests that reach the same move (a status read racing
 * the sweep, two polls of one transfer, the request that sent it still watching while another
 * settles) apply it once, and the day's counters move with the record or not at all. Where the store
 * does not answer, the reservation stays (the stricter side) and nothing is sent. An attempt that
 * outlives its own "minting" record sends nothing and returns what it reserved.
 *
 * A BURN THAT CANNOT BE MINTED NOW (gas above the ceiling, the key short of ETH, the day's caps
 * spent, a mint Base says would fail, a refused send, Base not answering or on the wrong chain) is
 * left alone for 10 to 30 seconds: the reason is kept under its nonce, and a poll inside that window
 * is answered from the store without a Stellar read, a lock or a Base call. A burn this sponsor did
 * not relay is remembered the same way for a minute.
 *
 * WHAT A LATER READ DOES WITH A "sent" RECORD (a receipt not seen inside the first request). One
 * batch asks for the receipt, for the latest nonce count of the address that signed the transaction
 * (the record names it, so a replaced minter key is not mistaken for it) and for `usedNonces`.
 * Nothing is decided unless the receipt call itself answered. A receipt decides it: minted or
 * reverted, the day's wei settled to the real cost. No receipt, and the signer's nonce slot taken by
 * another transaction two minutes after the send: every endpoint is asked for the receipt by itself,
 * and when none has one, ours is dead, the reservation goes back, and the next read tries afresh (or
 * finds the burn minted by somebody else). The burn minted by somebody
 * else while our slot is still free: ours may still sit in a pool and would revert at this Worker's
 * cost, so the reservation stays and nothing is sent again. The slot free and the burn unminted
 * after a minute: the transaction never reached a node, and the same signed bytes are broadcast again
 * (same hash, so this can never mint twice), at most once a minute however many reads arrive; a pool
 * that refuses them in its own words frees the burn for a fresh attempt (an endpoint that only turns
 * that request away does not: an earlier copy may be out there).
 *
 * WHO NOTICES. The watchdog (lib/watchdog.ts `checkBaseMinter`, every 15 minutes while the key is set)
 * reads `readMinter`: it pages a balance under what CCTP_BASE_MIN_FUNDED_MINTS mints can cost, and a
 * burn the sweep found on the ledger that nobody has minted an hour after it was listed. The sweep
 * keeps those burns in a set of their own (`owed`), because the list it works through also holds
 * hashes that never became a burn.
 *
 * Not built:
 *   - replacing a mint stuck under a base fee that rose past its maxFeePerGas (twice the base fee it
 *     was signed at plus the tip, capped at the ceiling): it waits for the fee to fall, and every
 *     later mint that an endpoint queues behind it waits with it. Base's fee can rise at most 0.4
 *     percent a block (1.4 on Base Sepolia; read 2026-12-14), so doubling takes 174 completely full
 *     blocks, almost six minutes, before one mint is included. Anybody can submit the mint, and a
 *     transfer not minted after an hour pages;
 *   - a second look at the chain for a "minted" or "reverted" record: it is final for the week it is
 *     kept, so a mint a reorg dropped, or a receipt the endpoint made up, is not noticed here (anyone
 *     can still submit the mint with the message and attestation the status answer carries);
 *   - an EVM nonce guard past the sender lock: a transaction still unmined after 90 seconds, at an
 *     endpoint whose pending count does not include it, lets the next mint sign the same EVM nonce.
 *     Only one of the two can land; the other is given back as dead two minutes after its send;
 *   - a sponsor signing key replaced between a burn's relay and its mint: guard 5 declines that burn.
 *     And while a KMS signer cannot be built, neither the status route nor the sweep can name the
 *     signing key: there guard 5 rests on the hash alone.
 *
 * WHICH BASE ENDPOINT. Every request to Base goes through lib/failover.ts. A read that its endpoint
 * turns away (HTTP 429, or a 200 in which some calls are refused for the rate limit), fails or leaves
 * waiting for BASE_READ_TIMEOUT_MS is asked of the next one, the whole batch.
 * The send goes to the next endpoint only after one turned it away before doing anything, as the same
 * signed bytes; any other failure leaves it "unknown" and it is not sent again in that request. So a
 * burn still has one transaction at a time, whichever endpoint took it. What an endpoint that is
 * behind the others can do: hide a nonce spent a moment ago (a mint that then reverts, at this
 * Worker's cost, once) or answer an EVM nonce already used (that mint is refused or never lands, its
 * reservation goes back, and the next read signs afresh). Never a second mint: Circle's contract
 * takes each CCTP nonce once.
 *
 * Env: CCTP_BASE_MINTER_KEY (secret), CCTP_BASE_RPC_URL and CCTP_BASE_RPC_FALLBACK_URL (the status
 * reader's own, default the pinned public endpoint and the two behind it), CCTP_BASE_MAX_GAS_PRICE_GWEI
 * (default 0.1 on mainnet, 1 on testnet), CCTP_BASE_MAX_DAY_MINTS (default 10 / 200),
 * CCTP_BASE_MAX_DAY_ETH (default 0.002 / 0.05) and CCTP_BASE_MIN_FUNDED_MINTS (default 3: the quote
 * offers a Worker mint only while the key's balance covers this many mints at the gas ceiling).
 */
import { Address, FeeBumpTransaction, Keypair, StrKey, Transaction, rpc, type xdr } from "@stellar/stellar-sdk";
import { encodeFunctionData, keccak256, toFunctionSelector, type Hex } from "viem";
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import type { SponsorConfig, StellarNetwork } from "./config.js";
import {
  BASE_READ_TIMEOUT_MS,
  CCTP_BURN_METHOD,
  CCTP_OUT_STANDARD_FINALITY,
  SIX_DECIMAL_UNIT,
  askBase,
  baseRpcUrlFromEnv,
  checkBurnMessage,
  checkMintRecipient,
  cctpOutPins,
  cctpOutPolicyFromEnv,
  normalizeBurnHash,
  parseBurnMessage,
  rateLimitIn,
  readCctpBurnStatus,
  type CctpBurnStatus,
  type CctpOutPins,
  type CctpOutPolicy,
  type ParsedBurnMessage,
  type WorkerMintView,
} from "./cctp-outbound.js";
import { endpointsFor, failoverFetch, failoverRpc } from "./failover.js";
import { HALT_KEY, haltKey, isHalted } from "./kill-switch.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import { SharedReads } from "./shared-read.js";
import type { RelayRpc } from "./soroban-relay.js";
import { storeFetch } from "./store-fetch.js";
import { subrequestsLeft } from "./subrequests.js";

/* ------------------------------------------ the numbers -------------------------------------- */

const GWEI = 1_000_000_000n;
/** A gas estimate above this is not a USDC mint (the 2026-12-11 testnet mints used 154,584). */
export const MINT_GAS_ESTIMATE_MAX = 300_000n;
/** ...and neither is one below this: a gas limit sized from it would run out mid-mint and pay for a revert. */
export const MINT_GAS_ESTIMATE_MIN = 100_000n;
/** The gas limit is the estimate plus a fifth; this is the most it can be. */
export const MINT_GAS_LIMIT_MAX = (MINT_GAS_ESTIMATE_MAX * 6n) / 5n;
/** The L1 data fee assumed when the GasPriceOracle does not answer (Base mainnet quoted 6.2e9 wei for 800 bytes on 2026-12-11). */
export const L1_FEE_FALLBACK_WEI = 10_000_000_000_000n;
/**
 * The most L1 data fee one mint may be asked to pay: a bound above it is "gas too high", like a base
 * fee above the ceiling. Equal to the fallback, so `perMintMaxWei` IS the most a reservation can hold.
 */
export const MINT_L1_FEE_MAX_WEI = L1_FEE_FALLBACK_WEI;
/** The unsigned size the quote asks the L1 fee bound for, having no message yet: a plain burn's mint is 796 bytes. */
const TYPICAL_MINT_SIZE = 800;
/** OP Stack predeploy: GasPriceOracle. */
export const GAS_PRICE_ORACLE = "0x420000000000000000000000000000000000000f";
/**
 * What one mint attempt may still cost in subrequests: the lock, the batch, the caps, the record, the
 * send, a few polls and the settle, and two further endpoints for the batch and for the send.
 */
export const MINT_SUBREQUESTS = 17;
/**
 * The per-nonce record while an attempt is between its lock and its send: one batch of Base reads
 * (12 s at most: three endpoints, none of which answers) and two store writes (2 s each). A minute
 * covers that more than three times, and is all an attempt that died there (a cancelled request, a
 * store that lost the release) costs its burn.
 */
const MINTING_TTL_S = 60;
/** The per-nonce record once a transaction exists: a week, the longest a claim screen may come back. */
const RECORD_TTL_S = 604_800;
/**
 * The sender lock: longer than a receipt window whose calls answer (8 polls, about 12 s), short
 * enough that a crash frees the key quickly. A window of calls that all time out can outlast it;
 * what that allows is under "Not built" in the header.
 */
const SENDER_TTL_S = 90;
/** A "sent" transaction with no receipt is broadcast again after this long, if its nonce slot is still free. */
const REBROADCAST_AFTER_MS = 60_000;
/** ...and then at most once in this many seconds, however many reads arrive. */
const REBROADCAST_EVERY_S = 60;
/** ...and is declared dead after this long when another transaction took its nonce slot. */
const DEAD_AFTER_MS = 120_000;
const DAY_KEY_TTL_S = "172800";
/** The longest the send is waited for. Past it the transaction may be out there, so it is never cut short like a read. */
const BASE_SEND_TIMEOUT_MS = 8_000;
const RECEIPT_POLL_MS = 1_500;
const RECEIPT_POLLS = 8;

/*
 * THE STORE MOVES OF A MINT. Each is ONE fenced step: it acts only while KEYS[1] still holds the
 * exact bytes the caller read or wrote (ARGV[1]) and answers 1, else it changes nothing and answers
 * 0. So when two requests reach the same move (a status read racing the sweep, two polls of one
 * transfer, a request still watching its receipt while another settles it), it is applied once, and
 * the day's counters move with the record or not at all. One line each, in the only script shape
 * cli/fake-kv.ts interprets (its selftest puts every literal below through the interpreter).
 */
/** Delete KEYS[1]: a "minting" record, or the sender lock. */
const FENCED_DEL = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";
/** KEYS[1] becomes ARGV[2] for ARGV[3] seconds: "minting" becomes "sent". */
const FENCED_SET =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2]); redis.call('expire', KEYS[1], ARGV[3]); return 1 else return 0 end";
/**
 * "sent" becomes "minted" or "reverted" (ARGV[2], for ARGV[3] seconds), and the day's wei (KEYS[2])
 * moves by ARGV[4], from the reservation to the real cost, keeping the day key's TTL (ARGV[5]).
 */
const FENCED_SETTLE =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('set', KEYS[1], ARGV[2]); redis.call('expire', KEYS[1], ARGV[3]); redis.call('incrby', KEYS[2], ARGV[4]); redis.call('expire', KEYS[2], ARGV[5]); return 1 else return 0 end";
/**
 * The record goes and its reservation with it: one mint back on KEYS[2], ARGV[2] wei (a negative
 * number) on KEYS[3]. Both keep the day keys' TTL (ARGV[3]), so a late give-back never leaves a
 * counter that does not expire.
 */
const FENCED_GIVE_BACK =
  "if redis.call('get', KEYS[1]) == ARGV[1] then redis.call('del', KEYS[1]); redis.call('incrby', KEYS[2], -1); redis.call('incrby', KEYS[3], ARGV[2]); redis.call('expire', KEYS[2], ARGV[3]); redis.call('expire', KEYS[3], ARGV[3]); return 1 else return 0 end";

const RECEIVE_MESSAGE_ABI = [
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
const USED_NONCES = toFunctionSelector("usedNonces(bytes32)");
const L1_FEE_UPPER_BOUND = toFunctionSelector("getL1FeeUpperBound(uint256)");
/** GasPriceOracle.getL1FeeUpperBound(size): the L1 data fee an unsigned transaction of that size pays at most. */
const l1BoundCall = (unsignedSize: number): { to: string; data: string } => ({
  to: GAS_PRICE_ORACLE,
  data: `${L1_FEE_UPPER_BOUND}${unsignedSize.toString(16).padStart(64, "0")}`,
});

export interface BaseMintConfig {
  network: StellarNetwork;
  pins: CctpOutPins;
  rpcUrl: string;
  /** CCTP_BASE_MINTER_KEY, normalized to 0x + 64 lowercase hex; null = the feature is off. */
  key: Hex | null;
  /** True when CCTP_BASE_MINTER_KEY is set but is not a usable 32-byte key (then also off). */
  keyMalformed: boolean;
  maxGasPriceWei: bigint;
  maxDayMints: number;
  maxDayWei: bigint;
  minFundedMints: number;
}

/** A plain decimal ("0.05") in units of 10^-decimals, or null. Never a float. */
function decimalUnits(raw: string | undefined, decimals: number): bigint | null {
  const s = (raw ?? "").trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [whole, frac = ""] = s.split(".");
  const units = BigInt(whole!) * 10n ** BigInt(decimals) + BigInt((frac + "0".repeat(decimals)).slice(0, decimals) || "0");
  return units > 0n ? units : null;
}

function positiveInt(raw: string | undefined): number | null {
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

/** The order of secp256k1: a private key is a number from 1 to one below it. */
const SECP256K1_ORDER = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141n;

/**
 * The minter key as viem wants it, or null for anything that is not a usable key: 32 bytes of hex
 * that are a number from 1 to below the curve order (any other value is one no account derives from).
 */
export function normalizeMinterKey(raw: string | undefined): Hex | null {
  const s = (raw ?? "").trim();
  const hex = s.startsWith("0x") || s.startsWith("0X") ? s.slice(2) : s;
  if (!/^[0-9a-fA-F]{64}$/.test(hex)) return null;
  const n = BigInt(`0x${hex}`);
  if (n === 0n || n >= SECP256K1_ORDER) return null;
  return `0x${hex.toLowerCase()}`;
}

export function baseMintConfigFromEnv(network: StellarNetwork): BaseMintConfig {
  const mainnet = network === "mainnet";
  const pins = cctpOutPins(network);
  const rawKey = process.env.CCTP_BASE_MINTER_KEY;
  const key = normalizeMinterKey(rawKey);
  return {
    network,
    pins,
    rpcUrl: baseRpcUrlFromEnv(network),
    key,
    keyMalformed: Boolean(rawKey && rawKey.trim() !== "" && !key),
    maxGasPriceWei: decimalUnits(process.env.CCTP_BASE_MAX_GAS_PRICE_GWEI, 9) ?? (mainnet ? GWEI / 10n : GWEI),
    maxDayMints: positiveInt(process.env.CCTP_BASE_MAX_DAY_MINTS) ?? (mainnet ? 10 : 200),
    maxDayWei: decimalUnits(process.env.CCTP_BASE_MAX_DAY_ETH, 18) ?? (mainnet ? 2_000_000_000_000_000n : 50_000_000_000_000_000n),
    minFundedMints: positiveInt(process.env.CCTP_BASE_MIN_FUNDED_MINTS) ?? 3,
  };
}

/** Is the Worker's own mint switched on for this network? (The key is set and well formed.) */
export function baseMintEnabled(_network: StellarNetwork): boolean {
  return normalizeMinterKey(process.env.CCTP_BASE_MINTER_KEY) !== null;
}

/** The most one mint can cost under the configured ceiling: what a reservation and the funding check assume. */
export function perMintMaxWei(cfg: BaseMintConfig): bigint {
  return MINT_GAS_LIMIT_MAX * cfg.maxGasPriceWei + MINT_L1_FEE_MAX_WEI;
}

let accountCache: { key: Hex; account: PrivateKeyAccount } | null = null;

/**
 * The minter's account, derived once per isolate and key (the first derivation costs about 13 ms of
 * CPU), or null for a value no account derives from. The library's own error is dropped on purpose:
 * its text can quote the value it was given, and that value is the secret.
 */
function minterAccount(key: Hex): PrivateKeyAccount | null {
  if (accountCache?.key === key) return accountCache.account;
  try {
    accountCache = { key, account: privateKeyToAccount(key) };
    return accountCache.account;
  } catch {
    return null;
  }
}

/** The minter's Base address, when the key is set and usable: what an operator funds. */
export function minterAddress(cfg: BaseMintConfig): Hex | null {
  return cfg.key ? (minterAccount(cfg.key)?.address ?? null) : null;
}

/* ------------------------------------------ the store ---------------------------------------- */

type KvConn = { url: string; token: string };
type KvReply = { result?: unknown; error?: string };

async function kvRun(kv: KvConn, cmds: string[][]): Promise<KvReply[]> {
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify(cmds),
  });
  if (!res.ok) throw new Error(`the mint store returned ${res.status}`);
  const rows = (await res.json()) as KvReply[];
  if (!Array.isArray(rows) || rows.length !== cmds.length) throw new Error("the mint store answered a different number of replies");
  return rows;
}

/*
 * THE HALT, READ FRESH. `isHalted` (lib/kill-switch.ts) answers from a cache a few seconds old and
 * reads a store that fails as "not halted": right for the request path, which must stay up, and
 * wrong for a spend. So wherever this module is about to spend, the store's two halt keys also ride
 * on a store read it makes anyway (no extra round trip). A store that cannot answer that read has
 * already stopped the mint, so "not halted" is only ever an answer the store gave just now.
 */
const haltReads = (network: StellarNetwork): string[][] => [
  ["GET", haltKey(network)],
  ["GET", HALT_KEY],
];
/** Is a halt key set (the kill switch's own test: the value "1")? A row that is missing or errored counts as set. */
const haltIsSet = (rows: Array<KvReply | undefined>): boolean => rows.length < 2 || rows.some((r) => !r || Boolean(r.error) || r.result === "1");

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The store keys, namespaced by network like every other counter (lib/caps.ts). */
export function baseMintKeys(
  network: string,
  now: number,
  nonce = "",
): { mints: string; wei: string; sender: string; pending: string; cursor: string; owed: string; record: string; notNow: string; again: string } {
  const day = `cctpmint:${network}:day:${utcDay(now)}`;
  const n = nonce.replace(/^0x/, "").toLowerCase();
  return {
    mints: `${day}:mints`,
    wei: `${day}:wei`,
    sender: `cctpmint:${network}:sender`,
    pending: `cctpmint:${network}:pending`,
    cursor: `cctpmint:${network}:pending:cursor`,
    owed: `cctpmint:${network}:owed`,
    record: `cctpmint:${network}:nonce:${n}`,
    notNow: `cctpmint:${network}:notnow:${n}`,
    again: `cctpmint:${network}:again:${n}`,
  };
}

/**
 * What the store keeps per CCTP nonce. Short field names: it is read on every poll of a transfer.
 * A "sent" record: `tx` and `raw` the transaction, `n` its EVM nonce and `a` the address that signed
 * it (whose nonce that is; absent in records written before the field existed), `w` and `d` the wei
 * reserved for it and the UTC day they were taken from, `o` its sender lock's token.
 */
export type MintRecord =
  | { s: "minting"; t: number; o: string }
  | { s: "sent"; t: number; o: string; tx: Hex; raw: Hex; n: number; w: string; d: string; a?: Hex }
  | { s: "minted"; t: number; tx: Hex; c: string }
  | { s: "reverted"; t: number; tx: Hex; c: string };

function parseRecord(v: unknown): MintRecord | null {
  if (typeof v !== "string") return null;
  try {
    const r = JSON.parse(v) as MintRecord;
    return r && typeof r === "object" && typeof r.s === "string" ? r : null;
  } catch {
    return null;
  }
}

function dayKeysFor(network: string, day: string): { mints: string; wei: string } {
  return { mints: `cctpmint:${network}:day:${day}:mints`, wei: `cctpmint:${network}:day:${day}:wei` };
}

/* ----------------------------------------- Base JSON-RPC ------------------------------------- */

/**
 * Base did not answer at all (or not in JSON): nothing is known about what it did. `status` is the
 * HTTP status, when there was one, and `said` the JSON-RPC error text its body carried, if any.
 */
export class BaseRpcUnavailable extends Error {
  readonly baseRpcUnavailable = true;
  constructor(
    message: string,
    readonly status?: number,
    readonly said?: string,
  ) {
    super(message);
  }
}

/** `unanswered`: Base returned nothing for this call (as opposed to an error of its own). */
type RpcAnswer = { ok: true; result: unknown } | { ok: false; code?: number; message: string; unanswered?: true };
type RpcRow = { id?: unknown; result?: unknown; error?: { code?: number; message?: unknown } | string };

/** The JSON-RPC error text in the body of an answer that was not a 2xx, when it has one. */
async function errorTextOf(res: Response): Promise<string | undefined> {
  try {
    const body = (await res.json()) as RpcRow | Array<RpcRow | null> | null;
    const row = Array.isArray(body) ? body[0] : body;
    const error = row && typeof row === "object" ? row.error : undefined;
    const text = typeof error === "string" ? error : error?.message;
    return typeof text === "string" ? text : undefined;
  } catch {
    return undefined;
  }
}

/** An error's text without any url in it: an endpoint's url can carry a provider's key. */
const withoutUrls = (text: string): string => text.replace(/https?:\/\/\S+/gi, "the endpoint");

/**
 * One HTTP request to Base: one call, or several as one JSON-RPC batch (one subrequest either way, and
 * one more for each endpoint that did not serve it).
 */
async function baseRpc(url: string, calls: Array<{ method: string; params: unknown[] }>): Promise<RpcAnswer[]> {
  const body =
    calls.length === 1
      ? { jsonrpc: "2.0", id: 1, method: calls[0]!.method, params: calls[0]!.params }
      : calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, method: c.method, params: c.params }));
  const isSend = calls.some((c) => c.method === "eth_sendRawTransaction");
  let res: Response;
  try {
    res = await failoverFetch(
      url,
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) },
      askBase(isSend ? BASE_SEND_TIMEOUT_MS : BASE_READ_TIMEOUT_MS),
    );
  } catch (e) {
    throw new BaseRpcUnavailable(`Base did not answer: ${withoutUrls((e as Error).message)}`);
  }
  if (!res.ok) throw new BaseRpcUnavailable(`Base answered HTTP ${res.status}`, res.status, await errorTextOf(res));
  const text = await res.text().catch(() => "");
  // Every endpoint refused some or all of it for a rate limit inside a 200: the same as an HTTP 429.
  const limited = rateLimitIn(text);
  if (limited !== null) throw new BaseRpcUnavailable("Base turned calls away for its rate limit", 429, limited);
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new BaseRpcUnavailable("Base answered something that is not JSON");
  }
  const rows = (Array.isArray(json) ? json : [json]) as Array<RpcRow | null>;
  const isRow = (r: RpcRow | null | undefined): r is RpcRow => typeof r === "object" && r !== null;
  // A lone call has a lone answer, whatever id it carries (a gateway's own error comes back with id
  // null). In a batch each answer is matched to its call by id, written as a number or as text.
  const rowFor = (i: number): RpcRow | null | undefined =>
    calls.length === 1 && !Array.isArray(json) ? rows[0] : rows.find((r) => isRow(r) && String(r.id) === String(i + 1));
  return calls.map((_, i): RpcAnswer => {
    const row = rowFor(i);
    if (!isRow(row) || (!row.error && !("result" in row))) return { ok: false, message: "Base gave no answer for this call", unanswered: true };
    if (!row.error) return { ok: true, result: row.result };
    return typeof row.error === "string" ? { ok: false, message: row.error } : { ok: false, code: row.error.code, message: String(row.error.message ?? "error") };
  });
}

/**
 * What an answer to eth_sendRawTransaction means for the bytes just sent:
 *   accepted  the node holds them (a hash back, or "already known");
 *   rejected  the pool said, in its own words, that it did not take them: nothing is out there;
 *   taken     "nonce too low": a transaction with this EVM nonce is already mined. It may be this
 *             very one (a gateway that sent it twice), so its receipt decides, not this answer;
 *   unknown   anything else, and no answer at all: the transaction may be out there.
 * Only `rejected` frees a burn for another attempt. A wrong `unknown` costs a minute (the same bytes
 * are broadcast again); a wrong `rejected` costs a second transaction for one burn.
 */
type SendVerdict = "accepted" | "rejected" | "taken" | "unknown";

const SEND_KNOWN = /already known|known transaction|already imported/i;
const SEND_TAKEN = /nonce too low/i;
/** The pool's refusals, in op-geth's and reth's words. Short on purpose: a text not listed is `unknown`. */
const SEND_REJECTED = new RegExp(
  [
    "insufficient funds",
    "intrinsic gas too low",
    "underpriced",
    "exceeds block gas limit",
    "max fee per gas less than block base fee",
    "max priority fee per gas higher than max fee per gas",
    "exceeds the configured cap",
    "invalid sender",
    "invalid chain id",
    "transaction type not supported",
    "txpool is full",
    "oversized data",
    "nonce too high",
  ].join("|"),
  "i",
);

function sendVerdict(a: RpcAnswer | undefined): SendVerdict {
  if (!a || (!a.ok && a.unanswered)) return "unknown";
  if (a.ok || SEND_KNOWN.test(a.message)) return "accepted";
  if (SEND_TAKEN.test(a.message)) return "taken";
  return SEND_REJECTED.test(a.message) ? "rejected" : "unknown";
}

interface Broadcast {
  verdict: SendVerdict;
  /**
   * True when the verdict is a node's own answer. False when the endpoint did not answer or turned
   * the request away itself: asking it for a receipt right away is pointless, and a refusal of that
   * kind says nothing about a copy an earlier send may have placed.
   */
  heard: boolean;
  /** For the log: the node's words, or why there were none. */
  detail: string;
}

/**
 * An HTTP 4xx is the endpoint turning the request itself away (rate limited, not allowed, malformed):
 * nothing was passed on to a node. Not 408, which is a timeout like any other, and not a 5xx or a
 * dropped connection, after which the node may well hold the transaction.
 */
const turnedAway = (e: unknown): e is BaseRpcUnavailable =>
  e instanceof BaseRpcUnavailable && e.status !== undefined && e.status >= 400 && e.status < 500 && e.status !== 408;

/**
 * What a send that was turned away means. A refusal, unless the body under that status is a node's
 * own "I already hold this" or "this nonce is used": an endpoint that reports a node's errors under
 * a 4xx must not make a transaction that IS out there look refused (that would buy a second one).
 */
function turnedAwayVerdict(e: BaseRpcUnavailable): SendVerdict {
  const verdict = e.said === undefined ? "rejected" : sendVerdict({ ok: false, message: e.said });
  return verdict === "accepted" || verdict === "taken" ? verdict : "rejected";
}

/** One eth_sendRawTransaction and what came of it. Never throws. Exported for the endpoint probe (spike13-base-endpoint.ts). */
export async function broadcast(rpcUrl: string, raw: Hex): Promise<Broadcast> {
  try {
    const [a] = await baseRpc(rpcUrl, [{ method: "eth_sendRawTransaction", params: [raw] }]);
    return { verdict: sendVerdict(a), heard: true, detail: a?.ok ? "" : firstLine(a?.message ?? "no answer") };
  } catch (e) {
    const detail = firstLine((e as Error).message, 80);
    if (!turnedAway(e)) return { verdict: "unknown", heard: false, detail };
    const verdict = turnedAwayVerdict(e);
    return { verdict, heard: verdict !== "rejected", detail: e.said ? `${detail}: ${firstLine(e.said, 80)}` : detail };
  }
}

function big(v: unknown): bigint | null {
  if (v === "0x") return 0n;
  return typeof v === "string" && /^0x[0-9a-fA-F]+$/.test(v) ? BigInt(v) : null;
}

const firstLine = (s: string, max = 160): string => s.split("\n")[0]!.slice(0, max);

/* ----------------------------------------- the message --------------------------------------- */

/** Not ours to mint, ever: the sweep forgets it and the status says why. */
class Declined extends Error {}

export interface PlainBurn {
  message: Hex;
  attestation: Hex;
  nonce: Hex;
  /** The Stellar account that burned (the message's messageSender). */
  burner: string;
  mintRecipient: string;
  amountMicro: bigint;
  parsed: ParsedBurnMessage;
}

/**
 * Guard 4: the message and attestation, checked for this module's purpose. Throws `Declined` (with a
 * public sentence) for anything this Worker will never mint.
 */
export function checkPlainBurnForMint(message: string, attestation: string, pins: CctpOutPins, policy: CctpOutPolicy): PlainBurn {
  let m: ParsedBurnMessage;
  try {
    m = parseBurnMessage(message);
  } catch {
    throw new Declined("the message is not a CCTP burn message");
  }
  try {
    checkBurnMessage(m, pins);
  } catch {
    throw new Declined("this is not a Stellar to Base USDC burn");
  }
  if (m.hookData.length !== 0) throw new Declined("a burn with a hook is minted by Circle's Forwarding Service, not by this Worker");
  if (m.maxFee !== 0n || m.feeExecuted !== 0n) throw new Declined("only a plain burn with no fee is minted by this Worker");
  if (m.destinationCaller.some((x) => x !== 0)) throw new Declined("the burn names a destination caller, and only that caller may mint it");
  if (m.minFinalityThreshold !== CCTP_OUT_STANDARD_FINALITY) throw new Declined("only a Standard transfer is minted by this Worker");
  let mintRecipient: string;
  try {
    mintRecipient = checkMintRecipient(m.mintRecipient, pins);
  } catch (e) {
    throw new Declined((e as Error).message);
  }
  if (m.amount <= 0n || m.amount * SIX_DECIMAL_UNIT > policy.maxStroops) throw new Declined("the amount is outside this Worker's limits");
  if (m.messageSender.length !== 32) throw new Declined("the burn names no Stellar account");
  if (!/^0x[0-9a-f]{64}$/.test(m.nonce) || /^0x0+$/.test(m.nonce)) throw new Declined("the message carries no nonce");
  const att = attestation.trim();
  if (!/^0x[0-9a-fA-F]+$/.test(att) || att.length <= 2 || (att.length - 2) % 130 !== 0) {
    throw new Declined("the attestation is not a list of 65-byte signatures");
  }
  return {
    message: (message.startsWith("0x") ? message : `0x${message}`).toLowerCase() as Hex,
    attestation: att.toLowerCase() as Hex,
    nonce: m.nonce as Hex,
    burner: StrKey.encodeEd25519PublicKey(m.messageSender),
    mintRecipient,
    amountMicro: m.amount,
    parsed: m,
  };
}

/* ---------------------------------------- the provenance ------------------------------------- */

type Provenance = { ok: true } | { ok: false; permanent: boolean; reason: string; notOurs?: true };

const NOT_OURS = "this burn was not relayed by this sponsor, so this Worker does not pay for its mint";
/** The provenance read got no answer. Fixed words: nothing of a client's error text reaches a public answer. */
const STELLAR_DOWN = "the Stellar RPC did not answer; the Worker will try again";

/**
 * Is this transaction ONE operation, a `deposit_for_burn` on the pinned TokenMessengerMinter, sourced
 * by the transaction's own account? (The plain burn: the call with a hook has another name.)
 */
function isPlainBurn(tx: Transaction, pins: CctpOutPins): boolean {
  try {
    if (tx.operations.length !== 1) return false;
    const op = tx.operations[0] as unknown as { type: string; source?: string; func?: xdr.HostFunction };
    if (op.type !== "invokeHostFunction" || !op.func || op.func.switch().name !== "hostFunctionTypeInvokeContract") return false;
    if (op.source !== undefined && op.source !== tx.source) return false;
    const ic = op.func.invokeContract();
    return Address.fromScAddress(ic.contractAddress()).toString() === pins.tokenMessengerMinter && ic.functionName().toString() === CCTP_BURN_METHOD;
  } catch {
    // An address this SDK cannot read is not the pinned contract.
    return false;
  }
}

/**
 * The public keys known to sign for the sponsor account: the account's own, the env signer's, and
 * any the caller names (the status route and the sweep name their live signer). Null when this isolate
 * cannot name the signer at all: KMS mode (the config carries no secret) while that signer cannot be built.
 * A name that is not a public key names nobody: the stand-in service of a signer outage answers ""
 * for its key, and counting that as a name would decline every burn the KMS key relayed.
 */
function sponsorSigners(config: SponsorConfig, named: string[] | undefined): string[] | null {
  const keys = new Set<string>((named ?? []).filter((k) => StrKey.isValidEd25519PublicKey(k)));
  if (config.sponsorSecret) {
    try {
      keys.add(Keypair.fromSecret(config.sponsorSecret).publicKey());
    } catch {
      // An unusable secret is the signer's to report; the account's own key is still checked below.
    }
  } else if (keys.size === 0) return null;
  keys.add(config.sponsorAccountId);
  return [...keys];
}

/** Does the fee bump carry a signature, over its own hash, of one of these keys? */
function signedByOneOf(fb: FeeBumpTransaction, publicKeys: string[]): boolean {
  const hash = fb.hash();
  return publicKeys.some((pk) => {
    try {
      const key = Keypair.fromPublicKey(pk);
      return fb.signatures.some((s) => key.verify(hash, s.signature()));
    } catch {
      return false;
    }
  });
}

/**
 * Guard 5: was this burn relayed by THIS sponsor? Read from the Stellar RPC (it keeps seven days of
 * transactions): a fee bump whose fee source is the sponsor account, around one `deposit_for_burn` on
 * the pinned TokenMessengerMinter, sourced by the burner the message names.
 *
 * The endpoint is not taken at its word. The envelope must hash to the burn hash that was asked for:
 * a fee bump's hash commits to its fee source and to the whole inner transaction, so no endpoint can
 * answer with another burn's envelope, or with one that merely names the sponsor. And it must carry
 * a signature of a key that signs for the sponsor, wherever this isolate can name those keys
 * (`sponsorSigners`; in KMS mode it cannot while the signer cannot be built).
 * A key rotated out since the burn was relayed is not known here: such a burn is declined, and
 * anyone can still submit its mint with the message and attestation the status answer carries.
 */
export async function sponsoredBurn(config: SponsorConfig, burnTxHash: string, burner: string, stellarRpc?: RelayRpc, sponsorKeys?: string[]): Promise<Provenance> {
  const pins = cctpOutPins(config.network);
  const notOurs: Provenance = { ok: false, permanent: true, reason: NOT_OURS, notOurs: true };
  let hash: string;
  try {
    hash = normalizeBurnHash(burnTxHash);
  } catch {
    return notOurs;
  }
  const server = stellarRpc ?? failoverRpc(config.sorobanRpcUrl);
  let got: rpc.Api.GetTransactionResponse;
  try {
    got = await server.getTransaction(hash);
  } catch {
    // A fixed sentence: this reason is public, and a client's error text can name its endpoint (and a key in its URL).
    return { ok: false, permanent: false, reason: STELLAR_DOWN };
  }
  if (got.status === rpc.Api.GetTransactionStatus.NOT_FOUND) return { ok: false, permanent: false, reason: "the Stellar RPC does not know this burn" };
  if (got.status !== rpc.Api.GetTransactionStatus.SUCCESS) return { ok: false, permanent: true, reason: "the burn failed on Stellar" };
  const env = (got as rpc.Api.GetSuccessfulTransactionResponse).envelopeXdr as xdr.TransactionEnvelope | undefined;
  if (!env || env.switch().name !== "envelopeTypeTxFeeBump") return notOurs;
  let fb: FeeBumpTransaction;
  try {
    fb = new FeeBumpTransaction(env, config.networkPassphrase);
  } catch {
    return notOurs;
  }
  if (fb.feeSource !== config.sponsorAccountId) return notOurs;
  if (fb.hash().toString("hex") !== hash || fb.signatures.length === 0) return notOurs;
  const signers = sponsorSigners(config, sponsorKeys);
  if (signers && !signedByOneOf(fb, signers)) return notOurs;
  const inner = fb.innerTransaction;
  if (inner.source !== burner || !isPlainBurn(inner, pins)) return notOurs;
  return { ok: true };
}

/* ------------------------------------------ the mint ----------------------------------------- */

export type BaseMintOutcome =
  | { kind: "minted"; txHash: Hex; costWei: bigint }
  | { kind: "submitted"; txHash: Hex }
  | { kind: "reverted"; txHash: Hex; costWei: bigint }
  /** `usedNonces` says the nonce is spent, by no transaction of this Worker's it knows of. */
  | { kind: "already-minted" }
  /** Nothing was spent; a later read or the sweep tries again. */
  | { kind: "waiting"; reason: string }
  /** Not this Worker's to mint, ever. */
  | { kind: "declined"; reason: string };

export interface BaseMintDeps {
  /** The Stellar RPC for the provenance read; defaults to `failoverRpc(config.sorobanRpcUrl)`. */
  stellarRpc?: RelayRpc;
  /** Public keys that sign for the sponsor account besides its own and the env secret's: the live signer's (guard 5). */
  sponsorKeys?: string[];
  /** The numbers; default `baseMintConfigFromEnv(config.network)`. */
  cfg?: BaseMintConfig;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  receiptPollMs?: number;
  receiptPolls?: number;
  /** Told when this call broadcast a NEW transaction (never for one an earlier call sent): the sweep's count of mints per run. */
  onSent?: (txHash: Hex) => void;
}

const waiting = (reason: string): BaseMintOutcome => ({ kind: "waiting", reason });
const sleepMs = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** The words the status answer carries, so a claim screen can say why the mint is not there yet. */
export const MINT_WAIT = {
  paused: "the sponsor is paused; the mint on Base is submitted once it resumes",
  noStore: "the Worker cannot mint without its store right now; it will try again",
  budget: "the Worker is out of request budget for this read; it will try again",
  inFlight: "the Worker is minting this transfer on Base",
  busy: "another mint on Base is in flight; this one follows in a few seconds",
  baseDown: "Base did not answer; the Worker will try again",
  gas: "gas on Base is above this Worker's limit right now; it will try again",
  lowEth: "the Worker's gas balance on Base is too low to mint; it will try again once it is topped up",
  caps: "today's limit for mints by this Worker is spent; it will try again tomorrow",
  wouldRevert: "Base says this mint would fail right now; the Worker will try again",
  refused: "Base refused the mint transaction; the Worker will try again",
  storeDown: "the Worker's store did not answer; it will try again",
  wrongChain: "the Worker's Base endpoint is on the wrong chain; it will try again once that is fixed",
  retry: "the Worker's earlier mint did not land; it will try again",
} as const;

type WaitKey = keyof typeof MINT_WAIT;

/**
 * A burn that could not be minted for one of these reasons is left alone for this many seconds: the
 * reason is kept under the nonce, and a read inside the window answers it from the store without the
 * provenance read, the locks or Base. A claim screen that polls every few seconds (or anyone holding
 * a relayed burn that cannot be minted) therefore costs one store read per poll, not a Stellar read
 * and a batch of Base calls. A reason not listed is tried again on the next read.
 */
const PAUSE_S: Partial<Record<WaitKey, number>> = {
  gas: 30,
  lowEth: 30,
  caps: 30,
  wouldRevert: 30,
  wrongChain: 30,
  refused: 30,
  baseDown: 10,
};

interface Pause {
  key: WaitKey | "notOurs";
  seconds: number;
}

/**
 * A burn this sponsor did not relay stays that way. The verdict is remembered for this long, so
 * polls of a stranger's burn cost a store read each and a Stellar read a minute, not one per poll.
 */
const NOT_OURS_PAUSE: Pause = { key: "notOurs", seconds: 60 };

/** The pause an outcome asks for, if any. */
function pauseOf(out: BaseMintOutcome): Pause | null {
  if (out.kind !== "waiting") return null;
  const key = (Object.keys(PAUSE_S) as WaitKey[]).find((k) => MINT_WAIT[k] === out.reason);
  return key ? { key, seconds: PAUSE_S[key]! } : null;
}

/** The outcome a pause read back from the store stands for, or null when there is none. */
function pausedOutcome(stored: unknown): BaseMintOutcome | null {
  if (stored === NOT_OURS_PAUSE.key) return { kind: "declined", reason: NOT_OURS };
  return typeof stored === "string" && Object.hasOwn(PAUSE_S, stored) ? waiting(MINT_WAIT[stored as WaitKey]) : null;
}

const pauseCommand = (keys: MintKeys, pause: Pause | null | undefined): string[][] =>
  pause ? [["SET", keys.notNow, pause.key, "EX", String(pause.seconds)]] : [];

interface Ctx {
  config: SponsorConfig;
  cfg: BaseMintConfig;
  kv: KvConn;
  now: () => number;
  account: PrivateKeyAccount;
}

type MintKeys = ReturnType<typeof baseMintKeys>;

/** One attempt, from its locks to its send: what it holds in the store, and the bytes that prove it is still its own. */
interface Attempt {
  ctx: Ctx;
  keys: MintKeys;
  /** The sender lock's token, and the `o` of the records this attempt writes. */
  owner: string;
  /** The "minting" record exactly as written: every move before the send is fenced on it. */
  minting: string;
}

/** What a reservation holds in the day's counters, and whose sender lock goes with it. */
interface Held {
  day: string;
  wei: bigint;
  owner: string;
}

/** What the batch of Base reads settles for one mint: every number its transaction is signed with. */
interface MintNumbers {
  data: Hex;
  evmNonce: bigint;
  gasLimit: bigint;
  maxFee: bigint;
  tip: bigint;
  /** The L1 data fee the reservation assumes. */
  l1: bigint;
  reserveWei: bigint;
}

/** The cost a receipt names: gas x effective price, plus the OP Stack L1 data fee. */
function receiptCost(receipt: Record<string, unknown>, l1Fallback: bigint): bigint {
  const used = big(receipt.gasUsed) ?? 0n;
  const price = big(receipt.effectiveGasPrice) ?? 0n;
  const l1 = big(receipt.l1Fee);
  return used * price + (l1 ?? l1Fallback);
}

/** The base fee a block answer carries, or null. */
function baseFeeOf(block: RpcAnswer | undefined): bigint | null {
  return block?.ok && block.result && typeof block.result === "object" ? big((block.result as { baseFeePerGas?: unknown }).baseFeePerGas) : null;
}

/**
 * Guard 9's price rule, one place for the mint and for the quote: the tip Base suggests is clamped to
 * the ceiling, and the base fee plus that tip must fit under it. Answers the tip to sign with, or null
 * when a mint would be refused at this price.
 */
function tipUnderCeiling(baseFee: bigint, tipRead: bigint, cfg: BaseMintConfig): bigint | null {
  const tip = tipRead < cfg.maxGasPriceWei ? tipRead : cfg.maxGasPriceWei;
  return baseFee + tip > cfg.maxGasPriceWei ? null : tip;
}

/** Did a fenced script act? (1 while the record still held the caller's bytes, else 0.) */
const acted = (r: KvReply | undefined): boolean => !r?.error && Number(r?.result) === 1;

/** Let go of an attempt that reserved nothing: its "minting" record and the sender lock, each only while still its own. */
async function dropAttempt(a: Attempt, pause?: Pause | null): Promise<void> {
  await kvRun(a.ctx.kv, [
    ["EVAL", FENCED_DEL, "1", a.keys.record, a.minting],
    ["EVAL", FENCED_DEL, "1", a.keys.sender, a.owner],
    ...pauseCommand(a.keys, pause),
  ]).catch(() => {});
}

/** `moved`: the store answered that the record no longer holds the caller's bytes. `unknown`: it did not answer. */
type GaveBack = "gave" | "moved" | "unknown";

/**
 * A reservation goes back WITH the record that carries it, in one fenced step: only while the record
 * is still `recordBytes`. Of any number of requests that decide to give it back, exactly one does.
 * Where it did not happen here, another request moved the record first, or the store did not answer
 * (then the reservation stays, which is the stricter side).
 */
async function giveBackFenced(ctx: Ctx, keys: MintKeys, recordBytes: string, held: Held, pause?: Pause | null): Promise<GaveBack> {
  const dk = dayKeysFor(ctx.config.network, held.day);
  try {
    const [gave] = await kvRun(ctx.kv, [
      ["EVAL", FENCED_GIVE_BACK, "3", keys.record, dk.mints, dk.wei, recordBytes, (-held.wei).toString(), DAY_KEY_TTL_S],
      ["EVAL", FENCED_DEL, "1", keys.sender, held.owner],
      ...pauseCommand(keys, pause),
    ]);
    if (acted(gave)) return "gave";
    return gave && !gave.error ? "moved" : "unknown";
  } catch {
    return "unknown";
  }
}

/** The same, as a yes or no: did the reservation go back here? */
async function giveBack(ctx: Ctx, keys: MintKeys, recordBytes: string, held: Held, pause?: Pause | null): Promise<boolean> {
  return (await giveBackFenced(ctx, keys, recordBytes, held, pause)) === "gave";
}

/**
 * Mint one attested plain burn on Base, or say why not. Never throws: every failure is an outcome,
 * and an outcome other than `minted`, `submitted` and `reverted` spent nothing.
 */
export async function mintOnBase(
  config: SponsorConfig,
  burn: { burnTxHash: string; message: string; attestation: string },
  deps: BaseMintDeps = {},
): Promise<BaseMintOutcome> {
  const cfg = deps.cfg ?? baseMintConfigFromEnv(config.network);
  const now = deps.now ?? (() => Date.now());
  // Guard 1: the switch.
  const switchedOff: BaseMintOutcome = { kind: "declined", reason: "the Worker does not mint on this network" };
  if (!cfg.key) return switchedOff;
  // Guard 4 first: it costs nothing and settles most strangers' hashes.
  let plain: PlainBurn;
  try {
    plain = checkPlainBurnForMint(burn.message, burn.attestation, cfg.pins, cctpOutPolicyFromEnv(config.network));
  } catch (e) {
    if (e instanceof Declined) return { kind: "declined", reason: e.message };
    throw e;
  }
  // Guards 2 and 3: the halt, then the store.
  if (await isHalted()) return waiting(MINT_WAIT.paused);
  const kv = kvConfigFromEnv();
  if (!kv) return waiting(MINT_WAIT.noStore);
  if (subrequestsLeft() < MINT_SUBREQUESTS) return waiting(MINT_WAIT.budget);
  // A value no account derives from is the switch off as well: an outcome, never an exception that could quote it.
  const account = minterAccount(cfg.key);
  if (!account) return switchedOff;
  const ctx: Ctx = { config, cfg, kv, now, account };
  const keys = baseMintKeys(config.network, now(), plain.nonce);

  // An earlier attempt may already own this nonce, or may have just learned that it cannot be minted
  // right now: one read settles both before a provenance read is spent on it.
  let first: KvReply[];
  try {
    first = await kvRun(kv, [["GET", keys.record], ["GET", keys.notNow], ...haltReads(config.network)]);
  } catch {
    return waiting(MINT_WAIT.storeDown);
  }
  // Guard 2 again, from the store itself: before the record is followed, since a "sent" one may be broadcast again.
  if (haltIsSet(first.slice(2))) return waiting(MINT_WAIT.paused);
  const existingRaw = first[0]?.result;
  const existing = parseRecord(existingRaw);
  if (existing) return followRecord(ctx, keys, plain, existing, String(existingRaw));
  const paused = pausedOutcome(first[1]?.result);
  if (paused) return paused;

  // Guard 5: the provenance.
  const prov = await sponsoredBurn(config, burn.burnTxHash, plain.burner, deps.stellarRpc, deps.sponsorKeys);
  if (!prov.ok) {
    if (!prov.permanent) return waiting(prov.reason);
    if (prov.notOurs) await kvRun(kv, pauseCommand(keys, NOT_OURS_PAUSE)).catch(() => {});
    return { kind: "declined", reason: prov.reason };
  }

  // Guards 6 and 7: this nonce's record and the one sender lock.
  const attempt = await takeLocks(ctx, keys);
  if ("kind" in attempt) return attempt;

  // Guards 8 and 9: one batch of Base reads, and the numbers the transaction is signed with.
  const numbers = await readBaseForMint(ctx, plain);
  if ("kind" in numbers) {
    await dropAttempt(attempt, pauseOf(numbers));
    return numbers;
  }

  // Sign (local, free), then guard 10 and the record of what is about to be sent.
  const raw = await ctx.account.signTransaction({
    type: "eip1559",
    chainId: cfg.pins.base.chainId,
    nonce: Number(numbers.evmNonce),
    to: cfg.pins.base.messageTransmitterV2 as Hex,
    data: numbers.data,
    gas: numbers.gasLimit,
    maxFeePerGas: numbers.maxFee,
    maxPriorityFeePerGas: numbers.tip,
    value: 0n,
  });
  const txHash = keccak256(raw);
  const held: Held = { day: utcDay(now()), wei: numbers.reserveWei, owner: attempt.owner };
  const sentRecord = JSON.stringify({
    s: "sent",
    t: now(),
    o: attempt.owner,
    tx: txHash,
    raw,
    n: Number(numbers.evmNonce),
    w: numbers.reserveWei.toString(),
    d: held.day,
    a: account.address.toLowerCase() as Hex,
  } satisfies MintRecord);
  const stopped = await reserveAndRecord(attempt, held, sentRecord);
  if (stopped) return stopped;

  // Send. From here on the record says "sent", and every later move is fenced on those bytes.
  const tag = plain.nonce.slice(0, 10);
  const sent = await broadcast(cfg.rpcUrl, raw);
  if (sent.verdict === "rejected") {
    console.warn(`[base-mint] ${tag}: Base refused the mint, nothing broadcast: ${sent.detail}`);
    const refused = waiting(MINT_WAIT.refused);
    await giveBack(ctx, keys, sentRecord, held, pauseOf(refused));
    return refused;
  }
  deps.onSent?.(txHash);
  if (sent.verdict === "accepted") {
    console.log(`[base-mint] ${tag}: sent ${txHash} (evm nonce ${numbers.evmNonce}, gas ${numbers.gasLimit} at most ${numbers.maxFee} wei)`);
  } else {
    // No verdict: the transaction may be out there. Everything stays reserved, the sender lock runs
    // out by itself, and a later read settles it by its hash (or broadcasts the same bytes again).
    console.warn(`[base-mint] ${tag}: the send got no verdict (${sent.detail}); watching ${txHash}`);
    if (!sent.heard) return { kind: "submitted", txHash };
  }

  const watch = await watchReceipt(ctx, txHash, deps);
  if (watch.receipt) return finalize(ctx, keys, sentRecord, held, txHash, watch.receipt, numbers.l1, plain.nonce);
  if (sent.verdict === "taken" && watch.complete) {
    // "nonce too low", and every read of the window answered that this transaction has no receipt:
    // the EVM nonce went to another transaction (the count this was signed from was stale), and this
    // one can never land. Its reservation goes back and the next read signs afresh.
    console.warn(`[base-mint] ${tag}: evm nonce ${numbers.evmNonce} was already used and ${txHash} is not the transaction that used it; trying again`);
    await giveBack(ctx, keys, sentRecord, held);
    return waiting(MINT_WAIT.retry);
  }
  return { kind: "submitted", txHash };
}

/** Guards 6 and 7: this nonce's record, and the one sender lock, in one round trip. An outcome means neither is held. */
async function takeLocks(ctx: Ctx, keys: MintKeys): Promise<Attempt | BaseMintOutcome> {
  const owner = crypto.randomUUID();
  const minting = JSON.stringify({ s: "minting", t: ctx.now(), o: owner } satisfies MintRecord);
  const attempt: Attempt = { ctx, keys, owner, minting };
  let gotRecord: boolean;
  let gotSender: boolean;
  try {
    const [r, s] = await kvRun(ctx.kv, [
      ["SET", keys.record, minting, "NX", "EX", String(MINTING_TTL_S)],
      ["SET", keys.sender, owner, "NX", "EX", String(SENDER_TTL_S)],
    ]);
    gotRecord = r?.result === "OK";
    gotSender = s?.result === "OK";
  } catch {
    // No answer is not "not written": both writes may have landed. One try to take them back (each
    // only while it is still this attempt's), or they would hold this burn and every other mint
    // until they expire.
    await dropAttempt(attempt);
    return waiting(MINT_WAIT.storeDown);
  }
  if (gotRecord && gotSender) return attempt;
  // One of the two is somebody else's. Both deletes are fenced, so this frees only what is this attempt's.
  await dropAttempt(attempt);
  // No record: somebody else's attempt took the nonce between our read and our write.
  return waiting(gotRecord ? MINT_WAIT.busy : MINT_WAIT.inFlight);
}

/**
 * Guards 8 and 9: ONE batch of Base reads, then the price, the limit and the balance. Answers the
 * numbers to sign with, or the outcome to stop with (nothing was signed).
 */
async function readBaseForMint(ctx: Ctx, plain: PlainBurn): Promise<MintNumbers | BaseMintOutcome> {
  const { cfg } = ctx;
  const from = ctx.account.address;
  const mt = cfg.pins.base.messageTransmitterV2;
  const data = encodeFunctionData({ abi: RECEIVE_MESSAGE_ABI, functionName: "receiveMessage", args: [plain.message, plain.attestation] });
  // The L1 fee is bounded for the unsigned transaction's size: the calldata plus the RLP fields around it.
  const unsignedSize = (data.length - 2) / 2 + 120;
  let answers: RpcAnswer[];
  try {
    answers = await baseRpc(cfg.rpcUrl, [
      { method: "eth_chainId", params: [] },
      { method: "eth_getBlockByNumber", params: ["latest", false] },
      { method: "eth_maxPriorityFeePerGas", params: [] },
      { method: "eth_getTransactionCount", params: [from, "pending"] },
      { method: "eth_getBalance", params: [from, "latest"] },
      { method: "eth_call", params: [{ to: mt, data: `${USED_NONCES}${plain.nonce.slice(2)}` }, "latest"] },
      { method: "eth_estimateGas", params: [{ from, to: mt, data, value: "0x0" }] },
      { method: "eth_call", params: [l1BoundCall(unsignedSize), "latest"] },
    ]);
  } catch {
    return waiting(MINT_WAIT.baseDown);
  }
  const [chainA, blockA, tipA, nonceA, balanceA, usedA, gasA, l1A] = answers;
  const chainId = chainA?.ok ? big(chainA.result) : null;
  // An endpoint that did not say which chain it is (rate limited, a batch answered in part) is down, not misconfigured.
  if (chainId === null) return waiting(MINT_WAIT.baseDown);
  if (chainId !== BigInt(cfg.pins.base.chainId)) {
    console.error(`[base-mint] the Base endpoint answered chain ${chainId.toString()}, not ${cfg.pins.base.chainId}: nothing sent`);
    return waiting(MINT_WAIT.wrongChain);
  }
  const used = usedA?.ok ? big(usedA.result) : null;
  if (used === 1n) return { kind: "already-minted" };
  const baseFee = baseFeeOf(blockA);
  const tipRead = tipA?.ok ? big(tipA.result) : null;
  const evmNonce = nonceA?.ok ? big(nonceA.result) : null;
  const balance = balanceA?.ok ? big(balanceA.result) : null;
  if (used === null || baseFee === null || tipRead === null || evmNonce === null || balance === null) return waiting(MINT_WAIT.baseDown);
  // An estimate that was not answered says nothing about the mint; only Base's own error is "it would fail".
  if (!gasA || (!gasA.ok && gasA.unanswered)) return waiting(MINT_WAIT.baseDown);
  if (!gasA.ok) {
    console.warn(`[base-mint] ${plain.nonce.slice(0, 10)}: the gas estimate failed, nothing sent: ${firstLine(gasA.message)}`);
    return waiting(MINT_WAIT.wouldRevert);
  }
  const estimate = big(gasA.result);
  if (estimate === null || estimate < MINT_GAS_ESTIMATE_MIN || estimate > MINT_GAS_ESTIMATE_MAX) {
    console.warn(`[base-mint] ${plain.nonce.slice(0, 10)}: a gas estimate of ${String(gasA.result)} is not a USDC mint, nothing sent`);
    return waiting(MINT_WAIT.wouldRevert);
  }
  // Guard 9: the price, the limit and the balance.
  const tip = tipUnderCeiling(baseFee, tipRead, cfg);
  if (tip === null) return waiting(MINT_WAIT.gas);
  const doubled = 2n * baseFee + tip;
  const maxFee = doubled < cfg.maxGasPriceWei ? doubled : cfg.maxGasPriceWei;
  const gasLimit = (estimate * 6n + 4n) / 5n;
  const l1 = l1A?.ok ? (big(l1A.result) ?? L1_FEE_FALLBACK_WEI) : L1_FEE_FALLBACK_WEI;
  if (l1 > MINT_L1_FEE_MAX_WEI) return waiting(MINT_WAIT.gas);
  const reserveWei = gasLimit * maxFee + l1;
  if (balance < reserveWei) {
    console.error(`[base-mint] the minter ${from} holds ${balance} wei, a mint may need ${reserveWei}: nothing sent, top it up`);
    return waiting(MINT_WAIT.lowEth);
  }
  return { data, evmNonce, gasLimit, maxFee, tip, l1, reserveWei };
}

/** Guard 10, the reservation: one mint and `wei` taken from today's caps. Null when the store did not confirm it. */
async function reserveDay(ctx: Ctx, held: Held): Promise<{ mints: bigint; wei: bigint } | null> {
  const dk = dayKeysFor(ctx.config.network, held.day);
  try {
    const rows = await kvRun(ctx.kv, [
      ["INCRBY", dk.mints, "1"],
      ["EXPIRE", dk.mints, DAY_KEY_TTL_S],
      ["INCRBY", dk.wei, held.wei.toString()],
      ["EXPIRE", dk.wei, DAY_KEY_TTL_S],
    ]);
    if (rows.some((r) => r?.error)) return null;
    return { mints: BigInt(String(rows[0]!.result)), wei: BigInt(String(rows[2]!.result)) };
  } catch {
    return null;
  }
}

/**
 * Guard 10 and the record of what is about to be sent. The reservation comes FIRST and alone: the
 * signed transaction is written to the store only once the day's caps have room for it, so a refusal
 * (or a store that fails right after one) never leaves bytes behind that a later read could
 * broadcast. Answers null when the transaction may be sent, else the outcome to stop with.
 */
async function reserveAndRecord(a: Attempt, held: Held, sentRecord: string): Promise<BaseMintOutcome | null> {
  const { ctx, keys } = a;
  const reserved = await reserveDay(ctx, held);
  if (!reserved) {
    // Unknown whether the reservation landed: send nothing, keep the counters (a stricter cap is the safe side).
    await dropAttempt(a);
    return waiting(MINT_WAIT.storeDown);
  }
  if (reserved.mints > BigInt(ctx.cfg.maxDayMints) || reserved.wei > ctx.cfg.maxDayWei) {
    const capped = waiting(MINT_WAIT.caps);
    // Before its send the reservation is this attempt's alone: with its "minting" record already
    // gone (it ran out), no record carries it, and it goes back as it came.
    if ((await giveBackFenced(ctx, keys, a.minting, held, pauseOf(capped))) === "moved") await releaseDay(ctx, keys, held);
    return capped;
  }
  let row: KvReply | undefined;
  try {
    [row] = await kvRun(ctx.kv, [["EVAL", FENCED_SET, "1", keys.record, a.minting, sentRecord, String(RECORD_TTL_S)]]);
  } catch {
    row = undefined;
  }
  if (acted(row)) return null;
  if (row && !row.error) {
    // The store answered, and the "minting" record is no longer this attempt's (it ran out, or was
    // removed): nothing is sent, and no record carries the reservation, so it goes back as it came.
    await releaseDay(ctx, keys, held);
    return waiting(MINT_WAIT.retry);
  }
  // Not known to be recorded: nothing is sent. The give-back acts only while the record is still
  // "minting"; a write that did land leaves a "sent" record that holds its reservation, and a later
  // read broadcasts it.
  await giveBack(ctx, keys, a.minting, held);
  return waiting(MINT_WAIT.storeDown);
}

/**
 * A reservation that no record carries, returned the way it was taken (and the sender lock with it,
 * while still this attempt's). Only for an attempt that took it and then found its own "minting"
 * record gone: nobody else can return it. A store that does not answer leaves it in the day's count.
 */
async function releaseDay(ctx: Ctx, keys: MintKeys, held: Held): Promise<void> {
  const dk = dayKeysFor(ctx.config.network, held.day);
  await kvRun(ctx.kv, [
    ["INCRBY", dk.mints, "-1"],
    ["EXPIRE", dk.mints, DAY_KEY_TTL_S],
    ["INCRBY", dk.wei, (-held.wei).toString()],
    ["EXPIRE", dk.wei, DAY_KEY_TTL_S],
    ["EVAL", FENCED_DEL, "1", keys.sender, held.owner],
  ]).catch(() => {});
}

interface Watch {
  receipt: Record<string, unknown> | null;
  /** Every read of the window was made and answered, and none showed a receipt. */
  complete: boolean;
}

/** Watch a sent transaction into a block, inside this request's subrequest budget (one is kept for the settle). */
async function watchReceipt(ctx: Ctx, txHash: Hex, deps: BaseMintDeps): Promise<Watch> {
  const pollMs = deps.receiptPollMs ?? RECEIPT_POLL_MS;
  const polls = deps.receiptPolls ?? RECEIPT_POLLS;
  const sleep = deps.sleep ?? sleepMs;
  let none = 0;
  for (let i = 0; i < polls; i++) {
    if (subrequestsLeft() < 2) break;
    await sleep(pollMs);
    try {
      const [r] = await baseRpc(ctx.cfg.rpcUrl, [{ method: "eth_getTransactionReceipt", params: [txHash] }]);
      if (r?.ok && r.result && typeof r.result === "object") return { receipt: r.result as Record<string, unknown>, complete: false };
      if (r?.ok) none += 1;
    } catch {
      // No answer is not a verdict: ask again.
    }
  }
  return { receipt: null, complete: polls > 0 && none === polls };
}

/**
 * A receipt decides it. In ONE fenced step the record becomes "minted" or "reverted" and the day's
 * wei moves from the reservation to the real cost; the sender lock is freed beside it. The step acts
 * only while the record is still the "sent" record this caller holds (`sentBytes`), so two requests
 * that both saw the receipt settle the day once. A store that does not answer leaves the record
 * "sent", and the next read settles it.
 */
async function finalize(
  ctx: Ctx,
  keys: MintKeys,
  sentBytes: string,
  held: Held,
  txHash: Hex,
  receipt: Record<string, unknown>,
  l1Fallback: bigint,
  nonce: string,
): Promise<BaseMintOutcome> {
  const ok = big(receipt.status) === 1n;
  const cost = receiptCost(receipt, l1Fallback);
  const dk = dayKeysFor(ctx.config.network, held.day);
  const record = JSON.stringify({ s: ok ? "minted" : "reverted", t: ctx.now(), tx: txHash, c: cost.toString() } satisfies MintRecord);
  try {
    const [settled] = await kvRun(ctx.kv, [
      ["EVAL", FENCED_SETTLE, "2", keys.record, dk.wei, sentBytes, record, String(RECORD_TTL_S), (cost - held.wei).toString(), DAY_KEY_TTL_S],
      ["EVAL", FENCED_DEL, "1", keys.sender, held.owner],
    ]);
    // One log line per mint: the request that settled it writes it.
    if (acted(settled)) console.log(`[base-mint] ${nonce.slice(0, 10)}: ${ok ? "MINTED" : "REVERTED"} ${txHash}, cost ${cost} wei`);
  } catch (e) {
    console.error(`[base-mint] ${nonce.slice(0, 10)}: the settle of ${txHash} was not written: ${(e as Error).message}`);
  }
  return ok ? { kind: "minted", txHash, costWei: cost } : { kind: "reverted", txHash, costWei: cost };
}

/** What an existing record says, and for a "sent" one, what the chain says about it now. */
async function followRecord(ctx: Ctx, keys: MintKeys, plain: PlainBurn, rec: MintRecord, raw: string): Promise<BaseMintOutcome> {
  if (rec.s === "minted") return { kind: "minted", txHash: rec.tx, costWei: BigInt(rec.c) };
  if (rec.s === "reverted") {
    // Ours reverted; if the nonce is spent now, somebody else's landed. The status reader already
    // asked usedNonces for this read, so it is not asked again here.
    return { kind: "reverted", txHash: rec.tx, costWei: BigInt(rec.c) };
  }
  if (rec.s === "minting") return waiting(MINT_WAIT.inFlight);
  return settleSent(ctx, keys, plain, rec, raw);
}

/**
 * Whose EVM nonce a "sent" record's transaction uses: the address that signed it. After the minter
 * key is replaced that is no longer this isolate's key, and the new key's count says nothing about
 * the old key's slot (read as the old one's, it would call a pending transaction dead and sign a
 * second mint for the burn, or never see that a dead one is dead).
 */
function signerOf(rec: Extract<MintRecord, { s: "sent" }>, ctx: Ctx): string {
  return typeof rec.a === "string" && /^0x[0-9a-fA-F]{40}$/.test(rec.a) ? rec.a : ctx.account.address;
}

/**
 * The receipt of one transaction, asked of every Base endpoint by itself: what a transaction is called
 * dead on. Behind one address there can be several nodes, so one batch can carry a fresh nonce count
 * and a "no receipt" from a node that is behind; on that alone a mined mint of ours would be written
 * off, and its gas would be missing from the day's count. "none" needs an endpoint that answered; one
 * that did not is passed over, and "no answer" at all decides nothing.
 */
async function receiptFromAnyEndpoint(ctx: Ctx, txHash: Hex): Promise<Record<string, unknown> | "none" | "no answer"> {
  let heard = false;
  for (const url of endpointsFor(ctx.cfg.rpcUrl)) {
    if (subrequestsLeft() < 2) break;
    const [r] = await baseRpc(url, [{ method: "eth_getTransactionReceipt", params: [txHash] }]).catch((): RpcAnswer[] => []);
    if (!r?.ok) continue;
    if (r.result && typeof r.result === "object") return r.result as Record<string, unknown>;
    heard = true;
  }
  return heard ? "none" : "no answer";
}

/** `raw` is the record exactly as stored: the settle and the give-back act only while it is still that record. */
async function settleSent(ctx: Ctx, keys: MintKeys, plain: PlainBurn, rec: Extract<MintRecord, { s: "sent" }>, raw: string): Promise<BaseMintOutcome> {
  const mt = ctx.cfg.pins.base.messageTransmitterV2;
  let answers: RpcAnswer[];
  try {
    answers = await baseRpc(ctx.cfg.rpcUrl, [
      { method: "eth_getTransactionReceipt", params: [rec.tx] },
      { method: "eth_getTransactionCount", params: [signerOf(rec, ctx), "latest"] },
      { method: "eth_call", params: [{ to: mt, data: `${USED_NONCES}${plain.nonce.slice(2)}` }, "latest"] },
    ]);
  } catch {
    return { kind: "submitted", txHash: rec.tx };
  }
  const [receiptA, countA, usedA] = answers;
  const held: Held = { day: rec.d, wei: BigInt(rec.w), owner: rec.o };
  // Without an answer to the receipt call itself nothing is known about this transaction: a call
  // that failed is not "no receipt", and deciding on it would write off gas that was really paid.
  if (!receiptA?.ok) return { kind: "submitted", txHash: rec.tx };
  if (receiptA.result && typeof receiptA.result === "object") {
    return finalize(ctx, keys, raw, held, rec.tx, receiptA.result as Record<string, unknown>, L1_FEE_FALLBACK_WEI, plain.nonce);
  }
  const age = ctx.now() - rec.t;
  const used = usedA?.ok ? big(usedA.result) : null;
  const latest = countA?.ok ? big(countA.result) : null;
  if (latest !== null && latest > BigInt(rec.n) && age > DEAD_AFTER_MS) {
    // The slot is taken. By another transaction, or by ours behind a node that has not seen it yet?
    const mined = await receiptFromAnyEndpoint(ctx, rec.tx);
    if (mined === "no answer") return { kind: "submitted", txHash: rec.tx };
    if (mined !== "none") return finalize(ctx, keys, raw, held, rec.tx, mined, L1_FEE_FALLBACK_WEI, plain.nonce);
    // No receipt, and our EVM nonce went to another transaction of its signer: ours can never land,
    // so nothing more can be charged for it. With the burn minted meanwhile, somebody else did it.
    if (await giveBack(ctx, keys, raw, held)) console.warn(`[base-mint] ${plain.nonce.slice(0, 10)}: ${rec.tx} was dropped (evm nonce ${rec.n} taken)`);
    return used === 1n ? { kind: "already-minted" } : waiting(MINT_WAIT.retry);
  }
  // Somebody else's mint landed, and our slot is not known to be taken: ours may still sit in a pool,
  // and would then revert at this Worker's cost. The reservation stays until its receipt shows or
  // its slot is taken, and it is not broadcast again.
  if (used === 1n) return { kind: "already-minted" };
  // The slot is still free and the burn still unminted: the transaction never reached a node.
  if (used === 0n && latest !== null && latest <= BigInt(rec.n) && age > REBROADCAST_AFTER_MS) {
    return broadcastAgain(ctx, keys, rec, raw, held, plain.nonce);
  }
  return { kind: "submitted", txHash: rec.tx };
}

/**
 * The same signed bytes again (same hash, so this can never mint twice), at most once in
 * REBROADCAST_EVERY_S for a burn: every poll of a transfer reaches this point, and one send serves
 * them all. Never for a burn somebody else has minted meanwhile: that send could only buy a revert.
 */
async function broadcastAgain(
  ctx: Ctx,
  keys: MintKeys,
  rec: Extract<MintRecord, { s: "sent" }>,
  raw: string,
  held: Held,
  nonce: string,
): Promise<BaseMintOutcome> {
  const submitted: BaseMintOutcome = { kind: "submitted", txHash: rec.tx };
  let myTurn: boolean;
  try {
    myTurn = (await kvRun(ctx.kv, [["SET", keys.again, "1", "NX", "EX", String(REBROADCAST_EVERY_S)]]))[0]?.result === "OK";
  } catch {
    return submitted;
  }
  if (!myTurn) return submitted;
  const again = await broadcast(ctx.cfg.rpcUrl, rec.raw);
  // Only a pool's own refusal counts here. An endpoint that turned THIS request away (a rate limit)
  // says nothing about the copy an earlier send may have placed, so that transaction stays "sent".
  if (again.verdict !== "rejected" || !again.heard) return submitted;
  // The pool does not hold them and will not take them (the balance fell, its price floor rose):
  // this transaction is not out there. Its reservation goes back and the next read signs afresh.
  console.warn(`[base-mint] ${nonce.slice(0, 10)}: ${rec.tx} was refused when broadcast again (${again.detail}); trying again`);
  await giveBack(ctx, keys, raw, held);
  return waiting(MINT_WAIT.retry);
}

/* --------------------------------------- the status answer ----------------------------------- */

/**
 * The status answer with the Worker's mint in it. Feature off, a forwarded burn, or a burn not yet
 * attested: the answer is returned exactly as read. An attested plain burn: the Worker mints it
 * (`mintOnBase`) and the answer says so; a minted one: whether the mint was the Worker's. Never throws.
 */
export async function withWorkerMint(config: SponsorConfig, status: CctpBurnStatus, deps: BaseMintDeps = {}): Promise<CctpBurnStatus> {
  const cfg = deps.cfg ?? baseMintConfigFromEnv(config.network);
  if (!cfg.key || status.forwarded !== false || !status.message || !status.attestation) return status;
  if (status.state !== "attested" && status.state !== "minted") return status;
  const pins = cfg.pins;
  try {
    if (status.state === "minted") {
      // Was it ours? Only the record knows (Iris names the transaction, not who sent it).
      const kv = kvConfigFromEnv();
      if (!kv || !status.nonce) return status;
      const keys = baseMintKeys(config.network, Date.now(), status.nonce);
      const rec = parseRecord((await kvRun(kv, [["GET", keys.record]]))[0]?.result);
      if (!rec || rec.s === "minting") return status;
      let txHash: Hex | null = null;
      if (rec.s === "minted") txHash = rec.tx;
      else if (rec.s === "sent") {
        const out = await mintOnBase(config, { burnTxHash: status.burnTxHash, message: status.message, attestation: status.attestation }, { ...deps, cfg });
        if (out.kind === "minted") txHash = out.txHash;
      }
      if (!txHash || (status.mintTxHash && status.mintTxHash.toLowerCase() !== txHash.toLowerCase())) return status;
      return mintedByWorker(status, txHash, pins);
    }
    const out = await mintOnBase(config, { burnTxHash: status.burnTxHash, message: status.message, attestation: status.attestation }, { ...deps, cfg });
    return applyOutcome(status, out, pins);
  } catch (e) {
    console.error(`[base-mint] ${status.burnTxHash.slice(0, 8)}: ${firstLine((e as Error).message)}`);
    return { ...status, workerMint: { state: "waiting", reason: "the Worker could not mint just now; it will try again" } };
  }
}

function mintedByWorker(status: CctpBurnStatus, txHash: Hex, pins: CctpOutPins): CctpBurnStatus {
  const tx = txHash.toLowerCase();
  return {
    ...status,
    state: "minted",
    steps: { ...status.steps, minted: true },
    mintTxHash: tx,
    mintedBy: "worker",
    links: { ...status.links, base: `${pins.base.explorerTx}${tx}` },
    workerMint: { state: "minted", txHash: tx },
  };
}

/** Fold an outcome into the status answer. */
export function applyOutcome(status: CctpBurnStatus, out: BaseMintOutcome, pins: CctpOutPins): CctpBurnStatus {
  const view = (v: WorkerMintView): CctpBurnStatus => ({ ...status, workerMint: v });
  switch (out.kind) {
    case "minted":
      return mintedByWorker(status, out.txHash, pins);
    case "already-minted":
      return { ...status, state: "minted", steps: { ...status.steps, minted: true }, mintTxHash: status.mintTxHash ?? null, mintedBy: "unknown" };
    case "submitted":
      return view({ state: "submitted", txHash: out.txHash.toLowerCase() });
    case "reverted":
      return view({ state: "reverted", txHash: out.txHash.toLowerCase(), reason: "the Worker's mint transaction failed on Base; the message and attestation above still let anyone submit it" });
    case "waiting":
      return view({ state: "waiting", reason: out.reason });
    case "declined":
      return view({ state: "declined", reason: out.reason });
  }
}

/* ------------------------------------------ the quote ---------------------------------------- */

const AVAILABILITY_CACHE_MS = 5_000;
/** Keyed on the configuration it was read under. Longer to join than a Base request that asks three endpoints in vain. */
const availability = new SharedReads<boolean>(AVAILABILITY_CACHE_MS, 1, 3 * BASE_READ_TIMEOUT_MS + 2_000);

/** Tests only: forget the cached availability. */
export function __resetBaseMintForTests(): void {
  availability.clear();
  accountCache = null;
}

/**
 * GET /cctp-burn/quote's `workerMints`: true only when the minter key is set, the sponsor is not
 * halted, the store answers, today's caps leave room for one more mint at the gas ceiling, the Base
 * endpoint is the pinned chain, the key's balance covers CCTP_BASE_MIN_FUNDED_MINTS mints at the
 * ceiling, and gas on Base is under the Worker's own ceilings right now (the price rule and the L1
 * fee bound a mint is held to: a quote that says yes while they say no sends the recipient into a
 * burn nobody mints until the fee falls). Anything unread is false, and the log says why: a "no" is
 * all a visitor sees, and until 2026-12-14 nothing told the operator that Base was turning the Worker
 * away. One store read and one Base request, cached per isolate for a few seconds with the read in
 * flight shared, so an anonymous GET is not an amplifier onto Base.
 */
export function workerMintsAvailable(config: SponsorConfig, deps: { cfg?: BaseMintConfig; now?: number } = {}): Promise<boolean> {
  const cfg = deps.cfg ?? baseMintConfigFromEnv(config.network);
  const address = minterAddress(cfg);
  if (!address) return Promise.resolve(false);
  const now = deps.now ?? Date.now();
  const key = JSON.stringify([config.network, cfg.rpcUrl, String(cfg.maxGasPriceWei), cfg.maxDayMints, String(cfg.maxDayWei), cfg.minFundedMints, address, kvConfigFromEnv()?.url ?? null]);
  return availability.get(
    key,
    async () => {
      const no = await whyNotAvailable(config, cfg, address, now).catch((e) => withoutUrls(firstLine((e as Error).message)));
      if (no !== null) console.warn(`[base-mint] the quote offers no mint by this Worker: ${no}`);
      return no === null;
    },
    now,
  );
}

/** Null when a mint is offered right now, else why not, in words for the log. */
async function whyNotAvailable(config: SponsorConfig, cfg: BaseMintConfig, address: Hex, now: number): Promise<string | null> {
  if (await isHalted()) return HALTED;
  return (await readMinter(config, cfg, address, now)).why;
}

const HALTED = "the sponsor is halted";

/** A burn the sweep found on the ledger, listed at `at` (milliseconds), that nobody has minted on Base yet. */
export interface OwedMint {
  hash: string;
  at: number;
}

/** What one store request and one Base request say about the minter. */
export interface MinterReading {
  /** Null when the quote would offer a mint right now, else why not. */
  why: string | null;
  /** What the minter holds on Base, in wei; null when Base did not say (`unread`). */
  balance: bigint | null;
  /** Why the balance is not known. `busy`: asking again later can help (an endpoint on another chain is not busy). */
  unread: { why: string; busy: boolean } | null;
  /** The least it is offered at: CCTP_BASE_MIN_FUNDED_MINTS mints at the gas ceiling. */
  needed: bigint;
  /** The burns still owed an hour after they were listed, oldest first, OWED_READ_MAX at most. */
  owed: OwedMint[];
}

/** A burn is attested in seconds and the sweep runs every 15 minutes: one still unminted after this long is stuck. */
export const OWED_AFTER_MS = 3_600_000;
/** How long the set of owed burns is kept: past it the Stellar RPC no longer knows the burn either. */
const OWED_TTL_S = 7 * 86_400;
/** More than this many owed burns are one incident: the reading names the first ones. */
export const OWED_READ_MAX = 20;

/**
 * What the minter holds, whether it could mint right now, and the burns still owed. A halt and a Base
 * that does not answer are two of the reasons it could not: the burns are named through both, because
 * that is when they wait. Throws only when the store does not answer.
 */
export async function readMinter(config: SponsorConfig, cfg: BaseMintConfig, address: Hex, now: number): Promise<MinterReading> {
  const one = perMintMaxWei(cfg);
  const needed = one * BigInt(cfg.minFundedMints);
  const kv = kvConfigFromEnv();
  if (!kv) return { why: "no store is configured", balance: null, unread: { why: "Base was not asked: no store is configured", busy: false }, needed, owed: [] };
  const keys = baseMintKeys(config.network, now);
  const [store, base] = await Promise.all([
    kvRun(kv, [
      ["MGET", keys.mints, keys.wei],
      ...haltReads(config.network),
      ["ZRANGEBYSCORE", keys.owed, String(now - OWED_TTL_S * 1_000), String(now - OWED_AFTER_MS), "WITHSCORES", "LIMIT", "0", String(OWED_READ_MAX)],
    ]),
    baseRpc(cfg.rpcUrl, [
      { method: "eth_chainId", params: [] },
      { method: "eth_getBalance", params: [address, "latest"] },
      { method: "eth_getBlockByNumber", params: ["latest", false] },
      { method: "eth_maxPriorityFeePerGas", params: [] },
      { method: "eth_call", params: [l1BoundCall(TYPICAL_MINT_SIZE), "latest"] },
    ]).catch((e) => withoutUrls(firstLine((e as Error).message))),
  ]);
  if (store[3]?.error) throw new Error("the mint store refused the list of owed burns");
  const owed: OwedMint[] = listedBurns(store[3]?.result);
  const chain = typeof base === "string" ? [] : base;
  const chainId = chain[0]?.ok ? big(chain[0].result) : null;
  const balance = chain[1]?.ok ? big(chain[1].result) : null;
  const pinned = BigInt(cfg.pins.base.chainId);
  const unread = ((): MinterReading["unread"] => {
    if (typeof base === "string") return { why: base, busy: true };
    if (chainId !== null && chainId !== pinned) return { why: `the Base endpoint is on chain ${chainId}, not ${pinned}`, busy: false };
    return chainId === null || balance === null ? { why: "Base answered only part of the batch", busy: true } : null;
  })();
  const baseFee = baseFeeOf(chain[2]);
  const tipRead = chain[3]?.ok ? big(chain[3].result) : null;
  // An oracle that does not answer is assumed at the fallback, as a mint assumes it.
  const l1 = chain[4]?.ok ? big(chain[4].result) : null;
  const counts = store[0]?.result;
  const why = ((): string | null => {
    if (process.env.SPONSOR_HALT === "1" || haltIsSet(store.slice(1, 3))) return HALTED;
    if (!Array.isArray(counts)) return "the day's counters could not be read";
    const mints = BigInt(String(counts[0] ?? "0") || "0");
    const wei = BigInt(String(counts[1] ?? "0") || "0");
    if (mints >= BigInt(cfg.maxDayMints) || wei + one > cfg.maxDayWei) return `today's limit is spent (${mints} mints, ${wei} wei)`;
    if (unread) return unread.why;
    if (balance === null || baseFee === null || tipRead === null) return "Base answered only part of the batch";
    if (balance < needed) return `the minter ${address} holds ${balance} wei and ${needed} is the least it is offered at: top it up`;
    if (tipUnderCeiling(baseFee, tipRead, cfg) === null) return `gas on Base (base fee ${baseFee}, tip ${tipRead}) is above the ceiling of ${cfg.maxGasPriceWei} wei`;
    return l1 === null || l1 <= MINT_L1_FEE_MAX_WEI ? null : `the L1 data fee on Base (${l1} wei) is above the ceiling`;
  })();
  return { why, balance: unread ? null : balance, unread, needed, owed };
}

/* ------------------------------------------ the sweep ---------------------------------------- */

/** Plain burns looked at per sweep run. */
export const SWEEP_MAX_LOOKS = 8;
/** Mints sent per sweep run. */
export const SWEEP_MAX_MINTS = 2;
/** What one look may cost: the Iris read, the usedNonces read, and a whole mint. */
export const SWEEP_SUBREQUESTS_PER_LOOK = MINT_SUBREQUESTS + 3;
/** Listed burns read per run, oldest first: the window the looks take turns in. A longer list waits for its head to drain (three days at most). */
export const SWEEP_WINDOW = 100;
/** A listed burn is forgotten after this long, whatever its state (the Stellar RPC keeps seven days). */
const SWEEP_MAX_AGE_MS = 3 * 86_400_000;
/** A listed hash Iris and the Stellar RPC still do not know after this long never became a burn. */
const SWEEP_NOT_FOUND_MS = 86_400_000;
/** The cursor outlives every entry it can point at. */
const SWEEP_CURSOR_TTL_S = 7 * 86_400;

/**
 * POST /cctp-burn lists each plain burn the moment it is sent (lib/cctp-outbound.ts
 * `onPlainBurnSent`), so a mint the claim screen did not stay for is still made by the sweep. A hash
 * that never becomes a burn, one that failed on the ledger included, is forgotten after a day. Best
 * effort, never throws: a failed write leaves the status route as the trigger.
 */
export async function notePlainBurn(network: StellarNetwork, burnTxHash: string, now = Date.now()): Promise<void> {
  const kv = kvConfigFromEnv();
  if (!kv || !baseMintEnabled(network)) return;
  try {
    await kvRun(kv, [["ZADD", baseMintKeys(network, now).pending, "NX", String(now), normalizeBurnHash(burnTxHash)]]);
  } catch (e) {
    console.warn(`[base-mint] the plain burn ${burnTxHash.slice(0, 8)} was not listed for the sweep: ${(e as Error).message}`);
  }
}

export interface BaseMintSweepReport {
  looked: number;
  minted: number;
  submitted: number;
  forgotten: number;
  skipped?: string;
  stopped?: string;
}

interface Listed {
  hash: string;
  /** When POST /cctp-burn listed it: the sorted set's score. */
  at: number;
}

/** ZRANGEBYSCORE ... WITHSCORES as entries, in ONE order whatever the store does with equal scores. */
function listedBurns(rows: unknown): Listed[] {
  const flat = Array.isArray(rows) ? rows.map(String) : [];
  const out: Listed[] = [];
  for (let i = 0; i + 1 < flat.length; i += 2) out.push({ hash: flat[i]!, at: Number(flat[i + 1]) });
  return out.sort((a, b) => a.at - b.at || (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
}

/** Does `e` come after the cursor, "<score>:<hash>" of the last burn an earlier run looked at? */
function afterCursor(e: Listed, cursor: unknown): boolean {
  if (typeof cursor !== "string") return false;
  const [at, hash = ""] = cursor.split(":");
  const c = Number(at);
  return Number.isFinite(c) && (e.at > c || (e.at === c && e.hash > hash));
}

/**
 * One listed burn: read where it is, mint it if it is the Worker's to mint, and say what the lists do
 * with it: "done" (minted, failed, Circle's to mint, or never a burn), "owed" (on the ledger, no mint
 * yet), "given up" (the same, and the Worker will not try again: its mint reverted, or it declined) or
 * "unknown" (not read, or nothing knows it yet).
 */
async function sweepOne(
  config: SponsorConfig,
  cfg: BaseMintConfig,
  e: Listed,
  age: number,
  deps: BaseMintDeps & { irisUrl?: string },
  report: BaseMintSweepReport,
): Promise<"done" | "owed" | "given up" | "unknown"> {
  let st: CctpBurnStatus;
  try {
    st = await readCctpBurnStatus(config.network, e.hash, { stellarRpc: deps.stellarRpc ?? null, baseRpcUrl: cfg.rpcUrl, irisUrl: deps.irisUrl });
  } catch {
    return "unknown";
  }
  report.looked++;
  const out = await withWorkerMint(config, st, { ...deps, cfg });
  // A burn the Worker minted on an earlier read comes back "minted" too: counted only when this run found it attested.
  if (st.state === "attested" && out.workerMint?.state === "minted") report.minted++;
  if (out.workerMint?.state === "submitted") report.submitted++;
  if (out.state === "minted" || out.state === "burn-failed" || out.forwarded === true) return "done";
  if (out.state === "not-found") return age > SWEEP_NOT_FOUND_MS ? "done" : "unknown";
  return out.workerMint?.state === "declined" || out.workerMint?.state === "reverted" ? "given up" : "owed";
}

/**
 * One sweep run (worker.ts, the return-sweep invocation, after the return sweep): look at the listed
 * plain burns and finish each one: mint it when attested, forget it once minted (by anyone),
 * forwarded, failed, declined or too old. The looks TAKE TURNS: a run goes on after the burn the
 * last run stopped at and wraps around, so burns that cannot be finished yet (not attested, refused
 * for now, a transaction still unmined) never hold up the ones listed behind them. A run stops after
 * SWEEP_MAX_MINTS transactions of its own, or when the invocation's subrequests run short. Never throws.
 */
export async function runBaseMintSweep(config: SponsorConfig, deps: BaseMintDeps & { irisUrl?: string } = {}): Promise<BaseMintSweepReport> {
  const report: BaseMintSweepReport = { looked: 0, minted: 0, submitted: 0, forgotten: 0 };
  const cfg = deps.cfg ?? baseMintConfigFromEnv(config.network);
  const now = deps.now ?? (() => Date.now());
  if (!cfg.key) return { ...report, skipped: "the minter key is not set" };
  const kv = kvConfigFromEnv();
  if (!kv) return { ...report, skipped: "no store" };
  try {
    if (await isHalted()) return { ...report, skipped: "the sponsor is halted" };
    const keys = baseMintKeys(config.network, now());
    const [cursorRow, listRow, ...halt] = await kvRun(kv, [
      ["GET", keys.cursor],
      ["ZRANGEBYSCORE", keys.pending, "-inf", "+inf", "WITHSCORES", "LIMIT", "0", String(SWEEP_WINDOW)],
      ...haltReads(config.network),
    ]);
    if (haltIsSet(halt)) return { ...report, skipped: "the sponsor is halted" };
    const forget: string[] = [];
    const done: string[] = [];
    const owed: string[] = [];
    const live: Listed[] = [];
    for (const e of listedBurns(listRow?.result)) {
      // Malformed or too old: forgotten without a look.
      if (/^[0-9a-f]{64}$/.test(e.hash) && now() - e.at <= SWEEP_MAX_AGE_MS) live.push(e);
      else forget.push(e.hash);
    }
    const cursor = cursorRow?.result;
    const turn = [...live.filter((e) => afterCursor(e, cursor)), ...live.filter((e) => !afterCursor(e, cursor))].slice(0, SWEEP_MAX_LOOKS);
    // Only a transaction THIS run broadcast counts toward its limit: one an earlier run sent, still
    // unmined, is followed up for a few reads and must not use up the run.
    let sentThisRun = 0;
    const counted: BaseMintDeps & { irisUrl?: string } = {
      ...deps,
      onSent: (txHash) => {
        sentThisRun += 1;
        deps.onSent?.(txHash);
      },
    };
    let last: Listed | null = null;
    for (const e of turn) {
      if (sentThisRun >= SWEEP_MAX_MINTS) {
        report.stopped = `${SWEEP_MAX_MINTS} mints this run`;
        break;
      }
      if (subrequestsLeft() < SWEEP_SUBREQUESTS_PER_LOOK + 1) {
        report.stopped = "close to the subrequest limit";
        break;
      }
      last = e;
      const verdict = await sweepOne(config, cfg, e, now() - e.at, counted, report);
      if (verdict === "done") done.push(e.hash);
      if (verdict === "done" || verdict === "given up") forget.push(e.hash);
      if (verdict === "owed" || verdict === "given up") owed.push(String(e.at), e.hash);
    }
    const writes: string[][] = [];
    if (forget.length > 0) writes.push(["ZREM", keys.pending, ...forget]);
    // What the watchdog reads. A burn forgotten for its age stays owed here: nobody minted it.
    if (done.length > 0) writes.push(["ZREM", keys.owed, ...done]);
    if (owed.length > 0) writes.push(["ZADD", keys.owed, "NX", ...owed], ["EXPIRE", keys.owed, String(OWED_TTL_S)]);
    if (last) writes.push(["SET", keys.cursor, `${last.at}:${last.hash}`, "EX", String(SWEEP_CURSOR_TTL_S)]);
    if (writes.length > 0) await kvRun(kv, writes);
    report.forgotten = forget.length;
  } catch (e) {
    report.stopped = `fault: ${firstLine((e as Error).message, 120)}`;
  }
  return report;
}
