/**
 * Landing a claim on Base (SOW 3 D3): the network half.
 *
 * Reads the sponsor's quote and the account's dollars, then runs the two Stellar calls Circle's CCTP
 * needs, each built, simulated, assembled and signed here with the recipient's own key and fee-bumped
 * by the sponsor (POST /cctp-burn): the allowance first, then the burn. After the burn the screen asks
 * the sponsor (GET /cctp-burn/status) for Circle's attestation and the mint on Base.
 *
 * Every rule and every figure lives in lib/base-landing.ts; this file only moves bytes. Each network
 * step sits behind `LandingIo` so test:base-landing can play the sponsor, the RPC and Horizon.
 */
import { Operation, TransactionBuilder, rpc, type Transaction, type xdr } from "@stellar/stellar-sdk";
import type { Signer } from "./signer";
import { USDC_ISSUER, type NetworkConfig } from "./network";
import { failoverFetch } from "./failover";
import { failoverRpc } from "./failover-clients";
import { readRelayReply } from "./lumendrop";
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

async function relay(sponsorUrl: string, tx: Transaction, source: string, kind: "approve" | "burn", io: LandingIo): Promise<RelayedStep> {
  const res = await io.fetch(`${base(sponsorUrl)}/cctp-burn`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ xdr: tx.toXDR(), sourcePublicKey: source }),
  });
  const text = await res.text();
  const undecided = readRelayReply(res.status, text);
  if (undecided) {
    if (!undecided.hash) throw new LandingError("The transfer was handed over but not confirmed yet. Check again in a minute.", "unknown");
    return { hash: undecided.hash, confirmed: false, ...(kind === "burn" ? { statusPath: statusPathFor(undecided.hash) } : {}) };
  }
  if (!res.ok) {
    const said = sponsorWords(res.status, text);
    throw new LandingError(said ? `Not sent: ${said}.` : "Not sent: the service refused this transfer right now. Your money stays here.", "refused");
  }
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* handled below */
  }
  const step = parseRelayed(body, kind);
  if (!step) throw new LandingError("The service gave an answer this page cannot read. Check again in a minute.", "unknown");
  if (kind === "burn" && !step.statusPath) step.statusPath = statusPathFor(step.hash);
  return step;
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
  io?: LandingIo;
}

/**
 * Approve, then burn. Returns the burn's hash and where its status is read.
 *
 * The allowance is idempotent (a second approve replaces the first), so a failure before the burn is
 * safe to retry. The burn is not: it is posted once, and anything after it is read, never redone.
 */
export async function sendToBase(o: SendToBaseOptions): Promise<{ burnHash: string; statusPath: string }> {
  const io = o.io ?? defaultIo;
  const pins = BASE_LANDING_PINS[o.net.id];
  const source = o.signer.publicKey();

  o.onPhase?.("approving");
  const latest = (await io.rpc(o.net).getLatestLedger()).sequence;
  const approveTx = await signedCall(o.net, o.signer, pins.usdcSac, APPROVE_METHOD, approveArgs(source, pins, o.plan.burnStroops, latest + APPROVE_LEDGERS), io);
  const approved = await relay(o.sponsorUrl, approveTx, source, "approve", io);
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
  const burned = await relay(o.sponsorUrl, burnTx, source, "burn", io);
  return { burnHash: burned.hash, statusPath: burned.statusPath ?? statusPathFor(burned.hash) };
}

/** GET /cctp-burn/status for a burn: Circle's attestation and the mint on Base. */
export async function readLandingStatus(sponsorUrl: string, statusPath: string, io: LandingIo = defaultIo): Promise<BaseStatusView> {
  const res = await io.fetch(`${base(sponsorUrl)}${statusPath}`, { headers: { accept: "application/json" } });
  const view = res.ok ? parseStatus(await res.json().catch(() => null)) : null;
  if (!view) throw new LandingError("The transfer's progress could not be read right now.", "unknown");
  return view;
}
