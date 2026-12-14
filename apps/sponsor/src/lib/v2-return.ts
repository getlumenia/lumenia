/**
 * /v2-return and the building block of the sweep: send ONE expired, unclaimed v2 link back to the
 * account that funded it, with nobody's signature.
 *
 * LumenDrop 0.4.0 adds two entrypoints anyone may call once a link has expired, `return_drop` and
 * `return_pool` (contracts/lumen-drop/src/lib.rs). They take no authorization and can pay exactly
 * one address, the sender the escrow stored when the link was made, under the same single-use guard
 * as every other exit; they cannot be paused. So the caller chooses nothing but WHEN, and the
 * sponsor can be that caller without becoming a party to the money: it never signs for a user, it
 * never holds the USDC, and the only thing it can get wrong is the fee it pays.
 *
 * THE POLICY, which is separate from the claim, deposit and reclaim relays and widens none of them:
 *   - ONE call: `return_drop(link)` or `return_pool(link)` on the CURRENT escrow, built here from a
 *     link id and a kind. No transaction, envelope or argument of the caller's is ever submitted;
 *   - ONLY links this service relayed into the escrow (lib/return-index.ts), so the sponsor pays
 *     for returning what it carried, counted and capped, and nothing else;
 *   - NO authorization entry: a simulation that records one is refused, because the only account
 *     that could give it here is the sponsor;
 *   - the FEE is what the simulation says the invoke needs plus this module's own small inclusion
 *     bid, under an absolute ceiling;
 *   - a DAY BUDGET of returns of its own (MAX_DAY_RETURNS), on top of the day's sponsor fee budget
 *     every relay shares (lib/caps.ts), so returns can never use up the fees that claims need.
 *
 * WHAT IS DECIDED FROM THE LEDGER, NOT FROM AN ERROR CODE. Before anything is built the stored
 * record is read (`get_drop` / `get_pool`): missing, already settled, not yet expired or open and
 * due. A contract error number alone cannot say which contract raised it (the escrow's 3 is
 * "already claimed", the USDC contract's 3 is something else entirely), and reading a link as
 * settled when it is not would take it off the schedule with money still in it.
 *
 * WHAT A RETURN CAN LOOK LIKE AFTERWARDS (`ReturnOutcome`): returned, accepted but undecided,
 * included and failed, nothing to return, not due yet, not possible right now (the sender's
 * account cannot receive USDC, the entry needs a restore, the fee is over its ceiling), the
 * installed escrow has no return entrypoint yet (before 0.4.0), or the day's budget is spent.
 * Faults of the run itself (the RPC does not answer, the signer throws) are thrown, never turned
 * into a verdict on the link.
 */
import { Account, Contract, TransactionBuilder, rpc, scValToNative, xdr, type FeeBumpTransaction, type Transaction } from "@stellar/stellar-sdk";
import { FEE_BUDGET_REFUSAL, isPublicRefusal } from "./caps.js";
import type { ChannelManager } from "./channels.js";
import type { SponsorConfig } from "./config.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import {
  deferLink,
  isLinkHex,
  isReturnKind,
  lookupLink,
  retryLink,
  settleLink,
  unparkLink,
  ReturnIndexMissingError,
  type IndexedLink,
  type IndexScope,
  type ReturnKind,
} from "./return-index.js";
import type { SponsorSigner } from "./signer.js";
import { feeBumpBase, isRelayBusy, payAndSubmit, simErrorHead, type RelayDeps, type RelayRpc } from "./soroban-relay.js";
import { isSubmitUnconfirmed } from "./stellar.js";
import { failoverRpc } from "./failover.js";
import { storeFetch } from "./store-fetch.js";
import { closeSecondOf } from "./tx-time.js";

/** The one call this relay makes, per kind of link. */
export const RETURN_METHODS: Readonly<Record<ReturnKind, string>> = { drop: "return_drop", pool: "return_pool" };
/** The read that comes before it. */
const VIEW_METHODS: Readonly<Record<ReturnKind, string>> = { drop: "get_drop", pool: "get_pool" };

/**
 * The sponsor's own inclusion bid for a return, in stroops (0.01 XLM). Nobody is waiting at a
 * screen for a return, so the bid is a tenth of a claim's: in a calm ledger both pay the same
 * minimum, and under surge pricing a return waits for the next run instead of outbidding people.
 */
export const V2_RETURN_INCLUSION_FEE = 100_000;
/**
 * The most one return may bid in all, in stroops (0.5 XLM): the inclusion bid plus the resource fee
 * the simulation names. An ordinary return needs a few hundredths of an XLM; one that also restores
 * an archived entry needs more (the rent is in the simulated fee), and one above this is left to an
 * operator instead of being paid unseen.
 */
export const V2_RETURN_FEE_CAP = 5_000_000;
/** The transaction's timebound. Below the channel lease's lifetime, as the claim relay's is. */
const V2_RETURN_TIMEOUT_SECONDS = 60;
/** The confirm wait: 12 polls of 1.5 s. A return still unseen after it is reported as undecided. */
const V2_RETURN_POLL_MS = 1500;
const V2_RETURN_MAX_POLLS = 12;

/**
 * A link is looked at this many seconds after its expiry at the earliest, so the ledger's clock
 * (the close time of its latest ledger) has passed the expiry too and the first try is not wasted.
 */
export const RETURN_GRACE_SECONDS = 30;
/** How long a link waits after a return of it was sent and not seen to land, or landed as failed. */
export const RETURN_UNDECIDED_WAIT_SECONDS = 5 * 60;
/** How long a link waits after a return of it could not be made. */
export const RETURN_BLOCKED_WAIT_SECONDS = 6 * 60 * 60;
/** How many times a link may fail to return before it is parked: 20 tries, six hours apart, five days. */
export const RETURN_MAX_TRIES = 20;

/** What the escrow holds for a link, as its own read answers. */
export type LinkState =
  | { state: "missing" }
  /** A one-to-one link whose flag is set (claimed, taken back or returned), or a group link with nothing left. */
  | { state: "settled" }
  | { state: "open"; sender: string; amountStroops: bigint; expiry: number };

export type ReturnOutcome =
  /**
   * The money is back with the sender; `hash` is the transaction that carried it and `at` the second
   * its ledger closed, when the RPC named one. `earlier`: a return sent by an earlier look, seen to
   * have landed by this one, which sent nothing itself.
   */
  | { status: "returned"; hash: string; at?: number; earlier?: true }
  /** Accepted by the network and not seen to land inside the window. It may still land. */
  | { status: "unconfirmed"; hash: string }
  /** Included and failed on the ledger (somebody else settled the link first). The fee was paid. */
  | { status: "failed"; hash: string }
  /** Nothing to return: the link is unknown to the escrow, or already settled. */
  | { status: "nothing"; why: "not-found" | "settled" }
  /** Not expired yet; `dueAt` is the second it can first be looked at. */
  | { status: "not-due"; dueAt: number }
  /** A return cannot be made right now, for a reason about this link. */
  | { status: "blocked"; reason: string }
  /** The installed escrow has no return entrypoint (it is older than 0.4.0). */
  | { status: "unsupported" }
  /** The day's budget of returns, or of sponsor fees, is spent. */
  | { status: "budget"; reason: string }
  /** The network would not queue it. Nothing was sent. */
  | { status: "busy" };

/** The RPC seam the suites replace; the confirm-wait knobs are the relay module's own. */
export type ReturnDeps = RelayDeps & {
  /** The clock, in milliseconds. */
  now?: () => number;
};

const defaultRpc = (url: string): RelayRpc => failoverRpc(url);

/** The escrow answered a read with something that is not a record of this contract. */
class UnreadableRecordError extends Error {}

function bigintOf(v: unknown): bigint | null {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  return null;
}

/** A stored record as the contract's `get_drop` / `get_pool` returns it, checked field by field. */
function stateOf(kind: ReturnKind, native: unknown): LinkState {
  if (native === null || native === undefined) return { state: "missing" };
  if (typeof native !== "object") throw new UnreadableRecordError(`the escrow's ${VIEW_METHODS[kind]} answered a ${typeof native}`);
  const r = native as Record<string, unknown>;
  const expiry = bigintOf(r.expiry);
  if (typeof r.sender !== "string" || expiry === null || expiry < 0n || expiry > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new UnreadableRecordError(`the escrow's ${VIEW_METHODS[kind]} answered a record without a sender or an expiry`);
  }
  if (kind === "drop") {
    const amount = bigintOf(r.amount);
    if (amount === null || typeof r.claimed !== "boolean") throw new UnreadableRecordError("the escrow's get_drop answered a record without an amount or a flag");
    if (r.claimed) return { state: "settled" };
    return { state: "open", sender: r.sender, amountStroops: amount, expiry: Number(expiry) };
  }
  const remaining = bigintOf(r.remaining);
  if (remaining === null) throw new UnreadableRecordError("the escrow's get_pool answered a record without a remainder");
  if (remaining <= 0n) return { state: "settled" };
  return { state: "open", sender: r.sender, amountStroops: remaining, expiry: Number(expiry) };
}

/** The first line of a simulation's refusal, trimmed the way every relay trims it. */
function refusalOf(sim: rpc.Api.SimulateTransactionErrorResponse): string {
  return simErrorHead(sim.error);
}

/**
 * Read what the escrow holds for a link: a simulation of its own view, which costs nothing and
 * signs nothing. The envelope's source is the sponsor account at sequence 0, built locally: a
 * simulation never checks the sequence, so no account is fetched for a read.
 */
export async function readLinkState(server: RelayRpc, config: SponsorConfig, link: IndexedLink): Promise<LinkState> {
  if (!config.lumendropContract) throw new Error("v2 relayer not configured (LUMENDROP_CONTRACT unset)");
  const tx = new TransactionBuilder(new Account(config.sponsorAccountId, "0"), { fee: "100", networkPassphrase: config.networkPassphrase })
    .addOperation(new Contract(config.lumendropContract).call(VIEW_METHODS[link.kind], xdr.ScVal.scvBytes(Buffer.from(link.linkHex, "hex"))))
    .setTimeout(V2_RETURN_TIMEOUT_SECONDS)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new UnreadableRecordError(`the escrow did not answer the read: ${refusalOf(sim)}`);
  const retval = sim.result?.retval;
  if (!retval) throw new UnreadableRecordError("the escrow's read came back without a value");
  let native: unknown;
  try {
    native = scValToNative(retval);
  } catch (e) {
    throw new UnreadableRecordError(`the escrow's read did not decode: ${(e as Error).message}`);
  }
  return stateOf(link.kind, native);
}

/* ------------------------------------- the day budget ------------------------------------- */

export interface ReturnBudget {
  /** Largest number of return transactions the sponsor sends in one UTC day. */
  maxDayReturns: number;
  /** An unreadable counter refuses the return (true) or counts per isolate (false). */
  failClosed: boolean;
}

const DEFAULT_MAX_DAY_RETURNS = 500;
/**
 * Mainnet: sixty a day. A return bids at most V2_RETURN_FEE_CAP and is charged a few hundredths of
 * an XLM, so sixty of them stay a small part of the day's 15 XLM fee budget, which claims share.
 */
const MAINNET_DEFAULT_MAX_DAY_RETURNS = 60;
const DAY_KEY_TTL_SECONDS = "172800";

/** `MAX_DAY_RETURNS`, read at call time (the Worker hydrates process.env per request). */
export function returnBudgetFromEnv(network: string = process.env.STELLAR_NETWORK ?? "testnet"): ReturnBudget {
  const raw = process.env.MAX_DAY_RETURNS;
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  const fallback = network === "mainnet" ? MAINNET_DEFAULT_MAX_DAY_RETURNS : DEFAULT_MAX_DAY_RETURNS;
  return {
    maxDayReturns: Number.isInteger(n) && n > 0 ? n : fallback,
    failClosed: network === "mainnet" || process.env.CAPS_FAIL_CLOSED === "1",
  };
}

/** The day's counter of returns sent, per network. */
export function returnDayKey(now: number, network: string = process.env.STELLAR_NETWORK ?? "testnet"): string {
  return `returns:${network}:day:${new Date(now).toISOString().slice(0, 10)}`;
}

type KvConn = { url: string; token: string };

async function moveDay(kv: KvConn, key: string, delta: 1 | -1): Promise<number> {
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify([[delta > 0 ? "INCR" : "DECR", key], ["EXPIRE", key, DAY_KEY_TTL_SECONDS]]),
  });
  if (!res.ok) throw new Error(`return counter store returned ${res.status}`);
  const [moved] = (await res.json()) as Array<{ result?: unknown; error?: string }>;
  if (!moved || moved.error) throw new Error(`return counter store error: ${moved?.error ?? "no reply"}`);
  return Number(moved.result);
}

/* The per-isolate counter: the fallback where the budget is not meant to fail closed. */
let localDayKey = "";
let localDayCount = 0;

function moveLocalDay(key: string, delta: number): number {
  if (key !== localDayKey) {
    localDayKey = key;
    localDayCount = 0;
  }
  localDayCount += delta;
  return localDayCount;
}

/** Tests only: forget the per-isolate counter. */
export function __resetReturnBudgetForTests(): void {
  localDayKey = "";
  localDayCount = 0;
}

export interface ReturnBudgetVerdict {
  ok: boolean;
  reason?: string;
  /** Call this when the return definitely did not reach the network, to give the slot back. */
  release?: () => Promise<void>;
}

/**
 * Reserve one return for today. On `ok: false` nothing is reserved. A return that reached the
 * network keeps its slot whatever it did there: an included transaction paid its fee.
 */
export async function checkReturnBudget(budget: ReturnBudget, now = Date.now()): Promise<ReturnBudgetVerdict> {
  const key = returnDayKey(now);
  const kv = kvConfigFromEnv();
  let total: number;
  let giveBack: () => Promise<void>;
  const local = () => {
    total = moveLocalDay(key, 1);
    giveBack = async () => void moveLocalDay(key, -1);
  };
  if (!kv) {
    if (budget.failClosed) return { ok: false, reason: "the day's return counter is not configured, so no return is sent (fail-closed)" };
    local();
  } else {
    try {
      total = await moveDay(kv, key, 1);
      giveBack = async () => {
        await moveDay(kv, key, -1).catch(() => {});
      };
    } catch (e) {
      if (budget.failClosed) return { ok: false, reason: `the day's return counter is unavailable, so no return is sent (fail-closed): ${(e as Error).message}` };
      console.warn(`[v2-return] day counter unavailable, bounding returns per isolate: ${(e as Error).message}`);
      local();
    }
  }
  if (total! > budget.maxDayReturns) {
    await giveBack!();
    return { ok: false, reason: `today's budget of ${budget.maxDayReturns} returns is spent; the rest go back tomorrow` };
  }
  return { ok: true, release: giveBack! };
}

/* ------------------------------------- one return ------------------------------------- */

/** A decided return, with the ledger's second when there is one. */
const returnedBy = (hash: string, got: rpc.Api.GetTransactionResponse): { status: "returned"; hash: string; at?: number } => {
  const at = closeSecondOf(got);
  return at === undefined ? { status: "returned", hash } : { status: "returned", hash, at };
};

/** The escrow has no such function: the wasm installed there is older than 0.4.0. */
const MISSING_FUNCTION = /Error\(WasmVm, MissingValue\)/;
/** The escrow's own "not expired yet" (Error::NotExpired = 4): the ledger's clock is behind ours. */
const NOT_EXPIRED = /Error\(Contract, #4\)/;

/**
 * Send one link back, or say why not. Reads the stored record first, then builds, simulates,
 * bounds, charges, signs and sends one `return_*` call, sourced by a leased channel when the pool
 * is on (fee-bumped by the sponsor) and by the sponsor itself otherwise, exactly as the claim relay
 * sources its call. Throws only for a fault of the run (RPC, signer, configuration).
 *
 * `link.sent` is an earlier return of the link that was sent and not seen to land. When the escrow
 * reads as settled, that transaction is looked up: if the ledger holds it, it is what settled the
 * link, and the answer is `returned` with its hash instead of `nothing`.
 */
export async function relayReturn(
  config: SponsorConfig,
  signer: SponsorSigner,
  link: IndexedLink & { sent?: string | null },
  channels?: ChannelManager,
  deps: ReturnDeps = {},
): Promise<ReturnOutcome> {
  if (!config.lumendropContract) throw new Error("v2 relayer not configured (LUMENDROP_CONTRACT unset)");
  if (!isReturnKind(link.kind)) throw new Error("kind must be 'drop' or 'pool'");
  if (!isLinkHex(link.linkHex)) throw new Error("link must be 32 bytes of lowercase hex");
  const now = (deps.now ?? Date.now)();
  const server = (deps.rpc ?? defaultRpc)(config.sorobanRpcUrl);

  let state: LinkState;
  try {
    state = await readLinkState(server, config, link);
  } catch (e) {
    // A record that does not read is a fact about this link; an RPC that does not answer is not.
    if (e instanceof UnreadableRecordError) return { status: "blocked", reason: e.message };
    throw e;
  }
  if (state.state === "missing") return { status: "nothing", why: "not-found" };
  if (state.state === "settled") {
    if (link.sent) {
      const got = await server.getTransaction(link.sent);
      if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) return { ...returnedBy(link.sent, got), earlier: true };
    }
    return { status: "nothing", why: "settled" };
  }
  const dueAt = state.expiry + RETURN_GRACE_SECONDS;
  if (Math.floor(now / 1000) < dueAt) return { status: "not-due", dueAt };

  const lease = channels?.enabled ? await channels.lease() : null;
  /* As in the claim relay: a return whose outcome is undecided may still land inside its timebound
   * on this channel's sequence, so its lease is left to lapse instead of being freed for the next
   * transaction to collide with. */
  let keepLease = false;
  try {
    const source = await server.getAccount(lease ? lease.publicKey : config.sponsorAccountId);
    const tx = new TransactionBuilder(source, { fee: String(V2_RETURN_INCLUSION_FEE), networkPassphrase: config.networkPassphrase })
      .addOperation(new Contract(config.lumendropContract).call(RETURN_METHODS[link.kind], xdr.ScVal.scvBytes(Buffer.from(link.linkHex, "hex"))))
      .setTimeout(V2_RETURN_TIMEOUT_SECONDS)
      .build();

    const sim = await server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      const head = refusalOf(sim);
      if (MISSING_FUNCTION.test(head)) return { status: "unsupported" };
      if (NOT_EXPIRED.test(head)) return { status: "not-due", dueAt: Math.floor(now / 1000) + RETURN_GRACE_SECONDS };
      return { status: "blocked", reason: head };
    }
    /* A return takes no `require_auth`. An entry recorded here would be an authorization the
     * transaction's source has to give, and that source is the sponsor or its channel: refused
     * before anything is charged or signed, as the claim relay refuses the same shape. */
    if ((sim.result?.auth ?? []).length > 0) {
      return { status: "blocked", reason: "the return asks for an authorization, and a return needs none" };
    }
    // Before protocol 23 an archived entry needed its own restore first; the RPC still says so in rare cases.
    if (rpc.Api.isSimulationRestore(sim)) {
      return { status: "blocked", reason: "an entry of this link is archived and needs a restore before it can be returned" };
    }
    const resourceFee = Number.parseInt(sim.minResourceFee, 10);
    // `x > NaN` is false: a simulation that names no numeric resource fee must refuse, not fail open.
    if (!Number.isFinite(resourceFee) || resourceFee < 0) return { status: "blocked", reason: "the simulation named no resource fee" };
    const prepared = rpc.assembleTransaction(tx, sim).build();
    const bid = Number.parseInt(prepared.fee, 10);
    // The fee is the simulation's figure plus this module's own inclusion bid, and never more.
    if (!Number.isFinite(bid) || bid > resourceFee + V2_RETURN_INCLUSION_FEE) {
      return { status: "blocked", reason: `the assembled fee ${prepared.fee} is above what the simulation named (${resourceFee} + ${V2_RETURN_INCLUSION_FEE})` };
    }

    let submitTx: Transaction | FeeBumpTransaction;
    if (lease) {
      // The channel lends its sequence and signs the inner (a local signature, nothing is sent); the
      // sponsor pays through the fee bump.
      prepared.sign(lease.keypair);
      submitTx = TransactionBuilder.buildFeeBumpTransaction(config.sponsorAccountId, feeBumpBase(prepared), prepared, config.networkPassphrase);
    } else {
      submitTx = prepared;
    }
    // The ceiling holds for what the sponsor is charged. On the channel path that is the fee bump's
    // fee, which carries one inclusion bid more than the inner's, so the inner's fee is not enough.
    const paid = Number.parseInt(submitTx.fee, 10);
    if (!Number.isFinite(paid) || paid > V2_RETURN_FEE_CAP) {
      return { status: "blocked", reason: `the return would bid ${submitTx.fee} stroops, above the ceiling of ${V2_RETURN_FEE_CAP}` };
    }

    const slot = await checkReturnBudget(returnBudgetFromEnv(config.network), now);
    if (!slot.ok) return { status: "budget", reason: slot.reason ?? "the day's return budget is spent" };

    try {
      // Three subrequests are kept for what follows the window (lib/subrequests.ts): the channel's
      // release, the index row's move, and a sweep's stamp or the route's turn. Polling never spends them.
      const { hash, got } = await payAndSubmit(server, signer, submitTx, "v2-return", deps, {
        pollMs: V2_RETURN_POLL_MS,
        maxPolls: V2_RETURN_MAX_POLLS,
        reserve: 3,
      });
      if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) return returnedBy(hash, got);
      if (got.status === rpc.Api.GetTransactionStatus.FAILED) return { status: "failed", hash };
      // Still unseen. Whether the clock or the subrequest budget closed the window, it may land.
      if (lease) keepLease = true;
      return { status: "unconfirmed", hash };
    } catch (e) {
      if (isSubmitUnconfirmed(e)) {
        // Sent and never answered: it keeps its slot and its lease, like every undecided relay.
        keepLease = true;
        const hash = (e as { hash?: unknown }).hash;
        if (typeof hash === "string") return { status: "unconfirmed", hash };
        throw e;
      }
      // Everything else here means nothing reached the network: the slot goes back.
      await slot.release?.();
      if (isRelayBusy(e)) return { status: "busy" };
      if (isPublicRefusal(e) && (e as Error).message === FEE_BUDGET_REFUSAL) return { status: "budget", reason: FEE_BUDGET_REFUSAL };
      throw e;
    }
  } finally {
    if (lease && !keepLease) await lease.release();
  }
}

/* ------------------------------------- the index after an outcome ------------------------------------- */

/** What an outcome did to a link's row, for the log line and the run's counts. */
export type IndexMove = "settled" | "deferred" | "retry" | "parked" | "kept";

/**
 * Bring a link's row in line with what was just learned about it. The scheduled run and the route
 * share this, so a link is treated the same whoever asked.
 */
export async function applyOutcome(scope: IndexScope, link: IndexedLink, outcome: ReturnOutcome, nowSeconds: number): Promise<IndexMove> {
  switch (outcome.status) {
    case "returned":
      await settleLink(scope, link, { status: "returned", hash: outcome.hash, at: outcome.at ?? nowSeconds });
      return "settled";
    case "nothing":
      await settleLink(scope, link, { status: "nothing", why: outcome.why, at: nowSeconds });
      return "settled";
    case "unconfirmed":
      // The next look reads the record: settled if the return landed (or somebody else's did), due again
      // if not. The hash stays beside the row, so a settled record can be told to be this return's work.
      await deferLink(scope, link, nowSeconds + RETURN_UNDECIDED_WAIT_SECONDS, outcome.hash);
      return "deferred";
    case "failed":
      // Included and refused: somebody else settled the link first, or the next look finds it open again.
      await deferLink(scope, link, nowSeconds + RETURN_UNDECIDED_WAIT_SECONDS);
      return "deferred";
    case "not-due":
      await deferLink(scope, link, Math.max(outcome.dueAt, nowSeconds + RETURN_GRACE_SECONDS));
      return "deferred";
    case "blocked": {
      const { parked } = await retryLink(scope, link, nowSeconds + RETURN_BLOCKED_WAIT_SECONDS, RETURN_MAX_TRIES, nowSeconds);
      return parked ? "parked" : "retry";
    }
    case "unsupported":
    case "budget":
    case "busy":
      // Nothing was learned about the link itself: its row stays where it is.
      return "kept";
  }
}

/* ------------------------------------- one ask at a time ------------------------------------- */

/** When a turn nobody gave back lapses: past the transaction's own time bound. */
const RETURN_TURN_SECONDS = V2_RETURN_TIMEOUT_SECONDS + 30;
/** Give the turn back only while it is still this ask's, never a successor's. */
const GIVE_BACK = "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

/**
 * Take the link's turn for one return, or null when another ask has it. Two asks at once (two open
 * tabs) both find the row due and both simulate against an open link, and the one that loses on the
 * ledger has still cost the sponsor its fee and one of the day's returns. The turn saves those and
 * decides nothing: when the store does not answer, the ask goes on without one and the escrow decides.
 */
async function takeReturnTurn(scope: IndexScope, link: IndexedLink): Promise<(() => Promise<void>) | null> {
  const free = async () => {};
  const kv = kvConfigFromEnv();
  if (!kv) return free;
  const key = `v2return:${scope.network}:${scope.contract}:${link.linkHex}`;
  const token = crypto.randomUUID();
  const send = async (cmd: string[]): Promise<unknown> => {
    const res = await storeFetch(`${kv.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
      body: JSON.stringify([cmd]),
    });
    const [row] = res.ok ? ((await res.json()) as Array<{ result?: unknown; error?: string }>) : [];
    if (!row || row.error) throw new Error(row?.error ?? `the store returned ${res.status}`);
    return row.result;
  };
  try {
    if ((await send(["SET", key, token, "NX", "EX", String(RETURN_TURN_SECONDS)])) !== "OK") return null;
  } catch (e) {
    console.warn(`[v2-return] no turn for this return: ${(e as Error).message}`);
    return free;
  }
  return async () => {
    await send(["EVAL", GIVE_BACK, "1", key, token]).catch((e: Error) => console.warn(`[v2-return] the turn is left to lapse: ${e.message}`));
  };
}

/* ------------------------------------- the route ------------------------------------- */

export interface ReturnRouteAnswer {
  http: number;
  body: Record<string, unknown>;
}

/** The index scope of the escrow this deployment relays into. */
export function scopeOf(config: SponsorConfig): IndexScope {
  if (!config.lumendropContract) throw new Error("v2 relayer not configured (LUMENDROP_CONTRACT unset)");
  return { network: config.network, contract: config.lumendropContract };
}

/**
 * POST /v2-return {linkHex, kind}: the sender's app asks for an expired link of its own to come
 * home, with no signature (there is nothing to sign: the escrow pays the stored sender and nobody
 * else). Answers what happened in `status`, never a guess:
 *   200 returned | nothing | waiting      decided, with the hash when a transaction carried it and
 *                                         `at`, the second its ledger closed (the time the sender's
 *                                         history shows for the money); `waiting` carries `dueAt`,
 *                                         the second from which the scheduled sweep sends it by
 *                                         itself. A link the index already settled is answered from
 *                                         its receipt, whichever of the sweep or this route settled it
 *   202 unconfirmed                       sent, not seen to land; the hash settles it on the ledger
 *   404 not-listed                        this service did not relay that link
 *   409 blocked | failed | unsupported    it cannot be returned through here right now
 *   503 busy | budget | unavailable       try again later
 * The reason a link is blocked is logged, not answered: it describes the sender's account.
 *
 * A link whose row says "look again later" (not expired yet, or a return of it was sent a moment
 * ago and is still undecided) is answered `waiting` from the index alone, with no read and no
 * transaction: that is what stops a loop of requests from paying twice for one link while its first
 * return is still on its way. Asks that arrive together, before any row has moved, take turns
 * (`takeReturnTurn`): one pays, the others are told `busy`.
 */
export async function returnRouteHandler(
  config: SponsorConfig,
  signer: SponsorSigner,
  body: { linkHex?: unknown; kind?: unknown },
  channels?: ChannelManager,
  deps: ReturnDeps = {},
): Promise<ReturnRouteAnswer> {
  const linkHex = typeof body.linkHex === "string" ? body.linkHex.toLowerCase() : "";
  if (!isLinkHex(linkHex)) return { http: 400, body: { error: "linkHex must be 32 bytes of hex" } };
  if (!isReturnKind(body.kind)) return { http: 400, body: { error: "kind must be 'drop' or 'pool'" } };
  const link: IndexedLink = { kind: body.kind, linkHex };
  const scope = scopeOf(config);
  const nowSeconds = Math.floor((deps.now ?? Date.now)() / 1000);

  let listed;
  try {
    listed = await lookupLink(scope, link);
  } catch (e) {
    const why = e instanceof ReturnIndexMissingError ? "returns are not available on this deployment" : "returns are briefly unavailable; try again shortly";
    console.warn(`[v2-return] the index could not be read: ${(e as Error).message}`);
    return { http: 503, body: { status: "unavailable", error: why } };
  }
  // Settled already (by the sweep, or an earlier ask): the receipt answers, with no read and no transaction.
  if (listed.receipt && !listed.indexed) {
    const r = listed.receipt;
    return { http: 200, body: r.status === "returned" ? { status: "returned", hash: r.hash, at: r.at } : { status: "nothing", why: r.why, at: r.at } };
  }
  if (!listed.indexed) return { http: 404, body: { status: "not-listed", error: "this link was not made through this service" } };
  if (!listed.parked && listed.dueAt !== null && listed.dueAt > nowSeconds) {
    return { http: 200, body: { status: "waiting", dueAt: listed.dueAt } };
  }

  const giveBack = await takeReturnTurn(scope, link);
  if (!giveBack) return { http: 503, body: { status: "busy", error: "this link is being sent back right now; try again shortly" } };
  let outcome: ReturnOutcome;
  try {
    outcome = await relayReturn(config, signer, { ...link, sent: listed.sent }, channels, deps);
    try {
      /* A parked link somebody asked for by name gets one more scheduled life when the try shows it
       * is still open and still blocked; any other outcome is applied as the scheduled run applies it. */
      if (listed.parked && outcome.status === "blocked") await unparkLink(scope, link, nowSeconds + RETURN_BLOCKED_WAIT_SECONDS);
      else await applyOutcome(scope, link, outcome, nowSeconds);
    } catch (e) {
      // The return itself is decided on the ledger; a row that could not be moved is looked at again.
      console.warn(`[v2-return] the index row could not be updated: ${(e as Error).message}`);
    }
  } finally {
    // After the row has moved, so the next ask reads what this one did.
    await giveBack();
  }

  switch (outcome.status) {
    case "returned":
      return { http: 200, body: { status: "returned", hash: outcome.hash, at: outcome.at ?? nowSeconds } };
    case "nothing":
      return { http: 200, body: { status: "nothing", why: outcome.why } };
    case "not-due":
      return { http: 200, body: { status: "waiting", dueAt: outcome.dueAt } };
    case "unconfirmed":
      return { http: 202, body: { status: "unconfirmed", hash: outcome.hash } };
    case "failed":
      return { http: 409, body: { status: "failed", hash: outcome.hash } };
    case "blocked":
      console.warn(`[v2-return] blocked: ${outcome.reason}`);
      return { http: 409, body: { status: "blocked", error: "this link cannot be sent back automatically right now" } };
    case "unsupported":
      return { http: 409, body: { status: "unsupported", error: "the escrow on this network cannot send links back by itself yet" } };
    case "budget":
      return { http: 503, body: { status: "budget", error: outcome.reason } };
    case "busy":
      return { http: 503, body: { status: "busy", error: "the network is busy; try again shortly" } };
  }
}
