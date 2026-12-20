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

/** One in a million for two unrelated accounts. The imitations measured on mainnet score 27 to 32. */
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

/** A name as the screens show it: its first word, whatever the case. */
export function shownName(name: string): string {
  return (name.trim().split(/\s+/)[0] ?? "").toLowerCase();
}

/** Accounts paid before under the same shown name that are not this account. */
export function namesakes(name: string, address: string, known: readonly KnownAddress[]): KnownAddress[] {
  const shown = shownName(name);
  if (shown === "") return [];
  const base = baseOf(address);
  return known.filter(
    (k) => k.kind === "paid" && baseOf(k.address) !== base && k.name !== undefined && shownName(k.name) === shown,
  );
}
