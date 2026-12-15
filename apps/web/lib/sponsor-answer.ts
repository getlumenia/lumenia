/**
 * WHOSE WORD AN ANSWER IS, read after every request that carries a signed payment.
 *
 * "Your money hasn't moved" may be said on the sponsor's own refusal and on nothing else. The sponsor
 * refuses with a 4xx, or with a 503 whose body is JSON with an `error` (the halt, the busy network, a
 * signer that does not answer), and always before it submits anything (apps/sponsor/src/worker.ts).
 *
 * Everything else decides nothing, because it can come AFTER the payment was submitted: the sponsor's
 * own 202, a 408, an answer that died halfway, and every other 5xx, which the platform writes in front
 * of the Worker. A 503 can be the platform's too: a Worker stopped for its memory or its time is
 * answered for with Cloudflare's page (error 1102), one replaced mid-request with a line of plain text.
 * Until 2026-12-15 the three send paths each kept a list of statuses of their own, and all three took
 * any 503 for the sponsor's.
 *
 * No imports: lib/claim-error.ts reads it inside a catch block. The canary keeps a copy
 * (apps/sponsor/src/lib/canary.ts) and its suite holds the two equal.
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
