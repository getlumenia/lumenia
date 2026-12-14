/**
 * Whose word an answer of the sponsor's is, for the canary, which sits on the browser's side of it.
 *
 * A copy of apps/web/lib/sponsor-answer.ts, which explains the rule and cannot be imported here (the
 * two apps deploy apart). test-canary.ts holds the two to the same code. It matters here as it does
 * there: a run that took a page of the platform's for a refusal would forget the link it had funded.
 */

/** A refusal in the sponsor's own words: a JSON object with a sentence in `error`. */
export function isSponsorRefusal(text: string): boolean {
  try {
    const said = (JSON.parse(text) as { error?: unknown } | null)?.error;
    return typeof said === "string" && said.length > 0;
  } catch {
    return false;
  }
}

/** True when an answer to a signed request says nothing about whether it went through. */
export function decidesNothing(status: number, text: string | null): boolean {
  if (text === null || status === 202 || status === 408) return true;
  return status >= 500 && !(status === 503 && isSponsorRefusal(text));
}
