/**
 * The return index's backfill (SOW 3 D2): list the open links that were deposited BEFORE the index
 * existed, so the sweep sends them home once LumenDrop 0.4.0 is installed.
 *
 * Since the index shipped, the deposit relay lists every link it carries (lib/soroban-relay.ts
 * `listForReturn`). Earlier links are found the way the ledger recorded them: every relayed deposit
 * is a fee-bump the sponsor account paid for, so that account's transaction history holds them all.
 * Each one is then read from the escrow, and only a link the escrow still holds unclaimed is listed,
 * at the expiry the ESCROW stores (the call's argument is only how the link was found).
 *
 * The same policy as the relay's: the sponsor sends home only links it relayed. Nothing here moves
 * money or signs anything; with `apply` off it writes nothing either.
 */
import { Address, StrKey, xdr } from "@stellar/stellar-sdk";
import { depositedLink } from "./soroban-relay.js";
import { ReturnIndexMissingError, memberOf, type IndexedLink, type LinkLookup } from "./return-index.js";
import type { LinkState } from "./v2-return.js";

/** A deposit one transaction carried into the escrow. */
export interface DepositSeen extends IndexedLink {
  method: string;
  /** The expiry the call asked for (unix seconds); the escrow's own read decides what is listed. */
  expiry: number;
}

/** Every call a transaction envelope makes on `contract`: a fee-bump's inner transaction or a plain one. Pure; what does not decode is skipped. */
export function escrowCalls(envelopeXdr: string, contract: string): Array<{ method: string; args: xdr.ScVal[] }> {
  let ops: xdr.Operation[];
  try {
    const env = xdr.TransactionEnvelope.fromXDR(envelopeXdr, "base64");
    switch (env.switch().name) {
      case "envelopeTypeTxFeeBump":
        ops = env.feeBump().tx().innerTx().v1().tx().operations();
        break;
      case "envelopeTypeTx":
        ops = env.v1().tx().operations();
        break;
      default:
        return [];
    }
  } catch {
    return [];
  }
  const out: Array<{ method: string; args: xdr.ScVal[] }> = [];
  for (const op of ops) {
    try {
      if (op.body().switch().name !== "invokeHostFunction") continue;
      const fn = op.body().invokeHostFunctionOp().hostFunction();
      if (fn.switch().name !== "hostFunctionTypeInvokeContract") continue;
      const call = fn.invokeContract();
      if (Address.fromScAddress(call.contractAddress()).toString() !== contract) continue;
      out.push({ method: call.functionName().toString(), args: call.args() });
    } catch {
      /* an operation that does not decode is no call */
    }
  }
  return out;
}

/** The accounts a transaction envelope creates (`createAccount` destinations), fee-bumped or plain. Pure. */
export function accountsCreatedIn(envelopeXdr: string): string[] {
  try {
    const env = xdr.TransactionEnvelope.fromXDR(envelopeXdr, "base64");
    const tx = env.switch().name === "envelopeTypeTxFeeBump" ? env.feeBump().tx().innerTx().v1().tx() : env.switch().name === "envelopeTypeTx" ? env.v1().tx() : null;
    if (!tx) return [];
    return tx
      .operations()
      .filter((op) => op.body().switch().name === "createAccount")
      .map((op) => StrKey.encodeEd25519PublicKey(op.body().createAccountOp().destination().ed25519()));
  } catch {
    return [];
  }
}

/**
 * The deposits a transaction envelope carries into `contract`: every call with a deposit method
 * whose arguments read as one (lib/soroban-relay.ts depositedLink).
 */
export function depositsInEnvelope(envelopeXdr: string, contract: string): DepositSeen[] {
  const out: DepositSeen[] = [];
  for (const { method, args } of escrowCalls(envelopeXdr, contract)) {
    const made = depositedLink(method, args);
    if (made) out.push({ ...made, method });
  }
  return out;
}

/**
 * Every link id ANY call on `contract` names (a 32-byte argument: deposits, claims, claim_share,
 * reclaims, returns), kind unknown. For finding records whose deposit the sponsor did not relay,
 * such as a group link its sender created with their own fee; the return policy never lists those.
 */
export function linkIdsInEnvelope(envelopeXdr: string, contract: string): string[] {
  const ids = new Set<string>();
  for (const { args } of escrowCalls(envelopeXdr, contract)) {
    for (const a of args) {
      if (a.switch().name === "scvBytes" && a.bytes().length === 32) ids.add(Buffer.from(a.bytes()).toString("hex"));
    }
  }
  return [...ids];
}

/** What the backfill did, or would do, with one link. */
export type BackfillAction =
  /** Written to the index at the escrow's expiry (apply). */
  | "listed"
  /** Would be written (a dry run). */
  | "would-list"
  /** Already waiting in the index: the relay listed it, or an earlier backfill did. Untouched. */
  | "already-listed"
  /** Parked after its tries ran out: left for a request by name, never re-queued by a backfill. */
  | "parked"
  /** The index already settled it (a receipt is kept). */
  | "done"
  /** The escrow holds nothing to return: claimed, taken back, returned, or empty. */
  | "settled"
  /** The escrow does not hold it: the deposit never landed, or it is in another escrow. */
  | "missing"
  /** The escrow could not be read; run again. */
  | "unread";

export interface BackfillRow extends IndexedLink {
  /** The escrow's expiry when it is open, else the call's. */
  expiry: number;
  /** The transaction that made it. */
  tx: string;
  action: BackfillAction;
  detail?: string;
}

export interface BackfillDeps {
  /** The fee accounts' transactions, any order: their hash and envelope. */
  transactions(): AsyncIterable<{ hash: string; envelopeXdr: string }>;
  /** lib/v2-return.ts readLinkState against the escrow being backfilled. */
  read(link: IndexedLink): Promise<LinkState>;
  /** lib/return-index.ts lookupLink; throws ReturnIndexMissingError when no store is configured. */
  lookup(link: IndexedLink): Promise<LinkLookup>;
  /** lib/return-index.ts recordLink (ZADD NX). Only ever called with `apply`. */
  record(link: IndexedLink, expirySeconds: number): Promise<boolean>;
}

/**
 * Scan, read, and list. Every link is read from the escrow once, however many times it was seen. A
 * dry run (`apply: false`) reads the index when it can and writes nothing; a run with `apply` and no
 * store configured throws before it writes anything, rather than report links as listed.
 */
export async function backfill(deps: BackfillDeps, contract: string, opts: { apply: boolean }): Promise<{ scanned: number; rows: BackfillRow[] }> {
  const seen = new Map<string, { deposit: DepositSeen; tx: string }>();
  let scanned = 0;
  for await (const t of deps.transactions()) {
    scanned += 1;
    for (const d of depositsInEnvelope(t.envelopeXdr, contract)) {
      const key = memberOf(d);
      if (!seen.has(key)) seen.set(key, { deposit: d, tx: t.hash });
    }
  }
  const rows: BackfillRow[] = [];
  for (const { deposit, tx } of seen.values()) {
    const link: IndexedLink = { kind: deposit.kind, linkHex: deposit.linkHex };
    const row = (action: BackfillAction, expiry = deposit.expiry, detail?: string): BackfillRow => ({ ...link, expiry, tx, action, ...(detail ? { detail } : {}) });
    let state: LinkState;
    try {
      state = await deps.read(link);
    } catch (e) {
      rows.push(row("unread", deposit.expiry, (e as Error).message.slice(0, 160)));
      continue;
    }
    if (state.state !== "open") {
      rows.push(row(state.state));
      continue;
    }
    let found: LinkLookup | null = null;
    try {
      found = await deps.lookup(link);
    } catch (e) {
      if (!(e instanceof ReturnIndexMissingError)) throw e;
      if (opts.apply) throw e; // nothing written: a run that cannot write says so
    }
    if (found?.receipt) rows.push(row("done", state.expiry));
    else if (found?.parked) rows.push(row("parked", state.expiry));
    else if (found?.indexed) rows.push(row("already-listed", state.expiry));
    else if (!opts.apply) rows.push(row("would-list", state.expiry));
    else rows.push(row((await deps.record(link, state.expiry)) ? "listed" : "already-listed", state.expiry));
  }
  return { scanned, rows };
}
