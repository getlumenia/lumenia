/**
 * "Check a money link" (/tools/link-check): which link somebody pasted, and what the public record
 * says about it, in words.
 *
 * THE KEY IS NEVER READ. Everything after the '#' stays where it is. The answer needs the link's id
 * and two public markers, and those are what the link's own page sends with every visit anyway.
 *
 * ONLY LINKS TO LUMENIA'S OWN ADDRESS ARE LOOKED UP. A look-alike site can carry a real link's id,
 * and "still waiting to be claimed" under it would vouch for the wrong page. For the same reason a
 * text with two different links in it gets no answer about either: a message can put a real link
 * beside the one it wants tapped.
 *
 * Pure: the ledger is asked through the readers it is handed (lib/on-demand.ts brings them when
 * somebody presses the button), so this page stays light and lib/link-check.selftest.ts needs no
 * network.
 */
import { parseSlots } from "./link-fragment";
import type { DropState, PoolState, ReturnSupport } from "./lumendrop";
import type { NetworkConfig } from "./network";

/** What a pasted text turned out to be. */
export type PastedLink =
  /** The first kind of practice link, /c/<id>?b=<balance id>. */
  | { kind: "practice"; balanceId: string }
  /** What Send, Group, the extension and the agent tool make today: /v2/c/<link id>. */
  | { kind: "escrow"; linkHex: string; group: boolean; mainnet: boolean }
  /** /claim#<key>: a link that is nothing but its key, so there is no public part to look up. */
  | { kind: "key-only" }
  /** A link to some other site. */
  | { kind: "elsewhere" }
  /** More than one link in the text. `foreign`: at least one of them opens on some other site. */
  | { kind: "several"; foreign: boolean }
  | { kind: "not-a-link" };

const OWN_HOSTS = new Set(["getlumenia.com", "www.getlumenia.com"]);

/** Every address in a text: the ones with "https://", and the bare ones a chat app makes tappable. */
function addressesIn(text: string): string[] {
  return text.split(/\s+/).flatMap((word) => {
    const at = word.search(/https?:\/\//i);
    if (at >= 0) return [word.slice(at)];
    const bare = word.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}/]+$/gu, ""); // the brackets and full stops around it
    return /\.[a-z]{2,}$/i.test(bare.split(/[/?#:]/)[0]) && !bare.includes("@") ? [bare] : [];
  });
}

/**
 * Read a pasted text: a bare link, a link without its "https://", or a whole message with a link in
 * it. `pageHost` is the host this page was opened on, so a local or preview build checks its own.
 */
export function readPastedLink(text: string, pageHost: string): PastedLink {
  const found = addressesIn(text);
  const links = (found.length ? found : [text.trim()]).map((address) => readAddress(address, pageHost)).filter((l) => l.kind !== "not-a-link");
  if (links.length === 0) return { kind: "not-a-link" };
  // The same link twice is one link, and a page of ours that is no money link was not counted above.
  if (new Set(links.map((l) => JSON.stringify(l))).size === 1) return links[0];
  return { kind: "several", foreign: links.some((l) => l.kind === "elsewhere") };
}

/** Which link one address is. */
function readAddress(found: string, pageHost: string): PastedLink {
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(found) ? found : `https://${found}`);
  } catch {
    return { kind: "not-a-link" };
  }
  const own = OWN_HOSTS.has(url.hostname) || url.host === pageHost;
  if (!own) {
    // "hello" and "12345" parse as hosts too (the second one as 0.0.48.57): a site is typed with a dot.
    const typed = found.replace(/^https?:\/\//i, "").split(/[/?#]/)[0];
    return typed.includes(".") ? { kind: "elsewhere" } : { kind: "not-a-link" };
  }

  const drop = /^\/v2\/c\/([0-9a-f]{64})\/?$/i.exec(url.pathname)?.[1];
  if (drop) {
    return {
      kind: "escrow",
      linkHex: drop.toLowerCase(),
      group: parseSlots(url.searchParams.get("g")) !== null,
      mainnet: url.searchParams.get("n") === "public",
    };
  }
  const balanceId = url.searchParams.get("b") ?? "";
  if (/^\/c\//.test(url.pathname) && /^[0-9a-f]{72}$/i.test(balanceId)) return { kind: "practice", balanceId };
  if (/^\/claim\/?$/.test(url.pathname)) return { kind: "key-only" };
  return { kind: "not-a-link" };
}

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
  balance: (balanceId: string) => Promise<"pending" | "settled" | "unknown">;
  drop: (linkHex: string, opts: { net: NetworkConfig }) => Promise<DropState | null>;
  pool: (linkHex: string, opts: { net: NetworkConfig }) => Promise<PoolState | null>;
  /** Does this escrow send what nobody claimed home by itself? */
  sendsHome: (net: NetworkConfig, contract: string) => Promise<ReturnSupport>;
}

/**
 * Ask the ledger. `net` is the network the link names, or null when this build does not serve it.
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
    if (link.kind === "practice") {
      const status = await read.balance(link.balanceId);
      if (status === "unknown") return { state: "unread" };
      return status === "settled" ? { state: "done" } : { state: "waiting", until: null, goesHome: true };
    }
    if (!net) return { state: "unread" };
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

/** What the page prints about a pasted text that is not looked up. */
export function notCheckedWords(pasted: Exclude<PastedLink, { kind: "practice" | "escrow" }>): string {
  switch (pasted.kind) {
    case "several":
      return pasted.foreign
        ? "There is more than one link in that, and not all of them open on getlumenia.com. Lumenia lives at that one address: don't type a password into any other page. To check one link, paste it by itself."
        : "There is more than one link in that. Paste one at a time.";
    case "elsewhere":
      return "This link does not open on getlumenia.com, so it isn't ours. Lumenia lives at that one address. Don't type a password into the page behind it.";
    case "key-only":
      return "This link is nothing but its key, and we don't read keys. Open it to see what is on it.";
    case "not-a-link":
      return "That doesn't look like a valid money link.";
  }
}
