/**
 * Landing a claim on Base (SOW 3 D3): the network half.
 *
 * Reads the sponsor's quote and the account's dollars, then runs the two Stellar calls Circle's CCTP
 * needs, each built, simulated, assembled and signed here with the recipient's own key and fee-bumped
 * by the sponsor (POST /cctp-burn): the allowance first, then the burn. After the burn the screen asks
 * the sponsor (GET /cctp-burn/status) for Circle's attestation and the mint on Base.
 *
 * A burn cannot be undone, so it is posted once and never again on a guess. When no answer comes, or
 * one that is not the sponsor's word (lib/sponsor-answer.ts), the burn may be on its way: what this
 * device signed is enough to find it on the ledger (findBurn), and the screen follows it from there.
 *
 * Every rule and every figure lives in lib/base-landing.ts; this file only moves bytes. Each network
 * step sits behind `LandingIo` so test:base-landing can play the sponsor, the RPC and Horizon.
 */
import { Operation, TransactionBuilder, rpc, type Transaction, type xdr } from "@stellar/stellar-sdk";
import type { Signer } from "./signer";
import { USDC_ISSUER, type NetworkConfig } from "./network";
import { failoverFetch } from "./failover";
import { failoverRpc } from "./failover-clients";
import { loadSubmitOutcome, type SubmitOutcome } from "./horizon";
import { readRelayReply } from "./lumendrop";
import { decidesNothing } from "./sponsor-answer";
import { signedFacts, type SignedFacts } from "./unconfirmed";
import {
  APPROVE_LEDGERS,
  APPROVE_METHOD,
  BASE_LANDING_PINS,
  BURN_METHOD,
  PLAIN_BURN_METHOD,
  approveArgs,
  burnArgs,
  parseQuote,
  parseRelayed,
  parseStatus,
  statusPathFor,
  usdToStroops,
  type BaseQuote,
  type BaseStatusView,
  type LandingPlan,
  type RelayedStep,
} from "./base-landing";

/** The inclusion fee the browser offers; the sponsor's fee bump pays it, and caps what it accepts. */
const INCLUSION_FEE = "2000000";
const POLL_MS = 2000;
const MAX_POLLS = 45;

export interface LandingIo {
  fetch: typeof fetch;
  rpc(net: NetworkConfig): Pick<rpc.Server, "getAccount" | "simulateTransaction" | "getLatestLedger" | "getTransaction">;
  /** What became of a transaction this device signed, by the ledger's own clock (lib/horizon.ts). */
  outcome(net: NetworkConfig, signed: SignedFacts): Promise<SubmitOutcome>;
  sleep(ms: number): Promise<void>;
}

/**
 * The real network. Both seams go through lib/failover.ts: a read of the RPC or of Horizon that gets
 * no answer moves to the second provider behind it, and a call that sends (the sponsor's relay is
 * not under either, so it is a plain fetch) is never sent twice.
 */
export const defaultIo: LandingIo = {
  fetch: (...a) => failoverFetch(...a),
  rpc: (net) => failoverRpc(net.rpcUrl),
  outcome: (net, s) => loadSubmitOutcome({ hashes: [s.innerHash], source: s.source, sequence: s.sequence, maxTime: s.maxTime }, net),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

const base = (url: string) => url.replace(/\/$/, "");

/** A refusal the sponsor worded for people (a 400 with `error`), or null. */
function sponsorWords(status: number, text: string): string | null {
  if (status !== 400) return null;
  try {
    const e = (JSON.parse(text) as { error?: unknown }).error;
    return typeof e === "string" && e.length > 0 && e.length < 300 ? e : null;
  } catch {
    return null;
  }
}

export class LandingError extends Error {
  constructor(
    message: string,
    /** "refused": the sponsor or the contract said no, nothing moved. "unknown": the outcome is not known yet. */
    readonly kind: "refused" | "unknown" | "failed",
  ) {
    super(message);
    this.name = "LandingError";
  }
}

export async function readQuote(sponsorUrl: string, io: LandingIo = defaultIo): Promise<BaseQuote> {
  const res = await io.fetch(`${base(sponsorUrl)}/cctp-burn/quote`, { headers: { accept: "application/json" } });
  const q = res.ok ? parseQuote(await res.json().catch(() => null)) : null;
  if (!q) throw new LandingError("Circle's fee could not be read right now. Nothing was sent; try again in a minute.", "refused");
  return q;
}

/** The account's dollars on the pinned issuer, in stroops. A missing account holds nothing. */
export async function readDollars(net: NetworkConfig, account: string, io: LandingIo = defaultIo): Promise<bigint> {
  const res = await io.fetch(`${base(net.horizonUrl)}/accounts/${account}`, { headers: { accept: "application/json" } });
  if (res.status === 404) return 0n;
  if (!res.ok) throw new LandingError("Your balance could not be read right now. Nothing was sent; try again in a minute.", "refused");
  const body = (await res.json()) as { balances?: { asset_code?: string; asset_issuer?: string; balance?: string }[] };
  const line = (body.balances ?? []).find((b) => b.asset_code === "USDC" && b.asset_issuer === USDC_ISSUER[net.id]);
  return line?.balance ? usdToStroops(line.balance) : 0n;
}

async function signedCall(
  net: NetworkConfig,
  signer: Signer,
  contract: string,
  fn: string,
  args: xdr.ScVal[],
  io: LandingIo,
): Promise<Transaction> {
  const server = io.rpc(net);
  const source = await server.getAccount(signer.publicKey());
  const raw = new TransactionBuilder(source, { fee: INCLUSION_FEE, networkPassphrase: net.passphrase })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(180)
    .build();
  const sim = await server.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(sim)) {
    throw new LandingError("This transfer cannot go through right now. Nothing was sent.", "refused");
  }
  const prepared = rpc.assembleTransaction(raw, sim).build();
  return signer.sign(prepared);
}

async function relay(net: NetworkConfig, sponsorUrl: string, tx: Transaction, source: string, kind: "approve" | "burn", io: LandingIo): Promise<RelayedStep> {
  const own = tx.hash().toString("hex");
  /** Handed over, and no answer says what became of it: the ledger knows it by the hash signed here. */
  const open: RelayedStep = { hash: own, confirmed: false, own: true };
  let status: number;
  let text: string;
  try {
    const res = await io.fetch(`${base(sponsorUrl)}/cctp-burn`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: tx.toXDR(), sourcePublicKey: source }),
    });
    status = res.status;
    text = await res.text();
  } catch {
    return open; // a connection that drops after the sponsor took the call looks like one that never left
  }
  const undecided = readRelayReply(status, text);
  if (undecided?.hash) return { hash: undecided.hash, confirmed: false, ...(kind === "burn" ? { statusPath: statusPathFor(undecided.hash) } : {}) };
  if (undecided || decidesNothing(status, text)) return open;
  if (status < 200 || status >= 300) {
    /* Refused, and then one look all the same: the browser may have sent this call before by itself
       and kept that answer from us (lib/lumendrop.ts, postDeposit). */
    const got = await io.rpc(net).getTransaction(own).catch(() => null);
    if (got?.status === rpc.Api.GetTransactionStatus.SUCCESS) return kind === "approve" ? { ...open, confirmed: true } : open;
    const said = sponsorWords(status, text);
    throw new LandingError(said ? `Not sent: ${said}.` : "Not sent: the service refused this transfer right now. Your money stays here.", "refused");
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* handled below */
  }
  const step = parseRelayed(body, kind);
  if (!step) return open; // a 200 that is not the sponsor's (a proxy's page)
  if (kind === "burn" && !step.statusPath) step.statusPath = statusPathFor(step.hash);
  return step;
}

const HEX64 = /^[0-9a-f]{64}$/i;

/** A burn looked up by what this device signed: where it landed, that it never will, or still open. */
export type FoundBurn = { state: "landed"; burnHash: string } | { state: "failed" } | { state: "open" };

/**
 * Ask the ledger about a burn no answer named. Circle knows a burn by the hash of the sponsor's
 * envelope and not by the one signed here (asked on 2026-12-14: its API answers 404 to the inner
 * hash), and Horizon's record names both. "failed" is final: the ledger has it as failed, or its
 * time ran out without it (loadSubmitOutcome), so nothing left the account. Never throws.
 */
export async function findBurn(net: NetworkConfig, signed: SignedFacts, io: LandingIo = defaultIo): Promise<FoundBurn> {
  try {
    const res = await io.fetch(`${base(net.horizonUrl)}/transactions/${signed.innerHash}`, { headers: { accept: "application/json" } });
    if (res.ok) {
      const tx = (await res.json()) as { successful?: unknown; fee_bump_transaction?: { hash?: unknown } };
      if (tx.successful === false) return { state: "failed" };
      const paid = tx.fee_bump_transaction?.hash;
      if (tx.successful === true) return { state: "landed", burnHash: (typeof paid === "string" && HEX64.test(paid) ? paid : signed.innerHash).toLowerCase() };
    }
    return { state: (await io.outcome(net, signed)) === "failed" ? "failed" : "open" };
  } catch {
    return { state: "open" };
  }
}

/** Wait until the ledger shows the transaction: SUCCESS returns, FAILED throws, silence throws "unknown". */
async function landed(net: NetworkConfig, hash: string, io: LandingIo): Promise<void> {
  const server = io.rpc(net);
  for (let i = 0; i < MAX_POLLS; i++) {
    const got = await server.getTransaction(hash).catch(() => null);
    if (got?.status === rpc.Api.GetTransactionStatus.SUCCESS) return;
    if (got?.status === rpc.Api.GetTransactionStatus.FAILED) {
      throw new LandingError("The network turned this step down. Nothing left your account.", "failed");
    }
    await io.sleep(POLL_MS);
  }
  throw new LandingError("This step has not shown up yet. Check again in a minute.", "unknown");
}

export interface SendToBaseOptions {
  net: NetworkConfig;
  sponsorUrl: string;
  signer: Signer;
  /** A checksummed Base address from parseBaseAddress. */
  address: string;
  plan: Extract<LandingPlan, { ok: true }>;
  /** Called as each phase starts, so the screen can say what is happening. */
  onPhase?: (phase: "approving" | "sending") => void;
  /** Called with the signed burn's facts BEFORE it is sent. Keep them: a page that closes mid-request finds the burn by them. */
  onSigned?: (signed: SignedFacts) => void;
  io?: LandingIo;
}

export interface SentToBase {
  /** What this device signed for the burn. */
  signed: SignedFacts;
  /** The burn's hash as Circle knows it; null when no answer named it, and findBurn has to. */
  burnHash: string | null;
  statusPath: string | null;
}

/**
 * Approve, then burn. Returns the burn's hash and where its status is read, or what it was signed
 * with when nobody named it. Throws only when nothing was burned.
 *
 * The allowance is idempotent (a second approve replaces the first), so a failure before the burn is
 * safe to retry. The burn is not: it is posted once, and anything after it is read, never redone.
 */
export async function sendToBase(o: SendToBaseOptions): Promise<SentToBase> {
  const io = o.io ?? defaultIo;
  const pins = BASE_LANDING_PINS[o.net.id];
  const source = o.signer.publicKey();

  o.onPhase?.("approving");
  const latest = (await io.rpc(o.net).getLatestLedger()).sequence;
  const approveTx = await signedCall(o.net, o.signer, pins.usdcSac, APPROVE_METHOD, approveArgs(source, pins, o.plan.burnStroops, latest + APPROVE_LEDGERS), io);
  const approved = await relay(o.net, o.sponsorUrl, approveTx, source, "approve", io);
  if (!approved.confirmed) await landed(o.net, approved.hash, io);

  o.onPhase?.("sending");
  const burnTx = await signedCall(
    o.net,
    o.signer,
    pins.tokenMessengerMinter,
    o.plan.forwarded ? BURN_METHOD : PLAIN_BURN_METHOD,
    burnArgs(source, pins, o.plan.burnStroops, o.address, o.plan.feeStroops, o.plan.forwarded),
    io,
  );
  const signed = signedFacts(burnTx);
  o.onSigned?.(signed);
  const burned = await relay(o.net, o.sponsorUrl, burnTx, source, "burn", io);
  if (burned.own) return { signed, burnHash: null, statusPath: null };
  return { signed, burnHash: burned.hash, statusPath: burned.statusPath ?? statusPathFor(burned.hash) };
}

/** GET /cctp-burn/status for a burn: Circle's attestation and the mint on Base. */
export async function readLandingStatus(sponsorUrl: string, statusPath: string, io: LandingIo = defaultIo): Promise<BaseStatusView> {
  const res = await io.fetch(`${base(sponsorUrl)}${statusPath}`, { headers: { accept: "application/json" } });
  const view = res.ok ? parseStatus(await res.json().catch(() => null)) : null;
  if (!view) throw new LandingError("The transfer's progress could not be read right now.", "unknown");
  return view;
}
