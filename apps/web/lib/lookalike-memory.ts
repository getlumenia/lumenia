/**
 * What this phone remembers for lib/lookalike.ts, so that what the ledger once let it decide stays
 * decided. Local only, per network (lib/scoped-store.ts), by G... address; nothing here leaves the
 * browser.
 *
 *   EACH ACCOUNT'S EARLIEST OPENING THIS PHONE SAW (lumenia.openings.<network>). The ledger an
 *   account's sequence number carries when this phone reads it, the earliest of every read: it dates an
 *   account on record (lib/lookalike.ts recordOpenedAt), and an account asked about never counts by it.
 *   Only what a sequence number said goes in here. An account's history can show an opening earlier than
 *   the one this phone saw, and a key opened, closed and opened again by whoever holds it shows its
 *   first one: kept here, it would date a copy by an opening its maker chose.
 *
 *   THE OPENING ITS HISTORY SHOWED, OF AN ACCOUNT THIS PHONE NEVER SAW OPEN (lumenia.historyopenings.
 *   <network>). An account on record that was paid before this check existed, and closed since, has no
 *   sequence number to read, and a public provider keeps an account's history for a while only (SDF's
 *   public Horizon about a year). The first read that finds its own opening as its oldest record keeps
 *   it, so two accounts this phone could order once stay ordered after that record has gone. It counts
 *   only while no sequence number of the account was ever read here.
 *
 *   THE COPIES IT FOUND (lumenia.copies.<network>). When an account asked about was opened before one on
 *   record that it resembles, the one on record is the copy, whether or not the older account is ever
 *   paid. Kept with the older account, and refused from then on wherever it is asked for, on record or
 *   not (lib/contacts.ts knownAddresses).
 *
 *   THE PAIRS IT COULD NOT ORDER (lumenia.disputes.<network>). When the ledger cannot say which of two
 *   lookalike accounts was opened first (both opened in the same ledger, or nothing dates the one on
 *   record), the one asked about is refused, and the pair is kept: from then on neither of the two is
 *   paid directly, on record or not (lib/contacts.ts knownAddresses). Kept for good: what left the pair
 *   undecided does not later become a reason to trust one. The way out stays a money link, which needs no
 *   account address. Sending out to an exchange has no money link, so there the way out is the person's
 *   own: a saved cash-out address they forget (/send-out) is held back alone from then on, and the other
 *   of the pair is set free, because nothing this phone vouches for is left to set it against.
 *
 * A read that fails keeps nothing: that is "not yet", and the next look reads again. So does one the
 * phone's network was switched under, which another tab can do between the question and the answer
 * (lib/network.ts followClaim): an opening read on practice money, kept as real money's, would make an
 * account look years older than it is, for good.
 */
import { loadAccountOpening } from "./on-demand";
import { baseOf, foundCopies, isOpening, readAges, undecidedPairs, type AgeReader, type Ages, type FoundCopy, type KnownAddress, type Opening } from "./lookalike";
import { activeNetwork, type NetworkConfig, type NetworkId } from "./network";
import { netKey } from "./scoped-store";

/** Reads when an account was opened, on the network it is given (lib/horizon.ts loadAccountOpening); null when it cannot say. */
export type LedgerReader = (address: string, net: NetworkConfig) => Promise<Opening | null>;

/** Where this phone keeps the earliest opening it saw in each account's sequence number, as a ledger number by G... address. */
export const OPENINGS_KEY = (net?: NetworkId) => netKey("lumenia.openings", net);
/** Where it keeps the opening the history showed of an account it never saw open, the same way. */
export const HISTORY_OPENINGS_KEY = (net?: NetworkId) => netKey("lumenia.historyopenings", net);
/** Where it keeps the accounts it found to be copies: [copy, the older account it copies]. */
export const COPIES_KEY = (net?: NetworkId) => netKey("lumenia.copies", net);
/** Where it keeps the pairs of lookalike accounts the ledger could not order: [asked, on record]. */
export const DISPUTES_KEY = (net?: NetworkId) => netKey("lumenia.disputes", net);

const isLedger = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

function readStored(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null; // storage blocked, or something that is not JSON: nothing kept
  }
}

function writeStored(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage blocked: nothing is kept, and the next look decides from the ledger again */
  }
}

/** Ledger numbers kept by G... address. A malformed entry is no entry. */
function ledgersAt(key: string): Map<string, number> {
  const raw = readStored(key);
  const kept = new Map<string, number>();
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [account, ledger] of Object.entries(raw)) if (isLedger(ledger)) kept.set(account, ledger);
  }
  return kept;
}

/** Keeps `ledger` for `account` at `key` when it is earlier than what is kept there, and says what was kept before. */
function keepEarliest(key: string, account: string, ledger: number | null): number | undefined {
  const all = ledgersAt(key);
  const before = all.get(account);
  if (ledger !== null && (before === undefined || ledger < before)) {
    all.set(account, ledger);
    writeStored(key, Object.fromEntries(all));
  }
  return before;
}

/** The earliest opening this phone saw in each account's sequence number, by its G... address. */
export const keptOpenings = (): Map<string, number> => ledgersAt(OPENINGS_KEY());
/** The opening the history showed of accounts this phone never saw open, by G... address. */
export const keptHistoryOpenings = (): Map<string, number> => ledgersAt(HISTORY_OPENINGS_KEY());

/**
 * `read`, with this phone's memory (Opening.kept, Opening.keptFirst): what the answer carries is what
 * was kept before this read, and what this read shows is kept for the next, by the account's key. The
 * sequence number of an open account, and for an account that is not open and that this phone never saw
 * open, its own opening as its history shows it. The network is taken once, for the question, the kept
 * values and what is kept: a read that fails, answers what is not an opening, or ends on another network
 * than it was asked on, keeps nothing and answers null.
 */
export function keepingOpenings(read: LedgerReader): AgeReader {
  return async (address) => {
    const net = activeNetwork();
    const opening = await read(address, net);
    if (!isOpening(opening) || activeNetwork().id !== net.id) return null;
    const { now, first } = opening;
    const account = baseOf(address);
    const kept = keepEarliest(OPENINGS_KEY(net.id), account, now);
    const shown = now === null && kept === undefined && first?.opened ? first.ledger : null;
    const keptFirst = kept === undefined ? keepEarliest(HISTORY_OPENINGS_KEY(net.id), account, shown) : undefined;
    const answer: Opening = { now };
    if (first !== undefined) answer.first = first;
    if (kept !== undefined) answer.kept = kept;
    if (keptFirst !== undefined) answer.keptFirst = keptFirst;
    return answer;
  };
}

/** Two accounts kept together, by G... address. A malformed entry is no entry. */
const isTwo = (p: unknown[]): p is [string, string, ...unknown[]] => typeof p[0] === "string" && typeof p[1] === "string" && p[0] !== p[1];

/** The copies this phone found, as kept: [copy, the older account it copies]. */
export function keptCopies(): FoundCopy[] {
  const raw = readStored(COPIES_KEY());
  return Array.isArray(raw) ? raw.filter((p): p is FoundCopy => Array.isArray(p) && p.length === 2 && isTwo(p)) : [];
}

/** A pair this phone could not order, as kept: the two accounts, and, once a person forgot one of them, that one alone. */
export type KeptPair = readonly [string, string] | readonly [string, string, heldAlone: string];

/** The pairs of accounts this phone could not order, as kept. */
export function keptDisputes(): KeptPair[] {
  const raw = readStored(DISPUTES_KEY());
  if (!Array.isArray(raw)) return [];
  return raw.filter((p): p is KeptPair => Array.isArray(p) && isTwo(p) && (p.length === 2 || (p.length === 3 && (p[2] === p[0] || p[2] === p[1]))));
}

/** The same pair, whichever way round it was kept. */
const pairKey = ([a, b]: readonly [string, string, string?]) => (a < b ? `${a} ${b}` : `${b} ${a}`);

/** The accounts a kept pair holds back: both, or the one a person forgot. */
export const heldIn = (pair: KeptPair): readonly string[] => (pair[2] === undefined ? [pair[0], pair[1]] : [pair[2]]);

/**
 * Keeps every pair the ledger cannot order among these accounts and the ones on record they resemble
 * (lib/lookalike.ts undecidedPairs), so that from then on neither of the two is paid directly. How
 * many pairs it kept that it did not have already.
 */
export function keepUndecided(addresses: readonly string[], known: readonly KnownAddress[], ages: Ages): number {
  const pairs = keptDisputes();
  const had = new Set(pairs.map(pairKey));
  let added = 0;
  for (const address of addresses) {
    for (const pair of undecidedPairs(address, known, ages)) {
      if (had.has(pairKey(pair))) continue;
      had.add(pairKey(pair));
      pairs.push(pair);
      added++;
    }
  }
  if (added > 0) writeStored(DISPUTES_KEY(), pairs);
  return added;
}

/**
 * Keeps every copy a decision about these accounts names (lib/lookalike.ts foundCopies), with the older
 * account it copies, so that it is refused from then on. How many it kept that it did not have already.
 */
export function keepCopies(addresses: readonly string[], known: readonly KnownAddress[], ages: Ages): number {
  const copies = keptCopies();
  const had = new Set(copies.map(([copy, of]) => `${copy} ${of}`));
  let added = 0;
  for (const address of addresses) {
    for (const [copy, of] of foundCopies(address, known, ages)) {
      if (had.has(`${copy} ${of}`)) continue;
      had.add(`${copy} ${of}`);
      copies.push([copy, of]);
      added++;
    }
  }
  if (added > 0) writeStored(COPIES_KEY(), copies);
  return added;
}

/**
 * What every screen does before it decides about `asked`: reads the openings `needed` through this
 * phone's memory (keepingOpenings), and keeps what the decision leaves for good, the pairs the ledger
 * cannot order and the copies it names. Answers the readings, for the decision itself. When the network
 * was switched meanwhile nothing is kept, and what was read after the switch answers null, so the decision
 * refuses until it is asked again.
 */
export async function readAndKeep(asked: readonly string[], needed: readonly string[], known: readonly KnownAddress[], read: LedgerReader = loadAccountOpening): Promise<Map<string, Opening | null>> {
  const net = activeNetwork().id;
  const ages = await readAges(needed, keepingOpenings(read));
  if (activeNetwork().id !== net) return ages;
  keepUndecided(asked, known, ages);
  keepCopies(asked, known, ages);
  return ages;
}

/** The accounts `address` (by its key) is held back against, from the pairs this phone kept and could not order. */
export function disputedWith(address: string, pairs: readonly KeptPair[] = keptDisputes()): string[] {
  const account = baseOf(address);
  return [...new Set(pairs.flatMap((pair) => (heldIn(pair).includes(account) ? [pair[0] === account ? pair[1] : pair[0]] : [])))];
}

/**
 * The person forgets the saved cash-out address `address`: every pair it was in holds it back alone from
 * then on, and the other account of each is set free (see the header). A copy it was found to be stays
 * one. How many pairs it changed.
 */
export function forgetInPairs(address: string): number {
  const account = baseOf(address);
  let changed = 0;
  const pairs = keptDisputes().map((pair): KeptPair => {
    if (pair[2] !== undefined || (pair[0] !== account && pair[1] !== account)) return pair;
    changed++;
    return [pair[0], pair[1], account];
  });
  if (changed > 0) writeStored(DISPUTES_KEY(), pairs);
  return changed;
}

/** How many accounts one look at a list reads for the first time: a long list is read over a few visits. */
export const FIRST_READS = 20;

/** Those of `addresses` whose opening this phone never kept, by their G... address, each once, at most `most`. */
export function neverRead(addresses: readonly string[], most = FIRST_READS): string[] {
  const seen = keptOpenings();
  const shown = keptHistoryOpenings();
  return [...new Set(addresses.map(baseOf))].filter((account) => !seen.has(account) && !shown.has(account)).slice(0, most);
}

/**
 * Reads the opening of each account on record this phone never read, once, and keeps it (/contacts,
 * /send-out). What /send pays it reads right before; an account paid or sent to before this check
 * existed was never read, and a copy closes its account after use: read while its sequence number or its
 * history still shows when it was opened, it is dated before a lookalike of it is ever asked for.
 */
export async function keepOpeningsOf(addresses: readonly string[], read: LedgerReader = loadAccountOpening): Promise<void> {
  const unread = neverRead(addresses);
  if (unread.length > 0) await readAges(unread, keepingOpenings(read));
}

/** The older accounts this phone found `address` (by its key) to be a copy of, from the copies it kept. */
export function copiedFrom(address: string, copies: readonly FoundCopy[] = keptCopies()): string[] {
  const account = baseOf(address);
  return [...new Set(copies.flatMap(([copy, of]) => (copy === account ? [of] : [])))];
}
