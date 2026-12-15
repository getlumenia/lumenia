/**
 * Link-privacy self-test (D2 private links): what a claim link, and everything sent about it, may
 * say about the money and the person behind it. Offline, no keys, no escrow.
 *
 *   [a] the URL. A private link (the default) carries no amount anywhere and the sender's name only
 *       after the '#'; a rich one (the sender's explicit choice) is the pre-D2 link plus
 *       `preview=rich` before `src`. Every shape is held byte for byte to the contract written out by
 *       hand, and round-trips through the readers the claim pages use (parseClaimFragment,
 *       readClaimQuery, splitGroupHint). A hostile name comes back as the literal name it is, and
 *       never as a parameter.
 *   [b] the beacon. What lib/events.ts sends about a claim or a send: an event name, hashed ids and
 *       counters, never a URL, a fragment, a name or an amount, whatever the caller hands it.
 *       Since D3 (2026-10-09) a link carries a name only when the sender typed one: an empty name
 *       writes no `s=` in either shape, and the send screens start the field empty (a source check
 *       on app/(app)/send and app/(app)/group holds that).
 *   [c] the headers. The claim routes answer no-referrer and noindex (next.config.ts), so a claim page
 *       never hands its URL to a third party and never lands in a search index. And the policy every
 *       page gets, the claim routes included (leak audit row 14): no remote script, a connect-src
 *       limited to our two Workers and the public Stellar servers, no remote image host.
 *   [d] the analytics scope (leak audit row 9): only the public site's layout, app/(site)/layout.tsx,
 *       imports a Vercel analytics package, so the claim routes and the money screens never load it.
 *
 * RUN: pnpm --filter @lumenia/web test:linkprivacy   (offline, no keys, no network)
 */
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import nextConfig from "../next.config";
import { makeLinkSeed, parseLinkFragment, passwordFragment } from "./claim-password";
import { sendEvent } from "./events";
import {
  MAX_POOL_SLOTS,
  MIN_POOL_SLOTS,
  RICH_PREVIEW_PARAM,
  RICH_PREVIEW_VALUE,
  claimFragment,
  parseClaimFragment,
  parseSlots,
  readClaimQuery,
  sanitizeSenderName,
} from "./link-fragment";
import * as preview from "./link-preview";
import * as lumendrop from "./lumendrop";
import { testnetConfig } from "./network";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  cond ? passed++ : failed++;
}

function threw(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}

const hex = (b: Uint8Array): string => Buffer.from(b).toString("hex");

/** apps/web, for the checks that read the source itself. */
const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));

/* ------------------------------------ [a] the references ------------------------------------
 * Written out by hand from SPEC section 1 / the v2LinkUrl doc comment. If this test and v2LinkUrl
 * disagree, v2LinkUrl is the one that is wrong; do not edit these to follow it.
 *
 * One change to a name since, decided 2026-12-15: the apostrophe and the round brackets are written
 * in percent form too, in both shapes, because an app may end a link at one of them.
 */
const nameRef = (name: string): string => encodeURIComponent(name).replace(/'/g, "%27").replace(/\(/g, "%28").replace(/\)/g, "%29");
interface Shape {
  webOrigin: string;
  linkHex: string;
  amount: string;
  from: string;
  key: string;
  slots?: number;
  locked: boolean;
  mainnet: boolean;
  seeded: boolean;
  src?: string;
}

/** PRIVATE: the public markers in the query (no '?' when there are none), the rest after the '#'. */
function privateRef(o: Shape): string {
  const q = [
    o.slots !== undefined ? `g=${o.slots}` : "",
    o.mainnet ? "n=public" : "",
    o.seeded ? "seeded=1" : "",
    o.src !== undefined ? `src=${o.src}` : "",
  ]
    .filter(Boolean)
    .join("&");
  const name = o.from.trim();
  const fragment = `${o.key}${name ? `&s=${nameRef(name)}` : ""}${o.slots !== undefined ? `&g=${o.slots}` : ""}${o.locked ? "&p=1" : ""}`;
  return `${o.webOrigin.replace(/\/$/, "")}/v2/c/${o.linkHex}${q ? `?${q}` : ""}#${fragment}`;
}

/**
 * RICH: the pre-D2 query, then `preview=rich`, then `src`; the pre-D2 fragment (the key and the `g`
 * copy). One change since, decided in D3 (2026-10-09): a sender with no name (empty after trimming)
 * gets no `s=` at all. A name is still written exactly as given.
 */
function richRef(o: Shape): string {
  const q =
    `a=${encodeURIComponent(o.amount)}${o.from.trim() ? `&s=${nameRef(o.from)}` : ""}` +
    `${o.slots !== undefined ? `&g=${o.slots}` : ""}${o.locked ? "&p=1" : ""}${o.mainnet ? "&n=public" : ""}${o.seeded ? "&seeded=1" : ""}` +
    `&preview=rich${o.src !== undefined ? `&src=${o.src}` : ""}`;
  const fragment = o.slots !== undefined ? `${o.key}&g=${o.slots}` : o.key;
  return `${o.webOrigin.replace(/\/$/, "")}/v2/c/${o.linkHex}?${q}#${fragment}`;
}

/**
 * Names a sender can type, and the name a claim screen may print for each: no bidi or control
 * character, trimmed, at most 24 UTF-16 units and never half an emoji, null when nothing is left.
 * Non-ASCII is spelled as escapes.
 */
const NAMES: { from: string; shown: string | null; why: string }[] = [
  { from: "Ayse", shown: "Ayse", why: "a plain name" },
  { from: "Ayse's", shown: "Ayse's", why: "an apostrophe" },
  { from: "Ali (M.Can)", shown: "Ali (M.Can)", why: "round brackets, and a dot" },
  { from: "Ay&p=1#S", shown: "Ay&p=1#S", why: "a lock marker and a second fragment" },
  { from: "x&g=6", shown: "x&g=6", why: "a share count" },
  { from: "100% #1 & a=5", shown: "100% #1 & a=5", why: "an amount, and a percent sign" },
  { from: "Ali n=public&src=web", shown: "Ali n=public&src=web", why: "a network switch and a second src" },
  { from: "x&preview=rich&s=Mallory", shown: "x&preview=rich&s=Mallory", why: "the rich flag and a second name" },
  { from: "\u202Eevil\u202C Corp", shown: "evil Corp", why: "a right-to-left override" },
  { from: "A\u200Fy\u2066s\u2069e\u061C", shown: "Ayse", why: "bidi marks and isolates" },
  { from: "Ay\u0000s\u0007e\u0085\u009F", shown: "Ayse", why: "C0 and C1 controls" },
  { from: "A".repeat(300), shown: "A".repeat(24), why: "300 characters" },
  { from: "A".repeat(23) + "\u{1F600}", shown: "A".repeat(23), why: "an emoji cut in half at 24" },
  { from: "\u{1F600}".repeat(12), shown: "\u{1F600}".repeat(12), why: "twelve emoji, exactly 24 units" },
  { from: "M\u00FCge \u2615 \u00E7\u015F?x=1&y=2", shown: "M\u00FCge \u2615 \u00E7\u015F?x=1&y=2", why: "non-ASCII, a '?' and an '='" },
  { from: "  Ayse  ", shown: "Ayse", why: "surrounding spaces" },
  { from: "", shown: null, why: "empty" },
  { from: "   ", shown: null, why: "blank" },
];

const ORIGINS = ["https://getlumenia.com", "https://getlumenia.com/", "http://localhost:3000"];
const AMOUNTS = ["2.50", "0.2000000", "1234.5678"];
const SLOTS = 3;

/* ---------------------------------------- [a] ---------------------------------------- */
function sectionA() {
  console.log("[a] the URL: private by default, rich only by choice, and every reader gets back what was written");

  interface Case {
    group: boolean;
    locked: boolean;
    mainnet: boolean;
    seeded: boolean;
    src: boolean;
    rich: boolean;
  }
  const cases: Case[] = [];
  for (const group of [false, true])
    for (const locked of [false, true])
      for (const mainnet of [false, true])
        for (const seeded of [false, true])
          for (const src of [false, true])
            for (const rich of [false, true]) cases.push({ group, locked, mainnet, seeded, src, rich });

  interface Built {
    c: Case;
    name: (typeof NAMES)[number];
    shape: Shape;
    link: Keypair;
    seed: Uint8Array | null;
    url: string;
    reference: string;
  }
  const built: Built[] = [];
  let i = 0;
  for (const c of cases) {
    for (const name of NAMES) {
      const link = Keypair.random();
      const seed = c.locked ? makeLinkSeed() : null;
      const shape: Shape = {
        webOrigin: ORIGINS[i % ORIGINS.length]!,
        linkHex: hex(link.rawPublicKey()),
        amount: AMOUNTS[i % AMOUNTS.length]!,
        from: name.from,
        key: seed ? passwordFragment(seed) : link.secret(),
        ...(c.group ? { slots: SLOTS } : {}),
        locked: c.locked,
        mainnet: c.mainnet,
        seeded: c.seeded,
        ...(c.src ? { src: "ext" } : {}),
      };
      i++;
      const url = lumendrop.v2LinkUrl({
        webOrigin: shape.webOrigin,
        linkHex: shape.linkHex,
        amount: shape.amount,
        from: shape.from,
        fragment: shape.key,
        ...(c.group ? { slots: SLOTS } : {}),
        passwordLocked: c.locked,
        mainnet: c.mainnet,
        seeded: c.seeded,
        ...(c.src ? { src: "ext" } : {}),
        ...(c.rich ? { preview: "rich" as const } : {}),
      });
      built.push({ c, name, shape, link, seed, url, reference: c.rich ? richRef(shape) : privateRef(shape) });
    }
  }
  const priv = built.filter((b) => !b.c.rich);
  const rich = built.filter((b) => b.c.rich);
  const beforeHash = (u: string) => u.slice(0, u.indexOf("#"));
  const afterHash = (u: string) => u.slice(u.indexOf("#") + 1);

  // --- byte for byte ---
  const privWrong = priv.filter((b) => b.url !== b.reference);
  ok(`private: ${priv.length} links (single and group x locked x network x seeded x src x ${NAMES.length} names) are the contract, byte for byte`, privWrong.length === 0, privWrong[0] ? `${privWrong[0].url}  vs  ${privWrong[0].reference}` : "");
  const richWrong = rich.filter((b) => b.url !== b.reference);
  ok(`rich: ${rich.length} links are the pre-D2 link plus preview=rich before src, byte for byte`, richWrong.length === 0, richWrong[0] ? `${richWrong[0].url}  vs  ${richWrong[0].reference}` : "");
  // The fragment is what the claim page splits, so a parser that re-escaped any of it would move the
  // name or the key.
  ok(
    "a URL parser keeps every link exactly as built, so a browser's location.hash is these bytes",
    built.every((b) => new URL(b.url).href === b.url && new URL(b.url).hash === `#${afterHash(b.url)}`),
  );
  ok("no link holds a sign an app may end it at, whatever the name", built.every((b) => !/['"()<>,;\s]/.test(b.url)));

  // --- what a private link may not carry ---
  ok(
    "the amount, in any spelling, and 'a=' are absent from every private link",
    priv.every((b) => !b.url.includes(b.shape.amount) && !b.url.includes(encodeURIComponent(b.shape.amount)) && !b.url.includes("a=")),
  );
  ok(
    "the sender's name never appears before the '#' of a private link, raw or encoded",
    priv.every((b) => {
      const name = b.shape.from.trim();
      return !name || (!beforeHash(b.url).includes(encodeURIComponent(name)) && !beforeHash(b.url).includes(name));
    }),
  );
  ok("no private link carries s=, p=, a= or preview= in its query", priv.every((b) => [...new URL(b.url).searchParams.keys()].every((k) => !["a", "s", "p", "preview"].includes(k))));
  ok(
    "a private link with nothing public to say has no query at all, not even the '?'",
    priv.filter((b) => !b.c.group && !b.c.mainnet && !b.c.seeded && !b.c.src).every((b) => !b.url.includes("?")),
  );
  ok(
    "an empty or blank name puts no &s= in the fragment",
    priv.filter((b) => b.name.from.trim() === "").every((b) => !afterHash(b.url).includes("&s=")),
  );
  // D3: what /send and /group make when the sender types nothing, which is now the default.
  const unnamed = built.filter((b) => b.name.from.trim() === "");
  ok(
    `a link made with no name typed (${unnamed.length} of them, private and rich) has no s= anywhere: not in the query, not after the '#'`,
    unnamed.length > 0 && unnamed.every((b) => !new URL(b.url).searchParams.has("s") && !/[#&]s=/.test(afterHash(b.url)) && !b.url.includes("Someone")),
  );
  {
    const kp = Keypair.random();
    const plain = lumendrop.v2LinkUrl({ webOrigin: "https://getlumenia.com", linkHex: hex(kp.rawPublicKey()), amount: "2.50", from: "", fragment: kp.secret() });
    ok(
      "the default private link, exactly: /v2/c/<id>#<key> and nothing else",
      plain === `https://getlumenia.com/v2/c/${hex(kp.rawPublicKey())}#${kp.secret()}` && !afterHash(plain).includes("s="),
      plain.replace(kp.secret(), "<key>"),
    );
    ok("  ...and its claim screen reads no name from it (it prints \"Someone\")", parseClaimFragment(new URL(plain).hash).from === null);
  }
  // A link that carries a name keeps working: the reader still gets it back (old links included).
  ok(
    "a link that carries s= still reads back its name (private: after the '#', rich: from the query)",
    built.filter((b) => b.name.shown !== null).every((b) => (b.c.rich ? readClaimQuery(new URL(b.url).search).queryName : parseClaimFragment(new URL(b.url).hash).from) === b.name.shown),
  );

  // --- what every link must hold to ---
  ok(
    "the key (the S... secret or the p1. seed) is only after the '#', first there, and nowhere else",
    built.every((b) => afterHash(b.url).startsWith(b.shape.key) && b.url.indexOf(b.shape.key) === b.url.indexOf("#") + 1 && b.url.split(b.shape.key).length === 2),
  );
  ok("there is exactly one '#', whatever the name", built.every((b) => b.url.split("#").length === 2));
  ok("the path is the link id and nothing else", built.every((b) => new URL(b.url).pathname === `/v2/c/${b.shape.linkHex}`));
  ok(
    "n=public is in the query iff the link is mainnet, once, in both shapes",
    built.every((b) => {
      const all = new URL(b.url).searchParams.getAll("n");
      return b.c.mainnet ? all.length === 1 && all[0] === "public" : all.length === 0;
    }),
  );
  ok(
    "src is the LAST query parameter and appears once, whenever it is there",
    built.filter((b) => b.c.src).every((b) => {
      const keys = [...new URL(b.url).searchParams.keys()];
      return keys[keys.length - 1] === "src" && keys.filter((k) => k === "src").length === 1 && /[?&]src=ext#/.test(b.url);
    }),
  );
  ok(
    "the query is g, n, seeded, src (private) or a, s, g, p, n, seeded, preview, src (rich): in that order, each only when it applies (s only with a name)",
    built.every((b) => {
      const c = b.c;
      const want = c.rich
        ? ["a", ...(b.name.from.trim() ? ["s"] : []), ...(c.group ? ["g"] : []), ...(c.locked ? ["p"] : []), ...(c.mainnet ? ["n"] : []), ...(c.seeded ? ["seeded"] : []), "preview", ...(c.src ? ["src"] : [])]
        : [...(c.group ? ["g"] : []), ...(c.mainnet ? ["n"] : []), ...(c.seeded ? ["seeded"] : []), ...(c.src ? ["src"] : [])];
      return [...new URL(b.url).searchParams.keys()].join(",") === want.join(",");
    }),
  );

  // --- the readers the claim pages use ---
  const fragWrong = built.filter((b) => {
    const f = parseClaimFragment(new URL(b.url).hash);
    if (f.key !== b.shape.key || f.slots !== (b.c.group ? SLOTS : null)) return true;
    // A rich fragment is the pre-D2 one: no name and no lock in it (both are in its query).
    return b.c.rich ? f.from !== null || f.passwordLocked : f.from !== b.name.shown || f.passwordLocked !== b.c.locked;
  });
  ok(
    "parseClaimFragment reads back the key, the share count and, from a private link, the name as shown and the lock",
    fragWrong.length === 0,
    fragWrong[0] ? `${fragWrong[0].name.why}: ${JSON.stringify(parseClaimFragment(new URL(fragWrong[0].url).hash).from)}` : "",
  );
  const queryWrong = built.filter((b) => {
    const q = readClaimQuery(new URL(b.url).search);
    const markers = q.mainnet === b.c.mainnet && q.slots === (b.c.group ? SLOTS : null) && q.seeded === b.c.seeded && q.rich === b.c.rich && q.legacy === b.c.rich;
    return !(markers && (b.c.rich ? q.queryName === b.name.shown && q.queryLocked === b.c.locked : q.queryName === null && !q.queryLocked));
  });
  ok(
    "readClaimQuery: n, g and seeded from every link; the name and the lock only from a rich query, and the name as shown",
    queryWrong.length === 0,
    queryWrong[0] ? `${queryWrong[0].name.why} ${queryWrong[0].c.rich ? "rich" : "private"}` : "",
  );
  ok(
    "splitGroupHint (the claim button's reader) agrees with parseClaimFragment on every link",
    built.every((b) => {
      const s = lumendrop.splitGroupHint(new URL(b.url).hash);
      const f = parseClaimFragment(new URL(b.url).hash);
      return s.fragment === f.key && s.slots === f.slots && s.from === f.from && s.passwordLocked === f.passwordLocked;
    }),
  );
  ok(
    "the key that comes back opens exactly what was escrowed (the secret, or the same seed)",
    built.every((b) => {
      const parsed = parseLinkFragment(parseClaimFragment(new URL(b.url).hash).key);
      if (b.seed) return parsed?.kind === "password" && hex(parsed.seed) === hex(b.seed);
      return parsed?.kind === "key" && Keypair.fromSecret(parsed.secret).publicKey() === b.link.publicKey();
    }),
  );
  const hostile = (name: string) => priv.filter((b) => b.name.from === name);
  ok(
    "a hostile name injects nothing: Ay&p=1#S locks nothing, x&g=6 adds no share count, a=5 no amount, n=public no network, preview=rich no preview",
    hostile("Ay&p=1#S").every((b) => b.c.locked || !parseClaimFragment(new URL(b.url).hash).passwordLocked) &&
      hostile("x&g=6").every((b) => b.c.group || parseClaimFragment(new URL(b.url).hash).slots === null) &&
      hostile("100% #1 & a=5").every((b) => !new URL(b.url).searchParams.has("a") && !readClaimQuery(new URL(b.url).search).legacy) &&
      hostile("Ali n=public&src=web").every((b) => b.c.mainnet || !readClaimQuery(new URL(b.url).search).mainnet) &&
      hostile("x&preview=rich&s=Mallory").every((b) => !readClaimQuery(new URL(b.url).search).rich && parseClaimFragment(new URL(b.url).hash).from === "x&preview=rich&s=Mallory"),
  );

  // --- the pieces, one at a time ---
  const nameWrong = NAMES.filter((n) => sanitizeSenderName(encodeURIComponent(n.from)) !== n.shown);
  ok(`sanitizeSenderName prints each of ${NAMES.length} names as the table says`, nameWrong.length === 0, nameWrong.map((n) => n.why).join(", "));
  ok(
    "  ...and what it prints is always well formed (it can be encoded again) and at most 24 units",
    NAMES.every((n) => n.shown === null || (!threw(() => encodeURIComponent(n.shown!)) && n.shown.length <= 24)),
  );
  ok(
    "  ...null and undefined are no name, and malformed percent-encoding is no name",
    sanitizeSenderName(null) === null && sanitizeSenderName(undefined) === null && sanitizeSenderName("%E0%A4%A") === null && sanitizeSenderName("100%") === null,
  );
  const empty = parseClaimFragment("");
  ok(
    'parseClaimFragment("") and ("#") are no key, no name, no count, no lock',
    [empty, parseClaimFragment("#")].every((f) => f.key === "" && f.from === null && f.slots === null && f.passwordLocked === false),
  );
  const secret = Keypair.random().secret();
  ok(
    "  ...the first of a repeated parameter wins, unknown ones and bare words are ignored",
    (() => {
      const f = parseClaimFragment(`${secret}&s=Ayse&x=1&s=Mallory&bare&=v&p=0&p=1&g=4&g=6`);
      return f.key === secret && f.from === "Ayse" && f.passwordLocked === false && f.slots === 4;
    })(),
  );
  ok(
    "  ...a malformed name is no name and leaves the key and the rest alone",
    (() => {
      const f = parseClaimFragment(`${secret}&s=%E0%A4%A&g=6&p=1`);
      return f.key === secret && f.from === null && f.slots === 6 && f.passwordLocked;
    })(),
  );
  ok(
    "  ...the count goes through parseSlots (6x, 0x6, 600 and 1 are no count) and p is locked only for exactly 1",
    ["6x", "0x6", "600", "1", "6.0", ""].every((g) => parseClaimFragment(`${secret}&g=${g}`).slots === null) &&
      ["true", "01", "", "yes"].every((p) => !parseClaimFragment(`${secret}&p=${p}`).passwordLocked),
  );
  ok(
    "claimFragment builds the key, then &s=, then &g=, then &p=1, each only when it applies",
    claimFragment({ key: secret }) === secret &&
      claimFragment({ key: secret, from: "  " }) === secret &&
      claimFragment({ key: secret, from: " Ay&e ", slots: 6, passwordLocked: true }) === `${secret}&s=Ay%26e&g=6&p=1` &&
      claimFragment({ key: secret, slots: 6 }) === `${secret}&g=6`,
  );
  ok(
    "claimFragment refuses a key that is empty or could be read back as something else",
    ["", "S&p=1", "a=b", "S#x", "S x", "S\n", "S%26", `${secret}&s=x`].every((bad) => threw(() => claimFragment({ key: bad }))),
  );

  const want = readClaimQuery("?a=5&s=Ay%20se&g=3&p=1&n=public&seeded=1&preview=rich&src=ext");
  ok(
    "readClaimQuery reads location.search, a bare query string, a URLSearchParams and a Next.js record the same way",
    [
      readClaimQuery("a=5&s=Ay%20se&g=3&p=1&n=public&seeded=1&preview=rich&src=ext"),
      readClaimQuery(new URLSearchParams("a=5&s=Ay%20se&g=3&p=1&n=public&seeded=1&preview=rich&src=ext")),
      readClaimQuery({ a: "5", s: ["Ay se", "Mallory"], g: "3", p: "1", n: "public", seeded: "1", preview: "rich", src: "ext", unrelated: undefined }),
    ].every((q) => JSON.stringify(q) === JSON.stringify(want)) &&
      want.mainnet && want.slots === 3 && want.seeded && want.rich && want.legacy && want.queryName === "Ay se" && want.queryLocked,
    JSON.stringify(want),
  );
  ok(
    "  ...it answers with the seven fields and nothing else: the amount in `a` is never handed back",
    Object.keys(want).sort().join(",") === "legacy,mainnet,queryLocked,queryName,rich,seeded,slots",
  );
  ok(
    "  ...a private link with ?s= or ?p=1 appended gets no name and no lock from them",
    (() => {
      const q = readClaimQuery("?g=3&s=Mallory&p=1");
      return q.queryName === null && q.queryLocked === false && q.slots === 3 && !q.legacy && !q.rich;
    })(),
  );
  ok(
    "  ...a legacy link (the query carries a, even empty) is believed about its name and its lock",
    readClaimQuery("?a=&s=Ayse&p=1").legacy && readClaimQuery("?a=&s=Ayse&p=1").queryName === "Ayse" && readClaimQuery("?a=&s=Ayse&p=1").queryLocked,
  );
  ok(
    "  ...a legacy name with a percent sign comes back intact (decoded once, not twice)",
    readClaimQuery(`?a=1&s=${encodeURIComponent("100% #1")}`).queryName === "100% #1" && readClaimQuery({ a: "1", s: "100% #1" }).queryName === "100% #1",
  );
  ok(
    "  ...a fragment handed in by mistake is never read as a value",
    (() => {
      const q = readClaimQuery(`?g=3#${secret}&s=Mallory&p=1`);
      return q.slots === 3 && q.queryName === null && !q.queryLocked;
    })(),
  );
  ok(
    "the rich flag is preview=rich, the same constants in link-fragment and link-preview",
    RICH_PREVIEW_PARAM === "preview" && RICH_PREVIEW_VALUE === "rich" && preview.RICH_PREVIEW_PARAM === RICH_PREVIEW_PARAM && preview.RICH_PREVIEW_VALUE === RICH_PREVIEW_VALUE,
  );
  ok(
    "lumendrop re-exports the pool bounds and parseSlots from link-fragment, unchanged",
    lumendrop.parseSlots === parseSlots && lumendrop.MIN_POOL_SLOTS === MIN_POOL_SLOTS && lumendrop.MAX_POOL_SLOTS === MAX_POOL_SLOTS && MIN_POOL_SLOTS === 2 && MAX_POOL_SLOTS === 30,
  );

  // D3, on the screens themselves: the name field starts empty and an empty one is passed as empty.
  for (const screen of ["send", "group"]) {
    const src = readFileSync(join(WEB_ROOT, "app", "(app)", screen, "page.tsx"), "utf8");
    ok(
      `app/(app)/${screen}: the "Sent as" field is never filled in for the sender (no @name lookup, no fallback name)`,
      !/\bhandleOf\b/.test(src) && !/from\.trim\(\)\s*\|\|\s*"Someone"\s*;/.test(src) && /const senderName = from\.trim\(\);/.test(src) && /const \[from, setFrom\] = useState\(""\);/.test(src),
    );
    ok(`  ...and it shows where a typed name goes, the moment one is typed`, /from\.trim\(\) && <p[^>]*>\{copy\.link\.nameNote\}<\/p>/.test(src));
  }

  // What the send screens may put in the console, and which origin they mint a link against. The
  // uncertain error carries the whole claim URL (DepositUncertainError.link), bearer key included,
  // so a console line that formats the error object is the link in a bug report; and a link minted
  // against window.location.origin on a preview deployment or the www host points there.
  for (const screen of ["send", "group"]) {
    const src = readFileSync(join(WEB_ROOT, "app", "(app)", screen, "page.tsx"), "utf8");
    const calls = [...src.matchAll(/console\.(?:log|warn|error|info|debug|trace)\(([\s\S]*?)\);/g)].map((m) => m[1]!);
    ok(
      `app/(app)/${screen}: every console call logs errorName(e) and the record id, never the error itself, its message or the link`,
      calls.length > 0 &&
        calls.every((args) => {
          const rest = args.replace(/errorName\(e\)/g, "");
          return !/\be\b/.test(rest) && !/\.link\b|\.message\b|String\(|JSON\.stringify|\$\{/.test(rest);
        }),
      calls.join(" | "),
    );
    ok(
      `app/(app)/${screen}: the deposit's link is minted against NEXT_PUBLIC_SITE_URL, with window.location.origin only as the fallback`,
      /webOrigin: linkOrigin\(process\.env\.NEXT_PUBLIC_SITE_URL, window\.location\.origin\)/.test(src) && !/webOrigin: window\.location\.origin/.test(src),
    );
  }
  ok(
    "linkOrigin: the site URL's origin, without its path, query, fragment or trailing slash",
    lumendrop.linkOrigin("https://getlumenia.com/", "https://preview.vercel.app") === "https://getlumenia.com" &&
      lumendrop.linkOrigin("https://getlumenia.com/some/path?x=1#y", "https://preview.vercel.app") === "https://getlumenia.com" &&
      lumendrop.linkOrigin("  https://getlumenia.com  ", "https://preview.vercel.app") === "https://getlumenia.com",
  );
  ok(
    "  ...unset, empty, a bare host or a non-http scheme: the page's origin, its trailing slash dropped",
    lumendrop.linkOrigin(undefined, "https://preview.vercel.app/") === "https://preview.vercel.app" &&
      lumendrop.linkOrigin(null, "https://p.test") === "https://p.test" &&
      lumendrop.linkOrigin("", "https://p.test") === "https://p.test" &&
      lumendrop.linkOrigin("   ", "https://p.test") === "https://p.test" &&
      lumendrop.linkOrigin("getlumenia.com", "https://p.test") === "https://p.test" &&
      lumendrop.linkOrigin("javascript:alert(1)", "https://p.test") === "https://p.test",
  );
  ok("  ...and http stays, for a local build", lumendrop.linkOrigin("http://localhost:3000/", "https://p.test") === "http://localhost:3000");
  ok("errorName: the class of an error, the type of anything else, never its message", lumendrop.errorName(new lumendrop.DepositUncertainError("ab".repeat(32), "https://x/#SECRET", 1)) === "DepositUncertainError" && lumendrop.errorName(new TypeError("https://x/#SECRET")) === "TypeError" && lumendrop.errorName("https://x/#SECRET") === "string");
}

/* ---------------------------------------- [b] ---------------------------------------- */
async function sectionB() {
  console.log("\n[b] the beacon: an event name, hashed ids and counters, never a link, a name or an amount");
  const realFetch = globalThis.fetch;
  const navDesc = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const bodies: { event: string; claimId: string; body: string }[] = [];
  let current = { event: "", claimId: "" };
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    bodies.push({ ...current, body: String(init?.body ?? "") });
    return new Response("{}", { status: 200 });
  }) as typeof fetch;
  // No page and no sendBeacon: the worker road, a keepalive fetch whose body is the beacon's body
  // byte for byte (lib/ext-seam.selftest.ts [f] holds the two to each other).
  Object.defineProperty(globalThis, "navigator", { value: {}, configurable: true, writable: true, enumerable: true });
  try {
    const net = testnetConfig();
    const kp = Keypair.random();
    const linkHex = hex(kp.rawPublicKey());
    const account = Keypair.random().publicKey();
    const privateLink = lumendrop.v2LinkUrl({ webOrigin: "https://getlumenia.com", linkHex, amount: "2.50", from: "Ayse", fragment: kp.secret(), mainnet: true, seeded: true, src: "ext" });
    const richLink = lumendrop.v2LinkUrl({ webOrigin: "https://getlumenia.com", linkHex, amount: "2.50", from: "Ayse", fragment: kp.secret(), preview: "rich" });
    // What the claim pages and the send screens pass, and what a careless caller might pass instead.
    const fired: [string, string, string | undefined, Parameters<typeof sendEvent>[3]][] = [
      ["claim_opened", linkHex, undefined, { net, seeded: true }],
      ["claim_succeeded", linkHex, account, { net, seeded: true, durationS: 12.7, src: "ext" }],
      ["claim_failed", linkHex, account, { net }],
      ["send_started", account, account, { net }],
      ["send_link_created", account, account, { net, src: "ext" }],
      ["link_shared", linkHex, account, { net }],
      ["claim_opened", privateLink, undefined, { net }],
      ["claim_opened", richLink, privateLink, { net }],
    ];
    for (const [event, claimId, acct, opts] of fired) {
      current = { event, claimId };
      await sendEvent(event, claimId, acct, opts);
    }
    current = { event: "claim_amount_shown", claimId: linkHex };
    await sendEvent("claim_amount_shown", linkHex, account, { net });

    ok(`${fired.length} allowlisted events made ${fired.length} bodies, and an event off the allowlist made none`, bodies.length === fired.length, `${bodies.length} bodies`);
    const parsed = bodies.map((b) => ({ ...b, json: JSON.parse(b.body) as Record<string, unknown> }));
    const allowed = new Set(["event", "cid", "aid", "seeded", "dur", "src", "once"]);
    const onces = parsed.filter((p) => p.json.src !== "ext").map((p) => String(p.json.once));
    ok("a website message carries 16 random hex characters, never the same twice, and an extension's carries none", onces.length > 0 && onces.every((o) => /^[0-9a-f]{16}$/.test(o)) && new Set(onces).size === onces.length && parsed.every((p) => p.json.src !== "ext" || !("once" in p.json)));
    ok("every body's keys are a subset of event, cid, aid, seeded, dur, src and once", parsed.every((p) => Object.keys(p.json).every((key) => allowed.has(key))), parsed.map((p) => Object.keys(p.json).join("+")).join(" "));
    ok("  ...and `event` is the event that was fired", parsed.every((p) => p.json.event === p.event));
    ok(
      "the ids are 16 hex characters of a hash: never the raw id, never a piece of it",
      parsed.every((p) => /^[0-9a-f]{16}$/.test(String(p.json.cid)) && p.json.cid !== p.claimId && !p.body.includes(p.claimId) && (p.json.aid === undefined || /^[0-9a-f]{16}$/.test(String(p.json.aid)))),
    );
    ok(
      'no body holds a URL, a fragment or a dollar sign: no "http", no "#", no "$", no "/v2/c/"',
      parsed.every((p) => !p.body.includes("http") && !p.body.includes("#") && !p.body.includes("$") && !p.body.includes("/v2/c/")),
    );
    ok(
      "no body holds an amount (no decimal number at all), the name, the key or the account",
      parsed.every((p) => !/\d\.\d/.test(p.body) && !p.body.includes("2.50") && !p.body.includes("Ayse") && !p.body.includes(kp.secret()) && !p.body.includes(account)),
    );
    ok("a duration is whole seconds, never the decimal it was measured as", parsed.filter((p) => "dur" in p.json).every((p) => p.json.dur === 12));
    ok(
      "a link handed in as the claim id hashes to an id like any other (the link itself never leaves)",
      parsed.slice(-2).every((p) => /^[0-9a-f]{16}$/.test(String(p.json.cid)) && !p.body.includes("preview") && !p.body.includes("s=") && !p.body.includes("n=public")),
    );
  } finally {
    globalThis.fetch = realFetch;
    if (navDesc) Object.defineProperty(globalThis, "navigator", navDesc);
    else Reflect.deleteProperty(globalThis, "navigator");
  }
}

/* ---------------------------------------- [c] ---------------------------------------- */
async function sectionC() {
  console.log("\n[c] the headers: the claim routes send no referrer and ask not to be indexed");
  const entries = (await nextConfig.headers?.()) ?? [];
  const baseline = entries.findIndex((e) => e.source === "/:path*");
  ok("next.config.ts answers headers(), with the site-wide baseline", entries.length > 0 && baseline >= 0, `${entries.length} entries`);
  for (const source of ["/c/:id", "/c/:id/:path*", "/v2/c/:linkHex"]) {
    const at = entries.findIndex((e) => e.source === source);
    const h = new Map((entries[at]?.headers ?? []).map((x) => [x.key.toLowerCase(), x.value]));
    ok(
      `${source}: Referrer-Policy no-referrer and X-Robots-Tag noindex, nofollow`,
      at >= 0 && h.get("referrer-policy") === "no-referrer" && /\bnoindex\b/.test(h.get("x-robots-tag") ?? "") && /\bnofollow\b/.test(h.get("x-robots-tag") ?? ""),
      at >= 0 ? JSON.stringify(Object.fromEntries(h)) : "missing",
    );
    ok("  ...and it comes after the baseline, so its Referrer-Policy is the one that stands", at > baseline);
    ok("  ...and it sets no Content-Security-Policy of its own, so the baseline policy below is the one it gets", !h.has("content-security-policy"));
  }

  /* The policy every page gets, the claim routes included (leak audit row 14). Read as it ships
     (NODE_ENV=production) and as `next dev` serves it: the two differ only by the development hosts. */
  const allowedConnect = new Set(
    [
      "'self'",
      "https://lumenia-sponsor.avakit.workers.dev",
      "https://lumenia-sponsor-mainnet.avakit.workers.dev",
      "https://horizon-testnet.stellar.org",
      "https://horizon.stellar.org",
      "https://soroban-testnet.stellar.org",
      "https://mainnet.sorobanrpc.com",
      // The second provider behind each default primary (lib/failover.ts). rpc.ankr.com serves many
      // chains, so it is allowed for its two Stellar paths only (the path exactly, and below it),
      // never as a whole host; the other two sit at a host's root.
      "https://rpc.ankr.com/http/stellar_testnet_horizon",
      "https://rpc.ankr.com/http/stellar_testnet_horizon/",
      "https://rpc.ankr.com/stellar_testnet_soroban",
      "https://rpc.ankr.com/stellar_testnet_soroban/",
      "https://horizon.stellar.lobstr.co",
      "https://soroban-rpc.mainnet.stellar.gateway.fm",
      // The NEAR rail (lib/near/config.ts): its RPC (one URL or a comma-separated list), the relayer
      // that pays a pay-forward link's gas, and the 1Click quote service the claim screen asks for a
      // dry cross-chain quote. Derived from the same env next.config.ts reads, defaults included.
      ...(process.env.NEXT_PUBLIC_NEAR_RPC ?? "https://test.rpc.fastnear.com").split(",").map((u) => u.trim()).filter(Boolean).map((u) => new URL(u).origin),
      new URL(process.env.NEXT_PUBLIC_NEAR_RELAYER_URL ?? "https://lumenia-sponsor.avakit.workers.dev/near").origin,
      "https://1click.chaindefuser.com",
      // A deployment that repoints a backend through the same env vars lib/network.ts reads.
      ...["NEXT_PUBLIC_SPONSOR_URL", "NEXT_PUBLIC_SPONSOR_URL_MAINNET", "NEXT_PUBLIC_HORIZON", "NEXT_PUBLIC_HORIZON_MAINNET", "NEXT_PUBLIC_SOROBAN_RPC", "NEXT_PUBLIC_SOROBAN_RPC_MAINNET"]
        .map((k) => process.env[k])
        .filter((v): v is string => Boolean(v))
        .map((v) => {
          try {
            return new URL(v).origin;
          } catch {
            return v; // not a URL: left as written, so the check below names it
          }
        }),
      // A deployment that picks its own second providers (comma-separated, "none" for none): an
      // endpoint at a host's root is that origin, one under a path is that path and below it.
      ...["NEXT_PUBLIC_HORIZON_FALLBACK", "NEXT_PUBLIC_HORIZON_FALLBACK_MAINNET", "NEXT_PUBLIC_SOROBAN_RPC_FALLBACK", "NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_MAINNET"]
        .flatMap((k) => (process.env[k] ?? "").split(/[\s,]+/))
        .filter((v) => v && v.toLowerCase() !== "none")
        .flatMap((v) => {
          try {
            const u = new URL(v);
            const path = u.pathname.replace(/\/+$/, "");
            return path === "" ? [u.origin] : [`${u.origin}${path}`, `${u.origin}${path}/`];
          } catch {
            return [];
          }
        }),
    ],
  );
  for (const mode of ["production", "development"] as const) {
    const csp = await cspAs(mode);
    const dir = (name: string): string[] | undefined => csp.get(name);
    const script = dir("script-src") ?? [];
    ok(`${mode}: script-src is exactly 'self' 'unsafe-inline' 'wasm-unsafe-eval' (no remote script origin, no eval)`, script.join(" ") === "'self' 'unsafe-inline' 'wasm-unsafe-eval'", script.join(" "));
    const connect = dir("connect-src") ?? [];
    const extra = connect.filter((t) => !allowedConnect.has(t) && !(mode === "development" && t === "https://friendbot.stellar.org"));
    ok(`${mode}: connect-src is only our two Workers, the public Stellar servers (Horizon and RPC, both networks), their second providers (path-scoped) and the NEAR rail's RPC, relayer and 1Click`, connect.length > 1 && extra.length === 0, extra.join(" ") || connect.join(" "));
    ok(`${mode}: img-src names no remote host ('self', data: and blob: only)`, (dir("img-src") ?? []).every((t) => ["'self'", "data:", "blob:"].includes(t)) && (dir("img-src") ?? []).length > 0);
    ok(
      `${mode}: default-src 'self'; object-src, base-uri and frame-ancestors 'none'; no 'unsafe-eval' anywhere`,
      dir("default-src")?.join(" ") === "'self'" && ["object-src", "base-uri", "frame-ancestors"].every((d) => dir(d)?.join(" ") === "'none'") && ![...csp.values()].some((v) => v.includes("'unsafe-eval'")),
    );
    if (mode === "production") {
      ok(
        "production: no development host anywhere in the policy (friendbot, Fontshare, Google Fonts)",
        ![...csp.values()].flat().some((t) => /friendbot|fontshare|googleapis|gstatic/.test(t)),
      );
    }
  }
}

/** The Content-Security-Policy next.config.ts sends on every path, as built under `NODE_ENV=mode`, split into directives. */
async function cspAs(mode: "production" | "development"): Promise<Map<string, string[]>> {
  const env = process.env as Record<string, string | undefined>;
  const before = env.NODE_ENV;
  env.NODE_ENV = mode;
  try {
    const entries = (await nextConfig.headers?.()) ?? [];
    const baseline = entries.find((e) => e.source === "/:path*");
    const value = baseline?.headers.find((x) => x.key.toLowerCase() === "content-security-policy")?.value ?? "";
    return new Map(
      value
        .split(";")
        .map((d) => d.trim().split(/\s+/))
        .filter((parts) => parts[0])
        .map((parts) => [parts[0]!, parts.slice(1)] as [string, string[]]),
    );
  } finally {
    if (before === undefined) delete env.NODE_ENV;
    else env.NODE_ENV = before;
  }
}

/* ---------------------------------------- [d] ---------------------------------------- */
function sectionD() {
  console.log("\n[d] the analytics scope: only the public site's layout loads Vercel's analytics");
  const ANALYTICS = /from\s+["']@vercel\/(analytics|speed-insights)(\/[^"']*)?["']|require\(\s*["']@vercel\/(analytics|speed-insights)/;
  const importers: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === "node_modules" || entry.name === ".next" || entry.name.startsWith(".")) continue;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx?|jsx?|mjs|cjs)$/.test(entry.name) && ANALYTICS.test(readFileSync(full, "utf8"))) {
        importers.push(relative(WEB_ROOT, full).split(sep).join("/"));
      }
    }
  };
  for (const top of ["app", "components", "lib"]) walk(join(WEB_ROOT, top));
  ok(
    "exactly one file imports @vercel/analytics or @vercel/speed-insights: app/(site)/layout.tsx",
    importers.length === 1 && importers[0] === "app/(site)/layout.tsx",
    importers.join(", ") || "none",
  );
  const site = readFileSync(join(WEB_ROOT, "app", "(site)", "layout.tsx"), "utf8");
  ok("  ...and that layout mounts <Analytics />", /<Analytics\s*\/>/.test(site));
  ok(
    "  ...and the claim routes are not under it (they live in app/c and app/v2, outside the (site) group)",
    readdirSync(join(WEB_ROOT, "app")).includes("c") && readdirSync(join(WEB_ROOT, "app")).includes("v2") && !readdirSync(join(WEB_ROOT, "app", "(site)")).some((d) => d === "c" || d === "v2"),
  );
}

async function main() {
  console.log("============================================================");
  console.log(" SELF-TEST - link privacy (D2 private links)");
  console.log("============================================================\n");
  sectionA();
  await sectionB();
  await sectionC();
  sectionD();
  console.log(`\n${failed === 0 ? "PASS" : "FAIL"} LINK PRIVACY SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
