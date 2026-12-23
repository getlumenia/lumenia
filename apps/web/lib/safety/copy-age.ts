/**
 * How old the copy of /safety in front of a visitor is, and when to ask the server for a newer one.
 *
 * The server keeps the page and reads again at most once a minute, but only when somebody opens it, and
 * the visitor whose request starts that read is still handed the copy from before. After a quiet night
 * that copy is hours old: on 2026-12-23 at 21:47 UTC the page answered with the one of 17:47, under words
 * that say "as they stand now". The rule in ./parse (`tooOld`) refuses an old answer of a single source;
 * this is the same rule for the page as a whole. app/(site)/safety/ReadAgain.tsx does the asking.
 */

/** The same reads for a script, and the proposals as a feed. Each is kept and renewed like the page. */
export const DATA_PATH = "/safety/data.json";
export const FEED_PATH = "/safety/feed.xml";

/** A copy older than this, in seconds, is not shown as the present: the page asks for a newer one. */
export const COPY_OLD_S = 120;

/**
 * The wait before each request for a newer copy, in milliseconds. The first goes out at once and learns the
 * server's time. A read takes about three seconds, so the second usually brings the new copy; the server
 * gives a read thirty seconds at most, and the last request goes out after that.
 */
export const ASK_AFTER_MS: readonly number[] = [0, 4_000, 4_000, 6_000, 8_000, 12_000, 15_000];

/** Whether the copy read at `readAt` (ISO-8601) is too old for somebody who looks at `nowMs`. */
export function copyIsOld(readAt: string, nowMs: number): boolean {
  const readAtMs = Date.parse(readAt);
  return Number.isFinite(readAtMs) && nowMs - readAtMs > COPY_OLD_S * 1000;
}

/** The reading time that a copy of the page carries in its HTML. Null: the answer is not that page. */
export function readAtOf(html: string): string | null {
  return /\bdata-read-at="([^"]+)"/.exec(html)?.[1] ?? null;
}

/** What the server answered: its own time (NaN when it gave none) and the reading time of its copy. */
export interface CopyAnswer {
  serverMs: number;
  readAt: string | null;
}

/**
 * What to do with that answer. "take": the server has a newer copy. "not-old": by the server's clock the
 * copy at hand is recent, so it is the visitor's clock that runs ahead. "ask-again": neither, or no answer.
 */
export function afterAsking(readAt: string, answer: CopyAnswer | null): "take" | "not-old" | "ask-again" {
  if (answer === null) return "ask-again";
  if (answer.readAt !== null && Date.parse(answer.readAt) > Date.parse(readAt)) return "take";
  return Number.isFinite(answer.serverMs) && !copyIsOld(readAt, answer.serverMs) ? "not-old" : "ask-again";
}
