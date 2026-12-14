/**
 * THE RETURN SWEEP: the Worker's own scheduled run that sends expired, unclaimed v2 links back to
 * the accounts that funded them.
 *
 * WHY. A link that nobody opens used to keep its money in the escrow until its sender came back,
 * unlocked the app and signed a `reclaim`. LumenDrop 0.4.0 lets anyone make that happen for them
 * (`return_drop` / `return_pool` pay the stored sender and nobody else), and this job is the one
 * who does: "the money comes back by itself" is this file running on a schedule.
 *
 * WHAT IT CAN DO, and nothing else: for a link listed in the return index (lib/return-index.ts,
 * written by the deposit relay), read the escrow's record of it and, when it is open and past its
 * expiry, send one `return_*` call under the return relay's own policy (lib/v2-return.ts). It
 * holds no key of any user, signs nothing on their behalf, and the escrow would refuse it if it
 * named any other destination, which it has no way to do.
 *
 * WHAT IT DOES, per run:
 *   1. read the rows whose time has come, oldest first, at most RETURN_SWEEP_MAX_LOOKS;
 *   2. for each: one look (lib/v2-return.ts `relayReturn`) and one update of its row
 *      (`applyOutcome`). A link that was claimed in time is simply dropped from the index; one that
 *      is open goes home; one that cannot (its sender's account cannot receive USDC) waits six
 *      hours and is parked after twenty tries, where `/health` counts it;
 *   3. stop early when the run itself is the problem: the day's budget is spent, the network will
 *      not queue, the installed escrow is older than 0.4.0, a return was sent and not seen to land
 *      (the next transaction would share its sequence), RETURN_SWEEP_MAX_SUBMITS were sent, or the
 *      invocation is close to its subrequest limit;
 *   4. write one stamp of what it did, which `/health` and the risk page read.
 * It never throws: a fault ends the run and is the stamp's `stopped`.
 *
 * WHEN. Its own Cron Trigger (lib/schedule.ts), so it never shares an invocation's subrequests
 * with the watchdog. Skipped while the sponsor is halted: the halt means "this key signs nothing".
 * A halted or absent sponsor delays a return and cannot stop one: the sender's own `reclaim` and
 * anybody's direct call to the escrow do not pass through here.
 */
import type { ChannelManager } from "./channels.js";
import type { SponsorConfig } from "./config.js";
import { SWEEP_STOPPED_UNSUPPORTED, dueLinks, writeSweepStamp, type DueLink, type IndexScope } from "./return-index.js";
import type { SponsorSigner } from "./signer.js";
import { subrequestsLeft } from "./subrequests.js";
import { applyOutcome, relayReturn, scopeOf, type IndexMove, type ReturnDeps, type ReturnOutcome } from "./v2-return.js";

/** Rows read per run. A look at a claimed link costs one simulation and one store write. */
export const RETURN_SWEEP_MAX_LOOKS = 12;
/**
 * Returns sent per run. One return is about fifteen subrequests (two simulations, the channel
 * lease and its release, the account, two budgets, the send, the polls, the settle, the row), and
 * a Free-plan invocation has 50: two fit with room for the looks around them.
 */
export const RETURN_SWEEP_MAX_SUBMITS = 2;
/** What a link that turns out to be open and due may still cost; a run with less left stops before it. */
export const RETURN_SWEEP_SUBREQUESTS_PER_LINK = 18;

export interface SweepLine {
  /** The first eight characters of the link id: enough to find it, not the whole key. */
  link: string;
  kind: DueLink["kind"];
  status: ReturnOutcome["status"];
  move: IndexMove;
  hash?: string;
  why?: string;
}

export interface ReturnSweepResult {
  /** When the run started (ISO-8601 UTC). */
  at: string;
  /** Rows looked at. */
  looked: number;
  /** Links sent home and seen to land. */
  returned: number;
  /** Returns sent and not seen to land inside the window. */
  unconfirmed: number;
  /** Rows dropped because the ledger showed nothing left to return. */
  settled: number;
  /** Rows that wait for a later run. */
  waiting: number;
  /** Rows that could not be returned and were parked this run. */
  parked: number;
  /** Why the run ended before it ran out of rows, when it did. */
  stopped?: string;
}

export interface ReturnSweepOptions {
  maxLooks?: number;
  maxSubmits?: number;
  /** One line per decision; `console.log` of its JSON by default. */
  log?: (line: SweepLine) => void;
  /** Tests only: skip the stamp. */
  noStamp?: boolean;
}

const SUBMITTED = new Set<ReturnOutcome["status"]>(["returned", "unconfirmed", "failed"]);
/** Outcomes that say the run should not go on: about the day, the network or the escrow, not the link. */
const RUN_ENDING: Partial<Record<ReturnOutcome["status"], string>> = {
  budget: "the day's budget is spent",
  busy: "the network would not queue a return",
  unsupported: SWEEP_STOPPED_UNSUPPORTED,
  unconfirmed: "a return was sent and not seen to land; the next run goes on from here",
};

function describe(link: DueLink, outcome: ReturnOutcome, move: IndexMove): SweepLine {
  const line: SweepLine = { link: link.linkHex.slice(0, 8), kind: link.kind, status: outcome.status, move };
  if ("hash" in outcome) line.hash = outcome.hash;
  if (outcome.status === "nothing") line.why = outcome.why;
  if (outcome.status === "blocked" || outcome.status === "budget") line.why = outcome.reason;
  return line;
}

/** One run. Never throws. */
export async function sweepReturns(
  config: SponsorConfig,
  signer: SponsorSigner,
  channels: ChannelManager | undefined,
  options: ReturnSweepOptions = {},
  deps: ReturnDeps = {},
): Promise<ReturnSweepResult> {
  const nowMs = (deps.now ?? Date.now)();
  const nowSeconds = Math.floor(nowMs / 1000);
  const log = options.log ?? ((line: SweepLine) => console.log(`[return-sweep] ${JSON.stringify(line)}`));
  const result: ReturnSweepResult = { at: new Date(nowMs).toISOString(), looked: 0, returned: 0, unconfirmed: 0, settled: 0, waiting: 0, parked: 0 };
  let scope: IndexScope | null = null;
  try {
    scope = scopeOf(config);
    const due = await dueLinks(scope, nowSeconds, options.maxLooks ?? RETURN_SWEEP_MAX_LOOKS);
    const maxSubmits = options.maxSubmits ?? RETURN_SWEEP_MAX_SUBMITS;
    let submits = 0;
    for (const link of due) {
      if (submits >= maxSubmits) {
        result.stopped = `${maxSubmits} returns were sent, the bound of one run`;
        break;
      }
      // One more subrequest is kept for the stamp at the end.
      if (subrequestsLeft() < RETURN_SWEEP_SUBREQUESTS_PER_LINK + 1) {
        result.stopped = "the invocation is close to its subrequest limit";
        break;
      }
      const outcome = await relayReturn(config, signer, link, channels, deps);
      const move = await applyOutcome(scope, link, outcome, nowSeconds);
      result.looked += 1;
      // A return an earlier run sent and this one saw on the ledger cost this run nothing.
      if (SUBMITTED.has(outcome.status) && !("earlier" in outcome)) submits += 1;
      if (outcome.status === "returned") result.returned += 1;
      if (outcome.status === "unconfirmed") result.unconfirmed += 1;
      if (move === "settled" && outcome.status !== "returned") result.settled += 1;
      if (move === "deferred" || move === "retry" || move === "kept") result.waiting += 1;
      if (move === "parked") result.parked += 1;
      log(describe(link, outcome, move));
      const ending = RUN_ENDING[outcome.status];
      if (ending) {
        result.stopped = ending;
        break;
      }
    }
  } catch (e) {
    // The RPC, the store or the signer failed: nothing is concluded about any link.
    result.stopped = `the run failed: ${(e as Error).message}`.slice(0, 300);
  }
  if (scope && !options.noStamp) {
    try {
      await writeSweepStamp(scope, { ...result });
    } catch (e) {
      console.warn(`[return-sweep] the stamp was not written: ${(e as Error).message}`);
    }
  }
  return result;
}
