/**
 * CCTP V2 OUTBOUND, Stellar to Base (SOW 3, "a second place to land").
 *
 * A recipient whose claim landed in their own new Stellar account moves that USDC to an EVM address
 * on Base. Their browser signs two Soroban transactions, an allowance on the USDC SAC and the burn
 * on Circle's TokenMessengerMinter, and this module is the SEPARATE fee-bump policy under which the
 * sponsor pays the fees of those two and of nothing else. The sponsor never holds the USDC and never
 * signs for the recipient: it signs only the fee-bump envelope around a transaction the recipient
 * has already signed, after every rule below has passed. It shares no allowlist with the claim,
 * send, deposit or inbound CCTP relays (lib/anti-drain.ts, lib/soroban-relay.ts, lib/cctp-relay.ts);
 * it reuses only their shared charge-sign-send-watch step (`payAndSubmit`) and its day fee budget.
 *
 * ------------------------------------------------------------------------------------------------
 * THE INTERFACE AS DEPLOYED, verified 2026-12-11. Sources:
 *   [D1] developers.circle.com/cctp/references/stellar-contracts.md (contract ids)
 *   [D2] developers.circle.com/cctp/references/stellar.md (decimals, address encoding, forwarder)
 *   [D3] developers.circle.com/cctp/concepts/finality-and-block-confirmations.md
 *   [D4] developers.circle.com/cctp/concepts/supported-chains-and-domains.md
 *   [D5] developers.circle.com/cctp/concepts/forwarding-service.md and
 *        developers.circle.com/cctp/howtos/transfer-usdc-with-forwarding-service.md
 *   [D6] developers.circle.com/api-reference/cctp/all/get-messages-v2.md (Iris)
 *   [D7] developers.circle.com/cctp/references/contract-addresses.md and
 *        developers.circle.com/stablecoins/usdc-contract-addresses.md (Base side)
 *   [D8] developers.circle.com/cctp/references/technical-guide.md (message and body layout)
 *   [S]  circlefin/stellar-cctp, master: token-messenger-minter src/deposit.rs + contract.rs,
 *        cctp-utils decimal.rs
 *   [C]  `stellar contract info interface` (stellar-cli 30.0.1) on both networks, and read-only
 *        simulations of the getters named below
 *   [L]  live reads of Iris and of testnet burns other people made
 *
 * Contracts [D1], cross-checked on chain [C]:
 *   testnet  TokenMessengerMinter CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP
 *            MessageTransmitter   CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY
 *   mainnet  TokenMessengerMinter CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL
 *            MessageTransmitter   CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV
 *   USDC SAC (Asset.contractId of Circle's issuer, the issuers in lib/config.ts):
 *            testnet CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA
 *            mainnet CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75
 *   The deployed interface is identical on both networks [C]:
 *     deposit_for_burn(caller: Address, amount: i128, destination_domain: u32,
 *                      mint_recipient: BytesN<32>, burn_token: Address,
 *                      destination_caller: BytesN<32>, max_fee: i128, min_finality_threshold: u32)
 *     deposit_for_burn_with_hook(... the same eight ..., hook_data: Bytes)  (empty hook: error 7107)
 *   get_token_decimal_config(USDC) = local 7 / canonical 6; get_min_fee = 0; the remote token
 *   messenger for domain 6 = Base's TokenMessengerV2 (testnet 0x8FE6...2DAA, mainnet 0x28b5...cf5d);
 *   not paused; local domain 27 [C].
 *
 * How the burn moves the money [S]: `caller.require_auth()` at the root, then the amount is
 * normalized (the seventh decimal is stripped and STAYS in the caller's account), then the contract
 * calls `transfer_from(spender = itself, from = caller, to = itself, normalized)` on the USDC SAC and
 * burns it. So the caller needs an ALLOWANCE first: `approve(from, spender = TokenMessengerMinter,
 * amount, expiration_ledger)` on the SAC, which needs `from`'s authorization and nothing else. A
 * Soroban transaction holds one host-function operation, so the allowance and the burn are two
 * transactions. In both, the only authorization is the caller's own at the root (no sub-invocation
 * needs it: the SAC calls are authorized by the contract as the direct invoker). `max_fee` is in
 * LOCAL units (7 decimals) and is floored to canonical; `caller` becomes `messageSender` as its raw
 * 32 bytes (an account's ed25519 key) [S].
 *
 * Standard transfer [D3, D4]: Stellar is a Standard source only (Fast is N/A, upfront fees are not
 * supported from Stellar); `min_finality_threshold` 2000; 1 confirmation, about 5 seconds to
 * attest. The fee API answers minimumFee 0 for 27 -> 6 at both 1000 and 2000 [L], and the contract's
 * own min fee is 0 [C], so a plain burn carries `max_fee` 0.
 *
 * Iris [D6, L]: sandbox https://iris-api-sandbox.circle.com, production https://iris-api.circle.com.
 * GET /v2/messages/27?transactionHash=<hash> takes the Stellar transaction hash as 64 hex digits
 * WITHOUT 0x (with 0x it answers 404 "Message not found" [L]). Fields used here: message,
 * attestation, status (complete | pending_confirmations), delayReason, forwardState,
 * forwardTxHash, destinationMintTxHash ("the mint transaction observed on the destination chain").
 *
 * Forwarding Service [D4, D5, L]: Base is a Forwarding Service destination [D4]. The hook is the
 * static 32 bytes "cctp-forward" + version 0 + length 0 below, destinationCaller must be zero, and
 * max_fee must cover Circle's fee (forwardFee, quoted in 6-decimal units; Circle recommends `med`
 * or higher, and the quoted max fee was taken whole in every forwarded burn read [L]). The fee API
 * quotes the route: GET /v2/burn/USDC/fees/27/6?forward=true answered forwardFee low/med/high
 * 52276/52276/52456 on the sandbox and 52330/52369/52644 in production on 2026-12-11 [L] (about
 * 0.05 USDC). The docs do not say whether a STELLAR-source burn may be forwarded. Testnet says it
 * can: Stellar burns with this hook to Arbitrum Sepolia (e.g. e00c0f8e...6312) reached forwardState
 * COMPLETE [L], and spike8-cctp-outbound.ts burned 0.5 USDC from Stellar testnet with this hook
 * through THIS policy (cba3c955...4375) and Circle's Forwarding Service minted it on Base Sepolia
 * (0x9c0330b8...acfd, sent by 0xea14...7835, not by us; forwardState CONFIRMED, forwardTxHash equal
 * to destinationMintTxHash, feeExecuted = maxFee = 52267, i.e. 0.052267 USDC), 8 s from the Stellar
 * ledger's close to the Base block. A plain burn minted by our own receiveMessage took 10 s. See
 * evidence/sow3/cctp-outbound-testnet.md. MAINNET forwarding from Stellar to Base was seen
 * once, in the builder's $1.00 proof of 2026-12-21 (evidence/sow3/cctp-mainnet-proof.md).
 *
 * Message layout [D8]: header version@0, sourceDomain@4, destinationDomain@8, nonce@12,
 * sender@44, recipient@76, destinationCaller@108, minFinalityThreshold@140,
 * finalityThresholdExecuted@144, body@148. Body version@0, burnToken@4, mintRecipient@36,
 * amount@68, messageSender@100, maxFee@132, feeExecuted@164, expirationBlock@196, hookData@228.
 * Base [D7]: MessageTransmitterV2 Sepolia 0xE737...E275 / Base 0x81D4...4B64, receiveMessage(bytes
 * message, bytes attestation); usedNonces(bytes32) = 1 once the nonce is spent.
 * ------------------------------------------------------------------------------------------------
 *
 * THE POLICY (all of it checked before any fee is paid; a refusal costs the sponsor nothing):
 *   1. the switch: CCTP_BURN_ENABLED, off on mainnet unless "1", on on testnet unless "0"; and an
 *      optional CCTP_BURN_ONLY_FOR allowlist of accounts (the builder's mainnet proof);
 *   2. a plain transaction (not a fee-bump), sourced by the account the caller names, a G account
 *      that is not the sponsor, signed once, by that account's own key;
 *   3. exactly one operation, an invokeContract of EITHER `approve` on the pinned USDC SAC OR
 *      `deposit_for_burn` / `deposit_for_burn_with_hook` on the pinned TokenMessengerMinter;
 *   4. approve: from = the source, spender = the pinned TokenMessengerMinter, an i128 amount inside
 *      the caps and a whole number of six-decimal units, an expiration ledger in the near future;
 *   5. burn: caller = the source; amount inside the caps and a multiple of 10 base units (six
 *      decimals: the browser floors, the seventh digit stays in the account); destination domain 6
 *      (Base) only; mint_recipient a 20-byte address left-padded to 32 (not empty, not a reserved
 *      low address, not one of Circle's own Base contracts or the USDC token); burn_token = the
 *      pinned USDC SAC; destination_caller zero; min_finality_threshold 2000 (Standard); with no
 *      hook, max_fee 0; with a hook, exactly the Forwarding Service hook and a max_fee above zero,
 *      a multiple of 10, at most CCTP_FORWARD_MAX_FEE_USDC and at most half the amount;
 *   6. the authorization: exactly one entry, SOURCE-ACCOUNT credentials, for exactly this call and
 *      its arguments, with no sub-invocations; and the simulation agrees;
 *   7. our own simulation succeeds without a restore, the declared resources and resource fee cover
 *      what it says the call needs, and the inner fee is no more than that plus a small inclusion
 *      headroom (and never above 2 XLM);
 *   8. a day budget, its own: sponsored transactions per day overall and per account, and burned
 *      USDC per day, failing closed on mainnet.
 * Then the sponsor fee-bumps it through `payAndSubmit` (the day fee budget, the send, the watch).
 */
import {
  Address,
  Keypair,
  StrKey,
  Transaction,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { keccak_256 } from "@noble/hashes/sha3.js";
import type { SponsorConfig, StellarNetwork } from "./config.js";
import type { SponsorSigner } from "./signer.js";
import { capsFromEnv, PublicRefusal, stroopsToUsdc, USDC_STROOPS } from "./caps.js";
import { declaredResourceFee, feeBumpBase, payAndSubmit, simErrorHead, type RelayDeps, type RelayRpc } from "./soroban-relay.js";
import { FailedOnLedgerError, isSubmitUnconfirmed } from "./stellar.js";
import { failoverFetch, failoverRpc, fallbacksFor, registerEndpoints } from "./failover.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import { storeFetch } from "./store-fetch.js";

/* ----------------------------------------- the pins ----------------------------------------- */

export const CCTP_OUT_SOURCE_DOMAIN = 27;
export const CCTP_OUT_BASE_DOMAIN = 6;
/** Standard transfer: the only one a Stellar source offers [D3, D4]. */
export const CCTP_OUT_STANDARD_FINALITY = 2000;
/** The Forwarding Service hook: "cctp-forward" (12 bytes), padded to 24, version 0, length 0 [D5]. */
export const CCTP_FORWARD_HOOK_HEX = "636374702d666f72776172640000000000000000000000000000000000000000";
export const CCTP_APPROVE_METHOD = "approve";
export const CCTP_BURN_METHOD = "deposit_for_burn";
export const CCTP_BURN_WITH_HOOK_METHOD = "deposit_for_burn_with_hook";

/** One six-decimal unit in Stellar's seven-decimal base units. */
export const SIX_DECIMAL_UNIT = 10n;
/** An allowance may live this many ledgers past our simulation's ledger (about 90 minutes). */
export const CCTP_APPROVE_MAX_LEDGERS = 1_000;
/** The absolute ceiling on an inner fee, as every other relay keeps one (2 XLM). */
const CCTP_OUT_FEE_CAP = 20_000_000n;
/** What the inner fee may exceed the simulated resource fee by: the inclusion bid plus slack (0.25 XLM). */
const CCTP_OUT_INCLUSION_HEADROOM = 2_500_000n;
/**
 * How far UNDER our own simulation a declared figure may be and still pass. The browser assembles
 * from its own simulation (recording mode, no auth yet) and we simulate the signed transaction
 * (enforcing mode), so the two instruction counts and resource fees are not byte-identical; both
 * already carry the RPC's own margin. Byte counts and the footprint are deterministic and get none.
 */
const SIM_TOLERANCE_PERCENT = 10n;

export interface CctpOutPins {
  network: StellarNetwork;
  tokenMessengerMinter: string;
  messageTransmitter: string;
  usdcSac: string;
  irisUrl: string;
  stellarExplorerTx: string;
  base: {
    name: string;
    chainId: number;
    /** Circle's TokenMessengerV2 on Base: the burn message's header recipient. Lowercase. */
    tokenMessengerV2: string;
    messageTransmitterV2: string;
    tokenMinterV2: string;
    usdc: string;
    rpcUrl: string;
    explorerTx: string;
  };
}

export const CCTP_OUT_PINS: Record<StellarNetwork, CctpOutPins> = {
  testnet: {
    network: "testnet",
    tokenMessengerMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
    messageTransmitter: "CBJ6MTCKKZG73PMDZCJMSFRD7DQEMI4FKDH7CGDSV4W6FHCRBCQAVVJY",
    usdcSac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    irisUrl: "https://iris-api-sandbox.circle.com",
    stellarExplorerTx: "https://stellar.expert/explorer/testnet/tx/",
    base: {
      name: "Base Sepolia",
      chainId: 84532,
      tokenMessengerV2: "0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa",
      messageTransmitterV2: "0xe737e5cebeeba77efe34d4aa090756590b1ce275",
      tokenMinterV2: "0xb43db544e2c27092c107639ad201b3defabcf192",
      usdc: "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
      rpcUrl: "https://sepolia.base.org",
      explorerTx: "https://sepolia.basescan.org/tx/",
    },
  },
  mainnet: {
    network: "mainnet",
    tokenMessengerMinter: "CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL",
    messageTransmitter: "CACMENFFJPJMSDAJQLX4R7K3SFZIW2LJSE3R2UMLGSWHFHS353FVXAZV",
    usdcSac: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    irisUrl: "https://iris-api.circle.com",
    stellarExplorerTx: "https://stellar.expert/explorer/public/tx/",
    base: {
      name: "Base",
      chainId: 8453,
      tokenMessengerV2: "0x28b5a0e9c621a5badaa536219b3a228c8168cf5d",
      messageTransmitterV2: "0x81d40f21f12a8f0e3252bccb954d722d4c464b64",
      tokenMinterV2: "0xfd78ee919681417d192449715b2594ab58f5d002",
      usdc: "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
      rpcUrl: "https://mainnet.base.org",
      explorerTx: "https://basescan.org/tx/",
    },
  },
};

export function cctpOutPins(network: StellarNetwork): CctpOutPins {
  const pins = CCTP_OUT_PINS[network];
  if (!pins) throw new Error(`no CCTP outbound pins for network ${String(network)}`);
  return pins;
}

/* ----------------------------------------- the policy ---------------------------------------- */

export interface CctpOutPolicy {
  enabled: boolean;
  /** When set, only these accounts may burn (the builder's mainnet proof). */
  onlyFor: ReadonlySet<string> | null;
  minStroops: bigint;
  maxStroops: bigint;
  maxDayStroops: bigint;
  maxDayTxs: number;
  maxDayTxsPerAccount: number;
  maxForwardFeeStroops: bigint;
  approveMaxLedgers: number;
  failClosed: boolean;
}

/** The switch. Mainnet: on only with CCTP_BURN_ENABLED=1. Testnet: on unless CCTP_BURN_ENABLED=0. */
export function cctpBurnEnabled(network: string = process.env.STELLAR_NETWORK ?? "testnet"): boolean {
  const v = (process.env.CCTP_BURN_ENABLED ?? "").trim();
  return network === "mainnet" ? v === "1" : v !== "0";
}

function usdcEnv(name: string): bigint | null {
  const raw = process.env[name];
  const n = raw ? Number.parseFloat(raw) : Number.NaN;
  if (!Number.isFinite(n) || n <= 0) return null;
  return BigInt(Math.floor(n * Number(USDC_STROOPS)));
}

function intEnv(name: string): number | null {
  const raw = process.env[name];
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

const minBig = (a: bigint, b: bigint) => (a < b ? a : b);

/**
 * The policy's numbers. The per-transfer and per-day USDC ceilings can only be LOWER than the
 * escrow caps of the same Worker (MAX_DROP_USDC, MAX_DAY_USDC; lib/caps.ts), never higher: on
 * mainnet that is the pilot's $5 per transfer. The day budget is this policy's own counter.
 *
 * Env: CCTP_BURN_ENABLED, CCTP_BURN_ONLY_FOR (comma-separated G accounts), CCTP_BURN_MIN_USDC
 * (default 0.1), CCTP_BURN_MAX_USDC (default the per-drop cap), CCTP_BURN_MAX_DAY_USDC (default 20 on
 * mainnet, 1000 on testnet), CCTP_BURN_MAX_DAY_TXS (default 20 on mainnet, 400 on testnet),
 * CCTP_BURN_MAX_DAY_TXS_PER_ACCOUNT (default 4 on mainnet, 20 on testnet: one transfer is two
 * transactions), CCTP_FORWARD_MAX_FEE_USDC (default 0.25).
 */
export function cctpOutPolicyFromEnv(network: string = process.env.STELLAR_NETWORK ?? "testnet"): CctpOutPolicy {
  const mainnet = network === "mainnet";
  const caps = capsFromEnv(network);
  const max = minBig(usdcEnv("CCTP_BURN_MAX_USDC") ?? caps.maxDropStroops, caps.maxDropStroops);
  const day = minBig(usdcEnv("CCTP_BURN_MAX_DAY_USDC") ?? BigInt(mainnet ? 20 : 1000) * USDC_STROOPS, caps.maxDayStroops);
  const maxDayTxs = intEnv("CCTP_BURN_MAX_DAY_TXS") ?? (mainnet ? 20 : 400);
  const perAccount = intEnv("CCTP_BURN_MAX_DAY_TXS_PER_ACCOUNT") ?? (mainnet ? 4 : 20);
  const only = (process.env.CCTP_BURN_ONLY_FOR ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
  return {
    enabled: cctpBurnEnabled(network),
    onlyFor: only.length > 0 ? new Set(only) : null,
    minStroops: usdcEnv("CCTP_BURN_MIN_USDC") ?? USDC_STROOPS / 10n,
    maxStroops: max,
    maxDayStroops: day,
    maxDayTxs,
    maxDayTxsPerAccount: Math.min(perAccount, maxDayTxs),
    maxForwardFeeStroops: usdcEnv("CCTP_FORWARD_MAX_FEE_USDC") ?? USDC_STROOPS / 4n,
    approveMaxLedgers: CCTP_APPROVE_MAX_LEDGERS,
    failClosed: mainnet || process.env.CAPS_FAIL_CLOSED === "1",
  };
}

/* -------------------------------------- shared helpers --------------------------------------- */

/** Round a Stellar amount (7 decimals) down to what Base can hold (6 decimals). The rest stays. */
export function floorToSixDecimals(stroops: bigint): bigint {
  if (stroops <= 0n) return 0n;
  return stroops - (stroops % SIX_DECIMAL_UNIT);
}

/** A 20-byte EVM address (0x + 40 hex) as the 32 bytes CCTP carries: twelve zero bytes, then the address. */
export function evmAddressToBytes32(address: string): Buffer {
  if (!/^0x[0-9a-fA-F]{40}$/.test(address)) throw new Error("not a 20-byte EVM address (0x + 40 hex digits)");
  return Buffer.concat([Buffer.alloc(12), Buffer.from(address.slice(2), "hex")]);
}

/** A six-decimal amount (Base's units) as a plain USDC string: 500000 -> "0.5". */
export function microToUsdc(micro: bigint): string {
  const neg = micro < 0n;
  const v = neg ? -micro : micro;
  const whole = v / 1_000_000n;
  const frac = (v % 1_000_000n).toString().padStart(6, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""}`;
}

/** Cut a full address in a log line to its first four characters (as lib/soroban-relay.ts does). */
function shortKey(k: string): string {
  return k.length > 8 ? `${k.slice(0, 4)}...` : k;
}

/** The parsed shape of an invokeHostFunction op: what the SDK's Operation.fromXDRObject gives back. */
type ParsedInvoke = { type: string; source?: string; func?: xdr.HostFunction; auth?: xdr.SorobanAuthorizationEntry[] };

const kind = (v: xdr.ScVal | undefined): string => (v ? v.switch().name : "missing");

function addressArg(v: xdr.ScVal | undefined, what: string): string {
  if (kind(v) !== "scvAddress") throw new Error(`cctp-burn: ${what} is not an address`);
  return Address.fromScVal(v!).toString();
}

function i128Arg(v: xdr.ScVal | undefined, what: string): bigint {
  if (kind(v) !== "scvI128") throw new Error(`cctp-burn: ${what} is not an i128`);
  return BigInt(scValToNative(v!) as bigint);
}

function u32Arg(v: xdr.ScVal | undefined, what: string): number {
  if (kind(v) !== "scvU32") throw new Error(`cctp-burn: ${what} is not a u32`);
  return v!.u32();
}

function bytesArg(v: xdr.ScVal | undefined, what: string): Buffer {
  if (kind(v) !== "scvBytes") throw new Error(`cctp-burn: ${what} is not bytes`);
  return Buffer.from(v!.bytes());
}

/** The burn's mint recipient, checked: a real 20-byte address, left-padded to 32. Returns it as 0x hex. */
export function checkMintRecipient(b: Uint8Array, pins: CctpOutPins): string {
  const buf = Buffer.from(b);
  if (buf.length !== 32 || buf.subarray(0, 12).some((x) => x !== 0)) {
    throw new PublicRefusal("the Base address must be a 20-byte address left-padded to 32 bytes");
  }
  const addr = buf.subarray(12);
  // All zero, or below 2^16 (the precompiles and reserved system addresses): money sent there is lost.
  if (addr.subarray(0, 18).every((x) => x === 0)) {
    throw new PublicRefusal("the Base address is empty or a reserved system address");
  }
  const hex = `0x${addr.toString("hex")}`;
  const circle = [pins.base.tokenMessengerV2, pins.base.messageTransmitterV2, pins.base.tokenMinterV2, pins.base.usdc];
  if (circle.includes(hex)) {
    throw new PublicRefusal("the Base address is one of Circle's own contracts, which would strand the USDC");
  }
  return hex;
}

/* ------------------------------------ the shape of a call ------------------------------------ */

export type CctpOutCall =
  | { kind: "approve"; amountStroops: bigint; expirationLedger: number }
  | {
      kind: "burn";
      method: typeof CCTP_BURN_METHOD | typeof CCTP_BURN_WITH_HOOK_METHOD;
      amountStroops: bigint;
      mintRecipient: string;
      maxFeeStroops: bigint;
      forwarded: boolean;
    };

interface ParsedInner {
  inner: Transaction;
  op: ParsedInvoke;
  contract: string;
  fn: string;
  args: xdr.ScVal[];
  call: CctpOutCall;
}

function checkAmount(amount: bigint, policy: CctpOutPolicy, what: string): void {
  if (amount <= 0n) throw new PublicRefusal(`the ${what} amount must be positive`);
  if (amount % SIX_DECIMAL_UNIT !== 0n) {
    throw new PublicRefusal(`the ${what} amount must be a whole number of six-decimal units (Base holds six decimals)`);
  }
  if (amount < policy.minStroops) {
    throw new PublicRefusal(`the ${what} amount ${stroopsToUsdc(amount)} USDC is below the minimum of ${stroopsToUsdc(policy.minStroops)} USDC`);
  }
  if (amount > policy.maxStroops) {
    throw new PublicRefusal(`the ${what} amount ${stroopsToUsdc(amount)} USDC is above the limit of ${stroopsToUsdc(policy.maxStroops)} USDC`);
  }
}

/**
 * Everything that can be checked from the transaction alone, before any network call: rules 2 to 5.
 * Throws a PublicRefusal for a product rule an honest client can trip (amounts, the Base address),
 * a plain Error for everything else (the mainnet Worker hides those behind a reference).
 */
export function parseCctpOutInner(
  config: SponsorConfig,
  signer: SponsorSigner,
  policy: CctpOutPolicy,
  innerXdr: string,
  sourcePublicKey: string,
): ParsedInner {
  const pins = cctpOutPins(config.network);
  let parsed: Transaction | ReturnType<typeof TransactionBuilder.fromXDR>;
  try {
    parsed = TransactionBuilder.fromXDR(innerXdr, config.networkPassphrase);
  } catch {
    throw new Error("cctp-burn: the transaction does not parse");
  }
  if (!(parsed instanceof Transaction)) throw new Error("cctp-burn: send the signed transaction itself, not a fee bump");
  const inner = parsed;

  // Rule 2: the source, and its own signature.
  if (!StrKey.isValidEd25519PublicKey(sourcePublicKey)) throw new PublicRefusal("sourcePublicKey must be a G... account");
  if (inner.source !== sourcePublicKey) throw new Error(`cctp-burn: unexpected source ${shortKey(inner.source)}`);
  if (inner.source === config.sponsorAccountId || inner.source === signer.publicKey()) {
    throw new Error("cctp-burn: the sponsor never sources this transaction");
  }
  if (inner.signatures.length !== 1) {
    throw new Error(`cctp-burn: the transaction must carry exactly one signature, its source's (it carries ${inner.signatures.length})`);
  }
  const kp = Keypair.fromPublicKey(inner.source);
  const sig = inner.signatures[0]!;
  if (!Buffer.from(sig.hint()).equals(Buffer.from(kp.signatureHint())) || !kp.verify(inner.hash(), sig.signature())) {
    throw new Error("cctp-burn: the signature is not the source account's own");
  }
  if (BigInt(inner.fee) > CCTP_OUT_FEE_CAP) throw new Error(`cctp-burn: inner fee ${inner.fee} exceeds the cap ${CCTP_OUT_FEE_CAP}`);
  const declared = declaredResourceFee(inner);
  if (declared < 0n || declared > BigInt(inner.fee) - 100n) {
    throw new Error("cctp-burn: the inner declares a resource fee its own fee cannot cover");
  }

  // Rule 3: one contract call, to one of the two pinned contracts.
  if (inner.operations.length !== 1) throw new Error("cctp-burn: the transaction must hold exactly one operation");
  const op = inner.operations[0] as unknown as ParsedInvoke;
  if (op.type !== "invokeHostFunction" || !op.func) throw new Error("cctp-burn: not a contract invoke");
  if (op.func.switch().name !== "hostFunctionTypeInvokeContract") throw new Error("cctp-burn: not a contract call");
  if (op.source !== undefined && op.source !== inner.source) {
    throw new Error("cctp-burn: the invoke is sourced by another account than the transaction");
  }
  const ic = op.func.invokeContract();
  const contract = Address.fromScAddress(ic.contractAddress()).toString();
  const fn = ic.functionName().toString();
  const args = ic.args();
  // The Worker's USDC must BE Circle's pinned USDC, or the pins below would be checking something else.
  if (config.usdc.contractId(config.networkPassphrase) !== pins.usdcSac) {
    throw new Error("cctp-burn: the configured USDC is not the pinned Circle USDC");
  }

  if (contract === pins.usdcSac && fn === CCTP_APPROVE_METHOD) {
    // Rule 4: approve(from, spender, amount, expiration_ledger).
    if (args.length !== 4) throw new Error(`cctp-burn: approve expects 4 arguments, got ${args.length}`);
    if (addressArg(args[0], "approve 'from'") !== inner.source) throw new Error("cctp-burn: approve must be for the source's own USDC");
    if (addressArg(args[1], "approve 'spender'") !== pins.tokenMessengerMinter) {
      throw new Error("cctp-burn: approve may only name Circle's TokenMessengerMinter as spender");
    }
    const amountStroops = i128Arg(args[2], "approve amount");
    checkAmount(amountStroops, policy, "allowance");
    const expirationLedger = u32Arg(args[3], "approve expiration_ledger");
    return { inner, op, contract, fn, args, call: { kind: "approve", amountStroops, expirationLedger } };
  }

  if (contract === pins.tokenMessengerMinter && (fn === CCTP_BURN_METHOD || fn === CCTP_BURN_WITH_HOOK_METHOD)) {
    // Rule 5: deposit_for_burn(caller, amount, destination_domain, mint_recipient, burn_token,
    //                          destination_caller, max_fee, min_finality_threshold[, hook_data]).
    const forwarded = fn === CCTP_BURN_WITH_HOOK_METHOD;
    const arity = forwarded ? 9 : 8;
    if (args.length !== arity) throw new Error(`cctp-burn: ${fn} expects ${arity} arguments, got ${args.length}`);
    if (addressArg(args[0], "caller") !== inner.source) throw new Error("cctp-burn: the burn must be of the source's own USDC");
    const amountStroops = i128Arg(args[1], "amount");
    checkAmount(amountStroops, policy, "transfer");
    if (u32Arg(args[2], "destination_domain") !== CCTP_OUT_BASE_DOMAIN) {
      throw new PublicRefusal("Base (CCTP domain 6) is the only destination");
    }
    const mintRecipient = checkMintRecipient(bytesArg(args[3], "mint_recipient"), pins);
    if (addressArg(args[4], "burn_token") !== pins.usdcSac) throw new Error("cctp-burn: the burn token must be Circle's USDC");
    const caller = bytesArg(args[5], "destination_caller");
    if (caller.length !== 32 || caller.some((x) => x !== 0)) {
      throw new Error("cctp-burn: destination_caller must be zero (anyone may submit the mint)");
    }
    const maxFeeStroops = i128Arg(args[6], "max_fee");
    if (u32Arg(args[7], "min_finality_threshold") !== CCTP_OUT_STANDARD_FINALITY) {
      throw new Error(`cctp-burn: only a Standard transfer (min_finality_threshold ${CCTP_OUT_STANDARD_FINALITY}) is relayed`);
    }
    if (!forwarded) {
      if (maxFeeStroops !== 0n) throw new Error("cctp-burn: a Standard transfer without forwarding carries max_fee 0");
    } else {
      if (bytesArg(args[8], "hook_data").toString("hex") !== CCTP_FORWARD_HOOK_HEX) {
        throw new Error("cctp-burn: the only hook relayed is Circle's Forwarding Service hook");
      }
      if (maxFeeStroops <= 0n || maxFeeStroops % SIX_DECIMAL_UNIT !== 0n) {
        throw new Error("cctp-burn: a forwarded burn's max_fee must be positive and a whole number of six-decimal units");
      }
      if (maxFeeStroops > policy.maxForwardFeeStroops) {
        throw new PublicRefusal(`Circle's fee for this transfer is above the limit of ${stroopsToUsdc(policy.maxForwardFeeStroops)} USDC`);
      }
      if (maxFeeStroops * 2n > amountStroops) {
        throw new PublicRefusal("Circle's fee would take more than half of this transfer; send more, or mint on Base yourself");
      }
    }
    return { inner, op, contract, fn, args, call: { kind: "burn", method: fn, amountStroops, mintRecipient, maxFeeStroops, forwarded } };
  }

  throw new Error("cctp-burn: only approve on Circle's USDC and deposit_for_burn on Circle's TokenMessengerMinter are relayed here");
}

/* --------------------------------- what the simulation says ---------------------------------- */

const sourceCreds = (e: xdr.SorobanAuthorizationEntry) => e.credentials().switch().name === "sorobanCredentialsSourceAccount";

/** The Soroban data an inner transaction declares, or null for a classic one. */
function sorobanDataOf(inner: Transaction): xdr.SorobanTransactionData | null {
  const env = inner.toEnvelope();
  if (env.switch().name !== "envelopeTypeTx") return null;
  const data = env.v1().tx().ext().value() as xdr.SorobanTransactionData | undefined;
  return data ?? null;
}

function atLeastWithin(have: number | bigint, need: number | bigint): boolean {
  return BigInt(have) * 100n >= BigInt(need) * (100n - SIM_TOLERANCE_PERCENT);
}

/**
 * Rules 6 and 7, against our own simulation of the signed transaction. A simulation of an invoke
 * that carries auth entries runs in ENFORCING mode, so a success here also means the carried
 * authorization is sufficient; an invoke that carried none would simulate in recording mode, where
 * every `require_auth` passes, which is why rule 6 insists on exactly one entry first.
 */
export function checkCctpOutSimulation(parsed: ParsedInner, sim: rpc.Api.SimulateTransactionResponse, policy: CctpOutPolicy): void {
  const { inner, op, contract, fn, args, call } = parsed;
  if (rpc.Api.isSimulationError(sim)) throw new Error(`cctp-burn would fail: ${simErrorHead(sim.error)}`);
  if (rpc.Api.isSimulationRestore(sim)) throw new Error("cctp-burn: the call needs archived state restored first");
  if (!rpc.Api.isSimulationSuccess(sim)) throw new Error("cctp-burn: the simulation did not succeed");

  // Rule 6: exactly one authorization, the source account's own, for exactly this call.
  const carried = op.auth ?? [];
  if (carried.length !== 1) {
    throw new Error(`cctp-burn: the transaction must carry exactly one authorization, the source's own (it carries ${carried.length})`);
  }
  const entry = carried[0]!;
  if (!sourceCreds(entry)) throw new Error("cctp-burn: the authorization is not the source account's own");
  const root = entry.rootInvocation();
  if (root.subInvocations().length !== 0) throw new Error("cctp-burn: the authorization covers more than this one call");
  const authFn = root.function();
  if (authFn.switch().name !== "sorobanAuthorizedFunctionTypeContractFn") throw new Error("cctp-burn: the authorization is not for a contract call");
  const authCall = authFn.contractFn();
  if (Address.fromScAddress(authCall.contractAddress()).toString() !== contract || authCall.functionName().toString() !== fn) {
    throw new Error("cctp-burn: the authorization is for another call");
  }
  const authArgs = authCall.args();
  if (authArgs.length !== args.length || authArgs.some((a, i) => a.toXDR("base64") !== args[i]!.toXDR("base64"))) {
    throw new Error("cctp-burn: the authorization's arguments differ from the call's");
  }
  const needed = sim.result?.auth ?? [];
  if (!needed.every(sourceCreds)) throw new Error("cctp-burn: the call needs an authorization from an account other than the source");
  if (needed.length > 1 || (needed.length === 1 && needed[0]!.toXDR("base64") !== entry.toXDR("base64"))) {
    throw new Error("cctp-burn: the transaction's authorization differs from what the call needs");
  }

  // Rule 7: declared resources cover what the call needs, and the fee is no more than that.
  if (!/^\d+$/.test(String(sim.minResourceFee))) throw new Error("cctp-burn: the simulation named no resource fee");
  const minResourceFee = BigInt(sim.minResourceFee);
  const declared = sorobanDataOf(inner);
  if (!declared) throw new Error("cctp-burn: the transaction declares no Soroban resources");
  const d = declared.resources();
  const s = sim.transactionData.build().resources();
  if (!atLeastWithin(d.instructions(), s.instructions())) {
    throw new Error(`cctp-burn: the transaction declares ${d.instructions()} instructions, the call needs about ${s.instructions()}`);
  }
  if (d.diskReadBytes() < s.diskReadBytes() || d.writeBytes() < s.writeBytes()) {
    throw new Error("cctp-burn: the transaction declares fewer read or write bytes than the call needs");
  }
  const keys = (list: xdr.LedgerKey[]) => new Set(list.map((k) => k.toXDR("base64")));
  const rw = keys(d.footprint().readWrite());
  const ro = keys(d.footprint().readOnly());
  for (const k of s.footprint().readWrite()) {
    if (!rw.has(k.toXDR("base64"))) throw new Error("cctp-burn: the footprint misses an entry the call writes");
  }
  for (const k of s.footprint().readOnly()) {
    const x = k.toXDR("base64");
    if (!ro.has(x) && !rw.has(x)) throw new Error("cctp-burn: the footprint misses an entry the call reads");
  }
  const declaredFee = BigInt(declared.resourceFee().toString());
  if (!atLeastWithin(declaredFee, minResourceFee)) {
    throw new Error(`cctp-burn: the declared resource fee ${declaredFee} is below what the call needs (${minResourceFee})`);
  }
  const ceiling = minResourceFee + CCTP_OUT_INCLUSION_HEADROOM;
  if (BigInt(inner.fee) > ceiling) throw new Error(`cctp-burn: inner fee ${inner.fee} exceeds what the call needs (${ceiling})`);

  // Rule 4, the part that needs the ledger: an allowance that lives a short while, from now.
  if (call.kind === "approve") {
    const latest = Number(sim.latestLedger);
    if (!(call.expirationLedger > latest) || call.expirationLedger > latest + policy.approveMaxLedgers) {
      throw new Error(`cctp-burn: the allowance must expire within ${policy.approveMaxLedgers} ledgers of now`);
    }
  }
}

/* --------------------------------------- the day budget -------------------------------------- */

export interface CctpBudgetVerdict {
  ok: boolean;
  reason?: string;
  /** Nothing reached the network: give back the transaction counts and the amount. Idempotent. */
  releaseAll?: () => Promise<void>;
  /** Included but FAILED: the fee was spent, the USDC never moved: give back the amount only. Idempotent. */
  releaseAmount?: () => Promise<void>;
}

const DAY_KEY_TTL_SECONDS = "172800";

function utcDay(now: number): string {
  return new Date(now).toISOString().slice(0, 10);
}

/** The three counters, namespaced by network so a testnet and a mainnet Worker never share one. */
export function cctpOutDayKeys(now: number, network: string, account: string): { txs: string; account: string; usdc: string } {
  const base = `cctpout:${network}:day:${utcDay(now)}`;
  return { txs: `${base}:txs`, account: `${base}:txs:${account}`, usdc: `${base}:usdc` };
}

type KvConn = { url: string; token: string };
type KvReply = { result?: unknown; error?: string };

async function kvMove(kv: KvConn, moves: Array<[string, bigint]>): Promise<bigint[]> {
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify(moves.flatMap(([key, delta]) => [["INCRBY", key, delta.toString()], ["EXPIRE", key, DAY_KEY_TTL_SECONDS]])),
  });
  if (!res.ok) throw new Error(`cctp budget store returned ${res.status}`);
  const replies = (await res.json()) as KvReply[];
  return moves.map((_, i) => {
    const r = replies[i * 2];
    if (!r || r.error) throw new Error(`cctp budget store error: ${r?.error}`);
    return BigInt(String(r.result));
  });
}

/* The per-isolate counters: the fallback where the budget is not meant to fail closed. */
let localDay = "";
const local = new Map<string, bigint>();

function localMove(moves: Array<[string, bigint]>, dayMarker: string): bigint[] {
  if (dayMarker !== localDay) {
    localDay = dayMarker;
    local.clear();
  }
  return moves.map(([key, delta]) => {
    const next = (local.get(key) ?? 0n) + delta;
    local.set(key, next);
    return next;
  });
}

/** Tests only: forget the per-isolate counters. */
export function __resetCctpOutBudgetForTests(): void {
  localDay = "";
  local.clear();
}

/**
 * Reserve one sponsored transaction for `account` today, and `amountStroops` of the day's burned
 * USDC (0 for an allowance, which moves nothing). On `ok: false` nothing is reserved.
 */
export async function reserveCctpOutBudget(
  policy: CctpOutPolicy,
  network: string,
  account: string,
  amountStroops: bigint,
  now = Date.now(),
): Promise<CctpBudgetVerdict> {
  const k = cctpOutDayKeys(now, network, account);
  const txMoves: Array<[string, bigint]> = [[k.txs, 1n], [k.account, 1n]];
  const amountMoves: Array<[string, bigint]> = amountStroops > 0n ? [[k.usdc, amountStroops]] : [];
  const kv = kvConfigFromEnv();
  let move: (moves: Array<[string, bigint]>) => Promise<bigint[]>;
  let totals: bigint[];
  const degrade = () => (moves: Array<[string, bigint]>) => Promise.resolve(localMove(moves, k.txs));
  if (!kv) {
    if (policy.failClosed) return { ok: false, reason: "the day's budget for transfers to Base is not configured, so none is sponsored (fail-closed)" };
    move = degrade();
    totals = await move([...txMoves, ...amountMoves]);
  } else {
    try {
      move = (moves) => kvMove(kv, moves);
      totals = await move([...txMoves, ...amountMoves]);
    } catch (e) {
      if (policy.failClosed) {
        return { ok: false, reason: `the day's budget for transfers to Base is unavailable, so none is sponsored (fail-closed): ${(e as Error).message}` };
      }
      console.warn(`[cctp-outbound] day budget unavailable, bounding per isolate: ${(e as Error).message}`);
      move = degrade();
      totals = await move([...txMoves, ...amountMoves]);
    }
  }

  let txsBack = false;
  let amountBack = false;
  const negate = (moves: Array<[string, bigint]>) => moves.map(([key, d]) => [key, -d] as [string, bigint]);
  const releaseAmount = async () => {
    if (amountBack || amountMoves.length === 0) return;
    amountBack = true;
    await move(negate(amountMoves)).catch(() => {});
  };
  const releaseAll = async () => {
    if (!txsBack) {
      txsBack = true;
      await move(negate(txMoves)).catch(() => {});
    }
    await releaseAmount();
  };

  const [dayTxs, accountTxs, dayUsdc] = totals;
  if (accountTxs! > BigInt(policy.maxDayTxsPerAccount)) {
    await releaseAll();
    return { ok: false, reason: `this account has used today's ${policy.maxDayTxsPerAccount} sponsored transactions for transfers to Base; try again tomorrow` };
  }
  if (dayTxs! > BigInt(policy.maxDayTxs)) {
    await releaseAll();
    return { ok: false, reason: "today's budget for sponsored transfers to Base is spent; try again tomorrow" };
  }
  if (dayUsdc !== undefined && dayUsdc > policy.maxDayStroops) {
    await releaseAll();
    return { ok: false, reason: `today's transfers to Base add up to the daily limit of ${stroopsToUsdc(policy.maxDayStroops)} USDC; try again tomorrow` };
  }
  return { ok: true, releaseAll, releaseAmount };
}

/* ------------------------------------------ the relay ---------------------------------------- */

export interface CctpBurnInput {
  /** The recipient-signed inner transaction (base64 XDR), assembled from its own simulation. */
  xdr: string;
  /** The account that sources and signs it: the recipient's own new Stellar account. */
  sourcePublicKey: string;
}

export interface CctpBurnResult {
  kind: "approve" | "burn";
  hash: string;
  /** True once the ledger included it successfully; false = accepted, outcome not yet seen (a 202). */
  confirmed: boolean;
  network: StellarNetwork;
  /** What the call names, in USDC: the allowance, or the amount burned (and minted on Base, less any fee). */
  amount: string;
  links: { stellar: string };
  approve?: { expirationLedger: number };
  burn?: {
    mintRecipient: string;
    destinationDomain: number;
    minFinalityThreshold: number;
    forwarded: boolean;
    maxFee: string;
    /** Where the Worker reports the attestation and the mint for this burn. */
    statusPath: string;
  };
}

const CCTP_OUT_POLL_MS = 1500;
const CCTP_OUT_MAX_POLLS = 40;

const defaultRpc = (url: string): RelayRpc => failoverRpc(url);

/**
 * POST /cctp-burn: fee-bump ONE recipient-signed allowance or burn, under the policy above.
 *
 * The day budget is reserved after every check has passed and goes back at most once: all of it
 * when nothing reached the network (a fault before the send, a send refused outright, ERROR,
 * TRY_AGAIN_LATER), only the amount when the ledger included the transaction and it FAILED (the fee
 * was spent, the USDC did not move), and none of it for an undecided submission, which may still
 * land. The burn's success here is the STELLAR half only: the claim screen reports a transfer done
 * once GET /cctp-burn/status has read Circle's attestation and seen the mint on Base.
 */
export async function relayCctpBurnHandler(
  config: SponsorConfig,
  signer: SponsorSigner,
  input: CctpBurnInput,
  deps: RelayDeps & {
    now?: number;
    /** Told a PLAIN burn's hash as soon as it may be on the network, before the wait: nobody but this sponsor's Worker mints it. Never throws. */
    onPlainBurnSent?: (hash: string) => Promise<void>;
  } = {},
): Promise<CctpBurnResult> {
  const network = config.network;
  const pins = cctpOutPins(network);
  const policy = cctpOutPolicyFromEnv(network);
  // Rule 1: the switch, checked here as well as in the route.
  if (!policy.enabled) throw new PublicRefusal("sending to Base is switched off on this network", "cctp-off");
  if (policy.onlyFor && !policy.onlyFor.has(input.sourcePublicKey)) {
    throw new PublicRefusal("sending to Base is not open to this account yet", "cctp-not-open");
  }

  const parsed = parseCctpOutInner(config, signer, policy, input.xdr, input.sourcePublicKey);
  const { inner, call } = parsed;
  const server = (deps.rpc ?? defaultRpc)(config.sorobanRpcUrl);
  const sim = await server.simulateTransaction(inner);
  checkCctpOutSimulation(parsed, sim, policy);

  const budget = await reserveCctpOutBudget(policy, network, inner.source, call.kind === "burn" ? call.amountStroops : 0n, deps.now ?? Date.now());
  if (!budget.ok) throw new PublicRefusal(budget.reason ?? "the day's budget for transfers to Base is spent", "cctp-budget");

  const label = `cctp-${call.kind}`;
  let included = false;
  try {
    const feeBump = TransactionBuilder.buildFeeBumpTransaction(config.sponsorAccountId, feeBumpBase(inner), inner, config.networkPassphrase);
    // One operation, 0 <= R <= fee - 100: the bid is 2 x (fee - R) + R, at most twice the inner fee.
    if (BigInt(feeBump.fee) > 2n * BigInt(inner.fee)) {
      throw new Error(`${label}: fee-bump bid ${feeBump.fee} exceeds twice the inner fee ${inner.fee}`);
    }
    const { hash, got } = await payAndSubmit(server, signer, feeBump, label, deps, {
      pollMs: CCTP_OUT_POLL_MS,
      maxPolls: CCTP_OUT_MAX_POLLS,
      reserve: 1,
      onSent: call.kind === "burn" && !call.forwarded ? deps.onPlainBurnSent : undefined,
    });
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) {
      included = true;
      await budget.releaseAmount!();
      throw new FailedOnLedgerError(`${label} tx FAILED`);
    }
    const confirmed = got.status === rpc.Api.GetTransactionStatus.SUCCESS;
    const result: CctpBurnResult = {
      kind: call.kind,
      hash,
      confirmed,
      network,
      amount: stroopsToUsdc(call.amountStroops),
      links: { stellar: `${pins.stellarExplorerTx}${hash}` },
    };
    if (call.kind === "approve") result.approve = { expirationLedger: call.expirationLedger };
    else {
      result.burn = {
        mintRecipient: call.mintRecipient,
        destinationDomain: CCTP_OUT_BASE_DOMAIN,
        minFinalityThreshold: CCTP_OUT_STANDARD_FINALITY,
        forwarded: call.forwarded,
        maxFee: stroopsToUsdc(call.maxFeeStroops),
        statusPath: `/cctp-burn/status?hash=${hash}`,
      };
    }
    return result;
  } catch (e) {
    if (!included && !isSubmitUnconfirmed(e)) await budget.releaseAll!();
    throw e;
  }
}

/* ------------------------------------ the burn's progress ------------------------------------ */

export interface ParsedBurnMessage {
  version: number;
  sourceDomain: number;
  destinationDomain: number;
  nonce: string;
  sender: Buffer;
  recipient: Buffer;
  destinationCaller: Buffer;
  minFinalityThreshold: number;
  finalityThresholdExecuted: number;
  bodyVersion: number;
  burnToken: Buffer;
  mintRecipient: Buffer;
  amount: bigint;
  messageSender: Buffer;
  maxFee: bigint;
  feeExecuted: bigint;
  expirationBlock: bigint;
  hookData: Buffer;
}

/** Parse a CCTP V2 burn message (hex, with or without 0x) at the offsets of [D8]. */
export function parseBurnMessage(hex: string): ParsedBurnMessage {
  const clean = hex.startsWith("0x") ? hex.slice(2) : hex;
  if (!/^[0-9a-fA-F]*$/.test(clean) || clean.length % 2 !== 0) throw new Error("the message is not hex");
  const m = Buffer.from(clean, "hex");
  if (m.length < 148 + 228) throw new Error(`the message is too short for a burn (${m.length} bytes)`);
  const b = m.subarray(148);
  const u256 = (buf: Buffer, at: number) => BigInt(`0x${buf.subarray(at, at + 32).toString("hex")}`);
  return {
    version: m.readUInt32BE(0),
    sourceDomain: m.readUInt32BE(4),
    destinationDomain: m.readUInt32BE(8),
    nonce: `0x${m.subarray(12, 44).toString("hex")}`,
    sender: m.subarray(44, 76),
    recipient: m.subarray(76, 108),
    destinationCaller: m.subarray(108, 140),
    minFinalityThreshold: m.readUInt32BE(140),
    finalityThresholdExecuted: m.readUInt32BE(144),
    bodyVersion: b.readUInt32BE(0),
    burnToken: b.subarray(4, 36),
    mintRecipient: b.subarray(36, 68),
    amount: u256(b, 68),
    messageSender: b.subarray(100, 132),
    maxFee: u256(b, 132),
    feeExecuted: u256(b, 164),
    expirationBlock: u256(b, 196),
    hookData: b.subarray(228),
  };
}

const NOT_A_BASE_BURN = "this transaction is not a Stellar to Base USDC burn";

/** Is this message a burn of Circle's USDC on Stellar, through the pinned TokenMessengerMinter, to Base? */
export function checkBurnMessage(m: ParsedBurnMessage, pins: CctpOutPins): void {
  const tmm = Buffer.from(StrKey.decodeContract(pins.tokenMessengerMinter));
  const sac = Buffer.from(StrKey.decodeContract(pins.usdcSac));
  const remote = evmAddressToBytes32(pins.base.tokenMessengerV2);
  if (
    m.version !== 1 ||
    m.sourceDomain !== CCTP_OUT_SOURCE_DOMAIN ||
    m.destinationDomain !== CCTP_OUT_BASE_DOMAIN ||
    !m.sender.equals(tmm) ||
    !m.recipient.equals(remote) ||
    m.bodyVersion !== 1 ||
    !m.burnToken.equals(sac) ||
    m.mintRecipient.subarray(0, 12).some((x) => x !== 0)
  ) {
    throw new PublicRefusal(NOT_A_BASE_BURN);
  }
}

export type CctpBurnState = "not-found" | "burn-failed" | "pending-attestation" | "attested" | "minted";

export interface CctpBurnStatus {
  network: StellarNetwork;
  burnTxHash: string;
  state: CctpBurnState;
  steps: { burned: boolean; attested: boolean; minted: boolean };
  links: { stellar: string; base: string | null };
  /** The burn message's amount, in USDC (six decimals). */
  amount?: string;
  maxFee?: string;
  feeExecuted?: string;
  /** What lands on Base once minted: amount less the fee Circle took. */
  received?: string;
  mintRecipient?: string;
  /** The Stellar account that burned (the message's messageSender, an ed25519 key). */
  burner?: string;
  forwarded?: boolean;
  forwardState?: string | null;
  mintTxHash?: string | null;
  /**
   * Who submitted the mint on Base: "forwarding-service" when Circle's forwardTxHash is the mint,
   * "worker" when it was this Worker's own receiveMessage (lib/cctp-base-mint.ts, read from its
   * record of the transaction it sent), "other" when somebody else's receiveMessage was (the browser,
   * a stranger), "unknown" when only the spent nonce says it happened.
   */
  mintedBy?: "forwarding-service" | "worker" | "other" | "unknown";
  delayReason?: string | null;
  /** Once attested: what anyone may submit to MessageTransmitterV2.receiveMessage on Base. */
  nonce?: string;
  message?: string;
  attestation?: string;
  messageTransmitterV2?: string;
  /**
   * What this Worker did about the mint of an attested PLAIN burn (lib/cctp-base-mint.ts). Absent when
   * the Worker does not mint (no CCTP_BASE_MINTER_KEY), for a forwarded burn, and before attestation.
   */
  workerMint?: WorkerMintView;
}

/** The Worker's own mint on Base, as GET /cctp-burn/status reports it. */
export interface WorkerMintView {
  /**
   *   minted     the Worker's receiveMessage landed (the answer's state is "minted", mintedBy "worker")
   *   submitted  sent to Base, not yet seen in a block (`txHash` is the transaction to watch)
   *   waiting    nothing was spent; a later read or the 15-minute sweep tries again (`reason` says why)
   *   declined   not this Worker's to mint, ever (`reason` says why); anyone may still submit it
   *   reverted   the Worker's transaction failed on Base
   */
  state: "minted" | "submitted" | "waiting" | "declined" | "reverted";
  txHash?: string;
  reason?: string;
}

export interface CctpStatusOptions {
  fetchImpl?: typeof fetch;
  irisUrl?: string;
  /** Base JSON-RPC for the usedNonces read; null skips it. Defaults to the pinned public endpoint (the Worker passes `baseRpcUrlFromEnv`). */
  baseRpcUrl?: string | null;
  /** The Stellar RPC, read only when Iris has not indexed the hash yet. Null skips it. */
  stellarRpc?: RelayRpc | null;
  /** Or its url, for a caller that holds no client (the Worker): `stellarRpc` wins when both are given. */
  stellarRpcUrl?: string | null;
}

/** The burn transaction hash as Iris wants it: 64 hex digits, lowercase, no 0x [L]. */
export function normalizeBurnHash(hash: string): string {
  const clean = hash.trim().replace(/^0x/i, "");
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) throw new PublicRefusal("hash must be a Stellar transaction hash (64 hex digits)");
  return clean.toLowerCase();
}

/**
 * The Base endpoint this Worker uses: CCTP_BASE_RPC_URL, else the pinned public one. The endpoints
 * behind it (CCTP_BASE_RPC_FALLBACK_URL, else lib/failover.ts BASE_FALLBACKS for a pinned one) are
 * registered here, so every read and every send of the mint goes on to the next one when Base's own
 * turns the Worker away, which it does most of the time (the measurement is in lib/failover.ts).
 */
export function baseRpcUrlFromEnv(network: StellarNetwork): string {
  const url = (process.env.CCTP_BASE_RPC_URL ?? "").trim() || cctpOutPins(network).base.rpcUrl;
  registerEndpoints(url, fallbacksFor(url, process.env.CCTP_BASE_RPC_FALLBACK_URL));
  return url;
}

/** The longest one Base endpoint is waited for in a read, the last one asked included. They answer in 10 to 300 ms. */
export const BASE_READ_TIMEOUT_MS = 4_000;

/**
 * The endpoint's words when it refused calls for its rate limit inside a 200, else null. Base's own
 * does: a batch that crosses its limit comes back with some calls served and the others as code
 * -32007, "25/second request limit reached" (lib/failover.ts has the count). A contract's revert text
 * is the node's answer and never read as this.
 */
export function rateLimitIn(body: string): string | null {
  if (!/limit|too many/i.test(body)) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    return null;
  }
  for (const row of Array.isArray(parsed) ? parsed : [parsed]) {
    const error = (row as { error?: { message?: unknown } | string } | null)?.error;
    const message = typeof error === "string" ? error : String(error?.message ?? "");
    if (/\brate[- ]?limit|\brequest limit|too many requests/i.test(message) && !/revert/i.test(message)) return message;
  }
  return null;
}

/** What every request to Base passes to failoverFetch: the bound, and a refusal inside a 200 read as one. */
export const askBase = (attemptTimeoutMs: number) => ({ attemptTimeoutMs, turnedAway: (body: string) => rateLimitIn(body) !== null });

/** A read of Base over JSON-RPC, past an endpoint that does not answer or turns the request away. */
const readBase = ((input: string | URL | Request, init?: RequestInit) => failoverFetch(input, init, askBase(BASE_READ_TIMEOUT_MS))) as typeof fetch;

const USED_NONCES_SELECTOR = Buffer.from(keccak_256(new TextEncoder().encode("usedNonces(bytes32)"))).subarray(0, 4).toString("hex");

/** MessageTransmitterV2.usedNonces(nonce) on Base: true once the mint happened, null when unreadable. */
export async function nonceUsedOnBase(rpcUrl: string, messageTransmitter: string, nonce: string, fetchImpl: typeof fetch = readBase): Promise<boolean | null> {
  const n = nonce.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(n) || /^0+$/.test(n)) return null;
  try {
    const res = await fetchImpl(rpcUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "eth_call", params: [{ to: messageTransmitter, data: `0x${USED_NONCES_SELECTOR}${n}` }, "latest"] }),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { result?: unknown };
    if (typeof j.result !== "string" || !/^0x[0-9a-fA-F]*$/.test(j.result)) return null;
    return BigInt(j.result === "0x" ? "0x0" : j.result) === 1n;
  } catch {
    return null;
  }
}

type IrisMessage = {
  message?: string;
  attestation?: string;
  status?: string;
  delayReason?: string | null;
  forwardState?: string | null;
  forwardTxHash?: string | null;
  destinationMintTxHash?: string | null;
};

/**
 * GET /cctp-burn/status: where a burn is, read from Circle (Iris), never assumed.
 *   not-found            Iris has not indexed the hash, and the Stellar RPC does not know it either
 *   burn-failed          the Stellar transaction was included and FAILED: nothing was burned
 *   pending-attestation  burned on Stellar; Circle has not signed the attestation yet
 *   attested             Circle signed it; the mint on Base has not been seen yet (message and
 *                        attestation are returned, so anyone may submit receiveMessage)
 *   minted               Circle reports the destination mint (destinationMintTxHash, or the
 *                        Forwarding Service's forwardTxHash once it landed), or
 *                        MessageTransmitterV2.usedNonces says the nonce is spent (then the Base
 *                        transaction hash may be unknown)
 */
export async function readCctpBurnStatus(network: StellarNetwork, burnTxHash: string, opts: CctpStatusOptions = {}): Promise<CctpBurnStatus> {
  const pins = cctpOutPins(network);
  const hash = normalizeBurnHash(burnTxHash);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const iris = (opts.irisUrl ?? pins.irisUrl).replace(/\/+$/, "");
  const status: CctpBurnStatus = {
    network,
    burnTxHash: hash,
    state: "not-found",
    steps: { burned: false, attested: false, minted: false },
    links: { stellar: `${pins.stellarExplorerTx}${hash}`, base: null },
  };

  const res = await fetchImpl(`${iris}/v2/messages/${CCTP_OUT_SOURCE_DOMAIN}?transactionHash=${hash}`);
  if (res.status === 404) {
    const stellar = opts.stellarRpc ?? (opts.stellarRpcUrl ? defaultRpc(opts.stellarRpcUrl) : null);
    if (stellar) {
      const got = await stellar.getTransaction(hash).catch(() => null);
      if (got?.status === rpc.Api.GetTransactionStatus.FAILED) status.state = "burn-failed";
      else if (got?.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        status.state = "pending-attestation";
        status.steps.burned = true;
      }
    }
    return status;
  }
  if (!res.ok) throw new Error(`iris returned ${res.status}`);
  const body = (await res.json()) as { messages?: IrisMessage[] };
  const messages = Array.isArray(body.messages) ? body.messages : [];
  if (messages.length === 0) return status;
  if (messages.length > 1) throw new PublicRefusal(NOT_A_BASE_BURN);
  const msg = messages[0]!;

  status.steps.burned = true;
  status.state = "pending-attestation";
  status.delayReason = msg.delayReason ?? null;
  const attested = msg.status === "complete" && typeof msg.attestation === "string" && /^0x[0-9a-fA-F]{130,}$/.test(msg.attestation);
  if (typeof msg.message !== "string" || !/^0x[0-9a-fA-F]+$/.test(msg.message) || msg.message.length <= 2) return status;

  const parsed = parseBurnMessage(msg.message);
  checkBurnMessage(parsed, pins);
  status.amount = microToUsdc(parsed.amount);
  status.maxFee = microToUsdc(parsed.maxFee);
  status.mintRecipient = `0x${parsed.mintRecipient.subarray(12).toString("hex")}`;
  status.burner = parsed.messageSender.length === 32 ? StrKey.encodeEd25519PublicKey(parsed.messageSender) : undefined;
  status.forwarded = parsed.hookData.toString("hex") === CCTP_FORWARD_HOOK_HEX;
  status.forwardState = msg.forwardState ?? null;
  if (!attested) return status;

  status.state = "attested";
  status.steps.attested = true;
  status.feeExecuted = microToUsdc(parsed.feeExecuted);
  status.received = microToUsdc(parsed.amount - parsed.feeExecuted);
  status.nonce = parsed.nonce;
  status.message = msg.message;
  status.attestation = msg.attestation!;
  status.messageTransmitterV2 = pins.base.messageTransmitterV2;

  /* The mint is what Circle OBSERVED on Base (destinationMintTxHash), or, for a forwarded burn, the
   * Forwarding Service's own transaction once its state says it landed. The sandbox reported
   * forwardState CONFIRMED for a Stellar to Base burn on 2026-12-11 and COMPLETE for earlier Stellar
   * to Arbitrum ones, with forwardTxHash equal to destinationMintTxHash in both [L]. */
  const txHash = (v: unknown): string | null => (typeof v === "string" && /^0x[0-9a-fA-F]{64}$/.test(v) ? v.toLowerCase() : null);
  const forwardTx = txHash(msg.forwardTxHash);
  const landed = msg.forwardState === "COMPLETE" || msg.forwardState === "CONFIRMED";
  const mintTx = txHash(msg.destinationMintTxHash) ?? (landed ? forwardTx : null);
  if (mintTx) {
    status.state = "minted";
    status.steps.minted = true;
    status.mintTxHash = mintTx;
    status.mintedBy = forwardTx === mintTx ? "forwarding-service" : "other";
    status.links.base = `${pins.base.explorerTx}${mintTx}`;
    return status;
  }
  const rpcUrl = opts.baseRpcUrl === undefined ? pins.base.rpcUrl : opts.baseRpcUrl;
  if (rpcUrl) {
    const used = await nonceUsedOnBase(rpcUrl, pins.base.messageTransmitterV2, parsed.nonce, opts.fetchImpl);
    if (used === true) {
      status.state = "minted";
      status.steps.minted = true;
      status.mintTxHash = null;
      status.mintedBy = "unknown";
    }
  }
  return status;
}

/* ------------------------------------------- the quote --------------------------------------- */

export interface CctpBurnQuote {
  network: StellarNetwork;
  route: { sourceDomain: number; destinationDomain: number; minFinalityThreshold: number; destination: string };
  /** Circle's protocol fee for a Standard transfer, in basis points of the amount (0 on this route today). */
  standardFeeBps: number;
  /** Circle's Forwarding Service fee, in USDC, when the route is quoted with forwarding. */
  forwardFee: { low: string; med: string; high: string } | null;
  /** max_fee for deposit_for_burn_with_hook, in Stellar base units (7 decimals): Circle's `med`. */
  suggestedMaxFeeStroops: string | null;
  /** True when that suggestion is inside this Worker's policy (else burn plainly and mint on Base). */
  forwardAllowed: boolean;
  /**
   * True when this Worker will submit the mint on Base itself for a PLAIN burn (fee 0): its minter key
   * is set, its Base gas balance covers a few mints and today's mint caps are not spent
   * (lib/cctp-base-mint.ts `workerMintsAvailable`). The claim screen offers a plain burn only when
   * `forwardAllowed` is false and this is true.
   */
  workerMints: boolean;
  limits: { minUsdc: string; maxUsdc: string; maxForwardFeeUsdc: string };
  contracts: { tokenMessengerMinter: string; usdcSac: string; messageTransmitterV2: string };
  forwardHook: string;
}

type FeeRow = { finalityThreshold?: number; minimumFee?: number; forwardFee?: { low?: number; med?: number; high?: number } };

/**
 * GET /cctp-burn/quote: Circle's fee for the Stellar to Base route, read from its fee API [D5].
 * `workerMints` is asked of the caller (the Worker passes lib/cctp-base-mint.ts
 * `workerMintsAvailable`), alongside the fee read; without it, or when it fails, the answer is false.
 */
export async function cctpBurnQuote(
  network: StellarNetwork,
  opts: { fetchImpl?: typeof fetch; irisUrl?: string; workerMints?: () => Promise<boolean> } = {},
): Promise<CctpBurnQuote> {
  const pins = cctpOutPins(network);
  const policy = cctpOutPolicyFromEnv(network);
  const fetchImpl = opts.fetchImpl ?? fetch;
  const iris = (opts.irisUrl ?? pins.irisUrl).replace(/\/+$/, "");
  const workerMintsRead = opts.workerMints ? opts.workerMints().then((v) => v === true, () => false) : Promise.resolve(false);
  const res = await fetchImpl(`${iris}/v2/burn/USDC/fees/${CCTP_OUT_SOURCE_DOMAIN}/${CCTP_OUT_BASE_DOMAIN}?forward=true`);
  if (!res.ok) throw new Error(`the fee API returned ${res.status}`);
  const rows = (await res.json()) as FeeRow[];
  const row = Array.isArray(rows) ? rows.find((r) => r.finalityThreshold === CCTP_OUT_STANDARD_FINALITY) : undefined;
  if (!row) throw new Error("the fee API does not quote a Standard transfer on this route");
  const micro = (v: unknown): bigint | null => (typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? BigInt(v) : null);
  const low = micro(row.forwardFee?.low);
  const med = micro(row.forwardFee?.med);
  const high = micro(row.forwardFee?.high);
  const forwardFee = low !== null && med !== null && high !== null ? { low: microToUsdc(low), med: microToUsdc(med), high: microToUsdc(high) } : null;
  const suggested = med !== null ? med * SIX_DECIMAL_UNIT : null;
  return {
    network,
    route: {
      sourceDomain: CCTP_OUT_SOURCE_DOMAIN,
      destinationDomain: CCTP_OUT_BASE_DOMAIN,
      minFinalityThreshold: CCTP_OUT_STANDARD_FINALITY,
      destination: pins.base.name,
    },
    standardFeeBps: typeof row.minimumFee === "number" && row.minimumFee >= 0 ? row.minimumFee : 0,
    forwardFee,
    suggestedMaxFeeStroops: suggested !== null ? suggested.toString() : null,
    forwardAllowed: suggested !== null && suggested > 0n && suggested <= policy.maxForwardFeeStroops,
    workerMints: await workerMintsRead,
    limits: {
      minUsdc: stroopsToUsdc(policy.minStroops),
      maxUsdc: stroopsToUsdc(policy.maxStroops),
      maxForwardFeeUsdc: stroopsToUsdc(policy.maxForwardFeeStroops),
    },
    contracts: { tokenMessengerMinter: pins.tokenMessengerMinter, usdcSac: pins.usdcSac, messageTransmitterV2: pins.base.messageTransmitterV2 },
    forwardHook: `0x${CCTP_FORWARD_HOOK_HEX}`,
  };
}
