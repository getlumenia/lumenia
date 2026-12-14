/**
 * ONE COMMAND TO THE STORE, AND WHAT IT REALLY ANSWERED.
 *
 * Upstash's REST API answers a command it could not run with HTTP 200 and an `error` beside the
 * result (https://upstash.com/docs/redis/features/restapi), so a write that checks the status alone
 * reports a name, a way back in or a backup as saved when nothing was. This checks all three: the
 * status, that there is an answer, and the command's own error. It goes through `storeFetch`, so a
 * store that accepts the request and never answers fails at the deadline instead of holding it.
 */
import { storeFetch } from "./store-fetch.js";

export async function storeCommand(
  kv: { url: string; token: string },
  command: (string | number)[],
  /** What the store is called in an error ("handle store"). */
  store: string,
): Promise<unknown> {
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify([command.map(String)]),
  });
  if (!res.ok) throw new Error(`${store} returned ${res.status}`);
  const [answer] = (await res.json()) as Array<{ result?: unknown; error?: string }>;
  if (!answer || answer.error) throw new Error(`${store} error: ${answer?.error ?? "no answer"}`);
  return answer.result ?? null;
}
