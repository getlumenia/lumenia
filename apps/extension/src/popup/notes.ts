/**
 * What the popup says about a link that exists, in one place: the list of links and the screen a link
 * is made on read the same record, so they may not tell two stories about the same money.
 *
 * "By itself" is said only where the link's own escrow sends unclaimed links home (`homeBound`,
 * LumenDrop 0.4.0, asked of that escrow). On an older one nothing comes back unless the sender takes
 * it back, and until somebody asked, that is what is said.
 */
import type { LinkRecord, Pill } from "../lib/types";
import { dayWords } from "./format";

/** One sentence on where a link stands, never more than is known. */
export function noteFor(r: LinkRecord, pill: Pill): string {
  switch (pill) {
    case "uncertain":
      return "Sent, not confirmed yet. Don't send it again; we keep checking.";
    case "checking":
      return "Being made. This usually takes a few seconds.";
    case "failed":
      return r.failReason ?? "It did not go through. Nothing moved, so you can send it again.";
    case "claimed":
      return "It was claimed.";
    case "reclaimed":
      return "You took it back.";
    case "returned":
      return r.returnedAt
        ? `Nobody claimed it in time, so it came back to you by itself on ${dayWords(r.returnedAt)}.`
        : "Nobody claimed it in time, so it came back to you by itself.";
    case "closed":
      return r.homeBound
        ? "It was claimed, or the money came back to you. We can't tell which from here; your balance shows it."
        : "It was claimed, or your take-back went through. We can't tell which from here; your balance shows it.";
    case "reclaimable":
      if (!r.homeBound) return "Nobody claimed it. Take it back now: until you do, whoever has the link can still claim it.";
      // Asked, and still here: the sponsor would not send this one home. The take-back still works.
      return r.returnAskedAt !== undefined
        ? "Nobody claimed it in time, and it hasn't come back by itself. Take it back now; nobody else can claim it any more."
        : "Nobody claimed it in time, so it's on its way back to you by itself. You can also take it back now.";
    case "waiting":
      return r.homeBound
        ? `Waiting to be claimed. If nobody claims it by ${dayWords(r.expiry)}, it comes back to you by itself.`
        : `Waiting to be claimed. You can take it back from ${dayWords(r.expiry)}.`;
  }
}

/** The line under a link that was just made: what happens if nobody opens it. */
export function ifNobodyClaims(r: LinkRecord): string {
  return r.homeBound
    ? `If nobody claims it by ${dayWords(r.expiry)}, it comes back to you by itself.`
    : `If nobody claims it by ${dayWords(r.expiry)}, you can take it back.`;
}
