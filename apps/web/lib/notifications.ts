/**
 * Notifications — NOT a server feed. Every item is DERIVED from the public ledger (the same Horizon
 * reads /home + /activity already use), plus a purely local "seen" set in localStorage. No backend,
 * no push subscription, no per-user database — which is exactly the product's privacy posture (money
 * lives on the public record; we hold nothing).
 *
 * Four kinds of item, all real:
 *   - "waiting"     — an open Claimable Balance you can collect right now (a paid request, or a
 *                     transfer straight to your account). Source: loadIncomingClaims.
 *   - "reclaimable" — money YOU sent that was never claimed and whose 7-day window is up, so it can
 *                     come back to you (gasless, via /feebump — proven). Source: loadReclaimableSends.
 *   - "received"    — money that already landed in your account. Source: loadActivity (incoming effects).
 *   - "returned"    - money in that is a link of your own coming back by itself (LumenDrop 0.4.0).
 *                     The same ledger row as "received", told apart by this device's receipt of the
 *                     return (lib/link-return.ts withReturns); without one it stays "received".
 *
 * Unread = an item whose id you have not marked seen on this device. There is deliberately no
 * cross-device sync: a notification is a hint derived from the ledger, not a record we keep for you.
 */
import type { ActivityItem } from "./horizon";
import { withReturns } from "./link-return";
import { activeNetwork } from "./network";
import { escrowSendsLinksHome, loadActivity, loadBalance, loadIncomingClaims, loadReclaimableSends, loadReclaimableV2 } from "./on-demand";
import { netKey } from "./scoped-store";

export interface Notice {
  id: string;
  kind: "waiting" | "reclaimable" | "received" | "returned";
  usd: string;
  at: string; // ISO ("" if the ledger didn't stamp one)
  /** for "waiting"/"reclaimable": the id to act on — a Claimable Balance id, or (via:"v2") a drop linkHex. */
  balanceId?: string;
  /** for "reclaimable": how to take it back — a classic CB (/feebump) or a v2 drop (/v2-reclaim). */
  via?: "classic" | "v2";
  /** for a v2 "reclaimable": its escrow sends links home, so it can't be claimed any more and is on its way. */
  comesBack?: boolean;
  /** for "returned": the link (its id in the escrow) the money came back from. */
  link?: string;
}

const SEEN_KEY = () => netKey("lumenia.notif.seen");

function seenSet(): Set<string> {
  try {
    return new Set(JSON.parse(localStorage.getItem(SEEN_KEY()) ?? "[]") as string[]);
  } catch {
    return new Set();
  }
}

/** Mark every current notice id as seen (called when the user opens /notifications). */
export function markAllSeen(ids: string[]): void {
  try {
    const merged = new Set([...seenSet(), ...ids]);
    // keep the set bounded — only the most recent ids matter for "unread"
    localStorage.setItem(SEEN_KEY(), JSON.stringify(Array.from(merged).slice(-300)));
  } catch {
    /* localStorage blocked — unread just won't persist, which is a safe default */
  }
}

/** Build the full notice list from the ledger, newest first. */
export async function loadNotices(address: string, extraAddresses: string[] = []): Promise<Notice[]> {
  const bal = await loadBalance(address);
  const [waiting, reclaimable, reclaimableV2, movements] = await Promise.all([
    bal?.issuer ? loadIncomingClaims(address, bal.issuer) : Promise.resolve([]),
    bal?.issuer ? loadReclaimableSends(address, bal.issuer) : Promise.resolve([]),
    // v2 drops are local + on-chain; never block the feed. Whether one also goes home by itself is
    // asked of the escrow that holds it, and only its "yes" says so.
    loadReclaimableV2(address)
      .then((held) =>
        Promise.all(held.map(async (r) => ({ ...r, comesBack: (await escrowSendsLinksHome(activeNetwork(), r.contract)) === "yes" }))),
      )
      .catch(() => []),
    // Money can land in a not-yet-swept per-link account too. Those only ever credit until they
    // are consolidated, so mergeActivity drops their debits and the sweep's double entry with it.
    (async (): Promise<ActivityItem[]> => {
      const home = await loadActivity(address, 50, bal?.issuer).catch(() => [] as ActivityItem[]);
      if (extraAddresses.length === 0) return home;
      const others = await Promise.all(
        extraAddresses.map((a) => loadActivity(a, 50, bal?.issuer).catch(() => [] as ActivityItem[])),
      );
      const { mergeActivity } = await import("./horizon"); // already here: the reads above came from it
      return mergeActivity(
        [{ items: home, isHome: true }, ...others.map((items) => ({ items, isHome: false }))],
        50,
      );
    })(),
  ]);
  const activity = withReturns(movements, [address, ...extraAddresses]);
  const notices: Notice[] = [
    ...waiting.map((w) => ({
      id: `w:${w.balanceId}`,
      kind: "waiting" as const,
      usd: w.usd,
      at: w.at,
      balanceId: w.balanceId,
    })),
    ...reclaimable.map((r) => ({
      id: `rc:${r.balanceId}`,
      kind: "reclaimable" as const,
      usd: r.usd,
      at: r.at,
      balanceId: r.balanceId,
      via: "classic" as const,
    })),
    ...reclaimableV2.map((r) => ({
      id: `rc2:${r.linkHex}`,
      kind: "reclaimable" as const,
      usd: r.usd,
      at: new Date(r.expiry * 1000).toISOString(),
      balanceId: r.linkHex,
      via: "v2" as const,
      comesBack: r.comesBack,
    })),
    // The id is the ledger row's either way: learning that it was a return does not make it unread again.
    ...activity
      .filter((a) => a.direction === "in")
      .map((a) =>
        a.cameBack
          ? { id: `r:${a.id}`, kind: "returned" as const, usd: a.usd, at: a.at, link: a.cameBack }
          : { id: `r:${a.id}`, kind: "received" as const, usd: a.usd, at: a.at },
      ),
  ];
  return notices.sort((a, b) => b.at.localeCompare(a.at));
}

/** How many of these notices are unread on this device. */
export function unreadCount(notices: Notice[]): number {
  const seen = seenSet();
  return notices.filter((n) => !seen.has(n.id)).length;
}

/**
 * Just the unread count, for the nav bell. A ledger that could not be read THROWS: it used to answer
 * zero, which took the dot off money that was still waiting, and told the bell's poll that all was
 * well so it kept asking at full pace. The poll (lib/poll.ts) keeps the last count and slows down.
 */
export async function loadUnreadCount(address: string): Promise<number> {
  return unreadCount(await loadNotices(address));
}
