/**
 * THE ESCROW'S BOOKS (threat model Tamper.3, monitor Tamper.3.M.1): does the USDC in the escrow move
 * exactly as the escrow's own events say it does?
 *
 * Every function of LumenDrop that moves USDC makes one transfer and publishes one event with the
 * link and the amount it moved (read in the source of 0.2.0, 0.3.0 and 0.4.0 on 2026-12-14). A new
 * link or group link brings money in; a claim, a share, a take-back and a return take it out. Two
 * rules follow, and together they answer "does the escrow still hold what it owes" without a list of
 * the open links, which the contract does not keep and which no one request could read:
 *
 *   1. THE BALANCE (`keepBooks`). Between two readings the escrow's balance changes by what those
 *      events add up to. LESS means money left by a way the contract does not have: other code runs
 *      there, the contract has a fault, or the issuer took the balance back. MORE is harmless and can
 *      be anybody's doing: USDC sent straight to the escrow's address belongs to no link. It is said
 *      once, and it pays back a shortage when there is one.
 *   2. EACH LINK (`keepLinks`). No link is paid more than was paid into it. A contract that pays one
 *      link twice publishes both payments, so its balance still agrees with its events; the second
 *      payment came out of somebody else's link, and only this rule sees it.
 *
 * WHAT A COMPARISON NEEDS. A balance reading holds for every ledger from the one the entry last
 * changed in to the one it was read at; the events are complete up to the ledger the scan finished.
 * The two are compared at the last ledger both know. When the events have not reached the balance's
 * last change yet, nothing is compared, the events are added up, and the next run compares.
 *
 * WHAT IT CANNOT SEE. The first run opens the books on the balance it finds, so a shortage from
 * before that day stays unseen, and a link made before it has no account: its first payment is taken
 * as it is, and for a group link so is every share. A run that finds ledgers nobody read (a long
 * outage past what the RPC keeps) opens the books again, and says so. And a payment to the wrong
 * person looks like any other: who may open a link is the contract's check, not this one's.
 *
 * Pure: no network, no store, no clock. lib/watchdog.ts reads, calls both and keeps the results;
 * cli/escrow-books.ts checks the first rule against the USDC contract's own transfers.
 */

/** The contract's events that move USDC, by their first topic: 1 brings it into the escrow, -1 takes it out. */
export const MONEY_EVENTS: ReadonlyMap<string, bigint> = new Map([
  ["deposit", 1n], // a link was made
  ["newpool", 1n], // a group link was made
  ["claim", -1n], // a link was claimed
  ["share", -1n], // one share of a group link was claimed
  ["reclaim", -1n], // the sender took an expired link back
  ["repool", -1n], // the sender took back the rest of an expired group link
  ["returned", -1n], // an expired link went home with nobody signing (0.4.0)
  ["pool_returned", -1n], // the rest of an expired group link went home the same way (0.4.0)
]);

/** The ones that are about a group link. A link and a group link may share an id, and are two records in the escrow. */
const GROUP_EVENTS: ReadonlySet<string> = new Set(["newpool", "share", "repool", "pool_returned"]);

/**
 * The escrow's record an event is about, from its second topic: `d:<hex>` for a link and `p:<hex>`
 * for a group link, as the return index writes them. Null for anything that is not a link's id.
 */
export function linkOf(name: string, id: unknown): string | null {
  return id instanceof Uint8Array && id.length === 32 ? `${GROUP_EVENTS.has(name) ? "p" : "d"}:${Buffer.from(id).toString("hex")}` : null;
}

/**
 * What one event moved, in USDC's smallest unit: above zero into the escrow, below zero out of it.
 * Null for an event that moves no money. `"unreadable"` for one that does and carries no amount this
 * can read, which a caller must not take for zero.
 */
export function moneyMoved(name: string, data: unknown): bigint | null | "unreadable" {
  const sign = MONEY_EVENTS.get(name);
  if (sign === undefined) return null;
  const amount = data && typeof data === "object" ? (data as { amount?: unknown }).amount : undefined;
  return typeof amount === "bigint" && amount > 0n ? sign * amount : "unreadable";
}

/** One event's movement: the ledger it happened in, the link it was for (`linkOf`), and where to find it. */
export interface Movement {
  ledger: number;
  amount: bigint;
  link: string;
  id?: string;
  tx?: string;
}

/** The escrow's balance: it was `amount` at every ledger from `since` (its last change) to `at` (when it was read). */
export interface BalanceReading {
  amount: bigint;
  since: number;
  at: number;
}

/** What is kept between runs. */
export interface Books {
  /** The last ledger the balance was compared at (or the books were opened at), and the balance there. */
  at: number;
  held: bigint;
  /** What the events after `at` add up to, read to the end of ledger `through`. */
  net: bigint;
  through: number;
  /** USDC that left without an event and has not come back, and the ledgers it left between (0 and 0 for none). */
  missing: bigint;
  missingFrom: number;
  missingTo: number;
}

/** `taken` in each: the movements this run is the first to count. */
export type BooksRun = { taken: Movement[] } & (
  /** The balance was compared with ledger `from`: `difference` is what is there less what the events account for. */
  | { kind: "compared"; books: Books; from: number; difference: bigint }
  /** There was nothing to compare with; the books start on this balance. */
  | { kind: "opened"; books: Books }
  /** The balance and the events have no ledger in common on this run. `books` is what to keep, null for nothing yet. */
  | { kind: "waiting"; books: Books | null }
);

/**
 * One run: the kept books, the ledgers the scan read (`start` to the end of `complete`), what moved in
 * them, and the balance (null when it could not be read).
 */
export function keepBooks(
  kept: Books | null,
  scan: { start: number; complete: number },
  movements: readonly Movement[],
  reading: BalanceReading | null,
): BooksRun {
  const moved = (after: number, to: number): Movement[] => movements.filter((m) => m.ledger > after && m.ledger <= to);
  const sum = (list: Movement[]): bigint => list.reduce((n, m) => n + m.amount, 0n);

  // Every ledger after the kept ones has been read, or the kept sum has a hole and says nothing.
  const follows = kept !== null && scan.start <= kept.through + 1;
  const through = follows ? Math.max(kept.through, scan.complete) : scan.complete;
  const at = reading === null ? -1 : Math.min(reading.at, through);
  const known = reading !== null && at >= reading.since;

  if (!follows) {
    // Events before the scan's first ledger were not read, so the balance has to be at least as new as that.
    if (!known || at < scan.start - 1) return { kind: "waiting", books: kept, taken: [] };
    return {
      kind: "opened",
      taken: moved(scan.start - 1, through),
      books: {
        at,
        held: reading.amount,
        net: sum(moved(at, through)),
        through,
        // A shortage already found is not settled by a hole in the reading.
        missing: kept?.missing ?? 0n,
        missingFrom: kept?.missingFrom ?? 0,
        missingTo: kept?.missingTo ?? 0,
      },
    };
  }

  const taken = moved(kept.through, through);
  // `net` is one sum up to `kept.through`: a balance older than that cannot be told apart inside it.
  if (!known || at < kept.through) {
    return { kind: "waiting", books: { ...kept, net: kept.net + sum(taken), through }, taken };
  }
  const difference = reading.amount - (kept.held + kept.net + sum(moved(kept.through, at)));
  const open = kept.missing - difference; // a shortage adds to what is missing, a surplus pays it back
  const missing = open > 0n ? open : 0n;
  return {
    kind: "compared",
    taken,
    from: kept.at,
    difference,
    books: {
      at,
      held: reading.amount,
      net: sum(moved(at, through)),
      through,
      missing,
      missingFrom: missing === 0n ? 0 : kept.missing > 0n ? kept.missingFrom : kept.at,
      missingTo: missing === 0n ? 0 : difference < 0n ? at : kept.missingTo,
    },
  };
}

/**
 * Rule 2. `before` is what each link in `movements` held before them, by its events; a link that is not
 * in it was made before the books were, so nothing says what it held. Its first payment closes it (a
 * link is paid once), and a group link stays without an account. Returns what the links hold now and
 * the payments that were more than the link held.
 */
export function keepLinks(
  before: ReadonlyMap<string, bigint>,
  movements: readonly Movement[],
): { after: Map<string, bigint>; overpaid: Array<{ movement: Movement; held: bigint }> } {
  const after = new Map<string, bigint>();
  const overpaid: Array<{ movement: Movement; held: bigint }> = [];
  for (const movement of movements) {
    const { link, amount } = movement;
    const held = after.get(link) ?? before.get(link);
    if (held === undefined) {
      if (amount > 0n) after.set(link, amount);
      else if (link.startsWith("d:")) after.set(link, 0n);
      continue;
    }
    const left = held + amount;
    if (left < 0n) overpaid.push({ movement, held });
    after.set(link, left < 0n ? 0n : left);
  }
  return { after, overpaid };
}

/** What one transaction moved, above zero into the escrow. */
export interface TxAmount {
  tx: string;
  amount: bigint;
}

/** The transactions in which the escrow's events (`said`) and the USDC contract's (`moved`) do not add up to the same. */
export function unaccounted(events: readonly TxAmount[], transfers: readonly TxAmount[]): Array<{ tx: string; said: bigint; moved: bigint }> {
  const sums = new Map<string, { said: bigint; moved: bigint }>();
  const of = (tx: string): { said: bigint; moved: bigint } => {
    const s = sums.get(tx) ?? { said: 0n, moved: 0n };
    sums.set(tx, s);
    return s;
  };
  for (const e of events) of(e.tx).said += e.amount;
  for (const t of transfers) of(t.tx).moved += t.amount;
  return [...sums].filter(([, s]) => s.said !== s.moved).map(([tx, s]) => ({ tx, ...s }));
}

/** The store's text for the books (JSON; amounts as digits, which JSON numbers cannot hold). */
export function writeBooks(b: Books): string {
  return JSON.stringify({
    v: 1,
    at: b.at,
    held: b.held.toString(),
    net: b.net.toString(),
    through: b.through,
    missing: b.missing.toString(),
    missingFrom: b.missingFrom,
    missingTo: b.missingTo,
  });
}

/** The books out of the store's text; null for nothing there and for anything this did not write. */
export function parseBooks(text: string | null): Books | null {
  if (!text) return null;
  try {
    const raw = JSON.parse(text) as Record<string, unknown>;
    const ledger = (name: string): number => {
      const n = raw[name];
      if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) throw new Error(name);
      return n;
    };
    const units = (name: string): bigint => {
      const s = raw[name];
      if (typeof s !== "string" || !/^-?\d{1,39}$/.test(s)) throw new Error(name);
      return BigInt(s);
    };
    if (raw.v !== 1) return null;
    const books: Books = {
      at: ledger("at"),
      held: units("held"),
      net: units("net"),
      through: ledger("through"),
      missing: units("missing"),
      missingFrom: ledger("missingFrom"),
      missingTo: ledger("missingTo"),
    };
    return books.through >= books.at && books.missing >= 0n ? books : null;
  } catch {
    return null;
  }
}
