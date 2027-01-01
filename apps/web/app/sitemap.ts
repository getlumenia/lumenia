import type { MetadataRoute } from "next";
import { GUIDES, GUIDES_UPDATED } from "../lib/learn";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://getlumenia.com";

/**
 * sitemap.xml (Next native) — the public surface only.
 *
 * Deliberately excludes everything robots.ts disallows: the claim route (bearer links), the (app)
 * group (someone's own money), and the internal /dev and /spike routes. The guides are
 * enumerated from GUIDES, the same source /learn/[slug] builds its static params from, so a new
 * guide cannot ship without appearing here.
 *
 * lastModified is HAND-MAINTAINED with real content dates (seeded from git history — the honesty
 * rule applies to crawlers too: Google ignores sitemaps whose lastmod visibly lies). When you make
 * a MEANINGFUL copy/content change to a route, bump its date here; do not automate it to the build
 * timestamp (that claims every page changed on every deploy).
 */
const MODIFIED: Record<string, string> = {
  "/": "2026-12-28", // unclaimed money comes back by itself, for real money too
  "/how-it-works": "2026-12-28", // what nobody claims in 7 days goes back by itself
  "/try": "2026-11-12", // the practice-money send section
  "/extension": "2026-10-09", // both store listings live, no "coming soon"
  "/learn": "2026-07-15",
  "/about": "2026-07-16",
  "/developers": "2027-01-01", // one ledger, its two networks
  "/roadmap": "2026-12-28", // what nobody claims goes back to the sender by itself
  "/stats": "2027-01-01", // the two sets of numbers the product has: real money and practice
  "/ledger": "2026-11-12", // the public ledger of practice links, moved here from /near/ledger
  "/tools": "2026-07-16",
  "/tools/verify": "2026-07-16",
  "/tools/link-check": "2026-12-14", // reads every kind of money link, not only the first practice ones
  "/tools/usd-try": "2026-07-18", // live ECB reference rate replaced the stale constant
  "/tools/cost": "2026-07-18", // World Bank citation + copy soften
  "/cash-out": "2026-12-21", // a third mistake: an address copied from a list of past transfers; what the screen refuses
  "/waitlist": "2026-07-16",
  "/brand": "2026-12-28", // the promise says that unclaimed money goes back by itself
  "/privacy": "2026-12-28", // unclaimed money goes back by itself, so the list of links is not needed for it
  "/terms": "2026-10-04", // privacy cross-link
  "/safety": "2026-12-28", // how the return list is counted
};

export default function sitemap(): MetadataRoute.Sitemap {
  const page = (path: string, priority: number, changeFrequency: "weekly" | "monthly"): MetadataRoute.Sitemap[number] => ({
    url: `${SITE_URL}${path}`,
    changeFrequency,
    priority,
    ...(MODIFIED[path] ? { lastModified: MODIFIED[path] } : {}),
  });

  return [
    page("/", 1, "weekly"),
    page("/how-it-works", 0.9, "monthly"),
    page("/try", 0.8, "monthly"),
    page("/learn", 0.7, "monthly"),
    ...GUIDES.map((g) => ({
      url: `${SITE_URL}/learn/${g.slug}`,
      changeFrequency: "monthly" as const,
      priority: 0.6,
      lastModified: GUIDES_UPDATED,
    })),
    page("/extension", 0.6, "monthly"),
    page("/about", 0.6, "monthly"),
    page("/developers", 0.6, "monthly"),
    page("/roadmap", 0.5, "monthly"),
    page("/stats", 0.5, "monthly"),
    page("/ledger", 0.5, "weekly"),
    page("/tools", 0.5, "monthly"),
    page("/tools/verify", 0.4, "monthly"),
    page("/tools/link-check", 0.4, "monthly"),
    page("/tools/usd-try", 0.4, "monthly"),
    page("/tools/cost", 0.4, "monthly"),
    page("/cash-out", 0.4, "monthly"),
    page("/waitlist", 0.4, "monthly"),
    page("/brand", 0.3, "monthly"),
    page("/privacy", 0.3, "monthly"),
    page("/terms", 0.3, "monthly"),
    page("/safety", 0.5, "weekly"),
  ];
}
