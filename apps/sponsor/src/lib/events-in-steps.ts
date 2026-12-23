/**
 * The events of a long stretch of ledgers, read in steps a public RPC can answer.
 *
 * A public RPC gives one question ten seconds. To look for the escrow in the USDC contract's events, the
 * busiest there are, takes it about a millisecond for each ledger, and several where the network was
 * busy: on 2026-12-23 every question over the 10,000 ledgers it allows was refused somewhere in the week
 * ("request exceeded processing limit threshold"). So the stretch is asked in steps, a few at a time, and
 * a step that is refused, or that comes back full, is cut in two.
 *
 * Pure: the caller does the asking. cli/escrow-books.ts reads both sides of the books with it.
 */

/** Ledgers one question covers, at most. */
export const STEP = 4_000;
/** Questions under way at the same time. */
export const LANES = 3;
/** The most events one answer holds. An answer with this many may have left some out. */
export const FULL = 1_000;
/** How often a question that failed for another reason is put again, and the first wait before it. */
export const AGAIN = 3;
const FIRST_WAIT_MS = 1_000;

const TOO_LONG = /processing limit threshold/;

/** Ask for the events of ledger `from` up to `end`, `end` itself left out. */
export type Ask<E> = (from: number, end: number, limit: number) => Promise<{ events: E[]; latestLedger: number }>;

/** What was thrown, in words: the SDK throws the RPC's own error object, which is not an Error. */
const wordsOf = (e: unknown): string => String((e as { message?: unknown } | null)?.message ?? e);

/** Every event of ledgers `from` to `to`, in the ledger's order and each once; it throws rather than leave a gap. */
export async function eventsInSteps<E extends { id: string }>(
  ask: Ask<E>,
  from: number,
  to: number,
  wait: (ms: number) => Promise<void> = (ms) => new Promise((ok) => setTimeout(ok, ms)),
): Promise<E[]> {
  const read = async (start: number, end: number, failed = 0): Promise<E[]> => {
    try {
      const answer = await ask(start, end, FULL);
      if (answer.latestLedger < end - 1) throw new Error(`the RPC has not reached ledger ${end - 1}`);
      if (answer.events.length < FULL) return answer.events;
      if (end - start === 1) throw new Error(`ledger ${start} alone holds more events than one answer`);
    } catch (e) {
      if (!TOO_LONG.test(wordsOf(e)) || end - start === 1) {
        if (failed === AGAIN) throw new Error(wordsOf(e));
        await wait(FIRST_WAIT_MS * 2 ** failed);
        return read(start, end, failed + 1);
      }
    }
    const middle = start + Math.floor((end - start) / 2);
    return [...(await read(start, middle)), ...(await read(middle, end))];
  };

  const starts = Array.from({ length: Math.max(0, Math.ceil((to + 1 - from) / STEP)) }, (_, n) => from + n * STEP);
  const parts: E[][] = [];
  let next = 0;
  const lane = async (): Promise<void> => {
    for (let n = next++; n < starts.length; n = next++) parts[n] = await read(starts[n]!, Math.min(starts[n]! + STEP, to + 1));
  };
  await Promise.all(Array.from({ length: LANES }, lane));

  const seen = new Set<string>();
  return parts.flat().filter((e) => !seen.has(e.id) && seen.add(e.id));
}
