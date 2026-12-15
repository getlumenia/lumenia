/**
 * COMMANDS TO THE STORE, AND WHAT IT REALLY ANSWERED.
 *
 * Upstash's REST API answers a command it could not run with HTTP 200 and an `error` beside the
 * result (https://upstash.com/docs/redis/features/restapi), so a write that checks the status alone
 * reports a name, a way back in or a backup as saved when nothing was. This checks all three: the
 * status, that there is an answer, and each command's own error. It goes through `storeFetch`, so a
 * store that accepts the request and never answers fails at the deadline instead of holding it.
 */
import { storeFetch } from "./store-fetch.js";

export type StoreConn = { url: string; token: string };
export type StoreCommand = (string | number)[];

/** Run the commands in order, in one request. Throws unless every one of them was answered. */
export async function storeCommands(
  kv: StoreConn,
  commands: StoreCommand[],
  /** What the store is called in an error ("handle store"). */
  store: string,
): Promise<unknown[]> {
  const res = await storeFetch(`${kv.url}/pipeline`, {
    method: "POST",
    headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
    body: JSON.stringify(commands.map((c) => c.map(String))),
  });
  if (!res.ok) throw new Error(`${store} returned ${res.status}`);
  const answers = (await res.json()) as Array<{ result?: unknown; error?: string }>;
  return commands.map((_, i) => {
    const answer = answers[i];
    if (!answer || answer.error) throw new Error(`${store} error: ${answer?.error ?? "no answer"}`);
    return answer.result ?? null;
  });
}

/** One command. */
export async function storeCommand(kv: StoreConn, command: StoreCommand, store: string): Promise<unknown> {
  return (await storeCommands(kv, [command], store))[0];
}

/**
 * A command that takes something back and may run twice without harm: a script that acts only while
 * a key still holds this caller's token finds nothing left to do the second time. So it is sent again
 * once when the store does not answer, unless the caller has no time for that (`again`). It never
 * throws: its caller has decided its own answer already.
 */
export async function takeBackInStore(kv: StoreConn, command: StoreCommand, store: string, again = true): Promise<void> {
  const failed = () => storeCommand(kv, command, store).then(() => null, (e: Error) => e);
  let why = await failed();
  if (why && again) why = await failed();
  if (why) console.warn(`[store] not taken back: ${why.message}`);
}
