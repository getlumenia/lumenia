/**
 * What somebody pasted into "Check a money link" (/tools/link-check): a link by itself, a link
 * without its "https://", or a whole message with a link in it.
 *
 * A LINK IS JUDGED ONLY WHEN NOTHING ELSE IN THE TEXT COULD BE AN ADDRESS. "Still waiting to be
 * claimed" under a message vouches for everything in it that can be tapped, and a message can put a
 * real link beside the one it wants tapped, or inside it. So the text is not searched for links of
 * ours: every piece of it with the shape of an address is found first, and one that is not ours
 * ends the check. A piece that may or may not be one ("J.Doe") ends it too, in words that say so.
 *
 * THE TEXT IS READ MORE THAN ONCE, because apps do not agree on where an address ends: as it
 * stands, as a browser reads a host (wide letters made plain, unseen marks dropped), and once more
 * without our own links, whose last sign can hide the start of the next address. What any reading
 * finds counts.
 *
 * THE KEY IS NEVER READ. Everything after the '#' stays where it is.
 *
 * The ends of a host and of an address are walked to, sign by sign: a pattern that looks for the
 * end of a long run tries again from each of its signs, and a long enough paste would hang the page.
 */
import { parseSlots } from "./link-fragment";

/** What a pasted text turned out to be. */
export type PastedLink =
  /** The first kind of practice link, /c/<id>?b=<balance id>. */
  | { kind: "practice"; balanceId: string }
  /** What Send, Group, the extension and the agent tool make today: /v2/c/<link id>. */
  | { kind: "escrow"; linkHex: string; group: boolean; mainnet: boolean }
  /** /claim#<key>: a link that is nothing but its key, so there is no public part to look up. */
  | { kind: "key-only" }
  /** A link to some other site, and no link of ours. */
  | { kind: "elsewhere" }
  /** More than one link in the text. `foreign`: at least one of them opens on some other site. */
  | { kind: "several"; foreign: boolean }
  /** `word` has the shape of an address that is not ours, and may be none. */
  | { kind: "unclear"; word: string }
  | { kind: "not-a-link" };

/** One piece of the text that has the shape of an address. */
type Found =
  /** On our own site: a money link, or "not-a-link" for any other page of ours. */
  | { is: "ours"; link: PastedLink }
  /** A link for certain, to some other site. */
  | { is: "foreign" }
  | { is: "unclear"; word: string };

const OWN_HOSTS = new Set(["getlumenia.com", "www.getlumenia.com"]);

/** Marks nobody sees: soft hyphen, zero-width, direction. */
const UNSEEN = /[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\ufeff]/g;
/** The full stop of Chinese and Japanese. A browser takes it for a dot. */
const ROUND_STOP = /\u3002/g;
/** Our own address to the last plain sign behind it. */
const OUR_LINKS = /(?:www\.)?getlumenia\.com[!-~]*/gi;
/** A sign outside English that is no letter, digit or space, with the marks that hang on it: an emoji, an arrow, a bullet. */
const SYMBOLS = /((?:[^\p{ASCII}\p{L}\p{N}\p{M}\p{Cf}\s]\p{M}*)+)/u;
/** Everything an address is not written with. A "%" belongs to one only in front of two hex digits. */
const BETWEEN_WORDS = /(?:[\s\p{Cc}\p{Cf}"'(),;<>[\\\]^`{|}]|%(?![0-9a-fA-F]{2}))+/u;
/** What gives an address away: "https://", another kind's "://", or the dot of a host typed without (a name in front of it and two letters behind, or four numbers). */
const SIGN_OF_ONE = /(?:https?)?:\/\/|(?:[^\p{ASCII}]|[a-z0-9])\.(?:\p{L}[\p{L}\p{M}]|xn--|\d{1,3}\.\d{1,3}\.\d{1,3}(?!\d))/giu;
const HOST_SIGN = /[^\p{ASCII}]|[A-Za-z0-9._-]/u;
/** What an address can end with. The full stop, the colon or the "!" behind it belongs to the sentence. */
const LAST_SIGN = /[\p{L}\p{N}\p{M}/=&%#_-]/u;

/** Read a pasted text. `pageHost` is the host this page was opened on, so a local or preview build checks its own links. */
export function readPastedLink(text: string, pageHost: string): PastedLink {
  const read = (t: string) => wordsOf(t).flatMap((word) => addressesIn(word, pageHost));
  const found = read(asABrowser(text));
  const ours = found.flatMap((f) => (f.is === "ours" ? [f.link] : []));
  const others = [...found, ...read(text), ...read(asABrowser(text.replace(OUR_LINKS, " ")))].filter((f) => f.is !== "ours");

  if (others.some((f) => f.is === "foreign")) return ours.length ? { kind: "several", foreign: true } : { kind: "elsewhere" };
  const unclear = others.find((f) => f.is === "unclear");
  // "example.org" and nothing else was pasted to be checked, so it is read as the link it would be.
  if (unclear) return wordsOf(asABrowser(text)).length === 1 ? { kind: "elsewhere" } : { kind: "unclear", word: unclear.word };

  // The same link twice is one link, and a page of ours that is no money link is none.
  const links = ours.filter((l) => l.kind !== "not-a-link");
  if (new Set(links.map((l) => JSON.stringify(l))).size > 1) return { kind: "several", foreign: false };
  return links[0] ?? { kind: "not-a-link" };
}

function asABrowser(text: string): string {
  return text.normalize("NFKC").replace(UNSEEN, "").replace(ROUND_STOP, ".").replace(/%2e/gi, ".");
}

/**
 * The pieces of a text an address can be in. An emoji stands between two words, or it is the whole
 * name of a site (under .ws, .to and others), so it is kept where a name would be: behind "://" and
 * in front of a dot. A host that is a number in brackets ("http://[::1]/") stays in one piece with
 * its "http://".
 */
function wordsOf(text: string): string[] {
  const parts = text.split(SYMBOLS); // every second one is a run of symbols
  const kept = parts.map((part, i) => (i % 2 === 0 || parts[i - 1].endsWith("://") || parts[i + 1].startsWith(".") ? part : " "));
  return kept.join("").replace(/:\/\/\[/g, "://%5B").split(BETWEEN_WORDS).filter(Boolean);
}

/** One address, if it is one, and where in the word it ends. */
type Read = { found: Found | null; end: number };

/** Every address in one word, in order. */
function addressesIn(word: string, pageHost: string): Found[] {
  const found: Found[] = [];
  const links = [...word.matchAll(/(?:https?)?:\/\//gi)].map((m) => m.index);
  let next = 0;
  let read = 0; // what is in front of this belongs to the address before
  for (const sign of word.matchAll(SIGN_OF_ONE)) {
    if (sign.index < read) continue;
    while (links[next] <= sign.index) next++;
    const room = word.slice(0, links[next]); // where another "https://" begins, another address does
    const one = sign[0].endsWith("://") ? linkAt(room, sign.index, pageHost) : hostAt(room, sign.index, read, pageHost);
    if (one.found) found.push(one.found);
    // "look-alike.com/?u=https://getlumenia.com/..." is one link, and it opens the look-alike.
    if (one.found?.is === "foreign") break;
    read = one.end;
  }
  return found;
}

/** The address around a dot, typed without its "https://". `at` is the sign in front of the dot. */
function hostAt(word: string, at: number, read: number, pageHost: string): Read {
  let from = at;
  while (from > read && HOST_SIGN.test(word[from - 1])) from--;
  while (/[._-]/.test(word[from])) from++;
  let to = at + 1;
  while (to < word.length && HOST_SIGN.test(word[to])) to++;
  while (/[._-]/.test(word[to - 1])) to--;

  const host = word.slice(from, to);
  const port = /^:\d+/.exec(word.slice(to, to + 6))?.[0] ?? "";
  const goesOn = /^\.?(?:[/?#]|:\d)/.test(word.slice(to, to + 3)); // a path or a port: a link, whatever else it looks like
  // The whole host, never the beginning of one: "getlumenia.com.tr" is somebody else's.
  if (OWN_HOSTS.has(host.toLowerCase()) || `${host}${port}`.toLowerCase() === pageHost) {
    // With a name and an "@" in front of it, it is a mail address, and that ends with the host.
    if (!goesOn || word[from - 1] === "@") return { found: { is: "ours", link: { kind: "not-a-link" } }, end: to };
    const whole = linkAt(`https://${word.slice(from)}`, 0, pageHost);
    return { found: whole.found, end: from + whole.end - "https://".length };
  }
  return { found: goesOn || /^www\./i.test(host) ? { is: "foreign" } : { is: "unclear", word: host }, end: to };
}

/** The address that begins with its "https://", to the end of the word. */
function linkAt(word: string, from: number, pageHost: string): Read {
  const typed = word.slice(from);
  const foreign: Read = { found: { is: "foreign" }, end: word.length };
  if (!/^http/i.test(typed)) return foreign; // an app's own kind of address
  if (/^https?:\/*$/i.test(typed)) return { found: null, end: word.length }; // no host, nothing to open
  const site = parsed(/^https?:\/*[^/?#]*/i.exec(typed)![0]);
  if (!site || !(OWN_HOSTS.has(site.hostname.replace(/\.$/, "")) || site.host === pageHost)) return foreign;
  // No link of ours has a letter outside English in it. A chat app may end it there, and so does this.
  const plain = /^[!-~]+/.exec(typed)![0];
  return { found: { is: "ours", link: moneyLink(parsed(plain) ?? site) }, end: from + plain.length };
}

function parsed(typed: string): URL | null {
  let end = typed.length;
  while (end > 0 && !LAST_SIGN.test(typed[end - 1])) end--;
  try {
    return new URL(typed.slice(0, end));
  } catch {
    return null;
  }
}

/** Which money link a page of ours is, if it is one. */
function moneyLink(url: URL): PastedLink {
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

/** What the page prints about a pasted text that is not looked up. */
export function notCheckedWords(pasted: Exclude<PastedLink, { kind: "practice" | "escrow" }>): string {
  switch (pasted.kind) {
    case "several":
      return pasted.foreign
        ? "There is more than one link in that, and not all of them open on getlumenia.com. Lumenia lives at that one address: don't type a password into any other page. To check one link, paste it by itself."
        : "There is more than one link in that. Paste one at a time.";
    case "elsewhere":
      return "This link does not open on getlumenia.com, so it isn't ours. Lumenia lives at that one address. Don't type a password into the page behind it.";
    case "unclear": {
      const word = pasted.word.length > 60 ? `${pasted.word.slice(0, 57)}...` : pasted.word;
      return `Part of that text looks like an address, and not one of ours: "${word}". If it is a link, don't type a password into the page behind it. To check a money link, paste it by itself.`;
    }
    case "key-only":
      return "This link is nothing but its key, and we don't read keys. Open it to see what is on it.";
    case "not-a-link":
      return "That doesn't look like a valid money link.";
  }
}
