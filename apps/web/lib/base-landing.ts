/**
 * Landing a claim on Base (SOW 3 D3): the half that needs no network.
 *
 * After a claim the recipient may move the dollars to an address they name on Base. The move is
 * Circle's CCTP V2. The recipient's new account first approves Circle's TokenMessengerMinter for the
 * amount, then burns it with `deposit_for_burn_with_hook`, naming the Base address and Circle's
 * Forwarding Service hook. Circle attests the burn and its Forwarding Service mints the amount, less
 * its fee, on Base. When Circle's forwarding is not on offer, the burn is a plain `deposit_for_burn`
 * with no fee and the sponsor Worker submits the mint on Base itself (`workerMints` in its quote).
 * The sponsor fee-bumps both Stellar calls (POST /cctp-burn) and the recipient needs no ETH on Base,
 * so the recipient pays no network fee on either side.
 *
 * This module decides what can be decided offline:
 *  - the pins, checked against the sponsor's own by test:base-landing;
 *  - the Base address rules, the same ones the sponsor refuses on (lib/cctp-outbound.ts
 *    checkMintRecipient);
 *  - the amounts the screen shows BEFORE anything is signed: what leaves, Circle's fee at most,
 *    what arrives at least, and what stays here;
 *  - the contract arguments;
 *  - a strict reading of the sponsor's quote and status answers;
 *  - the record that lets a reload find a transfer already under way.
 * lib/base-landing-net.ts does the calls and components/claim/BaseLanding.tsx draws the screen.
 */
import { Buffer } from "buffer";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { getAddress, isAddress } from "viem";
import type { NetworkConfig, NetworkId } from "./network";
import type { SignedFacts } from "./unconfirmed";

/* ------------------------------------------- pins ------------------------------------------- */

export interface BaseLandingPins {
  /** Circle's TokenMessengerMinter on Stellar: the approve's spender and the burn's contract. */
  tokenMessengerMinter: string;
  /** Circle's USDC contract on Stellar: the approve's contract and the burn token. */
  usdcSac: string;
  baseName: string;
  baseChainId: number;
  baseExplorerTx: string;
  stellarExplorerTx: string;
  /** Circle's own contracts on Base, lowercase. Money minted to one of them is stranded. */
  baseCircleContracts: readonly string[];
}

export const BASE_LANDING_PINS: Record<NetworkId, BaseLandingPins> = {
  testnet: {
    tokenMessengerMinter: "CDNG7HXAPBWICI2E3AUBP3YZWZELJLYSB6F5CC7WLDTLTHVM74SLRTHP",
    usdcSac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    baseName: "Base Sepolia",
    baseChainId: 84532,
    baseExplorerTx: "https://sepolia.basescan.org/tx/",
    stellarExplorerTx: "https://stellar.expert/explorer/testnet/tx/",
    baseCircleContracts: [
      "0x8fe6b999dc680ccfdd5bf7eb0974218be2542daa",
      "0xe737e5cebeeba77efe34d4aa090756590b1ce275",
      "0xb43db544e2c27092c107639ad201b3defabcf192",
      "0x036cbd53842c5426634e7929541ec2318f3dcf7e",
    ],
  },
  public: {
    tokenMessengerMinter: "CAE2G5Z77UP7GYPYGFOWFGW7C7J6I4YP2AFGSADRKQY62SYUFLPNFTXL",
    usdcSac: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    baseName: "Base",
    baseChainId: 8453,
    baseExplorerTx: "https://basescan.org/tx/",
    stellarExplorerTx: "https://stellar.expert/explorer/public/tx/",
    baseCircleContracts: [
      "0x28b5a0e9c621a5badaa536219b3a228c8168cf5d",
      "0x81d40f21f12a8f0e3252bccb954d722d4c464b64",
      "0xfd78ee919681417d192449715b2594ab58f5d002",
      "0x833589fcd6edb6e08f4c7c32d4f71b54bda02913",
    ],
  },
};

/** CCTP domain of Base. Base is the only destination the sponsor relays. */
export const BASE_DOMAIN = 6;
/** A Standard transfer: the only finality the sponsor relays, and the one with no protocol fee today. */
export const STANDARD_FINALITY = 2000;
/** Circle's Forwarding Service hook ("cctp-forward", right-padded to 32 bytes). */
export const FORWARD_HOOK_HEX = "636374702d666f72776172640000000000000000000000000000000000000000";
export const APPROVE_METHOD = "approve";
/** The burn when Circle's Forwarding Service mints on Base (and takes its fee out of the mint). */
export const BURN_METHOD = "deposit_for_burn_with_hook";
/** The burn when the sponsor Worker mints on Base: no hook and max_fee 0. */
export const PLAIN_BURN_METHOD = "deposit_for_burn";
/** How long the allowance lives, in ledgers (about 17 minutes). The sponsor accepts at most 1,000. */
export const APPROVE_LEDGERS = 200;
/** Stellar's USDC has 7 decimals and Base's has 6, so a burn is a whole number of tens of stroops. */
export const SIX_DECIMAL_UNIT = 10n;

/**
 * Whether the screen offers Base at all. NEXT_PUBLIC_BASE_LANDING "1" turns it on and "0" off;
 * unset, it is on for practice money and off for real money (SOW 3: behind a switch on mainnet). The
 * sponsor has its own switch (CCTP_BURN_ENABLED), so a build that shows the option still cannot move
 * real money until the mainnet Worker allows it.
 */
export function baseLandingEnabled(net: Pick<NetworkConfig, "isMainnet">, flag: string | undefined = process.env.NEXT_PUBLIC_BASE_LANDING): boolean {
  if (flag === "1") return true;
  if (flag === "0") return false;
  return !net.isMainnet;
}

/* ------------------------------------------ amounts ------------------------------------------ */

/** "12.3456789" (7 decimals at most) to stroops. Throws on anything else. */
export function usdToStroops(dec: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(dec.trim());
  if (!m) throw new Error(`not a dollar amount: ${dec}`);
  return BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0") || "0");
}

export function floorToSix(stroops: bigint): bigint {
  return stroops - (stroops % SIX_DECIMAL_UNIT);
}

function ceilToSix(stroops: bigint): bigint {
  const r = stroops % SIX_DECIMAL_UNIT;
  return r === 0n ? stroops : stroops + (SIX_DECIMAL_UNIT - r);
}

/** Dollars and cents, rounded DOWN: for a figure the screen promises as "at least". */
export function centsDown(stroops: bigint): string {
  const cents = stroops / 100_000n;
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** Dollars and cents, rounded UP: for a figure the screen states as "at most". */
export function centsUp(stroops: bigint): string {
  const cents = (stroops + 99_999n) / 100_000n;
  return `$${cents / 100n}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** The sponsor's quote (GET /cctp-burn/quote), as this screen needs it. */
export interface BaseQuote {
  forwardAllowed: boolean;
  /** max_fee for the burn, in stroops: Circle's current forwarding fee. Null when Circle gave none. */
  maxFeeStroops: bigint | null;
  minStroops: bigint;
  maxStroops: bigint;
  maxForwardFeeStroops: bigint;
  /** The sponsor Worker can submit the mint on Base itself (a Base key with gas, inside its day caps). */
  workerMints: boolean;
}

export type LandingPlan =
  | {
      ok: true;
      /** True: Circle's Forwarding Service mints and takes `feeStroops`. False: the Worker mints, no fee. */
      forwarded: boolean;
      burnStroops: bigint;
      feeStroops: bigint;
      receivedStroops: bigint;
      keptStroops: bigint;
    }
  | { ok: false; code: "unavailable" | "empty" | "below-min" | "fee-too-high"; reason: string };

/**
 * What a transfer of this balance to Base would do, before anything is signed.
 *
 * Everything that can move goes, in whole six-decimal units and up to the sponsor's per-transfer
 * limit; any seventh-decimal dust (and anything over the limit) stays in this account. With Circle's
 * forwarding, Circle takes at most `max_fee` out of the minted amount, so the screen promises at
 * least `burn - fee` on Base. Without it the Worker mints and nothing is taken. With neither, nobody
 * would mint on Base for the recipient, so the option is simply not offered.
 */
export function planLanding(balanceStroops: bigint, q: BaseQuote): LandingPlan {
  const forwarded = q.forwardAllowed && q.maxFeeStroops !== null && q.maxFeeStroops > 0n;
  if (!forwarded && !q.workerMints) {
    return { ok: false, code: "unavailable", reason: "Sending to Base is not available right now. Your money stays here, safe." };
  }
  if (balanceStroops <= 0n) return { ok: false, code: "empty", reason: "There is nothing in this account to send." };
  let burn = floorToSix(balanceStroops);
  if (burn > q.maxStroops) burn = floorToSix(q.maxStroops);
  if (burn < q.minStroops) {
    return {
      ok: false,
      code: "below-min",
      reason: `Sending to Base starts at ${centsUp(q.minStroops)}. This account holds ${centsDown(balanceStroops)}.`,
    };
  }
  if (!forwarded) {
    return { ok: true, forwarded: false, burnStroops: burn, feeStroops: 0n, receivedStroops: burn, keptStroops: balanceStroops - burn };
  }
  const fee = ceilToSix(q.maxFeeStroops as bigint);
  if (fee > q.maxForwardFeeStroops || fee * 2n > burn) {
    return {
      ok: false,
      code: "fee-too-high",
      reason: `Circle's fee is ${centsUp(fee)} right now, too much of ${centsDown(burn)}. Your money stays here; try again later.`,
    };
  }
  return { ok: true, forwarded: true, burnStroops: burn, feeStroops: fee, receivedStroops: burn - fee, keptStroops: balanceStroops - burn };
}

/* ---------------------------------------- the address ---------------------------------------- */

export type BaseAddressCheck = { ok: true; address: `0x${string}` } | { ok: false; reason: string };

/**
 * A Base address the person typed or pasted, checked the way the sponsor will check it.
 *
 * Mixed case must carry a valid checksum (EIP-55): a typo in a checksummed address is caught here
 * instead of sending the money to an address nobody holds. The all-zero address, the reserved system
 * range and Circle's own contracts are refused, since money minted there is stranded.
 */
export function parseBaseAddress(raw: string, pins: BaseLandingPins): BaseAddressCheck {
  const s = raw.trim();
  if (!s) return { ok: false, reason: "Paste the address on Base you want the money sent to." };
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) {
    return { ok: false, reason: "That is not an address on Base. It starts with 0x, followed by 40 letters and numbers." };
  }
  if (!isAddress(s, { strict: true })) {
    return { ok: false, reason: "One character in that address is wrong. Copy it again from where you got it." };
  }
  const lower = s.toLowerCase();
  if (/^0x0{36}/.test(lower)) return { ok: false, reason: "That address cannot receive money." };
  if (pins.baseCircleContracts.includes(lower)) {
    return { ok: false, reason: "That is one of Circle's own addresses, not yours. Money sent there is lost." };
  }
  return { ok: true, address: getAddress(s) };
}

/** A 20-byte Base address left-padded to the 32 bytes CCTP's mint_recipient holds. */
export function mintRecipientBytes32(address: string): Uint8Array {
  const hex = address.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(hex)) throw new Error("not a 20-byte address");
  const out = new Uint8Array(32);
  for (let i = 0; i < 20; i++) out[12 + i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

/* ---------------------------------------- the calls ---------------------------------------- */

const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
const u32 = (v: number) => nativeToScVal(v, { type: "u32" });

/** approve(from, spender, amount, expiration_ledger) on Circle's USDC. */
export function approveArgs(source: string, pins: BaseLandingPins, amountStroops: bigint, expirationLedger: number): xdr.ScVal[] {
  return [new Address(source).toScVal(), new Address(pins.tokenMessengerMinter).toScVal(), i128(amountStroops), u32(expirationLedger)];
}

/**
 * deposit_for_burn(caller, amount, destination_domain, mint_recipient, burn_token,
 * destination_caller, max_fee, min_finality_threshold), plus hook_data for the forwarded burn.
 * destination_caller is zero so anyone may submit the mint (Circle's Forwarding Service, or the
 * Worker). The plain burn carries max_fee 0: nobody takes a fee out of it.
 */
export function burnArgs(
  source: string,
  pins: BaseLandingPins,
  amountStroops: bigint,
  recipient: string,
  maxFeeStroops: bigint,
  forwarded = true,
): xdr.ScVal[] {
  const args = [
    new Address(source).toScVal(),
    i128(amountStroops),
    u32(BASE_DOMAIN),
    xdr.ScVal.scvBytes(Buffer.from(mintRecipientBytes32(recipient))),
    new Address(pins.usdcSac).toScVal(),
    xdr.ScVal.scvBytes(Buffer.alloc(32)),
    i128(forwarded ? maxFeeStroops : 0n),
    u32(STANDARD_FINALITY),
  ];
  if (forwarded) args.push(xdr.ScVal.scvBytes(Buffer.from(FORWARD_HOOK_HEX, "hex")));
  return args;
}

/* ------------------------------------ the sponsor's answers ------------------------------------ */

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** GET /cctp-burn/quote, read strictly. Null for anything that is not a quote this screen can trust. */
export function parseQuote(body: unknown): BaseQuote | null {
  if (!isObj(body) || !isObj(body.limits) || typeof body.forwardAllowed !== "boolean") return null;
  try {
    const fee = body.suggestedMaxFeeStroops;
    const maxFeeStroops = fee === null || fee === undefined ? null : typeof fee === "string" && /^\d+$/.test(fee) ? BigInt(fee) : NaN;
    if (Number.isNaN(maxFeeStroops)) return null;
    const minUsdc = str(body.limits.minUsdc);
    const maxUsdc = str(body.limits.maxUsdc);
    const maxFee = str(body.limits.maxForwardFeeUsdc);
    if (!minUsdc || !maxUsdc || !maxFee) return null;
    return {
      forwardAllowed: body.forwardAllowed,
      maxFeeStroops: maxFeeStroops as bigint | null,
      minStroops: usdToStroops(minUsdc),
      maxStroops: usdToStroops(maxUsdc),
      maxForwardFeeStroops: usdToStroops(maxFee),
      workerMints: body.workerMints === true,
    };
  } catch {
    return null;
  }
}

export interface RelayedStep {
  hash: string;
  /** False when the sponsor accepted the call but had not seen it land (a 202), or gave no answer to go by. */
  confirmed: boolean;
  /** True when `hash` is this device's own: the ledger knows the call by it, Circle only by the sponsor's. */
  own?: boolean;
  /** For the burn: where the sponsor reports Circle's attestation and the mint on Base. */
  statusPath?: string;
}

/** POST /cctp-burn's success body (200), read strictly. */
export function parseRelayed(body: unknown, kind: "approve" | "burn"): RelayedStep | null {
  if (!isObj(body) || body.kind !== kind) return null;
  const hash = str(body.hash);
  if (!hash || !/^[0-9a-f]{64}$/i.test(hash)) return null;
  const out: RelayedStep = { hash: hash.toLowerCase(), confirmed: body.confirmed === true };
  if (kind === "burn") {
    const path = isObj(body.burn) ? str(body.burn.statusPath) : null;
    if (path && /^\/cctp-burn\/status\?/.test(path)) out.statusPath = path;
  }
  return out;
}

export type BaseStepName = "burned" | "attested" | "minted";

export interface BaseStatusView {
  state: "not-found" | "burn-failed" | "pending-attestation" | "attested" | "minted";
  steps: Record<BaseStepName, boolean>;
  stellarLink: string | null;
  baseLink: string | null;
  /** What landed on Base, in dollars (six decimals), once minted. */
  received: string | null;
}

const STATES = new Set(["not-found", "burn-failed", "pending-attestation", "attested", "minted"]);
const httpsLink = (v: unknown): string | null => {
  const s = str(v);
  return s && /^https:\/\/[^\s"'<>]+$/.test(s) ? s : null;
};

/** GET /cctp-burn/status, read strictly. A later step never shows done while an earlier one is not. */
export function parseStatus(body: unknown): BaseStatusView | null {
  if (!isObj(body) || !isObj(body.steps) || typeof body.state !== "string" || !STATES.has(body.state)) return null;
  const links = isObj(body.links) ? body.links : {};
  const burned = body.steps.burned === true;
  const attested = burned && body.steps.attested === true;
  const minted = attested && body.steps.minted === true;
  const received = str(body.received);
  return {
    state: body.state as BaseStatusView["state"],
    steps: { burned, attested, minted },
    stellarLink: httpsLink(links.stellar),
    baseLink: httpsLink(links.base),
    received: received && /^\d+(\.\d{1,7})?$/.test(received) ? received : null,
  };
}

/**
 * How long the screen keeps asking for the transaction on Base after the money has arrived. The
 * sponsor says "minted" as soon as Base itself shows the transfer's nonce spent, and Circle names the
 * transaction a little later (on 2026-12-11 its Forwarding Service minted 6 seconds after the burn,
 * and its API still said PENDING, with no hash, 1 second after that). A mint somebody else submitted
 * may never get a link from Circle, so the wait has an end.
 */
export const LINK_WAIT_MS = 5 * 60_000;

/**
 * Whether the screen reads the status again. Until the money has arrived: always, a failed burn
 * excepted. After it has: only while the link to the transaction on Base is still missing, and only
 * for LINK_WAIT_MS (`mintedForMs` is how long ago this screen first saw "minted").
 */
export function keepReading(s: Pick<BaseStatusView, "state" | "baseLink">, mintedForMs: number): boolean {
  if (s.state === "burn-failed") return false;
  if (s.state !== "minted") return true;
  return s.baseLink === null && mintedForMs < LINK_WAIT_MS;
}

/* ------------------------------------- the resume record ------------------------------------- */

/** What this device remembers about a transfer to Base, so a reload shows it instead of the form. */
export interface LandingRecord {
  v: 1;
  account: string;
  network: NetworkId;
  address: string;
  burnStroops: string;
  feeStroops: string;
  /** Circle's Forwarding Service mints (true) or the sponsor Worker does (false). */
  forwarded?: boolean;
  /** The burn's hash as Circle knows it: the sponsor's, once its answer or the ledger has named it. */
  burnHash?: string;
  statusPath?: string;
  /** What this device signed for the burn, kept before it is sent: the way to find it when no answer comes. */
  signed?: SignedFacts;
  at: number;
}

export const landingKey = (account: string): string => `lumenia:base-landing:${account}`;

const HEX64 = /^[0-9a-f]{64}$/;

function isSignedBurn(v: unknown, account: string): boolean {
  return (
    isObj(v) &&
    typeof v.innerHash === "string" &&
    HEX64.test(v.innerHash) &&
    v.source === account &&
    typeof v.sequence === "string" &&
    /^\d{1,20}$/.test(v.sequence) &&
    Number.isSafeInteger(v.maxTime) &&
    (v.maxTime as number) > 0
  );
}

export function parseLandingRecord(raw: string | null, account: string): LandingRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as unknown;
    if (!isObj(r) || r.v !== 1 || r.account !== account) return null;
    if ((r.network !== "testnet" && r.network !== "public") || typeof r.address !== "string" || typeof r.at !== "number") return null;
    if (typeof r.burnStroops !== "string" || typeof r.feeStroops !== "string") return null;
    if (r.forwarded !== undefined && typeof r.forwarded !== "boolean") return null;
    if (r.burnHash !== undefined && (typeof r.burnHash !== "string" || !HEX64.test(r.burnHash))) return null;
    if (r.statusPath !== undefined && (typeof r.statusPath !== "string" || !/^\/cctp-burn\/status\?/.test(r.statusPath))) return null;
    if (r.signed !== undefined && !isSignedBurn(r.signed, account)) return null;
    return r as unknown as LandingRecord;
  } catch {
    return null;
  }
}

/** Whether a record can be followed: it names the burn, or what this device signed for it. */
export const canFollow = (r: LandingRecord | null): r is LandingRecord => r !== null && ((r.burnHash !== undefined && r.statusPath !== undefined) || r.signed !== undefined);

/** The status path for a burn hash, when the sponsor's answer did not carry one. */
export const statusPathFor = (burnHash: string): string => `/cctp-burn/status?hash=${burnHash}`;
