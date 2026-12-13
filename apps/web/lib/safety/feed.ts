/**
 * The /safety Atom feed (RFC 4287), as a pure function of what was read: one entry per pending
 * proposal (new escrow code, new limits) and one per recent governance event, newest first. A feed
 * reader subscribed to /safety/feed.xml then hears about a proposal while its waiting period is
 * still running, which is the only window in which anyone can object to it.
 *
 * Entry ids are tag URIs built from facts that do not change while the thing they name exists (the
 * network, the contract, the wasm hash and its not-before; the RPC's event id), so a reader that has
 * seen an entry never sees it again as new.
 */
import { eventWords, type GovernanceEvent } from "./events";
import { isoSeconds, momentWords, moneyWords, unitsToDecimal, type PendingLimitsView, type PendingUpgradeView } from "./parse";

export interface FeedEntry {
  id: string;
  title: string;
  /** RFC 3339. */
  updated: string;
  published?: string;
  link: string;
  summary: string;
  /** Plain text; the exact values, one per line. */
  content: string;
}

export interface FeedInput {
  id: string;
  title: string;
  subtitle: string;
  selfUrl: string;
  siteUrl: string;
  /** RFC 3339: the newest entry, or the moment the feed was read when it has none. */
  updated: string;
  author: string;
  entries: FeedEntry[];
}

/** Text for XML: the five special characters escaped, and the control characters XML 1.0 forbids removed. */
export function escapeXml(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** The whole feed document. Entries are written in the order given (the caller sorts them). */
export function atomFeed(f: FeedInput): string {
  const e = escapeXml;
  const entries = f.entries
    .map((x) =>
      [
        "  <entry>",
        `    <id>${e(x.id)}</id>`,
        `    <title>${e(x.title)}</title>`,
        `    <updated>${e(x.updated)}</updated>`,
        ...(x.published ? [`    <published>${e(x.published)}</published>`] : []),
        `    <link rel="alternate" type="text/html" href="${e(x.link)}"/>`,
        `    <summary type="text">${e(x.summary)}</summary>`,
        `    <content type="text">${e(x.content)}</content>`,
        "  </entry>",
      ].join("\n"),
    )
    .join("\n");
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    '<feed xmlns="http://www.w3.org/2005/Atom">',
    `  <id>${e(f.id)}</id>`,
    `  <title>${e(f.title)}</title>`,
    `  <subtitle>${e(f.subtitle)}</subtitle>`,
    `  <updated>${e(f.updated)}</updated>`,
    `  <link rel="self" type="application/atom+xml" href="${e(f.selfUrl)}"/>`,
    `  <link rel="alternate" type="text/html" href="${e(f.siteUrl)}"/>`,
    `  <author><name>${e(f.author)}</name></author>`,
    ...(entries ? [entries] : []),
    "</feed>",
    "",
  ].join("\n");
}

/** What the feed knows about one network's escrow. */
export interface FeedNetwork {
  /** "public" or "testnet", as lib/network.ts names them. */
  id: string;
  label: string;
  mainnet: boolean;
  contract: string;
  pendingUpgrade: PendingUpgradeView | null;
  pendingLimits: PendingLimitsView | null;
  events: GovernanceEvent[];
}

const TAG = "tag:getlumenia.com,2026:safety";
const explorer = (net: FeedNetwork, path: string) => `https://stellar.expert/explorer/${net.mainnet ? "public" : "testnet"}/${path}`;

/**
 * One network's entries: its pending proposals first-class, then its events. A pending upgrade and
 * the `upgrade_proposed` event that made it are the same fact: the event is folded into the
 * pending entry (its transaction becomes the entry's link) rather than listed twice.
 */
export function networkEntries(net: FeedNetwork, pageUrl: string, readAt: string): FeedEntry[] {
  const out: FeedEntry[] = [];
  const contractLine = `Contract: ${net.contract} (${net.label.toLowerCase()})`;
  const money = (u: string) => moneyWords(unitsToDecimal(u) ?? "0", net.mainnet);
  let folded: string | null = null;
  const up = net.pendingUpgrade;
  if (up) {
    const made = net.events.find((ev) => ev.name === "upgrade_proposed" && ev.wasmHash === up.wasmHash && ev.notBefore === up.notBefore);
    folded = made?.id ?? null;
    out.push({
      id: `${TAG}/${net.id}/${net.contract}/upgrade/${up.wasmHash}/${up.notBefore}`,
      title: `${net.label}: new escrow code proposed, installable from ${momentWords(up.notBefore)}`,
      updated: isoSeconds(up.proposedAt),
      published: isoSeconds(up.proposedAt),
      link: made?.txHash ? explorer(net, `tx/${made.txHash}`) : pageUrl,
      summary: `New code for the ${net.label.toLowerCase()} escrow is waiting out its notice. It cannot be installed before ${momentWords(up.notBefore)}, and the owner can still withdraw it.`,
      content: [
        contractLine,
        `Proposed wasm sha256: ${up.wasmHash}`,
        `Proposed at: ${isoSeconds(up.proposedAt)} (ledger time ${up.proposedAt})`,
        `Installable from: ${isoSeconds(up.notBefore)} (not_before ${up.notBefore})`,
        ...(made?.txHash ? [`Proposal transaction: ${made.txHash}`] : []),
        `Read live on ${pageUrl}`,
      ].join("\n"),
    });
  }
  const lim = net.pendingLimits;
  if (lim) {
    out.push({
      id: `${TAG}/${net.id}/${net.contract}/limits/${lim.perLink}/${lim.total}/${lim.notBefore}`,
      title: `${net.label}: new escrow limits proposed, from ${momentWords(lim.notBefore)}`,
      updated: isoSeconds(lim.proposedAt),
      published: isoSeconds(lim.proposedAt),
      link: pageUrl,
      summary: `${money(lim.perLink)} per link and ${money(lim.total)} for the whole escrow, appliable from ${momentWords(lim.notBefore)}.`,
      content: [
        contractLine,
        `per_link: ${lim.perLink} (${unitsToDecimal(lim.perLink)} USDC)`,
        `total: ${lim.total} (${unitsToDecimal(lim.total)} USDC)`,
        `Proposed at: ${isoSeconds(lim.proposedAt)}`,
        `Appliable from: ${isoSeconds(lim.notBefore)} (not_before ${lim.notBefore})`,
        `Read live on ${pageUrl}`,
      ].join("\n"),
    });
  }
  for (const ev of net.events) {
    if (ev.id === folded) continue;
    const words = eventWords(ev, net.mainnet);
    const when = ev.at ?? null;
    out.push({
      id: `${TAG}/${net.id}/${net.contract}/event/${ev.id}`,
      title: `${net.label}: ${words.title}`,
      // An event the RPC gave no close time for is dated to the read, never to 1970.
      updated: when ?? readAt,
      ...(when ? { published: when } : {}),
      link: ev.txHash ? explorer(net, `tx/${ev.txHash}`) : explorer(net, `contract/${net.contract}`),
      summary: words.detail,
      content: [
        contractLine,
        `Event: ${ev.name} at ledger ${ev.ledger}${when ? ` (${when})` : ""}`,
        ...(ev.wasmHash ? [`wasm sha256: ${ev.wasmHash}`] : []),
        ...(ev.notBefore !== null ? [`not_before: ${ev.notBefore} (${isoSeconds(ev.notBefore)})`] : []),
        ...(ev.perLink !== null ? [`per_link: ${ev.perLink}`] : []),
        ...(ev.total !== null ? [`total: ${ev.total}`] : []),
        ...(ev.newOwner ? [`new_owner: ${ev.newOwner}`] : []),
        ...(ev.oldOwner ? [`old_owner: ${ev.oldOwner}`] : []),
        ...(ev.txHash ? [`Transaction: ${ev.txHash}`] : []),
        `Event id: ${ev.id}`,
      ].join("\n"),
    });
  }
  return out;
}

/** Newest first by `updated`, ties broken by id so the order is stable. */
export function sortEntries(entries: FeedEntry[]): FeedEntry[] {
  return [...entries].sort((a, b) => (a.updated === b.updated ? (a.id < b.id ? 1 : -1) : a.updated < b.updated ? 1 : -1));
}
