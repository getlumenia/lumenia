/**
 * A consolidation this device asked for and never saw decided: the sponsor answered 202, so the
 * money may already be home or may still be on its way.
 *
 * Written by lib/sweep.ts as the answer is lost, read by /home on its next visit. Its own file
 * because it is a few lines of localStorage and lib/sweep.ts brings @stellar/stellar-sdk with it.
 */
import { netKey } from "./scoped-store";
import { submitHashes, type UnconfirmedSubmitError } from "./unconfirmed";

/** What a later /home needs to settle a sweep the sponsor answered 202 for. No key, no amount. */
export interface PendingSweep {
  hashes: string[];
  sequence: string;
  /** unix seconds after which no ledger can include it */
  maxTime: number;
  /** unix ms it was submitted */
  at: number;
}

/* Per network, like every other money record on this device: a throwaway is an account on ONE chain. */
const PENDING_KEY = "lumenia.sweep.pending";

function readPending(): Record<string, PendingSweep> {
  try {
    const all = JSON.parse(localStorage.getItem(netKey(PENDING_KEY)) ?? "{}") as unknown;
    return all && typeof all === "object" ? (all as Record<string, PendingSweep>) : {};
  } catch {
    return {};
  }
}

function writePending(all: Record<string, PendingSweep>): void {
  try {
    localStorage.setItem(netKey(PENDING_KEY), JSON.stringify(all));
  } catch {
    /* blocked storage: the key record is still kept, and the next sweep simply runs again (its
       sequence number is the same one, so at most one of the two can land) */
  }
}

/** Remember an undecided sweep of `throwaway`. Never throws: it runs on the way out of a catch. */
export function rememberPendingSweep(throwaway: string, e: UnconfirmedSubmitError): void {
  if (!e.signed) return;
  const all = readPending();
  all[throwaway] = { hashes: submitHashes(e), sequence: e.signed.sequence, maxTime: e.signed.maxTime, at: Date.now() };
  writePending(all);
}

/** The undecided sweep of `throwaway` this device remembers, or null. */
export function pendingSweep(throwaway: string): PendingSweep | null {
  const p = readPending()[throwaway];
  return p && typeof p.sequence === "string" && Array.isArray(p.hashes) ? p : null;
}

export function forgetPendingSweep(throwaway: string): void {
  const all = readPending();
  if (!(throwaway in all)) return;
  delete all[throwaway];
  writePending(all);
}
