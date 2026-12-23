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
 * The wait before each request for a newer copy, in milliseconds. A read takes about three seconds, so the
 * first request usually brings it; a slow source can take ten times that. Together they last longer than the
 * minute the server keeps a copy, so a visitor whose clock runs ahead ends with a newer copy as well.
 */
export const ASK_AGAIN_AFTER_MS: readonly number[] = [4_000, 4_000, 6_000, 8_000, 12_000, 15_000, 20_000, 20_000];

/** How long the last of those requests may take before the page says that no newer copy came. */
export const LAST_ANSWER_MS = 10_000;

/** Whether the copy read at `readAt` (ISO-8601) is too old for a visitor who looks at `nowMs`. */
export function copyIsOld(readAt: string, nowMs: number): boolean {
  const readAtMs = Date.parse(readAt);
  return Number.isFinite(readAtMs) && nowMs - readAtMs > COPY_OLD_S * 1000;
}
