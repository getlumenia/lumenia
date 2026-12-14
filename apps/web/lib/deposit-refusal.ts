/**
 * Why the escrow would not take a deposit, told before anything is signed or sent.
 *
 * Every send simulates its deposit first, and an escrow that would refuse it answers there, with the
 * contract's own error number. Two of those are limits kept in the contract since LumenDrop 0.4.0
 * (the most one link may hold, the most all open links may hold together) and one is its pause. None
 * is a fault, and trying the same thing again cannot change any of them; they used to read "We
 * couldn't finish. Try again." on /send, and as the simulation's raw text on /group.
 *
 * The numbers: 17 and 18 are contracts/lumen-drop/src/lib.rs (OverLinkLimit, OverEscrowLimit), 1000
 * is the pausable module it uses (EnforcedPause), 10 is the dollar token's own "balance is not
 * sufficient". The escrow has a 10 of its own, an overflow no real amount can reach.
 *
 * Imports the copy and nothing else, so a screen can tell these apart without the ledger code.
 */
import { copy } from "./copy";

export type DepositRefusal = "link-limit" | "escrow-limit" | "paused" | "not-enough" | "other";

const REFUSALS: Record<string, DepositRefusal> = { "17": "link-limit", "18": "escrow-limit", "1000": "paused", "10": "not-enough" };

/**
 * Pure. The refusal in a failed simulation's text. Only the FIRST contract error counts: it is the one
 * the call ended with, and the event log printed after it repeats others along the way.
 */
export function depositRefusalOf(simulationError: string): DepositRefusal {
  const code = /Error\(Contract, #(\d+)\)/.exec(simulationError)?.[1];
  return (code && REFUSALS[code]) || "other";
}

/** A deposit the escrow refused in its simulation: nothing was signed, nothing was sent, nothing moved. */
export class DepositRefusedError extends Error {
  readonly refusal: DepositRefusal;
  constructor(what: string, simulationError: string) {
    super(`${what} simulation failed: ${simulationError}`);
    this.name = "DepositRefusedError";
    this.refusal = depositRefusalOf(simulationError);
  }
}

/** The sentence for a deposit the escrow refused, or null when it was not that, or not one with its own words. */
export function depositRefusalWords(e: unknown): string | null {
  if (!(e instanceof DepositRefusedError)) return null;
  switch (e.refusal) {
    case "link-limit":
      return copy.errors.linkLimit;
    case "escrow-limit":
      return copy.errors.escrowLimit;
    case "paused":
      return copy.errors.linksPaused;
    case "not-enough":
      return copy.errors.notEnough;
    default:
      return null;
  }
}
