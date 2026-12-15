/**
 * AN ADDRESS ON THIS MACHINE FOR THE RPC, for as long as one run takes (SOW 3 D3).
 *
 * OpenZeppelin Monitor v1.7.0 cannot read what a current Stellar RPC answers. It requires
 * `inSuccessfulContractCall` on every event ("missing field", seen on both networks on 2026-12-15 with
 * the released binary), and the RPC stopped sending it once it listed the events of successful calls
 * only. So with any endpoint of today it judges no ledger at all, in its own loop or on one.
 *
 * The monitor is therefore given this address. Its requests go on to the real RPC, and in the answer to
 * getEvents the missing field is put back as what it now always is: true. One request is made smaller:
 * judging a single ledger, the monitor also asks for the 200 ledgers after it and throws them away, 79 MB
 * on testnet; here it gets one. Nothing else is touched. It listens on the loopback interface only, on a
 * port the system picks, and is gone when the run ends. When a release reads today's answers, this file
 * and its one call go.
 */
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

/** The answer to one request, with the field put back where it is missing. Anything else comes back as it came. */
export function restored(method: unknown, answer: string): string {
  if (method !== "getEvents") return answer;
  let body: { result?: { events?: Array<Record<string, unknown>> } };
  try {
    body = JSON.parse(answer) as typeof body;
  } catch {
    return answer;
  }
  const events = body.result?.events;
  if (!Array.isArray(events)) return answer;
  for (const e of events) if (e.inSuccessfulContractCall === undefined) e.inSuccessfulContractCall = true;
  return JSON.stringify(body);
}

/** The same request, for one ledger where it asks for a page of them. */
export function oneLedger(request: string): string {
  const asked = JSON.parse(request) as { method?: unknown; params?: { pagination?: { limit?: number } } };
  if (asked.method !== "getLedgers" || !asked.params?.pagination || !(Number(asked.params.pagination.limit) > 1)) return request;
  asked.params.pagination.limit = 1;
  return JSON.stringify(asked);
}

export interface Relay {
  url: string;
  close(): Promise<void>;
}

/** The most one request may hold; the monitor's own are a few hundred bytes. */
const MAX_REQUEST = 1_000_000;
/** The most one answer may hold. A page of transactions is about 4 MB on testnet and 6 MB on mainnet. */
export const MAX_ANSWER = 64_000_000;

/** An answer's text, or an error as soon as it turns out longer than `most`: this shares its host. */
export async function textWithin(answer: Response, most: number): Promise<string> {
  if (!answer.body) return answer.text();
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for await (const chunk of answer.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > most) throw new Error("the answer is too long");
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

export async function startRelay(rpcUrl: string, fetchImpl: typeof fetch = fetch, timeoutMs = 60_000): Promise<Relay> {
  const server = createServer((req, res) => {
    let request = "";
    req.setEncoding("utf8");
    req.on("data", (chunk: string) => {
      request += chunk;
      if (request.length > MAX_REQUEST) req.destroy();
    });
    req.on("end", () => {
      void (async () => {
        try {
          const asked = JSON.parse(request) as { method?: unknown };
          const answer = await fetchImpl(rpcUrl, { method: "POST", headers: { "content-type": "application/json" }, body: oneLedger(request), signal: AbortSignal.timeout(timeoutMs) });
          const text = restored(asked.method, await textWithin(answer, MAX_ANSWER));
          res.writeHead(answer.status, { "content-type": "application/json" });
          res.end(text);
        } catch {
          // The monitor sees an endpoint that failed, which is what happened; the address stays out of its log.
          res.writeHead(502, { "content-type": "application/json" });
          res.end('{"jsonrpc":"2.0","id":null,"error":{"code":-32000,"message":"the RPC did not answer"}}');
        }
      })();
    });
  });
  await new Promise<void>((ready, failed) => {
    server.once("error", failed);
    server.listen(0, "127.0.0.1", ready);
  });
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () =>
      new Promise<void>((done) => {
        server.closeAllConnections();
        server.close(() => done());
      }),
  };
}
