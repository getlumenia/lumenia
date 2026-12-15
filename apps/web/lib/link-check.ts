/**
 * "Check a money link" (/tools/link-check): what the public record says about a link, in words.
 * Which link somebody pasted, and whether it is looked up at all, is lib/pasted-link.ts.
 *
 * The answer needs the link's id and two public markers, and those are what the link's own page
 * sends with every visit anyway. The key is not among them.
 *
 * Pure: the ledger is asked through the readers it is handed (lib/on-demand.ts brings them when
 * somebody presses the button), so this page stays light and lib/link-check.selftest.ts needs no
 * network.
 */
import type { DropState, PoolState, ReturnSupport } from "./lumendrop";
import type { NetworkConfig } from "./network";
import type { PastedLink } from "./pasted-link";

/** The ledger's answer about a link. */
export type LinkAnswer =
  /** Can be claimed. `until`: unix seconds, null for a practice link, which does not say. */
  | { state: "waiting"; until: number | null; goesHome: boolean; shares?: { left: number; of: number } }
  /** Past its date with money still on it. */
  | { state: "late"; goesHome: boolean; group: boolean }
  /** Claimed, or back with its sender: the record keeps one mark for both. */
  | { state: "done" }
  /** A group link nobody else can take from, every share being taken. */
  | { state: "full" }
  /** Every escrow answered, and none of them knows this link. */
  | { state: "nothing" }
  /** A read that did not finish. Never rounded to any of the others. */
  | { state: "unread" };

export interface LinkReaders {
  balance: (balanceId: string, net: NetworkConfig) => Promise<"pending" | "settled" | "unknown">;
  drop: (linkHex: string, opts: { net: NetworkConfig }) => Promise<DropState | null>;
  pool: (linkHex: string, opts: { net: NetworkConfig }) => Promise<PoolState | null>;
  /** Does this escrow send what nobody claimed home by itself? */
  sendsHome: (net: NetworkConfig, contract: string) => Promise<ReturnSupport>;
}

/**
 * Ask the ledger. `net` is the network the LINK names (practice links live on testnet only), never
 * the one this browser is switched to, or null when this build does not serve it.
 *
 * A link that says it is a group is asked about as one and as nothing else, because a record of the
 * other kind under the same id costs a stranger next to nothing. Without that hint the one-to-one
 * record is asked first and the group second: a chat app may have cut the hint off.
 */
export async function checkLink(
  link: Extract<PastedLink, { kind: "practice" | "escrow" }>,
  net: NetworkConfig | null,
  read: LinkReaders,
  nowSec: number,
): Promise<LinkAnswer> {
  try {
    if (!net) return { state: "unread" };
    if (link.kind === "practice") {
      const status = await read.balance(link.balanceId, net);
      if (status === "unknown") return { state: "unread" };
      return status === "settled" ? { state: "done" } : { state: "waiting", until: null, goesHome: true };
    }
    const goesHome = async (contract: string) => (await read.sendsHome(net, contract)) === "yes";
    const drop = link.group ? null : await read.drop(link.linkHex, { net });
    if (drop) {
      if (drop.claimed) return { state: "done" };
      const home = await goesHome(drop.contract);
      return nowSec < drop.expiry
        ? { state: "waiting", until: drop.expiry, goesHome: home }
        : { state: "late", goesHome: home, group: false };
    }
    const pool = await read.pool(link.linkHex, { net });
    if (!pool) return { state: "nothing" };
    if (pool.status === "closed") return { state: "done" };
    if (pool.status === "full") return { state: "full" };
    const home = await goesHome(pool.contract);
    return pool.status === "open"
      ? { state: "waiting", until: pool.expiry, goesHome: home, shares: { left: pool.sharesLeft, of: pool.slots } }
      : { state: "late", goesHome: home, group: true };
  } catch {
    return { state: "unread" };
  }
}

/** The answer as the page prints it. `when` turns unix seconds into the reader's own words. */
export function answerWords(a: LinkAnswer, when: (unixSec: number) => string): string {
  switch (a.state) {
    case "waiting": {
      if (a.shares) {
        const left = a.shares.left === 1 ? "1 share is left" : `${a.shares.left} shares are left`;
        const rest = a.goesHome
          ? "What nobody takes goes back to the sender by itself."
          : "What nobody takes is the sender's to take back.";
        return `Still open: ${left} of ${a.shares.of}, until ${when(a.until ?? 0)}. ${rest}`;
      }
      // Only a practice link says no date: the sponsor's sweep takes it back (apps/sponsor/src/lib/demo-sweep.ts).
      if (a.until === null) {
        return "Still waiting to be claimed. The practice links from our demo go back by themselves a couple of hours after they were made.";
      }
      return a.goesHome
        ? `Still waiting to be claimed. If nobody claims it by ${when(a.until)}, it goes back to the sender by itself.`
        : `Still waiting to be claimed. From ${when(a.until)} the sender can take it back. It does not happen by itself: until they do, whoever holds the link can still claim it.`;
    }
    case "late":
      if (a.group) {
        return a.goesHome
          ? "This link has closed, and what nobody took is on its way back to the sender."
          : "This link has closed. What nobody took is the sender's to take back.";
      }
      return a.goesHome
        ? "Nobody claimed this one in time. It can't be claimed any more, and it is on its way back to the sender."
        : "Nobody has claimed this one yet, and the sender can take it back now. Until they do, whoever holds the link can still claim it.";
    case "done":
      return "This link is done. The money has been claimed, or it went back to the sender.";
    case "full":
      return "Every share of this link has been taken.";
    case "nothing":
      return "There is no money behind this link. If it was made a moment ago, try again in a few seconds. If part of it is missing, ask for it again.";
    case "unread":
      return "We couldn't check this link just now. Try again in a moment.";
  }
}
