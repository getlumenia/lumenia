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
 * WHILE ONE OF THEM IS STILL BEING WORKED ON there is no answer yet, and a connection that is reset is
 * repeated within a tenth of a second; which of the two then gets the code or the nonce is a race. So the
 * requests at work under one digest are counted, and one that is refused waits while another is left.
 * Minting a bridged transfer is paid for by the sponsor each time, so there a copy waits before it runs.
 *
 * NOT for a request whose only proof is a six-digit code (/recovery-fetch, which hands out the stored
 * box). Remembering that one would let somebody try codes against an answer already given.
 */
import { parsePracticeRequest } from "./near-practice.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import { storeCommands, type StoreCommand, type StoreConn } from "./store-command.js";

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
 * with that status too, and `alone` the one whose copy does not run beside the first.
 */
const ROUTES: Record<string, { may: (body: Body) => boolean; seconds: number; spent400?: true; alone?: true }> = {
  "/recovery": { may: (b) => isSignature(inner(b, "owner").proof), seconds: MINUTES_10 },
  "/recovery-release": { may: (b) => isSignature(inner(b, "owner").proof), seconds: MINUTES_10 },
  "/pilot-request": { may: (b) => isSignature(inner(b, "owner").proof), seconds: MINUTES_10 },
  "/handle-claim": { may: (b) => isSignature(b.proof), seconds: MINUTES_10 },
  "/handle-release": { may: (b) => isSignature(b.proof), seconds: MINUTES_10 },
  "/identity-attach": { may: (b) => isSignature(inner(b, "accountProof").proof), seconds: MINUTES_10 },
  "/identity-detach-mine": { may: (b) => isSignature(b.proof), seconds: MINUTES_10 },
  // These answer with a transaction anybody can read on the ledger.
  "/near/relay": { may: (b) => typeof (b.signedDelegate ?? b.signed_delegate) === "string", seconds: MINUTES_10 },
  "/near/practice-link": { may: (b) => parsePracticeRequest(b).ok, seconds: MINUTES_10 },
  "/cctp-relay": { may: (b) => typeof b.burnTxHash === "string", seconds: A_WEEK, spent400: true, alone: true },
};

/** What a request was told: the status and the body. */
export interface Told {
  status: number;
  body: Body;
}

/** How long a request may be at work: past it, the count lapses by itself. */
const WORKING_SECONDS = 60;
/** How long a copy waits for another one's answer. */
export const ANSWER_WAIT = { stepMs: 1_000, steps: 8 };

/** Could this refusal be what a request hears the second time? */
const hides = (path: string, status: number): boolean => (status > 400 ? path in ROUTES : status === 400 && ROUTES[path]?.spent400 === true);
/** Is it an answer to keep? A 200, or an undecided one that names its transaction, for as long as that can be open. */
const keptFor = (path: string, told: Told): number | null =>
  told.status === 200 ? ROUTES[path]!.seconds : told.status === 202 && typeof told.body.hash === "string" && told.body.hash !== "" ? MINUTES_10 : null;

export async function keyOf(network: string, path: string, body: Body): Promise<string | null> {
  if (!ROUTES[path]?.may(body)) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${path}\n${JSON.stringify(body)}`));
  return `answered:${network}:${Buffer.from(digest).toString("hex")}`;
}

/** Can a request to this path be remembered at all? */
export const worksOnce = (path: string): boolean => path in ROUTES;

const atWork = (key: string): string => `${key}:at-work`;

/** The answer under the key, and how many requests are at work on it. The count is read first: whoever lowers it has left its answer. */
const LOOK = (key: string): StoreCommand[] => [["GET", atWork(key)], ["GET", key]];
function seen(count: unknown, kept: unknown): { others: number; told: Told | null } {
  const told = (typeof kept === "string" ? JSON.parse(kept) : kept) as Partial<Told> | null;
  const whole = typeof told?.status === "number" && told.body !== null && typeof told.body === "object";
  return { others: Math.max(0, Number(count ?? 0) || 0), told: whole ? (told as Told) : null };
}

/** What a request under `key` was told, waiting while one is at work. Null when there is nothing to tell. Throws when the store does not answer. */
async function awaited(kv: StoreConn, key: string, now: { others: number; told: Told | null }, wait: typeof ANSWER_WAIT): Promise<Told | null> {
  for (let waited = 0; !now.told && now.others > 0 && waited < wait.steps; waited++) {
    await new Promise((r) => setTimeout(r, wait.stepMs));
    const [count, kept] = await storeCommands(kv, LOOK(key), STORE);
    now = seen(count, kept);
  }
  return now.told;
}

/**
 * Run a request that works once. `answer` is what the route says; what comes back is that, or what the
 * very same request was told. Throws only what `answer` throws. `later` takes the writes nobody waits for.
 */
export async function toldOnce(path: string, key: string, answer: () => Promise<Told>, later: (work: Promise<unknown>) => void, wait = ANSWER_WAIT): Promise<Told> {
  const kv = kvConfigFromEnv();
  if (!kv) return answer();
  const quiet = (e: Error) => void console.warn(`[same-answer] ${path}: ${e.message}`);
  const started = storeCommands(kv, [["INCR", atWork(key)], ["EXPIRE", atWork(key), WORKING_SECONDS]], STORE).then(([count]) => Number(count), (e: Error) => (quiet(e), null));
  const done: StoreCommand[] = [["DECR", atWork(key)], ["EXPIRE", atWork(key), WORKING_SECONDS]];

  if (ROUTES[path]!.alone && ((await started) ?? 1) > 1) {
    const other = await awaited(kv, key, { others: 1, told: null }, wait).catch(() => null);
    if (other) {
      later(storeCommands(kv, done, STORE).catch(quiet));
      return other;
    }
  }
  const told = await answer();
  const counted = (await started) !== null;
  const seconds = keptFor(path, told);
  if (seconds !== null) {
    const keep: StoreCommand = ["SET", key, JSON.stringify({ status: told.status, body: told.body }), "EX", seconds];
    later(storeCommands(kv, [keep, ...(counted ? done : [])], STORE).catch(quiet));
    return told;
  }
  if (!hides(path, told.status)) {
    if (counted) later(storeCommands(kv, done, STORE).catch(quiet));
    return told;
  }
  try {
    const answers = await storeCommands(kv, [...(counted ? done : []), ...LOOK(key)], STORE);
    const [count, kept] = answers.slice(-2);
    return (await awaited(kv, key, seen(count, kept), wait)) ?? told;
  } catch (e) {
    quiet(e as Error); // a store that does not answer: the copy hears its own refusal, as before
    return told;
  }
}
