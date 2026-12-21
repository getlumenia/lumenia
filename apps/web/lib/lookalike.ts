/**
 * Lookalike accounts ("address poisoning"): an account built to pass for one the person knows.
 *
 * MEASURED ON MAINNET, 2026-12-20. Ten seconds after each of this project's own transfers that
 * night, a stranger sent 0.0001 XLM to the same account from an address whose first four and last
 * four characters were those of the real counterparty. The account that paid for the two test
 * accounts (GD6OJO...JJ2VH) was imitated by GD6OS6...WJ2VH, and each test account by one of its own
 * (GBIGJN...XGKWD by GBIGAT...MGKWD, GCRTRF...UGTGP by GCRT7T...YGTGP). The full addresses, the
 * transactions and the times each account was opened are in lib/lookalike.selftest.ts.
 *
 * Ten seconds is not enough to search for such an address. Whoever runs this holds one ready for
 * every four-and-four pattern, so two matching ends cost them nothing, and a screen that confirms
 * an account by its last four characters, as the direct pay did until this file, confirms nothing.
 *
 * What nobody can make is the SAME account. So the one signal worth showing comes from this
 * device's own records (has this exact account been paid from here before?), and the one thing
 * worth refusing is an account that shares its ends with one this device knows and is not it.
 *
 * WHICH OF TWO SUCH ACCOUNTS IS THE COPY IS THE LEDGER'S TO SAY. A copy is made after its maker saw
 * the real account, so it is opened later: the measured copies were opened 5 seconds (the test
 * accounts) and about 3 hours (the payer) after the accounts they copy, and closed again once the
 * dust was sent. This device's records cannot say it. The order in which it first paid two accounts
 * is the order in which somebody asked it to, and a forged request can come first: an imitation paid
 * once from here would then pass for the original, and the real account would be refused for good.
 * So when an account resembles one on record, the ledger is asked when each was opened
 * (lib/horizon.ts loadAccountOpening, through lib/lookalike-memory.ts):
 *   - the account asked about was opened later, or is not open: it is the copy, and it is refused
 *     ("lookalike");
 *   - it was opened first: the one on record is the copy (an own account never is), the account
 *     asked about is what it would have been without it, and the standing names the copy so the
 *     screens can warn about it. The screens keep the copy on this phone (foundCopies), and it is
 *     refused from then on ("copied"), though the older account may never be paid;
 *   - the ledger cannot order them (both were opened in the same ledger, or nothing dates the one on
 *     record): nothing is paid, now or later. The screens keep the pair on this phone
 *     (undecidedPairs), and from then on neither of the two is paid directly: the one asked about is
 *     refused ("unsure", for good), and so is the one on record ("disputed"), which is no longer "the
 *     same account this phone paid before". An opening that could not be read: nothing is paid yet
 *     ("unsure", until a read works), and nothing is kept. Never trust on an unknown.
 * What is kept holds whether or not either account is on record: a payment taken back does not undo it.
 * One half of a pair the person can undo: a saved cash-out address they forget on /send-out is held back
 * alone, and the other is set free (lib/lookalike-memory.ts forgetInPairs), because sending out to an
 * exchange has no money link to fall back on.
 *
 * HOW EACH IS DATED. The account asked about is whatever its maker made of it, so only what its maker
 * cannot move counts: the ledger its current sequence number carries, which starts at its opening and
 * only moves forward. An account that is not open counts as later than any. Its history never counts:
 * a key opened once and closed a ledger later, long before the real account was opened, shows that first
 * opening as its oldest record ever after, so once it is opened again to be named in a request its
 * history would make it the older one, for the price of two payments' fees. Nor does an opening this
 * phone kept of it from an earlier look.
 * An account on record counts from the earliest opening this phone itself saw in its sequence number,
 * on any look (lib/lookalike-memory.ts keeps it). /send looks at every account right before it pays it,
 * so an account it paid is dated by the opening it had then, and one its maker opened again to be paid
 * keeps that later date. Only an account on record this phone never saw open (paid or sent to before
 * this check existed, and closed since) is dated by its history: by its own opening, when that is its
 * oldest record, and that is kept too, because a history rolls (SDF's public Horizon keeps about a
 * year). Never by the first record that NAMES it: anyone can name any address in a claimable balance,
 * before it exists, for a fee.
 * So a real account that moved its sequence number forward, or was closed and opened again, looks newer
 * than it is when asked about: against a lookalike this phone dates earlier it is refused, and the money
 * link is the way out.
 * What the ledger cannot know is when an address was first SHOWN to someone: a request link can name an
 * account that is not open yet, and a copy made from that link can be opened first. /send never pays an
 * account that is not open (directGate: a request comes from someone who has an account, and one that
 * names an account that is not open is paid with a money link instead), so this phone's own payment
 * never dates an address. But a copy opened before the real account, because its address was shown
 * early or because its maker keeps many accounts open in advance, is older than it, and is taken for the
 * original: the README's honest limits say so.
 * Only a resemblance costs a read, and on /send and /send-out the account itself (is it open?), whose
 * opening is kept. A payment to an account that resembles nothing asks the ledger nothing else.
 *
 * WHAT IS KNOWN (lib/contacts.ts knownAddresses): the device's own accounts of kind "user" (an
 * account a claim link produced is held by whoever made the link, so it is never own), the accounts
 * it paid (a payment whose money came back paid nobody), and the address it last sent money out to.
 * One of these found to be a copy is known no more; the older account it copies counts in its place,
 * so another copy of that one is caught too, and it is never said to have been paid. An account held
 * back (a copy, or one of a pair) is refused on record or not.
 *
 * AN ACCOUNT IS ITS KEY. A muxed address (M...) is an account with a reference tag written into it,
 * so addresses are compared by the account they pay (lib/strkey.ts baseAccountOf): two tags on one
 * account are one account, never a lookalike, and an M wrapping a copy is a copy.
 *
 * The dust itself never reaches a screen here: lib/horizon.ts returns amounts only and drops
 * everything that is not the pinned dollar asset. The way in is a request link, where the account
 * to pay is whatever its writer typed, and the paste field of /send-out.
 *
 * Pure: no window, no storage, no network. The callers bring what the device knows and a reader of
 * the ledger's openings. The screens' decisions are here too (payGate, directGate, directPayLines,
 * refusalWords, destinationRefusal, destinationCheck, peopleRows, undecidedPairs, foundCopies), so
 * lib/lookalike.selftest.ts tests what the screens do, not what their source text looks like.
 */
import { copy } from "./copy";
import { baseAccountOf } from "./strkey";

/** An account this device has a reason to trust, or one it holds back for good. */
export interface KnownAddress {
  /** As kept: a G... address, or for the cash-out address possibly a muxed M... one. */
  address: string;
  /**
   * Its own account (kind "user"), one it paid before, or the address it last cashed out to. "held": an
   * account on none of its records that it holds back, found to be a copy (`copyOf`) or one of a pair the
   * ledger could not order (`disputedWith`); it is refused, never vouched for, and nothing is compared with it.
   */
  kind: "own" | "paid" | "saved" | "held";
  /** The name it was paid under, for "paid". */
  name?: string;
  /**
   * When this device first paid it, or first sent money out to it (ISO). An own account has none.
   * It is NOT what tells an account from its copy: the ledger is (see the header).
   */
  since?: string;
  /**
   * For "saved" and "paid": this phone never sent money to it. It is the older account that one was found
   * to be a copy of, counted in its place, and `insteadOf` is that copy, which is not known any more. A
   * "saved" one was entered on /send-out, and is said so; a "paid" one was only asked for, and is new to a
   * payment all the same.
   */
  insteadOf?: string;
  /**
   * The accounts this phone once found to resemble it and could not order against it on the ledger
   * (lib/lookalike-memory.ts, undecidedPairs). It is held back because of them, and so are they, unless
   * the person forgot this one on /send-out (forgetInPairs).
   */
  disputedWith?: readonly string[];
  /**
   * The account this phone once found it to be a copy of: opened before it, and alike
   * (lib/lookalike-memory.ts, foundCopies). It is refused wherever it is asked for.
   */
  copyOf?: string;
}

/**
 * When an account was opened, as the ledger shows it (lib/horizon.ts loadAccountOpening), in ledger
 * numbers: the ledger closes every few seconds and its numbers only grow.
 *
 * `now` comes from the account itself. An account opened in ledger N starts with sequence number
 * N * 2^32, and nothing lowers a sequence number (a bump only raises it, and an account closed and
 * opened again starts from the later ledger), so nobody can make an account look older than it is.
 *
 * `first` comes from its history, read only when it is not open now, and is NOT its opening in
 * general: the history lists every record that NAMES an address, and a claimable balance can name an
 * address before anyone opened it, for a fee (on testnet on 2026-12-20 an address that was never
 * opened listed one). So the oldest record says when the account was opened only when it was opened
 * in that same ledger. Absent when the history was not read, or could not be.
 *
 * `kept` and `keptFirst` come from this phone (lib/lookalike-memory.ts): the earliest `now` it read of
 * this account before, and, for one it never saw open, its opening as an earlier history showed it.
 */
export interface Opening {
  /** The ledger that opened the account as it is now; null when it is not an account now (never opened, or closed since). */
  now: number | null;
  /**
   * The oldest ledger whose records name it, and whether the account was opened in that ledger.
   * Null when its history holds nothing (never named, or older than the history kept).
   */
  first?: { ledger: number; opened: boolean } | null;
  /** The earliest opening its sequence number carried when this phone read it before; absent when it kept none. */
  kept?: number;
  /** Its own opening, from a history this phone read before while it was not open; absent when it kept none. */
  keptFirst?: number;
}

/** What the ledger says of each account's opening, by its G... address; null when it could not be read. */
export type Ages = ReadonlyMap<string, Opening | null>;
export const NO_AGES: Ages = new Map();

/** Reads when an account was opened; null when it cannot say. In the screens, lib/lookalike-memory.ts keepingOpenings. */
export type AgeReader = (address: string) => Promise<Opening | null>;

export type Standing =
  /** One of the device's own accounts. Never a copy. */
  | { kind: "own"; known: KnownAddress }
  /** The very account this device paid before (or sent out to). `copies`: accounts on record made to look like it. */
  | { kind: "known"; known: KnownAddress; copies: KnownAddress[] }
  /** Nothing on this device is this account. `copies`: as above. */
  | { kind: "new"; copies: KnownAddress[] }
  /**
   * Not that account: one that shares its ends with it and was opened after it, or is not open.
   * `plain`: the two addresses as written start and end alike (not only the accounts inside them).
   */
  | { kind: "lookalike"; known: KnownAddress; lead: number; tail: number; plain: boolean }
  /**
   * It shares its ends with an account on record, and the ledger did not say which was opened first.
   * `lasting`: asking again cannot change that (see standingOf); otherwise an opening could not be read.
   */
  | { kind: "unsure"; known: KnownAddress; lasting: boolean; plain: boolean }
  /**
   * The very account on record, or held back (`known`), once set against a lookalike the ledger could not
   * order (KnownAddress.disputedWith). No longer vouched for, and asking again cannot change that.
   */
  | { kind: "disputed"; known: KnownAddress }
  /**
   * The very account on record, or held back (`known`), found before to be a copy of an older account
   * (KnownAddress.copyOf). `plain`: as above, against that older account. Asking again cannot change it.
   */
  | { kind: "copied"; known: KnownAddress; plain: boolean };

/**
 * /send's own account check (directGate): nothing on record resembles the account, and the ledger could
 * not be asked whether it is open. Refused until a read works. `known`: this phone paid that very account
 * before, so nobody else chose it.
 */
export interface Unchecked {
  kind: "unchecked";
  known?: KnownAddress;
}

/** A decision nothing may be paid under. */
export type Refusal = Extract<Standing, { kind: "lookalike" | "unsure" | "disputed" | "copied" }> | Unchecked;
/** A standing a payment may go ahead under. */
export type Cleared = Exclude<Standing, { kind: "lookalike" | "unsure" | "disputed" | "copied" }>;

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

/**
 * The accounts on record that `address` resembles: another account (by its key) whose ends match
 * its own. Only these make the ledger worth asking. An account held back is on no record: it is
 * refused when it is asked for, and it makes nothing else a copy.
 */
export function resemblingKnown(address: string, known: readonly KnownAddress[]): KnownAddress[] {
  const base = baseOf(address);
  return known.filter((k) => {
    const other = baseOf(k.address);
    return k.kind !== "held" && other !== base && resembles(base, other);
  });
}

/** The record of this very account, by its key: own first, then paid, saved, and held back, as knownAddresses lists them. */
function recordOf(address: string, known: readonly KnownAddress[]): KnownAddress | undefined {
  const base = baseOf(address);
  return known.find((k) => k.kind === "own" && baseOf(k.address) === base) ?? known.find((k) => baseOf(k.address) === base);
}

/**
 * The accounts whose opening time decides `address`'s standing, as G... addresses: none when it
 * resembles nothing on record, or is one of the device's own accounts. The usual case is none.
 */
export function agesNeeded(address: string, known: readonly KnownAddress[]): string[] {
  if (recordOf(address, known)?.kind === "own") return [];
  const others = resemblingKnown(address, known);
  if (others.length === 0) return [];
  return [...new Set([baseOf(address), ...others.map((k) => baseOf(k.address))])];
}

/**
 * What /send and /send-out ask the ledger before they pay: the account itself, always, because /send
 * pays no account that is not open (directGate) and because its opening is kept then
 * (lib/lookalike-memory.ts), and the accounts agesNeeded names. The account comes first.
 */
export function directAgesNeeded(to: string, known: readonly KnownAddress[]): string[] {
  return [...new Set([baseOf(to), ...agesNeeded(to, known)])];
}

/** A ledger number as the ledger writes one (an account opened at the network's start reads 0). */
const isLedger = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Is this what lib/horizon.ts loadAccountOpening answers (with what this phone kept)? Anything else is an opening that could not be read. */
export function isOpening(x: unknown): x is Opening {
  if (typeof x !== "object" || x === null) return false;
  const { now, first, kept, keptFirst } = x as Partial<Opening>;
  if (now !== null && !isLedger(now)) return false;
  if ((kept !== undefined && !isLedger(kept)) || (keptFirst !== undefined && !isLedger(keptFirst))) return false;
  if (first === undefined || first === null) return true;
  return typeof first === "object" && isLedger(first.ledger) && typeof first.opened === "boolean";
}

/** Asks the ledger about each address once. A reader that fails, or answers with something that is not an opening, gives null. */
export async function readAges(addresses: readonly string[], read: AgeReader): Promise<Map<string, Opening | null>> {
  const unique = [...new Set(addresses)];
  const openings = await Promise.all(
    unique.map(async (address) => {
      try {
        const opening = await read(address);
        return isOpening(opening) ? opening : null;
      } catch {
        return null;
      }
    }),
  );
  return new Map(unique.map((address, i) => [address, openings[i] ?? null]));
}

/** `had`, with what was read since. A later answer replaces an earlier one. */
export function mergeAges(had: Ages, read: Ages): Ages {
  return new Map([...had, ...read]);
}

/**
 * When an account ON RECORD was first opened, as far as this phone can tell: the earliest opening it
 * saw in the account's sequence number, now or before; only for one it never saw open, its own opening
 * at the oldest record of its history, now or as kept. Null when nothing dates it (nothing will,
 * either); undefined when its history could not be read (asking again may).
 */
export function recordOpenedAt(opening: Opening): number | null | undefined {
  const seen = [opening.now, opening.kept].filter(isLedger);
  if (seen.length > 0) return Math.min(...seen);
  const shown = [opening.first?.opened ? opening.first.ledger : undefined, opening.keptFirst].filter(isLedger);
  if (shown.length > 0) return Math.min(...shown);
  return opening.first === undefined ? undefined : null;
}

/**
 * How the account asked about (`mine`) stands against one on record that it resembles (`theirs`). The
 * account asked about is dated by its sequence number now, and by nothing else (see the header); the one
 * on record by recordOpenedAt:
 *   "newer"    it was opened after that one, or is not open: it is the copy;
 *   "older"    it was opened first: that one is the copy (or it is an own account, which never is);
 *   "unclear"  the ledger cannot order them (the same ledger, or nothing dates that one), and asking
 *              again will not change that;
 *   "unread"   an opening could not be read.
 */
function orderOf(mine: Opening | null | undefined, theirs: Opening | null | undefined): "newer" | "older" | "unclear" | "unread" {
  if (!mine || !theirs) return "unread";
  const before = recordOpenedAt(theirs);
  if (before === undefined) return "unread";
  if (before === null) return "unclear"; // nothing dates the one on record: there is nothing to compare with
  const opened = mine.now ?? Number.POSITIVE_INFINITY; // not open: if it ever opens, it opens later
  if (opened > before) return "newer";
  if (opened === before) return "unclear"; // the same ledger: nobody can say which came first
  return "older";
}

/**
 * Every account on record that `address` resembles, the closest first, with how it stands against each.
 * A paid copy is not set against the older account counted in its place (KnownAddress.insteadOf): it was
 * found to be its copy before, and the words say that instead.
 */
function againstEach(address: string, known: readonly KnownAddress[], ages: Ages) {
  const base = baseOf(address);
  const itsOwnPlace = (k: KnownAddress) => k.kind === "paid" && k.insteadOf !== undefined && baseOf(k.insteadOf) === base;
  return resemblingKnown(address, known)
    .filter((k) => !itsOwnPlace(k))
    .map((k) => ({ k, ...sharedEnds(base, baseOf(k.address)) }))
    .map((o) => ({ ...o, bits: coincidenceBits(o.lead, o.tail), order: orderOf(ages.get(base), ages.get(baseOf(o.k.address))) }))
    .sort((x, y) => y.bits - x.bits);
}

/**
 * What this device knows about an account somebody asks it to pay. `ages` holds the ledger's
 * openings for agesNeeded(address, known); one that is missing or null is unknown.
 */
export function standingOf(address: string, known: readonly KnownAddress[], ages: Ages = NO_AGES): Standing {
  const base = baseOf(address);
  const record = recordOf(address, known);
  if (record?.kind === "own") return { kind: "own", known: record };
  const others = againstEach(address, known, ages);
  // As written: both are plain account addresses, and they share characters at both ends a person compares.
  const plain = (o: (typeof others)[number]) => address === base && o.k.address === baseOf(o.k.address) && o.lead >= 3 && o.tail >= 2;

  // Opened after an account it resembles (or not open): the copy of it. Refused, whatever else is or is not known.
  const newer = others.find((o) => o.order === "newer");
  if (newer) return { kind: "lookalike", known: newer.k, lead: newer.lead, tail: newer.tail, plain: plain(newer) };
  // Nothing on the ledger orders the two, and nothing will, or this phone already kept the two as a pair it could
  // not order: refused, and the words do not promise a later answer.
  const unclear = others.find((o) => o.order === "unclear" || (record?.disputedWith?.includes(baseOf(o.k.address)) ?? false));
  if (unclear) return { kind: "unsure", known: unclear.k, lasting: true, plain: plain(unclear) };
  // Found to be a copy before, on record or not, and whether or not the account it copies is on record: refused.
  if (record?.copyOf) {
    const { lead, tail } = sharedEnds(base, baseOf(record.copyOf));
    return { kind: "copied", known: record, plain: address === base && lead >= 3 && tail >= 2 };
  }
  // Once set against a lookalike the ledger could not order, on record or not: no longer vouched for.
  if (record?.disputedWith?.length) return { kind: "disputed", known: record };
  // An opening that could not be read: refused until a read works.
  const unread = others.find((o) => o.order === "unread");
  if (unread) return { kind: "unsure", known: unread.k, lasting: false, plain: plain(unread) };
  // Opened before every account it resembles: those on record are the copies, the closest first. An own account never is.
  const copies: KnownAddress[] = [];
  const seen = new Set<string>();
  for (const { k } of others) {
    const other = baseOf(k.address);
    if (k.kind === "own" || seen.has(other)) continue;
    seen.add(other);
    copies.push(k);
  }
  // Held back, or only counted in a paid copy's place: never vouched for as paid before.
  const vouched = record && record.kind !== "held" && !(record.kind === "paid" && record.insteadOf);
  return vouched ? { kind: "known", known: record, copies } : { kind: "new", copies };
}

/** Two accounts this phone could not order on the ledger: the one asked about, then the one on record (G... addresses). */
export type Pair = readonly [asked: string, onRecord: string];
/** An account found to be a copy, then the older account it copies (G... addresses). */
export type FoundCopy = readonly [copy: string, of: string];

/**
 * The pairs a decision leaves undecided for good: the account asked about and each account on record
 * it resembles that the ledger cannot order against it (the same ledger, or nothing dates the one on
 * record), own accounts aside, which are never in doubt. The screens keep them on this phone
 * (lib/lookalike-memory.ts keepUndecided), and from then on neither of the two is paid directly. An
 * opening that could not be read makes no pair: that is "not yet", not "never".
 */
export function undecidedPairs(address: string, known: readonly KnownAddress[], ages: Ages): Pair[] {
  if (recordOf(address, known)?.kind === "own") return [];
  const base = baseOf(address);
  return againstEach(address, known, ages)
    .filter((o) => o.k.kind !== "own" && o.order === "unclear")
    .map((o): Pair => [base, baseOf(o.k.address)]);
}

/**
 * The copies a decision names: each account on record that the account asked about resembles and was
 * opened before (Standing `copies`). The screens keep them on this phone (lib/lookalike-memory.ts
 * keepCopies), so that a copy named once is refused from then on, though the account it copies was
 * never paid. A refusal names none.
 */
export function foundCopies(address: string, known: readonly KnownAddress[], ages: Ages): FoundCopy[] {
  const standing = standingOf(address, known, ages);
  if (standing.kind !== "new" && standing.kind !== "known") return [];
  const of = baseOf(address);
  return standing.copies.map((k): FoundCopy => [baseOf(k.address), of]);
}

/* ------------------------------------------- names ------------------------------------------- */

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
 * dropped, every character nobody sees dropped (format characters such as zero-width ones and the
 * controls that turn text right to left, control characters, and what Unicode asks a screen to leave
 * undrawn, such as the Hangul fillers; the same set lib/request.ts clampAskName drops), line breaks
 * and blank characters read as spaces, the dotless i and the dotted capital I read as i, letters that
 * only look Latin read as the Latin ones, lower case, the first word. So "Ayse" with an s-cedilla,
 * "AYSE", and "Ayse" with a Cyrillic A and a zero-width space inside are one name. A request link's
 * name is written by whoever wrote the link, so this is what keeps an invisible or borrowed letter
 * from switching the same-name warning off.
 */
export function nameKey(name: string): string {
  const visible = name
    .normalize("NFKD")
    .replace(/[\t\n\v\f\r\u0085\u2028\u2029\u2800]/g, " ")
    .replace(/[\p{M}\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}]/gu, "");
  let folded = "";
  for (const ch of visible) folded += LATIN_LOOKALIKES[ch] ?? ch;
  return folded.replace(/[\u0130\u0131]/g, "i").toLowerCase().trim().split(/\s+/)[0] ?? "";
}

/** Accounts paid before under the same name (nameKey) that are not this account. */
export function namesakes(name: string, address: string, known: readonly KnownAddress[]): KnownAddress[] {
  const key = nameKey(name);
  if (key === "") return [];
  const base = baseOf(address);
  return known.filter((k) => k.kind === "paid" && baseOf(k.address) !== base && k.name !== undefined && nameKey(k.name) === key);
}

/* ------------------------------------ what the screens do ------------------------------------ */

export type PayGate =
  /** Not decided yet: what the device knows, or the ledger's answer, is still being read. The pay button waits. */
  | { kind: "wait" }
  /** Refused, before any pay button: the screen draws the refusal instead. */
  | { kind: "stop"; standing: Refusal }
  /** It may be paid, with what directPayLines says about it. */
  | { kind: "go"; standing: Cleared };

/**
 * The one decision every screen that pays an account makes (/send and /r before their button, /send
 * again at the moment of paying, /contacts for each row). `known` is null until the device's records
 * are read; an age that is needed and not in `ages` has not been asked yet.
 */
export function payGate(to: string, known: readonly KnownAddress[] | null, ages: Ages): PayGate {
  if (!known) return { kind: "wait" };
  if (agesNeeded(to, known).some((a) => !ages.has(a))) return { kind: "wait" };
  const standing = standingOf(to, known, ages);
  return isRefusal(standing) ? { kind: "stop", standing } : { kind: "go", standing };
}

/** Nothing may be paid under this standing. */
function isRefusal(standing: Standing): standing is Exclude<Refusal, Unchecked> {
  return standing.kind === "lookalike" || standing.kind === "unsure" || standing.kind === "disputed" || standing.kind === "copied";
}

export type DirectGate =
  | PayGate
  /** The account is not open: /send pays with a money link instead, which answers no request. */
  | { kind: "link" };

/**
 * /send's decision before a direct pay, before its button and again at the moment of paying: payGate,
 * and the account must be open. A request comes from someone who has an account, so one that names an
 * account the ledger says is not open is not paid there: no claimable balance names an address before
 * it exists, and a money link pays the person instead ("link"). A refusal comes first: a copy is said to
 * be one. When the account's own opening could not be read and nothing on record resembles it, it is
 * refused until a read works ("unchecked"). `ages` must hold directAgesNeeded(to, known).
 */
export function directGate(to: string, known: readonly KnownAddress[] | null, ages: Ages): DirectGate {
  if (!known) return { kind: "wait" };
  if (directAgesNeeded(to, known).some((a) => !ages.has(a))) return { kind: "wait" };
  const gate = payGate(to, known, ages);
  if (gate.kind !== "go") return gate;
  const itself = ages.get(baseOf(to));
  if (!itself) return { kind: "stop", standing: gate.standing.kind === "known" ? { kind: "unchecked", known: gate.standing.known } : { kind: "unchecked" } };
  return itself.now === null ? { kind: "link" } : gate;
}

/** Whether asking the ledger again can change a refusal: only while a read failed. Only then is "Check again" offered. */
export function asksAgain(standing: Refusal): boolean {
  return standing.kind === "unchecked" || (standing.kind === "unsure" && !standing.lasting);
}

/** Of which account on record a standing speaks, in the words of lib/copy.ts. */
export function ofKnown(known: KnownAddress, firstName: (name: string) => string): string {
  if (known.kind === "own") return copy.lookalike.ofOwn;
  if (known.kind === "held") return copy.lookalike.ofHeld;
  if (known.kind === "saved") return known.insteadOf ? copy.lookalike.ofEntered : copy.lookalike.ofSaved;
  return known.insteadOf ? copy.lookalike.ofOriginal : copy.lookalike.ofPaid(firstName(known.name ?? ""));
}

/** How a refused account resembles the one on record, in words true of what the person sees (lib/copy.ts like). */
function likeKnown(standing: Extract<Refusal, { kind: "lookalike" | "unsure" }>, firstName: (name: string) => string): string {
  return copy.lookalike.like(ofKnown(standing.known, firstName), standing.plain);
}

/** What a refusal says is wrong and why, without its way forward. */
function refusalReason(standing: Refusal, firstName: (name: string) => string): { title: string; lines: string[] } {
  if (standing.kind === "unchecked") return { title: copy.lookalike.unsureTitle, lines: [copy.lookalike.unsure] };
  const held = "known" in standing && standing.known.kind === "held";
  if (standing.kind === "disputed") return { title: copy.lookalike.disputedTitle, lines: [held ? copy.lookalike.disputedHeldWhy : copy.lookalike.disputedWhy(ofKnown(standing.known, firstName))] };
  if (standing.kind === "copied") {
    const like = copy.lookalike.like(copy.lookalike.ofHeld, standing.plain);
    return { title: copy.lookalike.copiedTitle, lines: [held ? copy.lookalike.copiedHeldWhy(like) : copy.lookalike.copiedWhy(ofKnown(standing.known, firstName), like)] };
  }
  const like = likeKnown(standing, firstName);
  if (standing.kind === "lookalike") return { title: copy.lookalike.title, lines: [copy.lookalike.body(like, standing.plain)] };
  if (standing.lasting) return { title: copy.lookalike.lastingTitle, lines: [copy.lookalike.lastingWhy(like)] };
  return { title: copy.lookalike.unsureTitle, lines: [copy.lookalike.unsureWhy(like), copy.lookalike.unsure] };
}

/**
 * What /send and /r draw instead of a pay button: a title, then its lines. `payName`: the person a
 * money link can still pay, which needs no account address and so cannot be pointed at a copy. The
 * link answers no request (payByLinkHref), and the words say to send it in a chat the person already
 * has: whoever wrote a refused request chose the account in it, and may be the one waiting for a link.
 * Not said of an account this phone paid under that name and could not read just now: it is theirs.
 */
export function refusalWords(standing: Refusal, firstName: (name: string) => string, payName?: string): { title: string; lines: string[] } {
  const { title, lines } = refusalReason(standing, firstName);
  if (payName) {
    // The very account paid under that name before, which only could not be read just now: nobody else chose it.
    const theirs = standing.kind === "unchecked" && standing.known?.kind === "paid" && nameKey(firstName(standing.known.name ?? "")) === nameKey(payName);
    lines.push(copy.lookalike.payByLink(payName), theirs ? copy.lookalike.linkYourselfKnown(payName) : copy.lookalike.linkYourself(payName));
  }
  return { title, lines };
}

/**
 * Where the way forward from a refused request goes: /send with the amount and nothing else. Not the
 * request's id and not its name, so the link made there answers no request: its card does not say
 * "send this link back to" the name in a request whose writer may be the forger, and its share text is
 * not "the money you asked for".
 */
export function payByLinkHref(amount: string): string {
  return `/send?${new URLSearchParams({ a: amount }).toString()}`;
}

/**
 * /send's query once its way forward is taken on the same screen: without the account, the request's
 * id and its name (the same reasons as payByLinkHref), so neither the link nor a reload of the page
 * brings the refused request back. Everything else stays.
 */
export function withoutRequest(search: string): string {
  const q = new URLSearchParams(search);
  for (const key of ["to", "req", "reqName"]) q.delete(key);
  return q.toString();
}

/**
 * Whether /send-out's way forward from a refusal is to forget the saved address: it is the one this
 * phone cannot order the entered address against, for good. Forgetting it holds it back alone
 * (lib/lookalike-memory.ts forgetInPairs) and sets the entered one free. Never for the saved address
 * itself, nor for a copy: those are held back whatever is forgotten.
 */
function byForgetting(standing: Standing): boolean {
  return standing.kind === "unsure" && standing.lasting && standing.known.kind === "saved" && standing.known.insteadOf === undefined;
}

/**
 * What /send-out says instead of opening its review, or null when the address may go on to the ledger's
 * checks. After the reason, its way forward: ask again, while an opening could not be read; the exchange's
 * own deposit page, for a copy, because the real address is there; forgetting the saved address, when
 * that is what the entered one cannot be told from; and another deposit address, for one held back for good.
 */
export function destinationRefusal(standing: Standing): string | null {
  const asKept = (name: string) => name;
  if (standing.kind === "own") return copy.lookalike.ownAccount;
  if (!isRefusal(standing)) return null;
  const { lines } = refusalReason(standing, asKept);
  if (!asksAgain(standing)) {
    if (standing.kind === "lookalike" || standing.kind === "copied") lines.push(copy.lookalike.copyAgain);
    else lines.push(byForgetting(standing) ? copy.lookalike.forgetSaved : copy.lookalike.otherAddress);
  }
  // Shown under the amount, without the panel's title: say what "it" is.
  lines[0] = lines[0]!.replace(/^It is /, "This is ").replace(/^It /, "This address ");
  return lines.join(" ");
}

/**
 * What /send-out does with the address it is about to pay, from its standing: refuse it
 * (destinationRefusal), with the button that takes its way forward when that is to forget the saved
 * address (`forget`), or let it go on to the ledger's checks, with a warning on the review when this
 * phone has a copy of that account on record (an earlier payment or cash-out went to an account made
 * to look like it, opened after it). The copy is kept (foundCopies), so a saved one is not offered again
 * and the address it copies counts in its place (lib/contacts.ts).
 */
export function destinationCheck(standing: Standing, short: (address: string) => string): { refusal: string | null; warning: string | null; forget: boolean } {
  const refusal = destinationRefusal(standing);
  if (refusal !== null || (standing.kind !== "new" && standing.kind !== "known")) return { refusal, warning: null, forget: byForgetting(standing) };
  const copied = standing.copies[0];
  return { refusal: null, warning: copied ? copy.lookalike.copyOnRecord(ofKnown(copied, (name) => name), short(copied.address)) : null, forget: false };
}

/** A line /send shows above a direct pay's button: its words, its tone, and the test id it carries. */
export interface PayLine {
  id: "direct-note" | "direct-namesake" | "direct-copy";
  tone: "soft" | "danger";
  text: string;
}

/**
 * Where a direct pay goes, said from this device's records (lib/copy.ts pay): the same account it
 * paid before and under which name, one of its own, or one it has not paid; who else it paid under
 * the request's name; and a copy of this account it has on record.
 */
export function directPayLines(
  standing: Cleared,
  request: { name: string; to: string },
  known: readonly KnownAddress[],
  firstName: (name: string) => string,
  short: (address: string) => string,
): PayLine[] {
  if (standing.kind === "own") return [{ id: "direct-note", tone: "soft", text: copy.pay.directOwn }];
  const name = firstName(request.name);
  const lines: PayLine[] = [];
  if (standing.kind === "new") {
    lines.push({ id: "direct-note", tone: "soft", text: copy.pay.directNew(name, short(request.to)) });
  } else if (standing.known.kind === "saved") {
    lines.push({ id: "direct-note", tone: "soft", text: standing.known.insteadOf ? copy.pay.directEntered : copy.pay.directSaved });
  } else {
    const was = standing.known.name ?? "";
    lines.push(
      nameKey(was) === nameKey(request.name)
        ? { id: "direct-note", tone: "soft", text: copy.pay.directKnown(firstName(was)) }
        : { id: "direct-note", tone: "danger", text: copy.pay.directKnownAs(firstName(was), name) },
    );
  }
  // Another account paid under this name, unless it is the copy named below: that line says more. For
  // the very account this phone paid under the request's own name, two people of one first name are
  // the usual reason: the line tells the two accounts apart instead of raising an alarm on every
  // repeat payment. A new account, or a known one asked for under another name, gets the red line.
  const copiedHere = new Set(standing.copies.map((c) => baseOf(c.address)));
  const namesake = namesakes(request.name, request.to, known).find((k) => !copiedHere.has(baseOf(k.address)));
  if (namesake) {
    const paidAsThis = standing.kind === "known" && standing.known.kind === "paid" && nameKey(standing.known.name ?? "") === nameKey(request.name);
    lines.push(
      paidAsThis
        ? { id: "direct-namesake", tone: "soft", text: copy.pay.directNamesakeKnown(name, short(namesake.address), short(request.to)) }
        : { id: "direct-namesake", tone: "danger", text: copy.pay.directNamesake(name) },
    );
  }
  const copied = standing.copies[0];
  if (copied) lines.push({ id: "direct-copy", tone: "danger", text: copy.lookalike.copyOnRecord(ofKnown(copied, firstName), short(copied.address)) });
  return lines;
}

/** One row of /contacts: whether it keeps "Pay again", and what it says about itself. */
export interface PersonRow {
  payAgain: boolean;
  /** Why "Pay again" is off: a copy, a check that cannot tell, or a check that could not be made. */
  flag: string | null;
  /** The check could not be made: asking again may answer it. */
  retry: boolean;
  /** The ledger is being asked right now: neither a button nor a flag yet. */
  checking: boolean;
  /** Two accounts under one name: which one this is. */
  sameName: string | null;
}

/** The accounts /contacts has to ask the ledger about: those that resemble another account on record, and those. */
export function peopleAgesNeeded(people: readonly { address: string }[], known: readonly KnownAddress[]): string[] {
  return [...new Set(people.flatMap((p) => agesNeeded(p.address, known)))];
}

/** Why a row of /contacts lost its "Pay again", in a line under its name. */
function listedFlag(standing: Refusal, firstName: (name: string) => string): string {
  if (standing.kind === "unchecked") return copy.lookalike.unsure;
  if (standing.kind === "disputed") return copy.lookalike.listedDisputed;
  if (standing.kind === "copied") return copy.lookalike.listedCopied(copy.lookalike.like(copy.lookalike.ofHeld, standing.plain));
  const like = likeKnown(standing, firstName);
  if (standing.kind === "lookalike") return copy.lookalike.listed(like);
  return standing.lasting ? copy.lookalike.listedLasting(like) : copy.lookalike.listedUnsure(like);
}

/**
 * The rows of /contacts. Of two accounts here that resemble each other the one opened later loses
 * "Pay again" and says it may be a copy; while the ledger cannot say, both lose it and say why, and
 * whether asking again can help. A row this phone once could not order against a lookalike loses it
 * for good. A row waiting for the ledger's answer has no "Pay again" yet.
 */
export function peopleRows(
  people: readonly { address: string; name: string }[],
  known: readonly KnownAddress[],
  ages: Ages,
  firstName: (name: string) => string,
  short: (address: string) => string,
): PersonRow[] {
  const names = new Map<string, number>();
  for (const p of people) names.set(nameKey(p.name), (names.get(nameKey(p.name)) ?? 0) + 1);
  return people.map((p) => {
    const gate = payGate(p.address, known, ages);
    if (gate.kind === "wait") return { payAgain: false, flag: null, retry: false, checking: true, sameName: null };
    if (gate.kind === "stop") return { payAgain: false, flag: listedFlag(gate.standing, firstName), retry: asksAgain(gate.standing), checking: false, sameName: null };
    const shared = (names.get(nameKey(p.name)) ?? 0) > 1;
    return { payAgain: true, flag: null, retry: false, checking: false, sameName: shared ? copy.lookalike.sameName(short(p.address)) : null };
  });
}
