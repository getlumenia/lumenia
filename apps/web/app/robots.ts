import type { MetadataRoute } from "next";

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL ?? "https://getlumenia.com";

/**
 * robots.txt (Next native). Until now there was none, so /robots.txt 404'd into the not-found page.
 *
 * The important line is `/c/` — a claim URL is a BEARER link. The secret itself rides in the
 * `#fragment` and never leaves the browser, so a crawler could not spend one, but the URL still
 * names an amount, a sender and a balance id, and those are a stranger's money. They have no
 * business in an index. Disallowing here keeps the claim route's own HTML untouched (it is grant
 * evidence and frozen) while still keeping it out of search.
 *
 * `/v2/c/` is the same bearer link on the Soroban path and needs its own line: it sits at the top
 * level rather than inside the noindexed (app) group, and its amount and sender are query params
 * that render into the OG card.
 *
 * `/claim` is the claim screen of a link made with practice money (the key rides in its #fragment,
 * like the others) and `/try/send` is the screen that makes those links: a money surface, like /send.
 *
 * /spike and /dev are 404 in production already; listing them is belt-and-braces.
 *
 * `/dev$` is anchored, and that matters. A robots rule is a PREFIX match, so a bare `/dev` also
 * disallowed `/developers` — a public marketing page that sitemap.ts has been submitting the whole
 * time. robots wins that argument, so the page was asking to be indexed and being refused, and
 * nothing surfaced it: Lighthouse only reports it as SEO 69 on that one route. `$` ends the match,
 * so this now blocks exactly /dev and nothing that merely starts with it.
 *
 * A "/brand-kit" line used to stand here for the old design workspace. It had the same fault: it
 * also kept crawlers away from /brand-kit-assets/, which is where every picture on the public pages
 * lives. The workspace is gone (/brand-kit redirects to /brand), and so is the line.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: {
      userAgent: "*",
      allow: "/",
      // `/r/` keeps its trailing slash: a bare `/r` prefix would also block /roadmap.
      disallow: ["/c/", "/v2/c/", "/r/", "/request", "/claimed", "/home", "/account", "/activity", "/contacts", "/notifications", "/split", "/send", "/sent/", "/unlock", "/add-money", "/pilot", "/settings", "/start", "/activate", "/welcome", "/try/send", "/claim", "/dev$", "/spike"],
    },
    sitemap: `${SITE_URL}/sitemap.xml`,
    host: SITE_URL,
  };
}
