/**
 * /safety/data.json: the reads the /safety page is drawn from, as JSON (SOW 3, D3).
 *
 * The page says each value in plain words with the exact value underneath. This is the same record,
 * for a script that wants to check a value without parsing HTML, or for anyone who wants a dated
 * copy of what the page said. It is read exactly as the page reads it (lib/safety/read.ts, the same
 * cached answers) and regenerated at most once a minute. A network that could not be read is listed
 * with `values: null`; a single read that failed keeps its reason. Nothing is filled in.
 */
import { safetyJson } from "../../../../lib/safety/json";
import { readNetworkSafety, safetyNetworks } from "../../../../lib/safety/read";

export const revalidate = 60;
export const maxDuration = 30;

const SITE = (process.env.NEXT_PUBLIC_SITE_URL ?? "https://getlumenia.com").replace(/\/+$/, "");

export async function GET(): Promise<Response> {
  const nets = safetyNetworks();
  const reads = await Promise.all(nets.map((n) => readNetworkSafety(n).catch(() => null)));
  const doc = safetyJson({
    pageUrl: `${SITE}/safety`,
    generatedAt: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    nets,
    reads,
  });
  return new Response(`${JSON.stringify(doc, null, 2)}\n`, { headers: { "content-type": "application/json; charset=utf-8" } });
}
