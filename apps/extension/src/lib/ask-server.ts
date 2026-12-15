/**
 * One request to Lumenia's own servers, with a time limit. A server that takes the connection and
 * never answers used to leave the popup waiting until the browser ended the worker; past the limit
 * it reads as offline, which is something the person can act on. The body is read under the same
 * limit, so an answer that stops half way ends too.
 */
import { fail } from "./errors";

/** A mail goes out inside some of these requests, so the limit is longer than a plain read needs. */
export const ANSWER_LIMIT_MS = 20_000;

export async function askServer(url: string, init: RequestInit = {}): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(ANSWER_LIMIT_MS) });
  } catch {
    throw fail("offline");
  }
}
