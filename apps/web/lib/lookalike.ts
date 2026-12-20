/**
 * Lookalike accounts ("address poisoning"): an account built to pass for one the person knows.
 *
 * MEASURED ON MAINNET, 2026-12-20. Ten seconds after each of this project's own transfers that
 * night, a stranger sent 0.0001 XLM to the same account from an address whose first four and last
 * four characters were those of the real counterparty. The account that paid for the two test
 * accounts (GD6OJO...JJ2VH) was imitated by GD6OS6...WJ2VH, and each test account by one of its own
 * (GBIGJN...XGKWD by GBIGAT...MGKWD, GCRTRF...UGTGP by GCRT7T...YGTGP). The full addresses and the
 * transactions are in lib/lookalike.selftest.ts.
 *
 * Ten seconds is not enough to search for such an address. Whoever runs this holds one ready for
 * every four-and-four pattern, so two matching ends cost them nothing, and a screen that confirms
 * an account by its last four characters, as the direct pay did until this file, confirms nothing.
 *
 * What nobody can make is the SAME account. So the one signal worth showing comes from this
 * device's own records (has this exact account been paid from here before?), and the one thing
 * worth refusing is an account that is not one we know and yet shares its ends with one.
 *
 * AN ACCOUNT IS ITS KEY. A muxed address (M...) is an account with a reference tag written into it,
 * so addresses are compared by the account they pay (lib/strkey.ts baseAccountOf): two tags on one
 * account are one account, never a lookalike, and an M wrapping a copy is a copy.
 *
 * The dust itself never reaches a screen here: lib/horizon.ts returns amounts only and drops
 * everything that is not the pinned dollar asset. The way in is a request link, where the account
 * to pay is whatever its writer typed, and the paste field of /send-out.
 *
 * Pure: no window, no storage, no network. The callers bring what the device knows
 * (lib/contacts.ts `knownAddresses`).
 */
import { copy } from "./copy";
import { baseAccountOf } from "./strkey";

/** An account this device has a reason to trust. */
export interface KnownAddress {
  /** As kept: a G... address, or for the cash-out address possibly a muxed M... one. */
  address: string;
  /** Its own account, one it paid before, or the address it cashed out to. */
  kind: "own" | "paid" | "saved";
  /** The name it was paid under, for "paid". */
  name?: string;
  /** When this device first paid it (ISO). An own account has none: it was always there. */
  since?: string;
}

export type Standing =
  /** One of the device's own accounts. */
  | { kind: "own"; known: KnownAddress }
  /** The very account this device paid before. */
  | { kind: "known"; known: KnownAddress }
  /** Not that account: one that shares its ends with it. Never paid from here. */
  | { kind: "lookalike"; known: KnownAddress; lead: number; tail: number }
  /** Nothing on this device says anything about it. */
  | { kind: "new" };

/**
 * The line, in bits. Two unrelated accounts cross it about once in 500,000 pairs (2^-19: the last
 * four characters alone are 2^-20, and the other shapes over the line add as much again; the
 * selftest sums them). The imitations measured on mainnet score 27 to 32.
 */
export const LOOKALIKE_BITS = 20;

/** How many characters two addresses share at the start and at the end. */
export function sharedEnds(a: string, b: string): { lead: number; tail: number } {
  const n = Math.min(a.length, b.length);
  let lead = 0;
  while (lead < n && a[lead] === b[lead]) lead++;
  let tail = 0;
  while (tail < n - lead && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  return { lead, tail };
}

/**
 * How unlikely those shared ends are by accident, in bits. The first character says only what kind
 * of address it is and the second has four possible values, so they are worth 0 and 2. Every other
 * character is worth 5.
 */
export function coincidenceBits(lead: number, tail: number): number {
  const leadBits = lead >= 2 ? 2 + 5 * (lead - 2) : 0;
  return leadBits + 5 * tail;
}

/** Two different addresses of the same kind whose ends match too well to be an accident. */
export function resembles(a: string, b: string): boolean {
  if (a === b || a.length !== b.length || a.length < 56 || a[0] !== b[0]) return false;
  const { lead, tail } = sharedEnds(a, b);
  return coincidenceBits(lead, tail) >= LOOKALIKE_BITS;
}

/**
 * The account an address pays, as a G... address: an M... address gives the account inside it.
 * Anything that is not an address is compared as it is written (a record can only hold what this
 * device wrote, and the screens accept nothing else).
 */
export function baseOf(address: string): string {
  return baseAccountOf(address) ?? address;
}

/** An own account was always there. Between two others, the earlier first payment is the older. */
function isOlder(a: KnownAddress, b: KnownAddress): boolean {
  if (a.kind === "own") return b.kind !== "own";
  if (b.kind === "own") return false;
  return a.since !== undefined && b.since !== undefined && a.since < b.since;
}

/**
 * What this device knows about an account somebody asks it to pay.
 *
 * An account that shares its ends with an OLDER known one is a lookalike even when it is itself on
 * record. An imitation that was paid once is still an imitation, and it is always the younger of
 * the two, because it is made in answer to a payment.
 */
export function standingOf(address: string, known: readonly KnownAddress[]): Standing {
  const base = baseOf(address);
  const exact = known.find((k) => baseOf(k.address) === base);
  let best: { known: KnownAddress; lead: number; tail: number; bits: number } | null = null;
  for (const k of known) {
    const other = baseOf(k.address);
    if (other === base || !resembles(base, other)) continue;
    if (exact && !isOlder(k, exact)) continue;
    const { lead, tail } = sharedEnds(base, other);
    const bits = coincidenceBits(lead, tail);
    if (!best || bits > best.bits) best = { known: k, lead, tail, bits };
  }
  if (best) return { kind: "lookalike", known: best.known, lead: best.lead, tail: best.tail };
  if (exact) return { kind: exact.kind === "own" ? "own" : "known", known: exact };
  return { kind: "new" };
}

/**
 * Letters from other alphabets that are drawn like Latin ones, mapped to those. Applied before
 * lowercasing, so a capital that only looks Latin (Cyrillic EN, U+041D, looks like H) maps to the
 * letter it looks like. Written as escapes on purpose: as letters this table would itself be a row
 * of lookalikes nobody could check. A small table, not a full confusables list: what it misses only
 * misses a warning.
 */
const LATIN_LOOKALIKES: Readonly<Record<string, string>> = {
  // Cyrillic
  "\u0410": "A", "\u0430": "a", "\u0412": "B", "\u0415": "E", "\u0435": "e", "\u041a": "K", "\u043a": "k",
  "\u041c": "M", "\u041d": "H", "\u041e": "O", "\u043e": "o", "\u0420": "P", "\u0440": "p", "\u0421": "C",
  "\u0441": "c", "\u0422": "T", "\u0423": "Y", "\u0443": "y", "\u0425": "X", "\u0445": "x", "\u0406": "I",
  "\u0456": "i", "\u0408": "J", "\u0458": "j", "\u0405": "S", "\u0455": "s", "\u04ba": "H", "\u04bb": "h",
  "\u0500": "D", "\u0501": "d", "\u04c0": "I", "\u04cf": "l", "\u051a": "Q", "\u051b": "q", "\u051c": "W",
  "\u051d": "w", "\u04ae": "Y", "\u04af": "y",
  // Greek
  "\u0391": "A", "\u03b1": "a", "\u0392": "B", "\u0395": "E", "\u0396": "Z", "\u0397": "H", "\u0399": "I",
  "\u03b9": "i", "\u039a": "K", "\u03ba": "k", "\u039c": "M", "\u039d": "N", "\u03bd": "v", "\u039f": "O",
  "\u03bf": "o", "\u03a1": "P", "\u03c1": "p", "\u03a4": "T", "\u03a5": "Y", "\u03c5": "u", "\u03a7": "X",
  "\u03c7": "x",
};

/**
 * One fold for every comparison of two names (who else was paid under this name, is this the name
 * an account was paid under): compatibility forms split (NFKD), accents and other combining marks
 * dropped, invisible format characters dropped (zero-width ones, and the controls that turn text
 * right to left), the dotless i and the dotted capital I read as i, letters that only look Latin
 * read as the Latin ones, lower case, the first word. So "Ayse" with an s-cedilla, "AYSE", and
 * "Ayse" with a Cyrillic A and a zero-width space inside are one name. A request link's name is
 * written by whoever wrote the link, so this is what keeps an invisible or borrowed letter from
 * switching the same-name warning off.
 */
export function nameKey(name: string): string {
  let folded = "";
  for (const ch of name.normalize("NFKD").replace(/\p{M}/gu, "").replace(/\p{Cf}/gu, "")) folded += LATIN_LOOKALIKES[ch] ?? ch;
  return folded.replace(/[\u0130\u0131]/g, "i").toLowerCase().trim().split(/\s+/)[0] ?? "";
}

/** Accounts paid before under the same name (nameKey) that are not this account. */
export function namesakes(name: string, address: string, known: readonly KnownAddress[]): KnownAddress[] {
  const key = nameKey(name);
  if (key === "") return [];
  const base = baseOf(address);
  return known.filter(
    (k) => k.kind === "paid" && baseOf(k.address) !== base && k.name !== undefined && nameKey(k.name) === key,
  );
}

/* ------------------------------------ what the screens say ------------------------------------ */

/** Of which account on record a standing speaks, in the words of lib/copy.ts. */
export function ofKnown(known: KnownAddress, firstName: (name: string) => string): string {
  if (known.kind === "own") return copy.lookalike.ofOwn;
  if (known.kind === "saved") return copy.lookalike.ofSaved;
  return copy.lookalike.ofPaid(firstName(known.name ?? ""));
}

/**
 * What /send and /r draw instead of a pay button: a title, then its lines. `payName`: the person a
 * money link can still pay, which needs no account address and so cannot be pointed at a copy.
 */
export function refusalWords(
  standing: Extract<Standing, { kind: "lookalike" }>,
  firstName: (name: string) => string,
  payName?: string,
): { title: string; lines: string[] } {
  const lines = [copy.lookalike.body(ofKnown(standing.known, firstName))];
  if (payName) lines.push(copy.lookalike.payByLink(payName));
  return { title: copy.lookalike.title, lines };
}

/** What /send-out says instead of opening its review, or null when the address may go on to the ledger's checks. */
export function destinationRefusal(standing: Standing): string | null {
  if (standing.kind === "own") return copy.lookalike.ownAccount;
  if (standing.kind === "lookalike") return `${copy.lookalike.body(ofKnown(standing.known, (name) => name))} ${copy.lookalike.copyAgain}`;
  return null;
}
