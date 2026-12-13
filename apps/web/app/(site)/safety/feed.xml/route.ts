/**
 * /safety/feed.xml: the proposals feed the /safety page links to (SOW 3, D3), as Atom (RFC 4287).
 *
 * One entry per pending proposal on each configured network's escrow (new code, new limits), each
 * with the moment before which it cannot be applied, and one per governance event the RPC still
 * holds (about the last seven days: pauses, owner changes, upgrade and limits events). A reader
 * subscribed here hears about a proposal while its waiting period is still running, which is the
 * only window in which anyone can object to it.
 *
 * Read live, like the page (lib/safety/read.ts); regenerated at most every five minutes. A source
 * that could not be read is named in the feed's subtitle, never turned into an entry: an entry is
 * a fact about the contract, and "we could not ask" is not one.
 */
import { atomFeed, networkEntries, sortEntries, type FeedEntry } from "../../../../lib/safety/feed";
import { readProposals, safetyNetworks } from "../../../../lib/safety/read";

export const revalidate = 300;
export const maxDuration = 30;

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://getlumenia.com").replace(/\/+$/, "");

export async function GET(): Promise<Response> {
  const readAt = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const pageUrl = `${SITE}/safety`;
  const nets = safetyNetworks();
  const reads = await Promise.all(nets.map((net) => readProposals(net)));

  const entries: FeedEntry[] = [];
  const unread: string[] = [];
  nets.forEach((net, i) => {
    const r = reads[i]!;
    const where = net.label.toLowerCase();
    if (r.pendingUpgrade.state === "error") unread.push(`the ${where} escrow's pending code`);
    if (r.pendingLimits.state === "error") unread.push(`the ${where} escrow's pending limits`);
    if (!r.governance.ok) unread.push(`the ${where} escrow's recent events`);
    else if (!r.governance.value.complete) unread.push(`part of the ${where} escrow's recent events`);
    entries.push(
      ...networkEntries(
        {
          id: net.id,
          label: net.label,
          mainnet: net.mainnet,
          contract: net.contract,
          pendingUpgrade: r.pendingUpgrade.state === "value" ? r.pendingUpgrade.value : null,
          pendingLimits: r.pendingLimits.state === "value" ? r.pendingLimits.value : null,
          events: r.governance.ok ? r.governance.value.events : [],
        },
        `${pageUrl}#${net.anchor}`,
        readAt,
      ),
    );
  });

  const sorted = sortEntries(entries);
  const subtitle =
    `Pending changes to the escrow contracts that hold Lumenia links, each with the moment before which it cannot be applied, and the owner's actions of about the last seven days. Read ${readAt}.` +
    (unread.length ? ` Could not be read this time: ${unread.join("; ")}.` : "");
  const xml = atomFeed({
    id: "tag:getlumenia.com,2026:safety",
    title: "Lumenia safety: proposed changes and owner actions",
    subtitle,
    selfUrl: `${SITE}/safety/feed.xml`,
    siteUrl: pageUrl,
    updated: sorted[0]?.updated ?? readAt,
    author: "Lumenia",
    entries: sorted,
  });
  return new Response(xml, { headers: { "content-type": "application/atom+xml; charset=utf-8" } });
}
