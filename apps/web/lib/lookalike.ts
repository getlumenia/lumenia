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
 * the real account move, so it is always opened later: the measured copies were opened 5 seconds
 * (the test accounts) and about 3 hours (the payer) after the accounts they copy. This device's
 * records cannot say it. The order in which it first paid two accounts is the order in which
 * somebody asked it to, and a forged request can come first: an imitation paid once from here would
 * then pass for the original, and the real account would be refused for good. So when an account
 * resembles one on record, the ledger is asked when each was opened (lib/horizon.ts
 * loadAccountOpenedAt, through lib/on-demand.ts):
 *   - the account asked about was opened later: it is the copy, and it is refused ("lookalike");
 *   - it was opened earlier: the one on record is the copy (an own account never is), the account
 *     asked about is what it would have been without it, and the standing names the copy so the
 *     screens can warn about it;
 *   - either time cannot be read: nothing is decided and nothing is paid ("unsure"). Never trust on
 *     an unknown.
 * Only a resemblance costs a read. A payment to an account that resembles nothing asks the ledger
 * nothing.
 *
 * WHAT IS KNOWN (lib/contacts.ts knownAddresses): the device's own accounts of kind "user" (an
 * account a claim link produced is held by whoever made the link, so it is never own), the accounts
 * it paid (a payment whose money came back paid nobody), and the address it last sent money out to.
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
 * the ledger's opening times. The screens' decisions are here too (payGate, directPayLines,
 * refusalWords, destinationRefusal, peopleRows), so lib/lookalike.selftest.ts tests what the
 * screens do, not what their source text looks like.
 */
import { copy } from "./copy";
import { baseAccountOf } from "./strkey";

/** An account this device has a reason to trust. */
export interface KnownAddress {
  /** As kept: a G... address, or for the cash-out address possibly a muxed M... one. */
  address: string;
  /** Its own account (kind "user"), one it paid before, or the address it last cashed out to. */
  kind: "own" | "paid" | "saved";
  /** The name it was paid under, for "paid". */
  name?: string;
  /**
   * When this device first paid it, or first sent money out to it (ISO). An own account has none.
   * It is NOT what tells an account from its copy: the ledger is (see the header).
   */
  since?: string;
}

/** When each account was opened, as the ledger says (ms since 1970), by its G... address; null when it could not be read. */
export type Ages = ReadonlyMap<string, number | null>;
export const NO_AGES: Ages = new Map();

/** Reads when an account was opened; null when it cannot say. In the screens, lib/on-demand.ts loadAccountOpenedAt. */
export type AgeReader = (address: string) => Promise<number | null>;

export type Standing =
  /** One of the device's own accounts. Never a copy. */
  | { kind: "own"; known: KnownAddress }
  /** The very account this device paid before (or sent out to). `copies`: accounts on record made to look like it. */
  | { kind: "known"; known: KnownAddress; copies: KnownAddress[] }
  /** Nothing on this device is this account. `copies`: as above. */
  | { kind: "new"; copies: KnownAddress[] }
  /** Not that account: one that shares its ends with it and was opened after it. */
  | { kind: "lookalike"; known: KnownAddress; lead: number; tail: number }
  /** It shares its ends with an account on record, and the ledger could not say which was opened first. */
  | { kind: "unsure"; known: KnownAddress };

/** A standing nothing may be paid under. */
export type Refusal = Extract<Standing, { kind: "lookalike" | "unsure" }>;
/** A standing a payment may go ahead under. */
export type Cleared = Exclude<Standing, Refusal>;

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
 * its own. Only these make the ledger worth asking.
 */
export function resemblingKnown(address: string, known: readonly KnownAddress[]): KnownAddress[] {
  const base = baseOf(address);
  return known.filter((k) => {
    const other = baseOf(k.address);
    return other !== base && resembles(base, other);
  });
}

/** The record of this very account, by its key: own first, then paid, then saved, as knownAddresses lists them. */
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

/** Asks the ledger about each address once. A reader that fails, or answers with something that is not a time, gives null. */
export async function readAges(addresses: readonly string[], read: AgeReader): Promise<Map<string, number | null>> {
  const unique = [...new Set(addresses)];
  const times = await Promise.all(
    unique.map(async (address) => {
      try {
        const at = await read(address);
        return typeof at === "number" && Number.isFinite(at) ? at : null;
      } catch {
        return null;
      }
    }),
  );
  return new Map(unique.map((address, i) => [address, times[i] ?? null]));
}

/** `had`, with what was read since. A later answer replaces an earlier one. */
export function mergeAges(had: Ages, read: Ages): Ages {
  return new Map([...had, ...read]);
}

/** `had` without the answers that were unknown, so the next look asks the ledger again. */
export function withoutUnknown(had: Ages): Ages {
  return new Map([...had].filter(([, at]) => at !== null));
}

/**
 * What this device knows about an account somebody asks it to pay. `ages` holds the ledger's
 * opening times for agesNeeded(address, known); an age that is missing or null is unknown.
 */
export function standingOf(address: string, known: readonly KnownAddress[], ages: Ages = NO_AGES): Standing {
  const base = baseOf(address);
  const record = recordOf(address, known);
  if (record?.kind === "own") return { kind: "own", known: record };
  const others = resemblingKnown(address, known)
    .map((k) => ({ k, ...sharedEnds(base, baseOf(k.address)) }))
    .map((o) => ({ ...o, bits: coincidenceBits(o.lead, o.tail) }))
    .sort((x, y) => y.bits - x.bits);
  if (others.length === 0) return record ? { kind: "known", known: record, copies: [] } : { kind: "new", copies: [] };

  const opened = ages.get(base) ?? null;
  const ageOf = (k: KnownAddress) => ages.get(baseOf(k.address)) ?? null;
  // Opened after an account it resembles: the copy of it. Refused, whatever else is or is not known.
  const older = others.find((o) => {
    const theirs = ageOf(o.k);
    return opened !== null && theirs !== null && opened > theirs;
  });
  if (older) return { kind: "lookalike", known: older.k, lead: older.lead, tail: older.tail };
  // An age that could not be read, or two opened in the same second: nobody can say which is the copy.
  const unclear = others.find((o) => {
    const theirs = ageOf(o.k);
    return opened === null || theirs === null || theirs === opened;
  });
  if (unclear) return { kind: "unsure", known: unclear.k };
  // Opened before every account it resembles: those on record are the copies, the closest first. An own account never is.
  const copies: KnownAddress[] = [];
  const seen = new Set<string>();
  for (const { k } of others) {
    const other = baseOf(k.address);
    if (k.kind === "own" || seen.has(other)) continue;
    seen.add(other);
    copies.push(k);
  }
  return record ? { kind: "known", known: record, copies } : { kind: "new", copies };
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
  return standing.kind === "lookalike" || standing.kind === "unsure" ? { kind: "stop", standing } : { kind: "go", standing };
}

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
export function refusalWords(standing: Refusal, firstName: (name: string) => string, payName?: string): { title: string; lines: string[] } {
  const of = ofKnown(standing.known, firstName);
  const lines = standing.kind === "lookalike" ? [copy.lookalike.body(of)] : [copy.lookalike.unsureWhy(of), copy.lookalike.unsure];
  if (payName) lines.push(copy.lookalike.payByLink(payName));
  return { title: standing.kind === "lookalike" ? copy.lookalike.title : copy.lookalike.unsureTitle, lines };
}

/** What /send-out says instead of opening its review, or null when the address may go on to the ledger's checks. */
export function destinationRefusal(standing: Standing): string | null {
  const asKept = (name: string) => name;
  if (standing.kind === "own") return copy.lookalike.ownAccount;
  if (standing.kind === "lookalike") return `${copy.lookalike.body(ofKnown(standing.known, asKept))} ${copy.lookalike.copyAgain}`;
  if (standing.kind === "unsure") return `${copy.lookalike.unsureWhy(ofKnown(standing.known, asKept))} ${copy.lookalike.unsure}`;
  return null;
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
    lines.push({ id: "direct-note", tone: "soft", text: copy.pay.directSaved });
  } else {
    const was = standing.known.name ?? "";
    lines.push(
      nameKey(was) === nameKey(request.name)
        ? { id: "direct-note", tone: "soft", text: copy.pay.directKnown(firstName(was)) }
        : { id: "direct-note", tone: "danger", text: copy.pay.directKnownAs(firstName(was), name) },
    );
  }
  // Another account paid under this name, unless it is the copy named below: that line says more.
  const copiedHere = new Set(standing.copies.map((c) => baseOf(c.address)));
  if (namesakes(request.name, request.to, known).some((k) => !copiedHere.has(baseOf(k.address)))) {
    lines.push({ id: "direct-namesake", tone: "danger", text: copy.pay.directNamesake(name) });
  }
  const copied = standing.copies[0];
  if (copied) lines.push({ id: "direct-copy", tone: "danger", text: copy.lookalike.copyOnRecord(ofKnown(copied, firstName), short(copied.address)) });
  return lines;
}

/** One row of /contacts: whether it keeps "Pay again", and what it says about itself. */
export interface PersonRow {
  payAgain: boolean;
  /** Why "Pay again" is off: a copy, or a check that could not be made. */
  flag: string | null;
  /** Two accounts under one name: which one this is. */
  sameName: string | null;
}

/** The accounts /contacts has to ask the ledger about: those that resemble another account on record, and those. */
export function peopleAgesNeeded(people: readonly { address: string }[], known: readonly KnownAddress[]): string[] {
  return [...new Set(people.flatMap((p) => agesNeeded(p.address, known)))];
}

/**
 * The rows of /contacts. Of two accounts here that resemble each other the one opened later loses
 * "Pay again" and says it may be a copy; while the ledger cannot say, both lose it and say why. A
 * row waiting for that answer has no "Pay again" yet.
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
    if (gate.kind === "wait") return { payAgain: false, flag: null, sameName: null };
    if (gate.kind === "stop") {
      const flag = gate.standing.kind === "lookalike" ? copy.lookalike.listed(ofKnown(gate.standing.known, firstName)) : copy.lookalike.listedUnsure;
      return { payAgain: false, flag, sameName: null };
    }
    const shared = (names.get(nameKey(p.name)) ?? 0) > 1;
    return { payAgain: true, flag: null, sameName: shared ? copy.lookalike.sameName(short(p.address)) : null };
  });
}
