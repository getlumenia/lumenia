/**
 * The extension's side of "a link nobody claims comes back by itself" (LumenDrop 0.4.0, SOW 3 D2).
 *
 * This browser's own links past their expiry, on an escrow that sends links home, are asked to go
 * home through the sponsor's /v2-return: a few at a time, at most every ten minutes, from the settle
 * alarm and when the popup opens. Nothing is signed, nothing is approved, and nothing comes out of
 * the account's send budget (the route has its own limits, by address and by link). The sponsor's
 * 15-minute sweep does the same on its own; this covers the time it is behind or down.
 *
 * A "returned" answer carries the transaction that did it, which the popup then shows. A link the
 * sweep already sent home answers "returned" too, from the sponsor's receipt, so a Closed link past
 * its expiry is asked once as well: only that answer can tell a return from a claim.
 *
 * Like the settle loop, an answer is applied to the record as stored when it arrives, never to the
 * snapshot the pass started from.
 */
import type { NetworkConfig, ReturnAnswer } from "../core";
import { netForRecord, onReturnAnswer, returnCandidates } from "../lib/links";
import type { LinkRecord, NetId } from "../lib/types";

/** How often a pass may run: the sweep runs every fifteen minutes anyway. */
export const RETURN_PASS_INTERVAL_MS = 10 * 60_000;
/** Asks per pass: each may wait for a transaction. */
export const MAX_RETURN_ASKS_PER_PASS = 5;

export interface ReturnDeps {
  now(): number;
  records(): Promise<LinkRecord[]>;
  /** the record as stored right now (null once it is gone) */
  get(linkHex: string): Promise<LinkRecord | null>;
  put(r: LinkRecord): Promise<void>;
  netConfig(id: NetId): NetworkConfig;
  /** the sponsor's /v2-return for one link (lib/link-return.ts askForReturn); never throws */
  ask(opts: { sponsorUrl: string; linkHex: string }): Promise<ReturnAnswer>;
  /** unix ms of the last pass (0 for never), and the mark that starts one */
  lastPass(): Promise<number>;
  markPass(at: number): Promise<void>;
}

/** One pass. Returns the records that changed. */
export async function returnOnce(deps: ReturnDeps): Promise<LinkRecord[]> {
  const start = deps.now();
  if (start - (await deps.lastPass()) < RETURN_PASS_INTERVAL_MS) return [];
  // Marked before the asks, so a popup opened meanwhile asks for nothing twice.
  await deps.markPass(start);
  const changed: LinkRecord[] = [];
  for (const r of returnCandidates(await deps.records(), start).slice(0, MAX_RETURN_ASKS_PER_PASS)) {
    const net = netForRecord(deps.netConfig(r.net), r);
    let answer: ReturnAnswer;
    try {
      answer = await deps.ask({ sponsorUrl: net.sponsorUrl, linkHex: r.linkHex });
    } catch {
      answer = { status: "unavailable" }; // askForReturn never throws; a bug reads as no answer
    }
    const current = await deps.get(r.linkHex);
    if (current) {
      const next = onReturnAnswer(current, answer, deps.now());
      if (JSON.stringify(next) !== JSON.stringify(current)) {
        await deps.put(next);
        changed.push(next);
      }
    }
    // A sponsor that cannot answer will not answer the next one either.
    if (answer.status === "unavailable") break;
  }
  return changed;
}
