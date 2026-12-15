/**
 * A REQUEST THAT WORKS ONCE, ASKED AGAIN.
 *
 * Taking a name, storing a backup, connecting a way back in and asking to join are each authorized by
 * something that is spent when it is used: a signature with a nonce, an emailed code, a ticket. Minting a
 * bridged transfer or opening a practice link can only happen once by itself. And a browser repeats a
 * POST on its own when the connection died before the answer came (seen with Chromium 160, more than two
 * minutes later), and the page only sees the second answer. By then the thing was done, so the second
 * answer was a refusal: "this request was already used", "that code is wrong or has expired", for a name
 * that was given and a backup that was stored.
 *
 * So the answer such a request was given is kept for a while under a digest of the whole request, and the
 * very same request, refused, is given that answer again. Nothing runs a second time, and nobody else
 * learns anything: the request must be the same in every field, and either it carries a signature that
 * only one account could make, or its answer is on a public ledger anyway.
 *
 * NOT for a request whose only proof is a six-digit code (/recovery-fetch, which hands out the stored
 * box). Remembering that one would let somebody try codes against an answer already given.
 */
import { kvConfigFromEnv } from "./rate-limit.js";
import { storeCommand } from "./store-command.js";

const STORE = "answer store";
const MINUTES_10 = 600;
/** A browser keeps a bridged transfer it could not finish and offers it again on a later visit. */
const A_WEEK = 7 * 86_400;

type Body = Record<string, unknown>;
const inner = (body: Body, field: string): Body => (body[field] && typeof body[field] === "object" ? (body[field] as Body) : {});
/** An Ed25519 signature is 64 bytes: 88 characters of base64, 128 of hex. */
const isSignature = (v: unknown): boolean => typeof v === "string" && v.length >= 86;

/**
 * The requests, by path: which of them may be remembered, and for how long. A request of the wrong shape
 * is a 400 and hides nothing, so it costs no look; `spent400` is the one route that says "already done"
 * with that status too.
 */
const ROUTES: Record<string, { may: (body: Body) => boolean; seconds: number; spent400?: true }> = {
  "/recovery": { may: (b) => isSignature(inner(b, "owner").proof), seconds: MINUTES_10 },
  "/recovery-release": { may: (b) => isSignature(inner(b, "owner").proof), seconds: MINUTES_10 },
  "/pilot-request": { may: (b) => isSignature(inner(b, "owner").proof), seconds: MINUTES_10 },
  "/handle-claim": { may: (b) => isSignature(b.proof), seconds: MINUTES_10 },
  "/handle-release": { may: (b) => isSignature(b.proof), seconds: MINUTES_10 },
  "/identity-attach": { may: (b) => isSignature(inner(b, "accountProof").proof), seconds: MINUTES_10 },
  "/identity-detach-mine": { may: (b) => isSignature(b.proof), seconds: MINUTES_10 },
  // These two answer with a transaction anybody can read on the ledger.
  "/near/relay": { may: (b) => typeof (b.signedDelegate ?? b.signed_delegate) === "string", seconds: MINUTES_10 },
  "/near/practice-link": { may: (b) => typeof b.publicKey === "string", seconds: MINUTES_10 },
  "/cctp-relay": { may: (b) => typeof b.burnTxHash === "string", seconds: A_WEEK, spent400: true },
};

/** Is a 200 of this route kept for the request's own copy? */
export const keepsAnswers = (path: string): boolean => path in ROUTES;

/** Could this refusal, on this route, be what a request hears the second time? */
export const mayHideAnswer = (path: string, status: number): boolean => status > 400 ? path in ROUTES : status === 400 && ROUTES[path]?.spent400 === true;

async function keyOf(network: string, path: string, body: Body): Promise<string | null> {
  if (!ROUTES[path]?.may(body)) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${path}\n${JSON.stringify(body)}`));
  return `answered:${network}:${Buffer.from(digest).toString("hex")}`;
}

/** Keep the 200 this request was given. Never throws: without it a copy hears the refusal, as before. */
export async function keepAnswer(network: string, path: string, body: Body, answer: unknown): Promise<void> {
  const kv = kvConfigFromEnv();
  try {
    const key = kv && (await keyOf(network, path, body));
    if (kv && key) await storeCommand(kv, ["SET", key, JSON.stringify(answer), "EX", ROUTES[path]!.seconds], STORE);
  } catch (e) {
    console.warn(`[same-answer] ${path}: ${(e as Error).message}`);
  }
}

/** What the very same request was answered before, or null. Never throws. */
export async function answerBefore(network: string, path: string, body: Body): Promise<Body | null> {
  const kv = kvConfigFromEnv();
  try {
    const key = kv && (await keyOf(network, path, body));
    const kept = kv && key ? await storeCommand(kv, ["GET", key], STORE) : null;
    const answer = typeof kept === "string" ? (JSON.parse(kept) as unknown) : kept;
    return answer && typeof answer === "object" && !Array.isArray(answer) ? (answer as Body) : null;
  } catch {
    return null;
  }
}
