/**
 * What this phone remembers for lib/lookalike.ts, so that what the ledger once let it decide stays
 * decided. Local only, per network (lib/scoped-store.ts), by G... address; nothing here leaves the
 * browser.
 *
 *   EACH ACCOUNT'S FIRST OPENING (lumenia.openings.<network>). A public provider keeps an account's
 *   history for a while (SDF's public Horizon about a year), and the record of its opening goes with
 *   it. The first time this phone reads when an account was opened it keeps that ledger
 *   (lib/lookalike.ts openedAt), and every later read is dated by the earliest it has seen: a first
 *   opening never changes, and nothing shows one earlier than the truth (the sequence number only
 *   moves forward, and a record of an opening is where it is). So two accounts this phone could order
 *   once stay ordered after their openings have left the history, and a real account on record that
 *   was closed and opened again keeps its first opening.
 *
 * A read that fails keeps nothing: that is "not yet", and the next look reads again.
 */
import { loadAccountOpening } from "./on-demand";
import { baseOf, isOpening, openedAt, type AgeReader } from "./lookalike";
import { netKey } from "./scoped-store";

/** Where this phone keeps each account's first opening, as a ledger number by G... address. */
export const OPENINGS_KEY = () => netKey("lumenia.openings");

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

/** The first opening this phone kept for each account, by its G... address. A malformed entry is no entry. */
export function keptOpenings(): Map<string, number> {
  const raw = readStored(OPENINGS_KEY());
  const kept = new Map<string, number>();
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [account, ledger] of Object.entries(raw)) if (isLedger(ledger)) kept.set(account, ledger);
  }
  return kept;
}

/**
 * `read`, dated by this phone's memory. The opening it answers carries the earliest opening this phone
 * kept for that account before (Opening.kept), and the earliest of that and what was just read is kept
 * for the next time, by the account's key. A read that fails, or answers what is not an opening, keeps
 * nothing and answers null.
 */
export function keepingOpenings(read: AgeReader): AgeReader {
  return async (address) => {
    const opening = await read(address);
    if (!isOpening(opening)) return null;
    const asRead = { now: opening.now, first: opening.first };
    const account = baseOf(address);
    const all = keptOpenings();
    const kept = all.get(account);
    const seen = openedAt(asRead);
    if (seen !== null && (kept === undefined || seen < kept)) {
      all.set(account, seen);
      writeStored(OPENINGS_KEY(), Object.fromEntries(all));
    }
    return kept === undefined ? asRead : { ...asRead, kept };
  };
}

/** How the screens read when an account was opened: the ledger, through lib/on-demand.ts, and this phone's memory of it. */
export const readOpening: AgeReader = keepingOpenings(loadAccountOpening);
