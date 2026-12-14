/**
 * THE STELLAR TO BASE PROOF (SOW 3 D3): one transfer of the builder's own money from a Stellar
 * account to an address on Base, through a deployed sponsor's PUBLIC routes, timed end to end.
 *
 * "Proven on Stellar testnet to Base Sepolia first, then with one $1.00 transfer of the builder's own
 * money on mainnet, inside the caps, with the burn-to-mint time measured. On mainnet the choice stays
 * behind a switch, off for pilot users until that proof is recorded."
 *
 * It does what the claim screen does (apps/web/lib/base-landing-net.ts), from a key file instead of
 * a browser: GET /health (the network asked, not halted), GET /cctp-burn/quote (Circle's fee, and who
 * mints on Base), then the allowance and the burn, each built, simulated, assembled and signed by the
 * account and fee-bumped by POST /cctp-burn, then GET /cctp-burn/status until the mint on Base is
 * seen. Every wait is timed against the clocks that matter: the burn's ledger close (Stellar), the
 * first poll that saw Circle's attestation and the mint, and the Base block that holds the mint.
 *
 * Nothing here holds a key: the caller passes `sign`. All I/O is injected, so test-cctp-proof.ts
 * plays the sponsor, the RPC and Base.
 */
import { Address, Operation, TransactionBuilder, nativeToScVal, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";
import type { StellarNetwork } from "./config.js";
import {
  CCTP_APPROVE_METHOD,
  CCTP_BURN_METHOD,
  CCTP_BURN_WITH_HOOK_METHOD,
  CCTP_FORWARD_HOOK_HEX,
  CCTP_OUT_BASE_DOMAIN,
  CCTP_OUT_STANDARD_FINALITY,
  checkMintRecipient,
  cctpOutPins,
  evmAddressToBytes32,
} from "./cctp-outbound.js";
import { closeSecondOf } from "./tx-time.js";

const INCLUSION_FEE = "2000000";
const APPROVE_LEDGERS = 200;

export interface ProofDeps {
  sponsorUrl: string;
  network: StellarNetwork;
  /** The account that holds the USDC and signs both calls. */
  source: string;
  sign(tx: Transaction): void | Promise<void>;
  rpc: Pick<rpc.Server, "getAccount" | "simulateTransaction" | "getLatestLedger" | "getTransaction">;
  fetch: typeof fetch;
  now(): number;
  sleep(ms: number): Promise<void>;
  log?(line: string): void;
}

export interface ProofInput {
  amountStroops: bigint;
  /** 0x address on Base (Base Sepolia on testnet). */
  recipient: string;
}

export interface ProofResult {
  network: StellarNetwork;
  sponsorUrl: string;
  mode: "forwarded" | "worker";
  amount: string;
  maxFee: string;
  recipient: string;
  approveHash: string;
  burnHash: string;
  /** The burn's ledger close, from the RPC (ISO). */
  burnClosedAt: string | null;
  /** When this run saw the burn confirmed, Circle's attestation, and the mint (ISO, local clock). */
  burnSeenAt: string;
  attestedSeenAt: string | null;
  mintedSeenAt: string | null;
  mintTxHash: string | null;
  mintedBy: string | null;
  received: string | null;
  /** The Base block that holds the mint (ISO), when it could be read. */
  baseBlockAt: string | null;
  links: { stellar: string; base: string | null };
}

export class ProofError extends Error {
  constructor(message: string, readonly step: string) {
    super(`${step}: ${message}`);
    this.name = "ProofError";
  }
}

const iso = (ms: number) => new Date(ms).toISOString();
const usdc = (stroops: bigint) => {
  const whole = stroops / 10_000_000n;
  return `${whole}.${(stroops % 10_000_000n).toString().padStart(7, "0")}`;
};
const stroopsOf = (dec: string): bigint => {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(dec.trim());
  if (!m) throw new Error(`not an amount: ${dec}`);
  return BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0") || "0");
};
const base = (u: string) => u.replace(/\/$/, "");

async function getJson(d: ProofDeps, path: string, step: string): Promise<Record<string, unknown>> {
  const res = await d.fetch(`${base(d.sponsorUrl)}${path}`, { headers: { accept: "application/json" } });
  const text = await res.text();
  if (!res.ok) throw new ProofError(`HTTP ${res.status}: ${text.slice(0, 200)}`, step);
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch {
    throw new ProofError("the answer is not JSON", step);
  }
}

/** Checks a transfer's figures before anything is signed, against the sponsor's own quote. */
export function planProof(
  amountStroops: bigint,
  quote: Record<string, unknown>,
): { mode: "forwarded" | "worker"; maxFeeStroops: bigint } {
  const limits = (quote.limits ?? {}) as Record<string, unknown>;
  const min = typeof limits.minUsdc === "string" ? stroopsOf(limits.minUsdc) : null;
  const max = typeof limits.maxUsdc === "string" ? stroopsOf(limits.maxUsdc) : null;
  if (min === null || max === null) throw new ProofError("the quote carries no limits", "quote");
  if (amountStroops % 10n !== 0n) throw new ProofError("the amount must be a whole number of six-decimal units", "plan");
  if (amountStroops < min || amountStroops > max) throw new ProofError(`the amount ${usdc(amountStroops)} is outside the sponsor's ${usdc(min)} to ${usdc(max)}`, "plan");
  const fee = typeof quote.suggestedMaxFeeStroops === "string" && /^\d+$/.test(quote.suggestedMaxFeeStroops) ? BigInt(quote.suggestedMaxFeeStroops) : null;
  if (quote.forwardAllowed === true && fee !== null && fee > 0n) {
    const rounded = fee % 10n === 0n ? fee : fee + (10n - (fee % 10n));
    if (rounded * 2n > amountStroops) throw new ProofError(`Circle's fee ${usdc(rounded)} is over half the amount`, "plan");
    return { mode: "forwarded", maxFeeStroops: rounded };
  }
  if (quote.workerMints === true) return { mode: "worker", maxFeeStroops: 0n };
  throw new ProofError("Circle's forwarding is not on offer and the Worker does not mint on Base", "plan");
}

async function signedCall(d: ProofDeps, contract: string, fn: string, args: xdr.ScVal[]): Promise<Transaction> {
  const source = await d.rpc.getAccount(d.source);
  const raw = new TransactionBuilder(source, { fee: INCLUSION_FEE, networkPassphrase: passphraseOf(d.network) })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(180)
    .build();
  const sim = await d.rpc.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(sim)) throw new ProofError(`simulation failed: ${String(sim.error).split("\n")[0]}`, fn);
  const tx = rpc.assembleTransaction(raw, sim).build();
  await d.sign(tx);
  return tx;
}

function passphraseOf(n: StellarNetwork): string {
  return n === "mainnet" ? "Public Global Stellar Network ; September 2015" : "Test SDF Network ; September 2015";
}

async function relay(d: ProofDeps, tx: Transaction, kind: "approve" | "burn"): Promise<string> {
  const res = await d.fetch(`${base(d.sponsorUrl)}/cctp-burn`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ xdr: tx.toXDR(), sourcePublicKey: d.source }),
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = JSON.parse(text) as Record<string, unknown>;
  } catch {
    /* handled below */
  }
  const hash = typeof body.hash === "string" && /^[0-9a-f]{64}$/i.test(body.hash) ? body.hash.toLowerCase() : null;
  if ((res.status === 200 || res.status === 202) && hash) return hash;
  throw new ProofError(`the sponsor answered HTTP ${res.status}: ${text.slice(0, 240)}`, `relay ${kind}`);
}

async function landed(d: ProofDeps, hash: string, step: string, timeoutMs: number): Promise<number | null> {
  const until = d.now() + timeoutMs;
  while (d.now() < until) {
    const got = (await d.rpc.getTransaction(hash).catch(() => null)) as { status?: string } | null;
    if (got?.status === "SUCCESS") {
      const closed = closeSecondOf(got);
      return closed === undefined ? null : closed * 1000;
    }
    if (got?.status === "FAILED") throw new ProofError(`the ledger turned it down (${hash})`, step);
    await d.sleep(1500);
  }
  throw new ProofError(`not seen on the ledger within ${Math.round(timeoutMs / 1000)} s (${hash})`, step);
}

/** The Base block time of a transaction, by JSON-RPC (null when it cannot be read). */
export async function baseBlockTime(rpcUrl: string, txHash: string, f: typeof fetch): Promise<number | null> {
  const call = async (method: string, params: unknown[]) => {
    const res = await f(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const body = (await res.json()) as { result?: Record<string, unknown> | null };
    return body.result ?? null;
  };
  try {
    const receipt = await call("eth_getTransactionReceipt", [txHash]);
    const block = typeof receipt?.blockNumber === "string" ? receipt.blockNumber : null;
    if (!block) return null;
    const b = await call("eth_getBlockByNumber", [block, false]);
    return typeof b?.timestamp === "string" ? Number.parseInt(b.timestamp, 16) * 1000 : null;
  } catch {
    return null;
  }
}

export async function runCctpProof(d: ProofDeps, input: ProofInput, opts: { pollMs?: number; timeoutMs?: number } = {}): Promise<ProofResult> {
  const log = d.log ?? (() => {});
  const pins = cctpOutPins(d.network);
  const recipientBytes = evmAddressToBytes32(input.recipient);
  const recipient = checkMintRecipient(recipientBytes, pins);

  const health = await getJson(d, "/health", "health");
  if (health.network !== d.network) throw new ProofError(`the sponsor serves ${String(health.network)}, not ${d.network}`, "health");
  const halt = health.halt as { halted?: unknown } | undefined;
  if (halt?.halted === true) throw new ProofError("the sponsor is halted", "health");

  const quote = await getJson(d, "/cctp-burn/quote", "quote");
  const plan = planProof(input.amountStroops, quote);
  log(`plan: ${usdc(input.amountStroops)} USDC to ${recipient} on ${pins.base.name}, ${plan.mode === "forwarded" ? `Circle forwards, max fee ${usdc(plan.maxFeeStroops)}` : "the Worker mints, no fee"}`);

  const me = new Address(d.source).toScVal();
  const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
  const u32 = (v: number) => nativeToScVal(v, { type: "u32" });

  const latest = (await d.rpc.getLatestLedger()).sequence;
  const approveTx = await signedCall(d, pins.usdcSac, CCTP_APPROVE_METHOD, [me, new Address(pins.tokenMessengerMinter).toScVal(), i128(input.amountStroops), u32(latest + APPROVE_LEDGERS)]);
  const approveHash = await relay(d, approveTx, "approve");
  await landed(d, approveHash, "approve", 90_000);
  log(`approve ${approveHash}`);

  const args = [
    me,
    i128(input.amountStroops),
    u32(CCTP_OUT_BASE_DOMAIN),
    xdr.ScVal.scvBytes(recipientBytes),
    new Address(pins.usdcSac).toScVal(),
    xdr.ScVal.scvBytes(Buffer.alloc(32)),
    i128(plan.maxFeeStroops),
    u32(CCTP_OUT_STANDARD_FINALITY),
  ];
  if (plan.mode === "forwarded") args.push(xdr.ScVal.scvBytes(Buffer.from(CCTP_FORWARD_HOOK_HEX, "hex")));
  const burnTx = await signedCall(d, pins.tokenMessengerMinter, plan.mode === "forwarded" ? CCTP_BURN_WITH_HOOK_METHOD : CCTP_BURN_METHOD, args);
  const burnHash = await relay(d, burnTx, "burn");
  const burnClosed = await landed(d, burnHash, "burn", 90_000);
  const burnSeen = d.now();
  log(`burn ${burnHash}`);

  const pollMs = opts.pollMs ?? 3000;
  const until = d.now() + (opts.timeoutMs ?? 30 * 60_000);
  let attestedSeen: number | null = null;
  let mintedSeen: number | null = null;
  let last: Record<string, unknown> = {};
  while (d.now() < until) {
    try {
      last = await getJson(d, `/cctp-burn/status?hash=${burnHash}`, "status");
    } catch {
      /* a missed read: ask again */
    }
    const steps = (last.steps ?? {}) as Record<string, unknown>;
    if (steps.attested === true && attestedSeen === null) {
      attestedSeen = d.now();
      log("attested");
    }
    if (last.state === "burn-failed") throw new ProofError("the sponsor reports the burn failed", "status");
    if (steps.minted === true) {
      mintedSeen = d.now();
      if (attestedSeen === null) attestedSeen = mintedSeen;
      log("minted");
      break;
    }
    await d.sleep(pollMs);
  }
  const mintTxHash = typeof last.mintTxHash === "string" ? last.mintTxHash : null;
  const baseAt = mintTxHash ? await baseBlockTime(pins.base.rpcUrl, mintTxHash, d.fetch) : null;
  const links = (last.links ?? {}) as Record<string, unknown>;
  return {
    network: d.network,
    sponsorUrl: d.sponsorUrl,
    mode: plan.mode,
    amount: usdc(input.amountStroops),
    maxFee: usdc(plan.maxFeeStroops),
    recipient,
    approveHash,
    burnHash,
    burnClosedAt: burnClosed === null ? null : iso(burnClosed),
    burnSeenAt: iso(burnSeen),
    attestedSeenAt: attestedSeen === null ? null : iso(attestedSeen),
    mintedSeenAt: mintedSeen === null ? null : iso(mintedSeen),
    mintTxHash,
    mintedBy: typeof last.mintedBy === "string" ? last.mintedBy : null,
    received: typeof last.received === "string" ? last.received : null,
    baseBlockAt: baseAt === null ? null : iso(baseAt),
    links: { stellar: `${pins.stellarExplorerTx}${burnHash}`, base: typeof links.base === "string" ? links.base : mintTxHash ? `${pins.base.explorerTx}${mintTxHash}` : null },
  };
}

const secs = (a: string | null, b: string | null) => (a && b ? `${((Date.parse(b) - Date.parse(a)) / 1000).toFixed(1)} s` : "n/a");

/** The evidence block for one run (markdown, no secrets). */
export function formatProof(r: ProofResult): string {
  const done = r.mintedSeenAt !== null;
  return [
    `### ${r.network} ${done ? "PASS" : "NOT MINTED YET"}: ${r.amount} USDC to ${r.recipient} (${r.mode === "forwarded" ? "Circle's Forwarding Service" : "minted by the Worker"})`,
    "",
    `| Step | Value |`,
    `|---|---|`,
    `| Sponsor | ${r.sponsorUrl} |`,
    `| Max fee | ${r.maxFee} USDC |`,
    `| Approve | ${r.approveHash} |`,
    `| Burn | [${r.burnHash}](${r.links.stellar}) |`,
    `| Burn ledger close | ${r.burnClosedAt ?? "n/a"} |`,
    `| Attestation first seen | ${r.attestedSeenAt ?? "n/a"} |`,
    `| Mint first seen | ${r.mintedSeenAt ?? "n/a"} |`,
    `| Mint on Base | ${r.mintTxHash ? (r.links.base ? `[${r.mintTxHash}](${r.links.base})` : r.mintTxHash) : "n/a"} (by ${r.mintedBy ?? "n/a"}) |`,
    `| Base block time | ${r.baseBlockAt ?? "n/a"} |`,
    `| Received on Base | ${r.received ?? "n/a"} USDC |`,
    `| Burn close to Base block | ${secs(r.burnClosedAt, r.baseBlockAt)} |`,
    `| Burn seen to mint seen (wall clock) | ${secs(r.burnSeenAt, r.mintedSeenAt)} |`,
    "",
  ].join("\n");
}
