/**
 * Cloudflare Workers entry for the sponsor service (the Vercel Hobby plan caps a
 * deployment at 12 serverless functions; the sponsor is really ONE service, so it moves
 * to a single Worker with no function limit — proven: @stellar/stellar-sdk@16 runs on
 * workerd + nodejs_compat, Horizon/axios included). This is the front door only — it
 * routes to the SAME platform-agnostic lib/* handlers the node:http server (index.ts)
 * and the Vercel adapters use. Nothing about the money logic, anti-drain, or signing
 * changes.
 *
 * Env: Cloudflare vars/secrets arrive as the `env` param, NOT process.env. We hydrate
 * process.env from it at the top of each request so the existing config/rate-limit/
 * mailer code (which reads process.env) works unchanged. getService() is called lazily
 * (inside fetch), never at module top level — env isn't available at isolate startup.
 */
import type { SponsorConfig } from "./lib/config.js";
import { getServiceAsync, serviceConfigFromEnv, serviceLatency, enforceRateLimit, corsHeaders, type Service } from "./lib/service.js";
import { ChannelManager } from "./lib/channels.js";
import { signerFromSecret } from "./lib/signer.js";
import { horizon } from "./lib/stellar.js";
import { isHalted, haltStatus } from "./lib/kill-switch.js";
import { SharedReads } from "./lib/shared-read.js";
import { runWatchdog, alertingStatus, watchdogStamps, watchdogAge, mailEventAlerts } from "./lib/watchdog.js";
import { createAccountHandler, refuseOwnAddress } from "./lib/create-account.js";
import { feebumpHandler } from "./lib/feebump.js";
import { readSend, sendLinkHandler } from "./lib/send.js";
import { payoutHandler } from "./lib/payout.js";
import { sweepHandler } from "./lib/sweep.js";
import { readDeposit, relayClaimHandler, relayDepositHandler, relayReclaimHandler, isRelayBusy, oneLogLine } from "./lib/soroban-relay.js";
import { relayCctpHandler } from "./lib/cctp-relay.js";
import { baseRpcUrlFromEnv, cctpBurnEnabled, cctpBurnQuote, readCctpBurnStatus, relayCctpBurnHandler } from "./lib/cctp-outbound.js";
import { baseMintEnabled, notePlainBurn, runBaseMintSweep, withWorkerMint, workerMintsAvailable } from "./lib/cctp-base-mint.js";
import {
  NearRelayRefusal,
  decodeForRelay,
  describeNearPolicy,
  nearCapStoreFromEnv,
  nearConfigFromEnv,
  nearHealth,
  nearRpc,
  relayNearHandler,
  type DecodedForRelay,
  type NearConfigState,
  type NearHealthReport,
  type NearRelayDeps,
} from "./lib/near-relay.js";
import { practiceConfigFromEnv, practiceLinkHandler } from "./lib/near-practice.js";
import { sweepExpiredLinks } from "./lib/near-practice-sweep.js";
import { refuseUnsignedEnvelope } from "./lib/client-signed.js";
import { PostedBeforeError, postedBefore, postedOnce, refuseLongLived } from "./lib/posted-once.js";
import { keyOf, toldOnce, worksOnce } from "./lib/same-answer.js";
import { checkRateLimit, kvConfigFromEnv } from "./lib/rate-limit.js";
import { SIGNER_UNAVAILABLE_BODY, SignerUnavailableError, isSignerUnavailable } from "./lib/signer-health.js";
import { flushSignLatency } from "./lib/sign-latency.js";
import { indexHealth, type IndexHealth } from "./lib/return-index.js";
import { sweepReturns } from "./lib/return-sweep.js";
import { KEEPER_MAIL_HOLD_MS, describeKeeperOutcome, keeperAlerts, runKeeper } from "./lib/expiry-keeper.js";
import { scheduledJob } from "./lib/schedule.js";
import { withSubrequestMeter } from "./lib/subrequests.js";
import { returnBudgetFromEnv, returnRouteHandler } from "./lib/v2-return.js";
import { faucetHandler } from "./lib/faucet.js";
import { demoLinkHandler } from "./lib/demo-link.js";
import { sweepDemoLinks } from "./lib/demo-sweep.js";
import { takeDemoLink, refillDemoPool } from "./lib/demo-pool.js";
import { notifyListFull, saveContact } from "./lib/waitlist.js";
import { saveFeedback } from "./lib/feedback.js";
import { handleEvent, recordEvent, eventsSummary } from "./lib/events.js";
import { canaryAccounts } from "./lib/canary-accounts.js";
import {
  putBox,
  getBoxState,
  putAliasBox,
  getAliasBox,
  assertAliasWritable,
  BackupConflict,
  mintRecoveryTicket,
  consumeRecoveryTicket,
  checkMine,
  releaseBox,
  rowState,
  isBoundTo,
  ownerHashOf,
  ACCOUNT_NOT_CONFIRMED_ERROR,
  NOT_YOURS_ERROR,
  type OwnerProof,
} from "./lib/recovery-store.js";
import {
  requestOtp,
  verifyOtp,
  verifyOtpDetailed,
  idForEmail,
  isOtpBudgetExceeded,
  OTP_BUDGET_BODY,
} from "./lib/recovery-otp.js";
import {
  pilotEnabled,
  enforcePilot,
  pilotStatus,
  approvePilot,
  rejectPilot,
  getPilotEmail,
  isPilotApproved,
  verifyApprovalToken,
  shortAddress,
  type PilotSource,
} from "./lib/pilot.js";
import {
  notifyPilotRequest,
  answerSignedPilotRequest,
  normalizePilotEmail,
  notifyPilotApproved,
  notifyPilotRejected,
  notifyPilotInterest,
} from "./lib/pilot-request.js";
import {
  isPublicRefusal,
  PublicRefusal,
  checkOnboardingBudget,
  onboardingBudgetFromEnv,
  readDayCounters,
  readSponsorFeeDay,
  stroopsToXlm,
} from "./lib/caps.js";
import { isSubmitUnconfirmed } from "./lib/stellar.js";
import {
  resolveProof,
  checkIdentity,
  attachIdentity,
  fetchByIdentity,
  detachIdentity,
  detachProviderByAccount,
  listLinks,
  startOAuth,
  finishOAuth,
  availableOAuthProviders,
  OAUTH_PROVIDERS,
  PROVIDERS,
  type Provider,
  type IdentityProof,
  type OAuthProvider,
  type AccountProof,
} from "./lib/identity-links.js";
import {
  claimHandle,
  releaseHandle,
  lookupHandle,
  handleOf,
  federationLookup,
  verifyHandleProof,
  handleAvailability,
  normalizeHandle,
  validateHandleShape,
} from "./lib/handles.js";
import { isMailBudgetExceeded, isMailNotSent, MAIL_BUDGET_BODY, MAIL_UNAVAILABLE_BODY } from "./lib/mail-budget.js";
import { StrKey, type Transaction } from "@stellar/stellar-sdk";

type Env = Record<string, unknown>;

let hydrated = false;
function hydrateEnv(env: Env): void {
  // Copy the Worker's vars/secrets into process.env once, so all downstream lib code
  // (loadConfig, kvConfigFromEnv, Resend, ALLOWED_ORIGIN, …) reads them unchanged.
  if (hydrated) return;
  for (const [k, v] of Object.entries(env)) {
    if (typeof v === "string") process.env[k] = v;
  }
  hydrated = true;
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...corsHeaders() },
  });
}

/**
 * GET /federation, SEP-0002. Answers `name` and `id`, and says so plainly for the two types it does
 * not serve. Readable from every origin, as the standard asks: another wallet's page resolves our
 * names from its own site, where the one-origin header of the other routes would hide the answer.
 */
async function federation(request: Request, network: Service["config"]["network"]): Promise<Response> {
  const answer = (status: number, body: unknown): Response => {
    const res = json(status, body);
    res.headers.set("access-control-allow-origin", "*");
    return res;
  };
  const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "lookup:" });
  if (rl.limited) return answer(429, { error: rl.reason });
  const params = new URL(request.url).searchParams;
  const q = params.get("q") ?? "";
  const type = params.get("type") ?? "";
  // Shape before the store, and before anything becomes a cache key: a well-formed name or a G... account.
  if (type === "name") {
    const [local, domain] = q.split("*");
    if (!local || !domain || domain.length > 253 || validateHandleShape(normalizeHandle(local)).ok !== true) {
      return answer(404, { detail: "invalid federation address" });
    }
  } else if (type === "id") {
    if (!StrKey.isValidEd25519PublicKey(q)) return answer(404, { detail: "not found" });
  } else {
    return answer(404, { detail: "unsupported federation type" });
  }
  try {
    const found = await lookupCached(`fed:${network}:${type}:${q.toLowerCase()}`, () => federationLookup(q, type, network));
    return "ok" in found ? answer(404, { detail: found.reason }) : answer(200, found);
  } catch (e) {
    // The store did not answer. Said here, with the open header, or the other wallet's page could not read it.
    console.error(`[federation] ${oneLogLine((e as Error).message, LOG_REASON_MAX)}`);
    return answer(503, { detail: "names cannot be looked up right now; try again in a minute" });
  }
}

/** A tiny HTML page — for the one-tap approve link the owner opens from their email. */
function html(status: number, inner: string): Response {
  return new Response(
    `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Lumenia pilot</title><body style="font-family:system-ui,sans-serif;max-width:32rem;margin:14vh auto;padding:0 1.5rem;color:#1a1a2e;line-height:1.6">${inner}</body>`,
    { status, headers: { "content-type": "text/html; charset=utf-8", ...corsHeaders() } },
  );
}

/** Escape text for the owner pages: an applicant's email is user input, and they run on this origin. */
function escHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * The fields of a signed approve/decline link: from the query string on GET (the link the owner
 * tapped), from the form body on POST (the confirmation page's button).
 */
async function ownerLinkFields(request: Request, method: string): Promise<{ pubkey: string; token: string; exp: string }> {
  const params = method === "POST" ? new URLSearchParams(await readCapped(request)) : new URL(request.url).searchParams;
  return { pubkey: params.get("pubkey") ?? "", token: params.get("token") ?? "", exp: params.get("exp") ?? "" };
}

/** The confirmation page's button: the link's own three fields, posted back to the same path. */
function ownerConfirmForm(path: string, f: { pubkey: string; token: string; exp: string }, label: string): string {
  const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escHtml(value)}">`;
  return `<form method="post" action="${path}">${hidden("pubkey", f.pubkey)}${hidden("exp", f.exp)}${hidden("token", f.token)}<button type="submit" style="font:inherit;font-weight:600;padding:.7rem 1.4rem;border:0;border-radius:12px;background:#6E5FCE;color:#fff;cursor:pointer">${escHtml(label)}</button></form>`;
}

const PILOT_STORE_UNAVAILABLE = { error: "We couldn't record that just now. Try again in a minute.", code: "store-unavailable" } as const;

function clientIp(request: Request): string {
  const cf = request.headers.get("cf-connecting-ip");
  if (cf) return cf;
  const fwd = request.headers.get("x-forwarded-for");
  return fwd ? fwd.split(",")[0]!.trim() : "unknown";
}

/** A body over MAX_BODY_BYTES. Carried to the top-level catch, which answers 413. */
class BodyTooLarge extends Error {}

/**
 * Read the body with the cap enforced on the bytes ACTUALLY READ. `content-length` is a claim,
 * not a measurement — a chunked request carries none at all — so the header check in `fetch` is
 * only an early-out, and this is what bounds what workerd ends up buffering.
 *
 * A body can be read once, and more than its route asks for it (the looks behind the routes), so what
 * reading it came to is kept for as long as the request lives.
 */
async function readCapped(request: Request): Promise<string> {
  const before = texts.get(request);
  if (before) {
    if ("error" in before) throw before.error;
    return before.text;
  }
  try {
    const text = await readBody(request);
    texts.set(request, { text });
    return text;
  } catch (error) {
    texts.set(request, { error });
    throw error;
  }
}
const texts = new WeakMap<Request, { text: string } | { error: unknown }>();

async function readBody(request: Request): Promise<string> {
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) throw new BodyTooLarge("request body too large");
      chunks.push(value);
    }
  } catch (e) {
    await reader.cancel().catch(() => {});
    throw e;
  }
  const joined = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    joined.set(c, at);
    at += c.byteLength;
  }
  return new TextDecoder().decode(joined);
}

/**
 * A body that is not a JSON object. Carried to the top-level catch, which says so. It used to read
 * as an empty one, so a caller with a missing quote was told that a field it had sent "is required".
 */
class BodyNotJson extends Error {}

/** The body as an object. An empty body is an empty object: the route then names the field it needs. */
async function readJson(request: Request): Promise<Record<string, unknown>> {
  return parseJson(await readCapped(request));
}

function parseJson(text: string): Record<string, unknown> {
  if (!text) return {};
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    throw new BodyNotJson("not JSON");
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) throw new BodyNotJson("not an object");
  return body as Record<string, unknown>;
}

/**
 * Pilot gate. On the mainnet pilot Worker (PILOT_MODE=1) only owner-approved wallets, each with
 * a per-wallet tx budget, may DEPOSIT pilot money — the value-IN routes (/send-link, /v2-deposit).
 * The recipient side is deliberately OPEN: claiming and cashing out that money (create-account,
 * feebump, v2-claim, payout, reclaim, sweep) need NO approval, because a friend receiving the
 * money is not a pilot user, and no NEW money can enter the pilot except through an approved
 * wallet's deposit. A no-op everywhere off the pilot Worker. Fail-closed: a store outage rejects
 * rather than admits.
 *
 * Run a value handler under that gate, giving the wallet's slot BACK when the transaction
 * does not happen.
 *
 * `enforcePilot` reserves a slot with an INCR and hands back a `release()` for the failure case.
 * Dropping that release turned the budget into a weapon: `senderPublicKey` is an unauthenticated
 * body field, so five junk requests naming an approved wallet permanently consumed that wallet's
 * entire pilot allowance — and a genuine send that failed on a bad sequence or a Horizon blip cost
 * the user a slot too. Only a transaction that actually went through should spend one.
 *
 * Both routes come here LAST (`sentOnce`), with a transaction that is a send this service makes, that
 * the wallet signed, that is still open and that was not posted before. A stranger holds none of the
 * wallet's places, not even for a moment: not with a transaction the wallet never signed, not with a
 * copy of a send, and not with something else the wallet signed once.
 */
export async function withPilotSlot<T>(pubkey: string, run: () => Promise<T>): Promise<T | { error: string }> {
  if (!pilotEnabled()) return run();
  const p = await enforcePilot(pubkey);
  if (!p.ok) return { error: p.reason ?? "not admitted to the pilot" };
  try {
    return await run();
  } catch (e) {
    /* Only a transaction that definitely did not happen gives the slot back. A submission the
     * network never ruled on (SubmitUnconfirmedError: a Horizon timeout, an RPC that stopped
     * answering mid-poll) may still land, and handing the slot back for it let one approved wallet
     * spend the same slot twice: once for the deposit that landed, once for the retry. The handler's
     * own `{confirmed:false}` return takes the same line, by not throwing at all. */
    if (!isSubmitUnconfirmed(e)) await p.release?.();
    throw e;
  }
}

/**
 * Every endpoint where the sponsor SPENDS (fees, reserves, faucet funds). All of them 503
 * behind the kill-switch; read-only + recovery + feedback endpoints stay up during an incident.
 */
const VALUE_ROUTES = new Set([
  "/create-account",
  "/feebump",
  "/send-link",
  "/payout",
  "/sweep",
  "/v2-claim",
  "/v2-deposit",
  "/v2-reclaim",
  "/v2-return",
  "/faucet",
  "/demo-link",
  "/cctp-relay",
  // The CCTP outbound relay pays the fee of a recipient-signed allowance or burn to Base (lib/cctp-outbound.ts).
  "/cctp-burn",
  // The NEAR rail's relayer spends the relayer account's NEAR on gas (lib/near-relay.ts).
  "/near/relay",
  // ...and its practice links spend the relayer account's own USDC and gas (lib/near-practice.ts).
  "/near/practice-link",
]);

/**
 * Routes that don't move money themselves but hand out the RIGHT to move it. The halt switch is
 * flipped when something is wrong with the sponsor key — admitting new wallets to the mainnet
 * allowlist during exactly that window is the last thing an operator wants, and these being GET
 * requests is not a reason to leave them running.
 */
const GRANT_ROUTES = new Set(["/pilot-approve", "/pilot-reject"]);

/** Anything larger than this is not one of our requests; reject before parsing (F8). */
const MAX_BODY_BYTES = 16 * 1024;

/** The routes whose body carries a transaction its own account has signed (`xdr`). */
const SIGNED_ROUTES = new Set(["/feebump", "/send-link", "/payout", "/sweep", "/v2-deposit", "/v2-reclaim", "/cctp-burn"]);

/**
 * The requests that were the first post of their transaction. What became of one here is its answer,
 * whatever the store says about its mark: a mark that could not be taken back made a send over the
 * limit, which submitted nothing, read "undecided".
 */
const firstPosts = new WeakSet<Request>();

/** `handler`, for the one post that gets to run it. */
const asFirstPost = <T>(request: Request, handler: () => Promise<T>) => (): Promise<T> => {
  firstPosts.add(request);
  return handler();
};

/**
 * `handler` for a transaction that `account` signed, once: the same one posted again reserves nothing,
 * is signed by nobody and is answered undecided (lib/posted-once.ts).
 */
async function signedOnce<T>(request: Request, config: SponsorConfig, envelope: string, account: string, handler: () => Promise<T>): Promise<T> {
  return postedOnce(refuseUnsignedEnvelope(envelope, config.networkPassphrase, account), config.network, asFirstPost(request, handler));
}

/**
 * The same for the two routes that put money INTO a link, where the handler also needs one of the
 * wallet's pilot places. `tx` was read by the route (`readSend`, `readDeposit`), so it is a send that
 * the wallet signed; it must end before its mark does, or a copy of it could hold a place later.
 */
async function sentOnce<T>(request: Request, config: SponsorConfig, tx: Transaction, sender: string, handler: () => Promise<T>): Promise<T | { error: string }> {
  refuseLongLived(tx);
  return postedOnce(tx, config.network, asFirstPost(request, () => withPilotSlot(sender, handler)));
}

/** A transaction that is, or may be, on the network and was not seen decided: its hash is what settles it. */
const answerUndecided = (hash?: string): Response => json(202, { error: "submit unconfirmed", ...(hash ? { hash } : {}) });

/**
 * The same for a copy, by the hash its own account signed. Not for a transfer to Base: Circle knows that
 * one only by the hash of the sponsor's envelope, so its page is given none and asks the ledger for it.
 */
const answerCopy = (path: string, hash: string): Response => answerUndecided(path === "/cctp-burn" ? undefined : hash);

/**
 * How often one address may have a refusal looked at, counted in this isolate's memory. The look is a
 * store read behind posts that cost the store nothing otherwise: one with a field missing, or one that
 * the halt turned away. A browser repeats a post once.
 */
const LATE_LOOKS = { ipCap: 30, ipWindowMs: 60_000, accountCap: 0, accountWindowMs: 60_000 };
const mayLook = (request: Request): boolean => !checkRateLimit(clientIp(request), undefined, LATE_LOOKS, Date.now(), { ipPrefix: "late:" }).limited;

/**
 * The last look at a refusal on one of those routes. A transaction that was posted here before is
 * answered undecided, whatever the reason was for refusing the copy (lib/posted-once.ts says what a
 * refusal would do). It stands behind the routes, not in them, so that it covers the halt, the limiter,
 * the time window and a key that cannot sign, and the next reason somebody adds. The first post itself
 * has nothing to ask.
 */
async function unlessPostedBefore(request: Request, answer: Response): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (answer.status < 400 || request.method !== "POST" || firstPosts.has(request) || !SIGNED_ROUTES.has(path)) return answer;
  try {
    const { config } = serviceConfigFromEnv();
    const hash = await postedBefore((await readJson(request)).xdr, config.networkPassphrase, config.network, () => mayLook(request));
    return hash ? answerCopy(path, hash) : answer;
  } catch {
    return answer; // a body that names no transaction, or a service without its settings
  }
}

/**
 * The same for the requests that work once and carry no transaction: what one was told is kept for its own
 * copy, and a copy that is refused is told that instead (lib/same-answer.ts). Counted with the late looks
 * above: past those the request is answered as it stands.
 */
async function unlessToldBefore(request: Request, answer: () => Promise<Response>, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (request.method !== "POST" || !worksOnce(path)) return answer();
  let key: string | null = null;
  try {
    key = await keyOf(serviceConfigFromEnv().config.network, path, await readJson(request));
  } catch {
    /* a body that is not JSON, or a service without its settings: the route says so */
  }
  if (!key || !mayLook(request)) return answer();
  const pending: Promise<unknown>[] = [];
  let own: Response | null = null;
  const told = await toldOnce(
    path,
    key,
    async () => {
      own = await answer();
      return { status: own.status, body: (await own.clone().json().catch(() => ({}))) as Record<string, unknown> };
    },
    (work) => void (ctx?.waitUntil ? ctx.waitUntil(work) : pending.push(work)),
  );
  await Promise.all(pending);
  const route = own as Response | null;
  // Its own answer goes out as the route wrote it, headers included.
  return route && route.status === told.status ? route : json(told.status, told.body);
}

/**
 * /health's store readings (watchdog stamps, fee day, day counters), cached per isolate for a few
 * seconds. The read in flight is shared too (lib/shared-read.ts), so a burst of requests on a cold
 * or expired cache makes one refresh: at most five store requests per isolate per window (one for
 * the stamps and the last owner mail, two fee GETs, one for the counters, one for the return index),
 * whatever the request rate. Before D3 /health read no store at all, and an anonymous amplifier is
 * the class of hole the /pilot-status comment warns about. A rate limiter would not do this job,
 * because the limiter itself writes to the store on every request. The halt is NOT in this cache:
 * `haltStatus` keeps its own 5 s verdict, and caching that again here let /health show a halt or a
 * resume up to about ten seconds late.
 */
const HEALTH_CACHE_MS = 5_000;
type HealthReadings = {
  stamps: Awaited<ReturnType<typeof watchdogStamps>>;
  fees: Awaited<ReturnType<typeof readSponsorFeeDay>>;
  counters: Awaited<ReturnType<typeof readDayCounters>>;
  /** The return index's counts and the last sweep's stamp; null when there is no escrow or the store did not answer. */
  returns: IndexHealth | null;
};
const healthCache = new SharedReads<HealthReadings>(HEALTH_CACHE_MS);

/** A refresh that fails is not kept: the next request tries again. */
function healthReadings(network: string, now: number, contract?: string): Promise<HealthReadings> {
  return healthCache.get(
    network,
    async () => {
      const [stamps, fees, counters, returns] = await Promise.all([
        watchdogStamps(network as "testnet" | "mainnet"),
        readSponsorFeeDay(undefined, now),
        readDayCounters(now),
        // One more pipeline per window. It never fails /health: an unread index reads as null.
        contract
          ? indexHealth({ network: network as "testnet" | "mainnet", contract }, Math.floor(now / 1000)).catch(() => null)
          : Promise.resolve(null),
      ]);
      return { stamps, fees, counters, returns };
    },
    now,
  );
}

/**
 * The service for the READ routes while the signer cannot be built. In KMS mode the signer starts
 * with one GetPublicKey, and while KMS is unreachable that throws; every route used to answer 400,
 * /health and the recovery routes included. Only the routes that sign need the signer, so the others
 * run on the config alone (built with no KMS call) and /health says the signer is unavailable. A
 * value or grant route still fails, as it must: there is no fallback signer.
 */
function degradedService(): Service & { degraded: true } {
  const { config, accountSource, kms } = serviceConfigFromEnv();
  return {
    config,
    signer: {
      publicKey: () => "",
      sign: () => {
        throw new SignerUnavailableError("the signer is unavailable");
      },
    },
    signerKind: kms ? "kms" : "env",
    accountSource,
    faucet: null,
    server: horizon(config),
    channels: new ChannelManager([]),
    degraded: true,
  };
}

/** Tests only: forget the cached /health readings so a suite can see a store change at once. */
export function resetHealthCache(): void {
  healthCache.clear();
}

/* ------------------------------- the NEAR rail's plumbing ------------------------------- */

type NearConfigured = Extract<NearConfigState, { configured: true }>;

/** The relay's dependencies for this request: the config, the secret, an RPC for its URL and the service's store. */
function nearDeps(near: NearConfigured, secret: string): NearRelayDeps {
  return { config: near.config, secret, rpc: nearRpc(near.config.rpcUrl), store: nearCapStoreFromEnv() };
}

/**
 * /near/health's readings (two RPC reads and a store read), cached per isolate for a few seconds
 * like /health's store readings, with the read in flight shared, so an anonymous GET is not a free
 * amplifier onto the NEAR RPC. Keyed on the configuration, so a changed variable is never served
 * from the previous one's cache.
 */
const NEAR_HEALTH_CACHE_MS = 5_000;
const nearHealthCache = new SharedReads<NearHealthReport>(NEAR_HEALTH_CACHE_MS);

function nearHealthReadings(near: NearConfigured, now: number): Promise<NearHealthReport> {
  const key = JSON.stringify([near.config, near.secret !== null, kvConfigFromEnv()?.url ?? null]);
  return nearHealthCache.get(key, () => nearHealth({ ...nearDeps(near, near.secret ?? ""), secret: near.secret }), now);
}

/** Tests only: forget the cached /near/health report. */
export function resetNearHealthCache(): void {
  nearHealthCache.clear();
}

/**
 * A refusal of the NEAR relay as the Worker answers it: {reason, code} and, for a cap, retryAfterS
 * with a Retry-After header (the shape the `@lumenia/near/relayer/client` reads). `error` carries
 * the same sentence, so the generic readers of this service's answers see it too.
 */
function nearRefusal(e: NearRelayRefusal): Response {
  const headers: Record<string, string> = { "content-type": "application/json", ...corsHeaders() };
  if (e.retryAfterS !== undefined) headers["retry-after"] = String(e.retryAfterS);
  const body = { error: e.message, reason: e.message, code: e.code, ...(e.retryAfterS !== undefined ? { retryAfterS: e.retryAfterS } : {}) };
  return new Response(JSON.stringify(body), { status: e.status, headers });
}

/**
 * The name lookups' cache (GET /handle, /handle-of, /federation): one store read per key per
 * LOOKUP_CACHE_MS on this isolate, the read in flight shared as /health's is, so a flood of the same
 * name costs one read. Before this (review 2026-10-11 #22) each of those GETs reached the shared
 * store unmetered, and on mainnet a store outage a flood can cause fails the pilot allowlist and the
 * caps CLOSED. A name write (/handle-claim, /handle-release) drops the whole cache on its isolate;
 * another isolate answers from its own for at most the window. Bounded: at LOOKUP_CACHE_MAX keys it
 * starts over, so a flood of DIFFERENT names cannot grow it (each of those still pays its read,
 * which is what the limiter in front of these routes is for).
 */
const LOOKUP_CACHE_MS = 10_000;
const LOOKUP_CACHE_MAX = 2_000;
const lookupCache = new SharedReads<unknown>(LOOKUP_CACHE_MS, LOOKUP_CACHE_MAX);
const lookupStats = { asked: 0, misses: 0 };

function lookupCached<T>(key: string, read: () => Promise<T>): Promise<T> {
  lookupStats.asked++;
  const counted = (): Promise<T> => {
    lookupStats.misses++;
    return read();
  };
  return lookupCache.get(key, counted) as Promise<T>;
}

/** Tests only: the lookup cache's hit and miss counts since the last reset. */
export function lookupCacheStatsForTests(): { hits: number; misses: number } {
  return { hits: lookupStats.asked - lookupStats.misses, misses: lookupStats.misses };
}

/** Forget every cached lookup: after a name write on this isolate, and in tests. */
export function resetLookupCache(): void {
  lookupCache.clear();
  lookupStats.asked = 0;
  lookupStats.misses = 0;
}

/**
 * Which deployed version is answering, from Cloudflare's version metadata binding (wrangler.toml,
 * `[version_metadata]`, on both Workers): the version id, its tag and when it was created. It ties
 * /health to a version an operator can match against `wrangler deployments list` with nothing to
 * pass on each deploy. Undefined without the binding (a local run, a suite): /health then omits it.
 */
function deployedVersion(env: Env): { id: string | null; tag: string | null; timestamp: string | null } | undefined {
  const meta = env.CF_VERSION_METADATA;
  if (!meta || typeof meta !== "object") return undefined;
  const field = (k: "id" | "tag" | "timestamp"): string | null => {
    const v = (meta as Record<string, unknown>)[k];
    return typeof v === "string" && v !== "" ? v : null;
  };
  return { id: field("id"), tag: field("tag"), timestamp: field("timestamp") };
}

/** The longest reason the mainnet error log keeps (one line; see the catch in `fetch`). */
const LOG_REASON_MAX = 300;

/**
 * Write this isolate's signing-latency counts (lib/sign-latency.ts) to the store once the work is
 * done, through waitUntil so nobody waits on it. One store request, outside the subrequest meter and
 * inside the five it keeps free under the platform's limit. Without a ctx (the offline suites) the
 * counts stay in memory, bounded.
 */
function flushLatencyAfter(ctx?: { waitUntil(p: Promise<unknown>): void }): void {
  const rec = serviceLatency();
  if (!ctx?.waitUntil || !rec || rec.pending === 0) return;
  ctx.waitUntil(flushSignLatency(rec, kvConfigFromEnv()));
}

const handlers = {
  async fetch(
    request: Request,
    env: Env,
    /** Optional so the offline route suite can drive this handler with just (request, env). */
    ctx?: { waitUntil(p: Promise<unknown>): void },
  ): Promise<Response> {
    hydrateEnv(env);

    const method = request.method;
    const url = new URL(request.url).pathname;

    /* The preflight answer is the same for every route, so a browser may keep it for two hours (the
       most Chrome honours). Unsaid, it keeps it five seconds, and nearly every POST from the web app
       paid a second round trip first. */
    if (method === "OPTIONS") return new Response(null, { status: 204, headers: { ...corsHeaders(), "access-control-max-age": "7200" } });

    try {
      // KMS-aware bootstrap: with KMS_KEY_ID set the sponsor signs via AWS KMS (no hot key). Only the
      // routes that sign need the signer; a failed bootstrap leaves the read routes up (degradedService).
      let svc: Service & { degraded?: true };
      try {
        svc = await getServiceAsync();
      } catch (e) {
        /* The read-only service is built from the configuration alone, so when that fails too the
           configuration is what does not load, and no route can run: a 503 that says so, on /health
           first of all. It was a 400 "request failed" on mainnet, the one page an operator opens. */
        let readOnly: Service & { degraded: true };
        try {
          readOnly = degradedService();
        } catch (c) {
          const why = oneLogLine((c as Error).message, LOG_REASON_MAX);
          console.error(`[service] the configuration does not load: ${why}`);
          return json(503, { ok: false, error: process.env.STELLAR_NETWORK === "mainnet" ? "this service is not configured; its log says why" : `this service is not configured: ${why}` });
        }
        if (VALUE_ROUTES.has(url) || GRANT_ROUTES.has(url)) throw e;
        console.error(`[service] the signer could not be built, read routes only: ${(e as Error).message}`);
        svc = readOnly;
      }
      const { config, signer, signerKind, faucet, server, channels } = svc;

      // Kill-switch: one flip halts every value-moving route AND the two routes that grant the
      // right to move value (see lib/kill-switch.ts). Method-agnostic on purpose — the grant
      // routes are GETs, and "it's a GET" has never been a security boundary.
      if ((VALUE_ROUTES.has(url) || GRANT_ROUTES.has(url)) && (await isHalted())) {
        return GRANT_ROUTES.has(url)
          ? html(503, "<h2>Paused</h2><p>Approvals are paused right now. Try again later.</p>")
          : json(503, { error: "sponsor temporarily halted" });
      }

      // Body cap before any parse: workerd will happily buffer a very large body, and every
      // route's own validation runs only after JSON.parse has already paid for it. This is the
      // free half — a sender that declares its size. `readCapped` enforces the same ceiling on
      // what is actually read, which is the half that a chunked or header-less body reaches.
      if (method === "POST") {
        const len = Number(request.headers.get("content-length") ?? "0");
        if (Number.isFinite(len) && len > MAX_BODY_BYTES) {
          return json(413, { error: "request body too large" });
        }
      }

      /* /health is the one page an operator (and the dead-man workflow) reads from outside: which
       * key signs and for which account, whether the sponsor is halted and why, when the watchdog
       * last completed a run, whether a page can leave the Worker at all, and how much of today's
       * budgets is spent. Nothing here is a secret: no token, no key id, only public addresses and
       * counters a funding report already publishes. Unmetered, and its store readings are cached
       * per isolate (`healthReadings`): wait more than 5 s to see a store change here. */
      if (method === "GET" && url === "/health") {
        const now = Date.now();
        const [halt, { stamps, fees, counters, returns }] = await Promise.all([haltStatus(now), healthReadings(config.network, now, config.lumendropContract)]);
        const version = deployedVersion(env);
        return json(200, {
          // False only while the signer cannot be built (a KMS outage): every value route then fails.
          ok: !svc.degraded,
          service: "lumenia-sponsor",
          network: config.network,
          // The deployed version (id, tag, created at), present when the Worker has the binding.
          ...(version ? { version } : {}),
          sponsorPublicKey: config.sponsorAccountId,
          account: config.sponsorAccountId,
          // Where the account address came from: an explicit SPONSOR_ACCOUNT_ID (the KMS split), or
          // the signer's own key (the env hot key, account and signer one and the same).
          accountSource: svc.accountSource,
          /* KMS mode reports what the key can do now: one cached GetPublicKey (lib/signer-health.ts),
             flipped at once by a failed signature in this isolate. The env key is always there. */
          signer: svc.degraded
            ? { kind: signerKind, publicKey: null, available: false }
            : { kind: signerKind, publicKey: signer.publicKey(), available: svc.probe ? await svc.probe.available() : true },
          pilotMode: pilotEnabled(),
          usdcCode: config.usdc.getCode(),
          usdcIssuer: config.usdc.getIssuer(),
          contract: config.lumendropContract ?? null,
          halt,
          /* `lastRun` is written by every scheduled run, `lastFullRun` only by one in which every check
             completed (lib/watchdog.ts). The heartbeat workflow needs both keys present, null or not.
             An age is NEGATIVE for a stamp from the future, which the workflow reads as a failure. */
          watchdog: {
            lastRun: stamps.lastRun,
            ageSeconds: watchdogAge(stamps.lastRun, now),
            lastFullRun: stamps.lastFullRun,
            fullAgeSeconds: watchdogAge(stamps.lastFullRun, now),
          },
          /* `lastOwnerMail` is what became of the last mail to the owner (lib/mail-budget.ts), null
             until one is sent: the settings alone say nothing about a spent quota or a revoked key. */
          alerting: { ...alertingStatus(), lastOwnerMail: stamps.lastOwnerMail },
          fees: {
            day: fees.day,
            spentXlm: fees.spentStroops === null ? null : stroopsToXlm(fees.spentStroops),
            // Every bid accepted today, never lowered by a give-back (lib/caps.ts, feeGrossDayKey).
            grossXlm: fees.grossStroops === null ? null : stroopsToXlm(fees.grossStroops),
            maxXlm: stroopsToXlm(fees.maxStroops),
            used: fees.used === null ? null : Math.round(fees.used * 1000) / 1000,
          },
          counters: { ...counters, maxDaySourceAccounts: onboardingBudgetFromEnv().maxDaySourceAccounts },
          /* Expired links going back to their senders (lib/return-sweep.ts): how many links wait for
             their expiry, how many are due now, how many could not be returned and were parked, and
             what the last scheduled run did. Null where there is no escrow or the index was not read. */
          returns: returns ? { ...returns, maxDayReturns: returnBudgetFromEnv(config.network).maxDayReturns } : null,
          /* The canary's two accounts (lib/canary-accounts.ts: public keys from CANARY_ACCOUNTS, an
             entry that is not a G address dropped; empty where no canary runs). The risk page reads
             the last canary from the escrow's own deposit and claim events, and this list is how it
             tells a canary's claim from anybody else's. */
          canary: { accounts: canaryAccounts() },
        });
      }

      if (method === "POST" && url === "/create-account") {
        const body = (await readJson(request)) as { recipientPublicKey?: string };
        if (!body.recipientPublicKey) return json(400, { error: "recipientPublicKey is required" });
        /* Shape before any key (review 2026-11-08, S7): this string becomes a limiter bucket and the
           onboarding budget's per-key marker, and the body cap is 16 KiB. The same rule holds on
           every route below that keys a bucket or a pilot slot on a body field. */
        if (!StrKey.isValidEd25519PublicKey(body.recipientPublicKey)) return json(400, { error: "recipientPublicKey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), body.recipientPublicKey);
        if (rl.limited) return json(429, { error: rl.reason });
        /* The per-account limiter above cannot fire here: `recipientPublicKey` is a key the caller
           mints fresh for every request, so the per-IP window is the whole of what is left — and
           each account it admits locks ~1 XLM of sponsor reserve that nothing ever returns. Two
           budgets are the ceiling on that (lib/caps.ts): the day's total, and this caller's share
           of it, so exhausting one connection cannot refuse everybody else's claim for the rest of
           the day. The caller is keyed from the same address the rate limiter just used. The route
           itself stays open by design. */
        refuseOwnAddress(body.recipientPublicKey, config, signer, channels); // before one of the day's accounts is reserved
        const budget = await checkOnboardingBudget(onboardingBudgetFromEnv(), clientIp(request), Date.now(), body.recipientPublicKey);
        if (!budget.ok) throw new PublicRefusal(budget.reason!);
        try {
          /* A REPEAT (this key already holds today's slot) is served on the sponsor path, never on
             a channel. A lease is held for its whole 150 s TTL because the client submits later, so
             leased repeats (up to 11 holds per admitted key a day) let one address empty the pool
             for minutes and push EVERY fresh claim onto the sponsor's single sequence, which a
             review measured. On the sponsor path the cost stays with repeats: two in flight share
             the sponsor's next sequence, and one a client submits (an account that exists makes it
             fail, but it is included) moves that sequence under the other sponsor-path handouts in
             flight, which then fail with a bad sequence and are retried. Disclosed in the report. */
          const pool = budget.repeat ? undefined : channels;
          return json(200, await createAccountHandler(server, config, signer, { recipientPublicKey: body.recipientPublicKey }, pool));
        } catch (e) {
          // The handler threw, so no sandwich was handed out — the only outcome this service can
          // see. A sandwich that IS handed out and then abandoned keeps its slot (lib/caps.ts).
          await budget.release?.();
          throw e;
        }
      }

      if (method === "POST" && url === "/feebump") {
        const body = (await readJson(request)) as { xdr?: string; recipientPublicKey?: string; balanceId?: string };
        if (!body.xdr || !body.recipientPublicKey || !body.balanceId) {
          return json(400, { error: "xdr, recipientPublicKey and balanceId are required" });
        }
        if (!StrKey.isValidEd25519PublicKey(body.recipientPublicKey)) return json(400, { error: "recipientPublicKey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), body.recipientPublicKey);
        if (rl.limited) return json(429, { error: rl.reason });
        const claim = { xdr: body.xdr, recipientPublicKey: body.recipientPublicKey, balanceId: body.balanceId };
        return json(200, await signedOnce(request, config, claim.xdr, claim.recipientPublicKey, () => feebumpHandler(server, config, signer, claim)));
      }

      if (method === "POST" && url === "/send-link") {
        const body = (await readJson(request)) as { xdr?: string; senderPublicKey?: string };
        if (!body.xdr || !body.senderPublicKey) return json(400, { error: "xdr and senderPublicKey are required" });
        if (!StrKey.isValidEd25519PublicKey(body.senderPublicKey)) return json(400, { error: "senderPublicKey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), body.senderPublicKey);
        if (rl.limited) return json(429, { error: rl.reason });
        const send = { xdr: body.xdr, senderPublicKey: body.senderPublicKey };
        const { inner } = readSend(config, signer, send);
        const out = await sentOnce(request, config, inner, send.senderPublicKey, () => sendLinkHandler(server, config, signer, send));
        if (out && typeof out === "object" && "error" in out) return json(403, out);
        return json(200, out);
      }

      if (method === "POST" && url === "/payout") {
        const body = (await readJson(request)) as {
          xdr?: string; senderPublicKey?: string; destination?: string; amount?: string;
        };
        if (!body.xdr || !body.senderPublicKey || !body.destination || !body.amount) {
          return json(400, { error: "xdr, senderPublicKey, destination and amount are required" });
        }
        if (!StrKey.isValidEd25519PublicKey(body.senderPublicKey)) return json(400, { error: "senderPublicKey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), body.senderPublicKey);
        if (rl.limited) return json(429, { error: rl.reason });
        const payout = { xdr: body.xdr, senderPublicKey: body.senderPublicKey, destination: body.destination, amount: body.amount };
        return json(200, await signedOnce(request, config, payout.xdr, payout.senderPublicKey, () => payoutHandler(server, config, signer, payout)));
      }

      if (method === "POST" && url === "/sweep") {
        const body = (await readJson(request)) as {
          xdr?: string; throwawayPublicKey?: string; homePublicKey?: string; balanceId?: string; amount?: string;
        };
        if (!body.xdr || !body.throwawayPublicKey || !body.homePublicKey || !body.amount) {
          return json(400, { error: "xdr, throwawayPublicKey, homePublicKey and amount are required (balanceId optional)" });
        }
        if (!StrKey.isValidEd25519PublicKey(body.throwawayPublicKey) || !StrKey.isValidEd25519PublicKey(body.homePublicKey)) {
          return json(400, { error: "throwawayPublicKey and homePublicKey must be G... accounts" });
        }
        const rl = await enforceRateLimit(clientIp(request), body.throwawayPublicKey);
        if (rl.limited) return json(429, { error: rl.reason });
        const sweep = {
          xdr: body.xdr,
          throwawayPublicKey: body.throwawayPublicKey,
          homePublicKey: body.homePublicKey,
          balanceId: body.balanceId,
          amount: body.amount,
        };
        return json(200, await signedOnce(request, config, sweep.xdr, sweep.throwawayPublicKey, () => sweepHandler(server, config, signer, sweep)));
      }

      /* Circle CCTP inbound (hackathon build, 2026-09-19): the sponsor pays the Soroban fee to mint
       * an attested Base burn into the Lumenia account the burn named (lib/cctp-relay.ts). The body
       * is a burn hash only; the sponsor fetches the message and attestation from Circle itself.
       * 202 while Circle has not attested yet: the caller polls, no Worker waits for minutes. */
      if (method === "POST" && url === "/cctp-relay") {
        if (config.network !== "testnet") return json(403, { error: "the CCTP relay is testnet-only" });
        if (!process.env.CCTP_FORWARDER) return json(503, { error: "cctp relay not configured" });
        const body = (await readJson(request)) as { burnTxHash?: string; sourceDomain?: number };
        if (!body.burnTxHash || !/^0x[0-9a-fA-F]{64}$/.test(body.burnTxHash)) {
          return json(400, { error: "burnTxHash (0x + 64 hex) is required" });
        }
        // Its own bucket ("cctpin:"): a client polling for Circle's attestation must not spend its claim's window.
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "cctpin:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const r = await relayCctpHandler(config, signer, { burnTxHash: body.burnTxHash, sourceDomain: body.sourceDomain }, {
          forwarder: process.env.CCTP_FORWARDER,
          irisUrl: process.env.CCTP_IRIS_URL,
          channels,
        });
        // 202 both while Circle has not attested yet AND when the mint was accepted but not yet
        // observed to land (the same "accepted, undecided" answer every relay gives, D3 item g).
        const undecided = r.status === "pending" || r.confirmed === false;
        return json(undecided ? 202 : 200, r);
      }

      /* Circle CCTP OUTBOUND, Stellar to Base (SOW 3, "a second place to land"; lib/cctp-outbound.ts).
       * POST /cctp-burn fee-bumps ONE recipient-signed allowance or burn under its own policy; it is a
       * VALUE route, so the halt above covers it. GET /cctp-burn/status reads Circle's attestation and
       * the mint on Base for a burn hash, and GET /cctp-burn/quote reads Circle's fee for the route;
       * both stay up during a halt. All three sit behind the per-network switch CCTP_BURN_ENABLED:
       * off on mainnet unless "1", on on testnet unless "0".
       * The Worker's OWN MINT on Base (lib/cctp-base-mint.ts, on only with the secret
       * CCTP_BASE_MINTER_KEY): for an attested PLAIN burn (no Forwarding Service hook, fee 0) relayed
       * by this sponsor, the status read submits MessageTransmitterV2.receiveMessage from the
       * Worker's Base key and answers `mintedBy: "worker"` once it lands; the quote says whether it
       * will (`workerMints`). That mint spends ETH, so it checks the halt itself (a halted sponsor
       * mints nothing, while the status read stays up), and POST /cctp-burn lists each plain burn
       * for the 15-minute sweep in case the claim screen closes before the attestation. */
      if (url === "/cctp-burn" || url === "/cctp-burn/status" || url === "/cctp-burn/quote") {
        if (!cctpBurnEnabled(config.network)) {
          return json(403, { error: "sending to Base is switched off on this network", code: "cctp-off" });
        }
        if (method === "POST" && url === "/cctp-burn") {
          const body = (await readJson(request)) as { xdr?: string; sourcePublicKey?: string };
          if (!body.xdr || !body.sourcePublicKey) return json(400, { error: "xdr and sourcePublicKey are required" });
          if (!StrKey.isValidEd25519PublicKey(body.sourcePublicKey)) return json(400, { error: "sourcePublicKey must be a G... account" });
          const rl = await enforceRateLimit(clientIp(request), body.sourcePublicKey, { ipPrefix: "cctp:", accountPrefix: "cctp:" });
          if (rl.limited) return json(429, { error: rl.reason });
          // A plain burn is the Worker's to mint on Base: listed for the sweep as soon as it is sent, so neither a
          // claim screen that closes nor a relay that ends undecided loses it (best effort, a no-op without the minter key).
          const burn = { xdr: body.xdr, sourcePublicKey: body.sourcePublicKey };
          const out = await signedOnce(request, config, burn.xdr, burn.sourcePublicKey, () =>
            relayCctpBurnHandler(config, signer, burn, { onPlainBurnSent: (hash) => notePlainBurn(config.network, hash) }),
          );
          // 202 when the transaction is on the network but was not seen to land: accepted, undecided, here is the hash.
          return json(out.confirmed ? 200 : 202, out);
        }
        if (method === "GET" && url === "/cctp-burn/status") {
          const hash = new URL(request.url).searchParams.get("hash") ?? "";
          if (!/^(0x)?[0-9a-fA-F]{64}$/.test(hash)) return json(400, { error: "hash (a Stellar transaction hash, 64 hex digits) is required" });
          const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "cctpst:" });
          if (rl.limited) return json(429, { error: rl.reason });
          const status = await readCctpBurnStatus(config.network, hash, {
            stellarRpcUrl: config.sorobanRpcUrl,
            baseRpcUrl: baseRpcUrlFromEnv(config.network), // with the endpoints behind it: Base's own turns a Worker away (lib/failover.ts)
          });
          // An attested plain burn is minted here by the Worker when its minter key is set (unchanged otherwise).
          // The live signer's key is named so the mint can check whose signature the burn's fee bump carries.
          // (While the signer cannot be built this is the stand-in's "", which names nobody: the mint
          // then rests on the burn's hash, and a relayed burn is still minted during a signer outage.)
          return json(200, await withWorkerMint(config, status, { sponsorKeys: [signer.publicKey()] }));
        }
        if (method === "GET" && url === "/cctp-burn/quote") {
          const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "cctpst:" });
          if (rl.limited) return json(429, { error: rl.reason });
          return json(200, await cctpBurnQuote(config.network, { workerMints: () => workerMintsAvailable(config) }));
        }
        return json(405, { error: "method not allowed" });
      }

      /* ------------------------------------------------------------------------------
       * THE NEAR RAIL (NEAR HACKATHON 2026, testnet): a NEP-366 meta-transaction relayer that pays
       * NEAR gas for exactly two calls, creating a Lumenia link (the sender's own USDC
       * ft_transfer_call into the escrow) and a funder's reclaim, and refuses everything else with
       * a reason (lib/near-relay.ts; the allowlist is `@lumenia/near/relayer/policy`, GET
       * /near/policy says it in words). Beside it, /near/practice-link: the shared practice
       * balance of /try/send, a link made from the relayer account's own USDC for a public key the
       * browser generated (lib/near-practice.ts). Served by the TESTNET Worker only: the mainnet
       * Worker has no NEAR variables (wrangler.toml) and answers 503 near_not_configured on all
       * four routes, and the network check below holds even if someone sets them there.
       * /near/relay and /near/practice-link are VALUE routes (they spend the relayer's NEAR, and
       * the practice link its USDC), so the kill switch above halts them with the others.
       * ---------------------------------------------------------------------------- */
      if (url === "/near/relay" || url === "/near/health" || url === "/near/policy" || url === "/near/practice-link") {
        if (config.network !== "testnet") return json(503, { error: "near_not_configured", reason: "the NEAR rail is served by the testnet Worker only" });
        const near = nearConfigFromEnv();
        if (!near.configured) return json(503, { error: "near_not_configured", reason: near.reason });

        if (method === "GET" && url === "/near/policy") return json(200, describeNearPolicy(near.config));

        if (method === "GET" && url === "/near/health") {
          // Metered in its own bucket, and cached per isolate (nearHealthReadings): not an amplifier.
          const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "nearh:" });
          if (rl.limited) return json(429, { error: rl.reason });
          const now = Date.now();
          const [halt, report] = await Promise.all([haltStatus(now), nearHealthReadings(near, now)]);
          // The deployed version ties the live relayer to a commit (absent in a local run or a suite).
          return json(report.ok ? 200 : 503, { ...report, halt, version: deployedVersion(env) });
        }

        if (method === "POST" && url === "/near/relay") {
          if (!near.secret) return json(503, { error: "near_not_configured", reason: "NEAR_RELAYER_PRIVATE_KEY is not set on this Worker" });
          const body = await readJson(request).catch((e: unknown): Record<string, unknown> => {
            if (e instanceof BodyNotJson) return {}; // answered below, with the shape this route takes and its code
            throw e;
          });
          const raw = body.signedDelegate ?? body.signed_delegate;
          if (typeof raw !== "string" || raw.trim() === "") {
            return json(400, { error: 'body must be {"signedDelegate": "<base64 borsh SignedDelegate>"}', reason: "signedDelegate is required", code: "bad_request" });
          }
          /* Offline first (lib/near-relay.ts): canonical borsh and the delegate's own signature,
           * before the limiter spends a bucket and before any store or RPC call. The per-account
           * bucket is the signing KEY, not the sender id: a forger can mint keys but cannot spend a
           * victim's bucket, and the caps themselves are recorded only after the RPC pre-check
           * proves the key is on the sender's account. */
          let decoded: DecodedForRelay;
          try {
            decoded = decodeForRelay(raw);
          } catch (e) {
            if (e instanceof NearRelayRefusal) return nearRefusal(e);
            throw e;
          }
          const rl = await enforceRateLimit(clientIp(request), decoded.publicKey, { ipPrefix: "near:", accountPrefix: "near:", accountWide: true });
          if (rl.limited) return json(429, { error: rl.reason, reason: rl.reason, code: "rate_limited" });
          try {
            return json(200, await relayNearHandler(decoded, nearDeps(near, near.secret)));
          } catch (e) {
            if (e instanceof NearRelayRefusal) return nearRefusal(e);
            throw e;
          }
        }

        /* The shared practice balance (lib/near-practice.ts): the body is {publicKey, amountUsdc,
         * expiresInS, memo?}, the PUBLIC key of a link the browser made; its secret never comes
         * here. The caps are per caller address and in total, in the store, fail closed. */
        if (method === "POST" && url === "/near/practice-link") {
          if (!near.secret) {
            return json(503, { error: "near_not_configured", reason: "NEAR_RELAYER_PRIVATE_KEY is not set on this Worker", code: "near_not_configured" });
          }
          const practice = practiceConfigFromEnv();
          if (!practice.ok) return json(503, { error: practice.code, reason: practice.reason, code: practice.code });
          let body: unknown;
          try {
            const text = await readCapped(request);
            body = text ? (JSON.parse(text) as unknown) : undefined;
          } catch (e) {
            if (e instanceof BodyTooLarge) throw e;
            body = undefined; // not JSON: the handler answers 400 bad_request and logs it
          }
          try {
            return json(200, await practiceLinkHandler(body, clientIp(request), { ...nearDeps(near, near.secret), limits: practice.limits }));
          } catch (e) {
            if (e instanceof NearRelayRefusal) return nearRefusal(e);
            throw e;
          }
        }
        return json(405, { error: url === "/near/relay" || url === "/near/practice-link" ? "use POST with a JSON body" : "use GET" });
      }

      if (method === "POST" && url === "/v2-claim") {
        const body = (await readJson(request)) as { method?: string; linkHex?: string; payout?: string; sigHex?: string; contract?: string };
        if (!body.method || !body.linkHex || !body.payout || !body.sigHex) {
          return json(400, { error: "method, linkHex, payout and sigHex are required" });
        }
        // The payout is the bucket key, and the escrow pays an account or a contract: G or C, nothing else.
        if (!StrKey.isValidEd25519PublicKey(body.payout) && !StrKey.isValidContract(body.payout)) {
          return json(400, { error: "payout must be a G... account or a C... contract" });
        }
        const rl = await enforceRateLimit(clientIp(request), body.payout);
        if (rl.limited) return json(429, { error: rl.reason });
        const out = await relayClaimHandler(config, signer, {
          method: body.method, linkHex: body.linkHex, payout: body.payout, sigHex: body.sigHex,
          contract: body.contract, // optional: a superseded escrow, for links minted pre-upgrade
        }, channels);
        /* 202 when the claim is on the network but the RPC had not shown it landing before the
         * window closed, exactly as /v2-deposit answers (below). A 400 here used to be redacted on
         * mainnet to "request failed", which the claim screen could only read as "nothing moved",
         * and its retry minted another sponsored payout account for a claim that then landed. A
         * returned 202 is not a thrown error, so the redaction never touches it. */
        return json(out.confirmed === false ? 202 : 200, out);
      }

      if (method === "POST" && url === "/v2-deposit") {
        const body = (await readJson(request)) as { xdr?: string; senderPublicKey?: string };
        if (!body.xdr || !body.senderPublicKey) return json(400, { error: "xdr and senderPublicKey are required" });
        if (!StrKey.isValidEd25519PublicKey(body.senderPublicKey)) return json(400, { error: "senderPublicKey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), body.senderPublicKey);
        if (rl.limited) return json(429, { error: rl.reason });
        const deposit = { xdr: body.xdr, senderPublicKey: body.senderPublicKey };
        const { inner } = readDeposit(config, deposit);
        const out = await sentOnce(request, config, inner, deposit.senderPublicKey, () => relayDepositHandler(config, signer, deposit));
        if (out && typeof out === "object" && "error" in out) return json(403, out);
        /* 202, not 200, when the transaction is on the network but we could not observe it land.
         * 200 asserts the deposit happened, and the client turned anything else into "your money
         * hasn't moved. Try again." — the one sentence that must never be guessed, because a retry
         * mints a second drop under a fresh link key. 202 says exactly what is true: accepted,
         * outcome unknown, here is the hash. The client settles it against the escrow.
         *
         * The pilot slot is NOT released here: an unconfirmed deposit may still land, and handing
         * the budget back would let the same wallet spend it twice. */
        const unconfirmed = out && typeof out === "object" && "confirmed" in out && out.confirmed === false;
        return json(unconfirmed ? 202 : 200, out);
      }

      if (method === "POST" && url === "/v2-reclaim") {
        const body = (await readJson(request)) as { xdr?: string; senderPublicKey?: string };
        if (!body.xdr || !body.senderPublicKey) return json(400, { error: "xdr and senderPublicKey are required" });
        if (!StrKey.isValidEd25519PublicKey(body.senderPublicKey)) return json(400, { error: "senderPublicKey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), body.senderPublicKey);
        if (rl.limited) return json(429, { error: rl.reason });
        const reclaim = { xdr: body.xdr, senderPublicKey: body.senderPublicKey };
        const out = await signedOnce(request, config, reclaim.xdr, reclaim.senderPublicKey, () => relayReclaimHandler(config, signer, reclaim));
        // Same 202 contract as /v2-deposit and /v2-claim: accepted, undecided, here is the hash.
        return json(out.confirmed === false ? 202 : 200, out);
      }

      /* An expired link goes back to its sender with nobody's signature (LumenDrop 0.4.0): the
       * request names a link and a kind, and everything else is built here (lib/v2-return.ts). Its
       * own limiter buckets (`ret:`), so a sender's app sending its links home on open never spends
       * the windows a claim needs; the second bucket is the link, so one link cannot be asked for in
       * a loop from many addresses. */
      if (method === "POST" && url === "/v2-return") {
        const body = (await readJson(request)) as { linkHex?: unknown; kind?: unknown };
        const link = typeof body.linkHex === "string" && /^[0-9a-fA-F]{64}$/.test(body.linkHex) ? body.linkHex.toLowerCase() : undefined;
        const rl = await enforceRateLimit(clientIp(request), link, { ipPrefix: "ret:", accountPrefix: "ret:", accountWide: true });
        if (rl.limited) return json(429, { error: rl.reason });
        const answer = await returnRouteHandler(config, signer, body, channels);
        return json(answer.http, answer.body);
      }

      if (method === "POST" && url === "/faucet") {
        // Testnet in CODE, not merely by leaving FAUCET_SECRET unset. The faucet hands out free
        // asset to anyone who asks; a mainnet deployment that inherited that secret would be
        // giving away real dollars, and one forgotten variable should not be what stands between.
        if (config.network !== "testnet") return json(403, { error: "the faucet is testnet-only" });
        if (!faucet) return json(503, { error: "faucet not configured" });
        const body = (await readJson(request)) as { recipientPublicKey?: string };
        if (!body.recipientPublicKey) return json(400, { error: "recipientPublicKey is required" });
        if (!StrKey.isValidEd25519PublicKey(body.recipientPublicKey)) return json(400, { error: "recipientPublicKey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), body.recipientPublicKey);
        if (rl.limited) return json(429, { error: rl.reason });
        return json(200, await faucetHandler(server, config, faucet, { recipientPublicKey: body.recipientPublicKey, caller: clientIp(request) }));
      }

      /**
       * The demo link, from stock where possible.
       *
       * Minting one creates a Claimable Balance, and a transaction is not real until a ledger
       * closes — ~5s on Stellar, measured 4.9–7.3s end to end. That was the whole of the wait
       * behind "Making your link…", and it is the network's heartbeat rather than our latency, so
       * it cannot be optimised away. It CAN be moved off the visitor's tap: hand out a link minted
       * earlier, then spend the ledger wait refilling the stock for the next person.
       *
       * An empty pool mints inline, exactly as before — a slow link beats an error.
       */
      if (method === "POST" && url === "/demo-link") {
        // Same refusal as /faucet, and it has to be HERE: lib/demo-pool.ts already refuses to
        // operate off testnet, but the inline-mint fallback below never asked, so an empty pool
        // was a path straight to a real Claimable Balance funded from a real faucet.
        if (config.network !== "testnet") return json(403, { error: "the demo link is testnet-only" });
        if (!faucet) return json(503, { error: "demo not configured" });
        // Its own bucket ("demo:"): the demo link is claimed next, through the money routes.
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "demo:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const mint = () => demoLinkHandler(server, config, faucet);
        const ready = await takeDemoLink(config.network);
        const link = ready ?? (await mint());
        // Refilling AFTER the response is the entire point; without waitUntil the isolate can be
        // torn down mid-mint and the stock never recovers.
        const refill = refillDemoPool(config.network, mint).catch(() => 0);
        if (ctx?.waitUntil) ctx.waitUntil(refill);
        return json(200, { ...link, ...(ready ? { fromPool: true } : {}) });
      }

      if (method === "POST" && url === "/waitlist") {
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "wl:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const body = (await readJson(request)) as { list?: string; email?: string };
        if (!body.list || !body.email) return json(400, { error: "list and email are required" });
        const saved = await saveContact(body.list, body.email, clientIp(request));
        // Asking for real money is a request TO somebody. The other two lists are notify-me
        // captures with nobody waiting on them, but this one had a person on the other end who
        // was never told — the ask reached a database and stopped there. Only for an address that is
        // NEW, or may be (lib/waitlist.ts, `undecided`), so a second attempt is not a second email,
        // and after the response, so the mail never slows the person down.
        if (body.list === "pilot" && (saved.ok ? saved.added : saved.undecided)) {
          const notify = notifyPilotInterest(body.email, new URL(request.url).origin).catch(() => undefined);
          if (ctx?.waitUntil) ctx.waitUntil(notify);
          else await notify;
        }
        if (saved.ok) return json(200, { ok: true });
        if (saved.full) {
          const tell = notifyListFull(body.list).catch(() => undefined);
          if (ctx?.waitUntil) ctx.waitUntil(tell);
          else await tell;
        }
        return json(saved.status, { error: saved.reason });
      }

      // Client asks "is this account approved for mainnet?" — read-only, moves nothing. When the
      // pilot is off (every testnet deployment) it answers a plain "not a pilot", so the client
      // simply stays on testnet. The real gate is still the allowlist enforced on value routes.
      if (method === "GET" && url === "/pilot-status") {
        /* The retirement switch (SOW 2, D3 item i): with PILOT_MODE unset this Worker admits every
         * wallet to its value routes, so the honest answer is "open", to anyone, with or without a
         * key (a device with no account yet has none to send). It is answered BEFORE the rate
         * limiter on purpose: it reads no store, so there is nothing to amplify, and a bucket the
         * sender's own sends had spent must never turn "open" into a 429 the client could take
         * for "not approved".
         *
         * `approved: true` does NOT open real money for a web build from before this switch: that
         * build reads state "open" as "none" and keys every switch button on "approved". The web
         * from this change has to be live before the flip (evidence/SOW2_OPS_NOTE.md, section 1.2,
         * step 0). */
        if (!pilotEnabled()) return json(200, { pilot: false, approved: true, state: "open" });
        const pubkey = new URL(request.url).searchParams.get("pubkey");
        // Validated + metered: it reaches the store, and unmetered it is both an allowlist
        // enumeration oracle and a free amplifier turning one GET into a KV pipeline.
        if (!pubkey || !StrKey.isValidEd25519PublicKey(pubkey)) {
          return json(400, { error: "a valid pubkey is required" });
        }
        /* Its own buckets (`ps:`): a status check must never spend the per-IP or per-account windows
         * the value routes count, or a client polling for its approval 429s its own next send. */
        const rl = await enforceRateLimit(clientIp(request), pubkey, { ipPrefix: "ps:", accountPrefix: "ps:" });
        if (rl.limited) return json(429, { error: rl.reason });
        try {
          return json(200, { pilot: true, ...(await pilotStatus(pubkey)) });
        } catch {
          /* A store that did not answer is not a "no". This used to be 200 {pilot:true, approved:false},
           * which every client read as "not approved" and some showed as "ask to join" to a wallet
           * that was approved all along. 503 is what it is: we could not check. */
          return json(503, { error: "pilot store unavailable" });
        }
      }

      /* One-tap approve from the owner's email. The link carries a per-wallet, expiring signature
       * (lib/pilot.ts) rather than the shared secret, so a leaked link approves one wallet for one
       * week instead of everything forever. Rate-limited because this is the route that grants the
       * right to move real money, and an unmetered guessing loop against it is the worst hole in
       * the service.
       *
       * Opening the link (GET) only shows what it would do; the page's button (POST, the same three
       * fields) does it. Mail scanners and link previews open links on their own, and a GET that
       * granted real money let one of them approve a wallet nobody had looked at. */
      if ((method === "GET" || method === "POST") && url === "/pilot-approve") {
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "pilot:" });
        if (rl.limited) return html(429, "<h2>Too many attempts</h2><p>Wait a minute and try again.</p>");
        const link = await ownerLinkFields(request, method);
        const { pubkey } = link;
        if (!process.env.PILOT_APPROVE_TOKEN) return html(503, "<h2>Approve-by-link isn't set up</h2><p>Set <code>PILOT_APPROVE_TOKEN</code> on the worker.</p>");
        if (!StrKey.isValidEd25519PublicKey(pubkey)) return html(400, "<h2>Invalid wallet address</h2>");
        if (!(await verifyApprovalToken("approve", pubkey, link.token, link.exp, Date.now()))) {
          return html(403, "<h2>Not authorized</h2><p>This approval link is invalid or has expired.</p>");
        }
        /* Idempotent: tapping the emailed Approve link twice must not re-send "you're in". Decided
         * from the allowlist flag itself, the one thing the value routes admit on, read with a call
         * that throws: the status key is not the allowlist (a revoked wallet kept "approved" and was
         * never re-admitted by its link), and a failed read must not fall through to approving.
         * `approvePilot` no longer resets spent slots either way (lib/pilot.ts). */
        let alreadyIn: boolean;
        try {
          alreadyIn = await isPilotApproved(pubkey);
        } catch {
          return html(503, "<h2>Could not check</h2><p>The pilot store did not answer, so nothing was changed. Try the link again in a minute.</p>");
        }
        const who = `<code>${escHtml(shortAddress(pubkey))}</code>`;
        if (alreadyIn) {
          return html(200, `<h2>Already approved</h2><p>${who} is already in the mainnet pilot. No second email sent.</p>`);
        }
        if (method === "GET") {
          return html(200, `<h2>Approve this wallet?</h2><p>${who} asked to join the mainnet pilot. Approving lets it move real money.</p>${ownerConfirmForm("/pilot-approve", link, "Approve")}`);
        }
        try {
          await approvePilot(pubkey);
          const email = await getPilotEmail(pubkey);
          const mailed = email ? await notifyPilotApproved(pubkey, email).catch(() => false) : false;
          const told = !email
            ? "No email on file, so nobody was told. Tell them yourself."
            : mailed
              ? `We emailed <b>${escHtml(email)}</b>.`
              : `The email to <b>${escHtml(email)}</b> did not go out (see the [pilot:approved] log line). Send it again with <code>pilot notify</code>.`;
          return html(200, `<h2>Approved</h2><p>${who} is now in the mainnet pilot.</p><p>${told}</p>`);
        } catch (e) {
          return html(500, `<h2>Couldn't approve</h2><p>${escHtml((e as Error).message)}</p>`);
        }
      }

      /* One-tap DECLINE from the owner's email: the same token guard and the same confirm-then-act
       * shape as approve. Marks the wallet rejected and sends the gentle "not approved for now" mail
       * (TASK 2). Declining an approved wallet asks first, with what it has used; declining a wallet
       * that is already declined changes nothing and mails nobody a second time. */
      if ((method === "GET" || method === "POST") && url === "/pilot-reject") {
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "pilot:" });
        if (rl.limited) return html(429, "<h2>Too many attempts</h2><p>Wait a minute and try again.</p>");
        const link = await ownerLinkFields(request, method);
        const { pubkey } = link;
        if (!process.env.PILOT_APPROVE_TOKEN) return html(503, "<h2>Decline-by-link isn't set up</h2><p>Set <code>PILOT_APPROVE_TOKEN</code> on the worker.</p>");
        if (!StrKey.isValidEd25519PublicKey(pubkey)) return html(400, "<h2>Invalid wallet address</h2>");
        if (!(await verifyApprovalToken("reject", pubkey, link.token, link.exp, Date.now()))) {
          return html(403, "<h2>Not authorized</h2><p>This link is invalid or has expired.</p>");
        }
        let status: Awaited<ReturnType<typeof pilotStatus>>;
        try {
          status = await pilotStatus(pubkey);
        } catch {
          return html(503, "<h2>Could not check</h2><p>The pilot store did not answer, so nothing was changed. Try the link again in a minute.</p>");
        }
        const who = `<code>${escHtml(shortAddress(pubkey))}</code>`;
        if (status.state === "rejected") {
          return html(200, `<h2>Already declined</h2><p>${who}: Already declined. No second email sent.</p>`);
        }
        if (method === "GET") {
          return status.approved
            ? html(200, `<h2>Decline an approved wallet?</h2><p>${who}: This wallet is approved for real money and has used ${status.used} of ${status.limit} sends. Decline it anyway?</p>${ownerConfirmForm("/pilot-reject", link, "Decline anyway")}`)
            : html(200, `<h2>Decline this wallet?</h2><p>${who} asked to join the mainnet pilot. Declining keeps it in practice mode.</p>${ownerConfirmForm("/pilot-reject", link, "Decline")}`);
        }
        try {
          await rejectPilot(pubkey);
          const email = await getPilotEmail(pubkey);
          const mailed = email ? await notifyPilotRejected(pubkey, email).catch(() => false) : false;
          const told = !email
            ? "No email on file, so nobody was told. Tell them yourself."
            : mailed
              ? `We emailed <b>${escHtml(email)}</b>.`
              : `The email to <b>${escHtml(email)}</b> did not go out (see the [pilot:rejected] log line).`;
          return html(200, `<h2>Declined</h2><p>${who} was declined.</p><p>${told}</p>`);
        } catch (e) {
          return html(500, `<h2>Couldn't decline</h2><p>${escHtml((e as Error).message)}</p>`);
        }
      }

      /* A wallet asking into the mainnet pilot (contract 3.2). It moves no money; it files the ask
       * and mails the owner, who approves from the mail or the pilot CLI.
       *
       * SIGNED (an `owner` proof): the account signs `pilot` over the hash of the email, so nobody
       * can file for a key they do not hold, and the email is proven by a code from /recovery-otp
       * (purpose "pilot", on this same host) or, with no code, by this email's backup row being bound
       * to this key. "No row", "an unbound row" and "another key's row" all answer code-required, so
       * an ask without a code says nothing about whose email it is. Only a caller that proved the
       * inbox hears that the email backs up another account.
       *
       * LEGACY (no `owner`): the old unsigned ask, answered as before, until PILOT_REQUIRE_PROOF=1.
       * Its own rate-limit buckets (`pr:`), like /pilot-status. */
      if (method === "POST" && url === "/pilot-request") {
        const body = (await readJson(request)) as { pubkey?: unknown; email?: unknown; owner?: unknown; code?: unknown; src?: unknown };
        const pubkey = typeof body.pubkey === "string" ? body.pubkey : "";
        const rawEmail = typeof body.email === "string" ? body.email : "";
        if (!pubkey || !rawEmail) return json(400, { error: "pubkey and email are required" });
        if (!StrKey.isValidEd25519PublicKey(pubkey)) return json(400, { error: "invalid pubkey" });
        const email = normalizePilotEmail(rawEmail);
        if (!email) return json(400, { error: "invalid email" });
        const rl = await enforceRateLimit(clientIp(request), pubkey, { ipPrefix: "pr:", accountPrefix: "pr:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const origin = new URL(request.url).origin;

        if (body.owner === undefined || body.owner === null) {
          if (process.env.PILOT_REQUIRE_PROOF === "1") {
            return json(400, { error: "Reload the page and ask again.", code: "proof-required" });
          }
          try {
            return json(200, await notifyPilotRequest(pubkey, email, origin));
          } catch (e) {
            console.error(`[pilot:request] ${config.network} store error: ${oneLogLine((e as Error).message, LOG_REASON_MAX)}`);
            return json(503, PILOT_STORE_UNAVAILABLE);
          }
        }

        const owner = typeof body.owner === "object" ? (body.owner as Partial<OwnerProof>) : {};
        const badProof = { error: ACCOUNT_NOT_CONFIRMED_ERROR, code: "bad-proof" };
        if (String(owner.pubkey ?? "") !== pubkey) return json(401, badProof);
        try {
          const id = await idForEmail(email);
          const signed = await verifyHandleProof({
            action: "pilot",
            name: id,
            pubkey,
            ts: Number(owner.ts),
            nonce: String(owner.nonce ?? ""),
            network: config.network,
            proof: String(owner.proof ?? ""),
          });
          if (signed.ok !== true) return json(401, badProof);

          let inboxProof: "code" | "backup";
          const hasCode = body.code !== undefined && body.code !== null && body.code !== "";
          if (hasCode) {
            const verdict = await verifyOtpDetailed(id, body.code, clientIp(request));
            if (verdict === "budget") return json(429, OTP_BUDGET_BODY);
            if (verdict !== "ok") return json(401, { error: "That code is wrong or has expired.", code: "bad-code" });
            inboxProof = "code";
            // The inbox is proven, so the caller may hear whose email it is. Only when this host can
            // read the row: a read that fails here is the store's problem, and the filing reports it.
            const row = await rowState(id).catch(() => null);
            if (row?.ownerHash !== undefined && row.ownerHash !== (await ownerHashOf(pubkey))) {
              return json(409, {
                error: "That email backs up another Lumenia account. Ask with the email that backs up this one.",
                code: "email-taken",
              });
            }
          } else {
            if (!(await isBoundTo(id, pubkey))) {
              return json(401, { error: "Confirm your email with a code first.", code: "code-required" });
            }
            inboxProof = "backup";
          }
          const src: PilotSource | undefined = body.src === "web" || body.src === "ext" ? body.src : undefined;
          return json(200, await answerSignedPilotRequest(pubkey, email, src, inboxProof, origin));
        } catch (e) {
          console.error(`[pilot:request] ${config.network} store error: ${oneLogLine((e as Error).message, LOG_REASON_MAX)}`);
          return json(503, PILOT_STORE_UNAVAILABLE);
        }
      }

      if (method === "POST" && url === "/feedback") {
        // Its OWN limiter bucket ("fb:") — see index.ts.
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "fb:" });
        if (rl.limited) return json(429, { error: rl.reason });
        await saveFeedback((await readJson(request)) as { category?: string; message?: string; contact?: string });
        return json(200, { ok: true });
      }

      if (method === "POST" && url === "/events") {
        // Its OWN limiter bucket ("ev:"), like /feedback. Beacons used to share the per-IP bucket
        // with claims, so on one venue Wi-Fi the room's analytics could 429 the room's claims.
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "ev:" });
        if (rl.limited) return json(429, { error: rl.reason });
        try {
          const input = (await readJson(request)) as { event?: string; cid?: string; aid?: string };
          handleEvent(input);
          // Counted AFTER the response, so the store's latency is never on a claim's path. An
          // event that fails to be written is a missing number, not a failed claim.
          const counted = recordEvent(input);
          if (ctx?.waitUntil) ctx.waitUntil(counted);
        } catch {
          /* ignore — the beacon is fire-and-forget */
        }
        return json(200, { ok: true });
      }

      /* The tallies, aggregate-only. There is nothing per-person to return here by construction:
         the store holds counters and two sets of hashed account ids, never an event log. Left
         readable without a token for the same reason /health is — it discloses no more than a
         funding report already publishes, and gating it behind a secret would mean the numbers get
         copied by hand into documents instead of read from the thing that produced them. */
      if (method === "GET" && url === "/events/summary") {
        // Metered like every other read route: one anonymous GET costs a pipeline that SMEMBERS
        // and SINTERs the funnel sets, and those grow with the funnel rather than staying still.
        // Not in the beacons' bucket ("ev:") either, or a busy page would lock the reader out.
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "evsum:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const summary = await eventsSummary();
        if (!summary) return json(503, { error: "no event store configured" });
        return json(200, summary);
      }

      if (method === "POST" && url === "/recovery-otp") {
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "rec:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const body = (await readJson(request)) as { email?: unknown; purpose?: unknown };
        try {
          // "pilot" changes the words of the mail only: the code that confirms an email for /pilot-request.
          await requestOtp(body.email, body.purpose === "pilot" ? "pilot" : "recovery", clientIp(request));
        } catch (e) {
          if (isOtpBudgetExceeded(e)) return json(429, OTP_BUDGET_BODY);
          throw e;
        }
        return json(200, { ok: true });
      }

      /* Store the email-keyed box (contract 2.2). The gate is an emailed code, or the single-use
       * ticket a 409 or a fetch handed to whoever just passed one; never both, never neither. Who may
       * replace what is lib/recovery-store.ts `putBox`: one email backs up one account, and a write
       * that would take over a row it may not is a 409 carrying what the row holds. */
      if (method === "POST" && url === "/recovery") {
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "rec:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const body = (await readJson(request)) as {
          id?: unknown; box?: unknown; code?: unknown; ticket?: unknown; owner?: unknown; replace?: unknown;
          aliasId?: unknown; aliasProof?: unknown;
        };
        const present = (v: unknown) => v !== undefined && v !== null && v !== "";
        if (present(body.code) === present(body.ticket)) return json(401, { error: "invalid or expired code" });
        if (present(body.ticket)) {
          if (!(await consumeRecoveryTicket(body.ticket, body.id))) return json(401, { error: "invalid or expired code" });
        } else {
          const verdict = await verifyOtpDetailed(body.id, body.code, clientIp(request));
          if (verdict === "budget") return json(429, OTP_BUDGET_BODY);
          if (verdict !== "ok") return json(401, { error: "invalid or expired code" });
        }
        /* Optional PRF alias, written behind the SAME verified code, and checked BEFORE the email row
         * is touched, so a refused alias cannot leave a new email row behind it. Refusing aliasId ===
         * id is not defensive noise: it would drop an email-derived (low-entropy) id into the
         * namespace whose fetch route has no OTP, which is exactly the bypass the two namespaces
         * exist to prevent. The code proves control of `id` only, so the alias write carries its own
         * passkey-derived proof of ownership (see putAliasBox). */
        if (body.aliasId !== undefined) {
          if (body.aliasId === body.id) return json(400, { error: "aliasId must differ from id" });
          await assertAliasWritable(body.aliasId, body.aliasProof);
        }
        // The code proves control of an INBOX. `owner` is the account's own signature over this
        // box's id, and it is what binds the row (see putBox).
        let stored: { ok: true; bound: boolean };
        try {
          stored = await putBox(
            body.id,
            body.box,
            body.owner && typeof body.owner === "object" ? (body.owner as OwnerProof) : undefined,
            { replace: body.replace === true },
          );
        } catch (e) {
          if (e instanceof BackupConflict) {
            /* A fresh ticket only for a write an emailed CODE let in. A ticket stands in for a code
             * exactly once: a write it let in that is refused again (no `replace`, no signature) gets
             * no new one, or a single code would buy an endless chain of tickets, each re-reading the
             * box and keeping the row open to a takeover without the inbox ever being asked again.
             * Every client sends a ticket with `replace` and a signature, which an unbound row takes. */
            const ticket = e.unbound && !present(body.ticket) ? await mintRecoveryTicket(body.id) : undefined;
            return json(409, { error: e.message, code: "email-taken", unbound: e.unbound, box: e.box, ...(ticket ? { ticket } : {}) });
          }
          throw e;
        }
        if (body.aliasId !== undefined) await putAliasBox(body.aliasId, body.box, body.aliasProof);
        return json(200, { ok: true, bound: stored.bound });
      }

      /**
       * Find-my-account: fetch a box by its PRF-derived alias id. NEVER OTP-gated, and reads ONLY
       * the alias namespace. The id is 256 bits that only a user-verified passkey ceremony on this
       * origin can produce, so possessing it already proves what a mailed code would prove; the box
       * is ciphertext-only and useless without the same passkey. Its own limiter bucket so a
       * restore storm can never eat the email-OTP budget.
       */
      if (method === "POST" && url === "/recovery-alias-fetch") {
        const body = (await readJson(request)) as { id?: unknown };
        // The alias id is 64 hex characters (a PRF-derived digest); anything else is refused before it keys a bucket.
        if (typeof body.id !== "string" || !/^[0-9a-f]{64}$/.test(body.id)) return json(400, { error: "id must be 64 hex characters" });
        const rl = await enforceRateLimit(clientIp(request), body.id, { ipPrefix: "recpk:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const box = await getAliasBox(body.id);
        if (!box) return json(404, { error: "not found" });
        return json(200, { box });
      }

      /* `bound` says whether the row is tied to an account yet; an unbound one comes with a ticket,
       * so the person who just restored it can bind it to the key it opens without a second code. */
      if (method === "POST" && url === "/recovery-fetch") {
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "rec:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const body = (await readJson(request)) as { id?: unknown; code?: unknown };
        const verdict = await verifyOtpDetailed(body.id, body.code, clientIp(request));
        if (verdict === "budget") return json(429, OTP_BUDGET_BODY);
        if (verdict !== "ok") return json(401, { error: "invalid or expired code" });
        const found = await getBoxState(body.id);
        if (!found) return json(404, { error: "not found" });
        const ticket = found.bound ? undefined : await mintRecoveryTicket(body.id);
        return json(200, { box: found.box, bound: found.bound, ...(ticket ? { ticket } : {}) });
      }

      /* Does this email back up the account that signs? (contract 2.4) No code: the account's own
       * `links` proof over "check:" + id. `mine` is true only for a row bound to the signer; no row,
       * an unbound row and another account's row all answer false, so it says nothing about anyone
       * else. Its own buckets (`rc:`). */
      if (method === "POST" && (url === "/recovery-check" || url === "/recovery-release")) {
        const body = (await readJson(request)) as { id?: unknown; owner?: unknown };
        const owner = body.owner && typeof body.owner === "object" ? (body.owner as OwnerProof) : undefined;
        const signer = owner && typeof owner.pubkey === "string" && StrKey.isValidEd25519PublicKey(owner.pubkey) ? owner.pubkey : undefined;
        const rl = await enforceRateLimit(clientIp(request), signer, { ipPrefix: "rc:", accountPrefix: "rc:" });
        if (rl.limited) return json(429, { error: rl.reason });
        if (typeof body.id !== "string" || !/^[0-9a-f]{64}$/.test(body.id) || !owner) {
          return json(400, { error: "id and owner are required" });
        }
        if (url === "/recovery-check") {
          const checked = await checkMine(body.id, owner);
          if (!checked.ok) return json(401, { error: ACCOUNT_NOT_CONFIRMED_ERROR });
          return json(200, { mine: checked.mine });
        }
        /* Let go of a backup email (contract 2.5), so it can back up another account: a `links` proof
         * over "release:" + id. Deletes only a row bound to the signer. */
        const released = await releaseBox(body.id, owner);
        if (!released.ok) return json(401, { error: ACCOUNT_NOT_CONFIRMED_ERROR });
        if (!released.released) return json(409, { error: NOT_YOURS_ERROR, code: "not-yours" });
        return json(200, { ok: true });
      }

      /* ------------------------------------------------------------------------------
       * NAMES (@handle) + SEP-0002 federation — docs/IDENTITY_AND_ACCOUNTS.md §3.
       *
       * Every write is an Ed25519 signature from the account itself; this service issues no
       * session and holds no secret of the user's, so it can refuse a name but never move one.
       * The NETWORK is taken from this Worker's own config, never from the request — a proof
       * signed for testnet must not be replayable against the mainnet registry.
       * ---------------------------------------------------------------------------- */

      if (method === "GET" && url === "/handle") {
        /* Metered and cached (`lookupCached`): their own bucket (`lookup:`), so a name typed letter
         * by letter never spends the sender's value window, and one store read per name per window
         * on this isolate. The shape is judged before the store, as the registry itself does. */
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "lookup:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const name = normalizeHandle(new URL(request.url).searchParams.get("name"));
        const shape = validateHandleShape(name);
        if (shape.ok !== true) return json(404, { available: false, error: shape.reason });
        const answer = await lookupCached(`handle:${name}`, async (): Promise<{ status: number; body: unknown }> => {
          const found = await lookupHandle(name);
          if (found) return { status: 200, body: { name: found.name, address: found.pubkey, network: found.network } };
          // Not resolving is not the same as free: a name can be cooling down after a release, or
          // be a lookalike of one that exists. handleAvailability knows about both.
          const availability = await handleAvailability(name);
          return {
            status: 404,
            body: { available: availability.available, ...(availability.reason ? { error: availability.reason } : {}) },
          };
        });
        return json(answer.status, answer.body);
      }

      if (method === "GET" && url === "/handle-of") {
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "lookup:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const pubkey = new URL(request.url).searchParams.get("pubkey") ?? "";
        if (!StrKey.isValidEd25519PublicKey(pubkey)) return json(400, { error: "a valid pubkey is required" });
        const name = await lookupCached(`of:${pubkey}`, () => handleOf(pubkey));
        return name ? json(200, { name }) : json(404, { error: "not found" });
      }

      if (method === "POST" && url === "/handle-claim") {
        const b = (await readJson(request)) as { name?: unknown; pubkey?: unknown; ts?: unknown; nonce?: unknown; proof?: unknown };
        if (typeof b.pubkey !== "string" || !StrKey.isValidEd25519PublicKey(b.pubkey)) return json(400, { error: "pubkey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), b.pubkey, { ipPrefix: "handle:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const result = await claimHandle({
          action: "claim",
          name: String(b.name ?? ""),
          pubkey: b.pubkey,
          ts: Number(b.ts),
          nonce: String(b.nonce ?? ""),
          network: config.network,
          proof: String(b.proof ?? ""),
        });
        if (result.ok) resetLookupCache(); // the lookups on this isolate see the new name at once
        return result.ok ? json(200, result) : json(409, { error: result.reason });
      }

      if (method === "POST" && url === "/handle-release") {
        const b = (await readJson(request)) as { name?: unknown; pubkey?: unknown; ts?: unknown; nonce?: unknown; proof?: unknown };
        if (typeof b.pubkey !== "string" || !StrKey.isValidEd25519PublicKey(b.pubkey)) return json(400, { error: "pubkey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), b.pubkey, { ipPrefix: "handle:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const result = await releaseHandle({
          action: "release",
          name: String(b.name ?? ""),
          pubkey: b.pubkey,
          ts: Number(b.ts),
          nonce: String(b.nonce ?? ""),
          network: config.network,
          proof: String(b.proof ?? ""),
        });
        if (result.ok) resetLookupCache();
        return result.ok ? json(200, result) : json(409, { error: result.reason });
      }

      if (method === "GET" && url === "/federation") return await federation(request, config.network);

      /* ------------------------------------------------------------------------------
       * WAYS BACK IN — docs/IDENTITY_AND_ACCOUNTS.md §5.
       *
       * These endpoints connect an identity somebody controls (a passkey, an email address, a
       * Google/GitHub/X account) to an account, and file the account's ALREADY-ENCRYPTED box
       * under it. None of them can decrypt anything, none of them issues a session, and none of
       * them is a sign-in: what opens the money is still the password or the passkey.
       * ---------------------------------------------------------------------------- */

      /** Which connections this deployment can actually offer (an unregistered app is not offered). */
      if (method === "GET" && url === "/identity-providers") {
        return json(200, { providers: ["passkey", "email", ...availableOAuthProviders()] });
      }

      /** Begin an OAuth round trip. Returns the URL to send the browser to; state lives server-side. */
      if (method === "POST" && url === "/identity-start") {
        const b = (await readJson(request)) as { provider?: unknown; address?: unknown };
        const provider = String(b.provider ?? "");
        if (!OAUTH_PROVIDERS.includes(provider as OAuthProvider)) {
          return json(400, { error: "unknown provider" });
        }
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "idlink:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const started = await startOAuth(
          provider as OAuthProvider,
          typeof b.address === "string" ? b.address : undefined,
          config.network,
        );
        return started.ok ? json(200, { authUrl: started.authUrl }) : json(400, { error: started.reason });
      }

      /**
       * The provider redirects the browser here. The code is exchanged server-side (the client
       * secret never reaches a browser), and what goes back to the app is a one-time ticket —
       * never a provider token, which is used once here and dropped.
       */
      if (method === "GET" && url.startsWith("/oauth/") && url.endsWith("/callback")) {
        const provider = url.slice("/oauth/".length, -"/callback".length);
        /* Metered with the other identity-link routes, and both query fields are judged for shape
         * before anything is read: `state` is the store key the exchange hangs on (32 hex characters,
         * lib/identity-links.ts randomHex(16)), and a browser can be sent here with anything in it. */
        if (!OAUTH_PROVIDERS.includes(provider as OAuthProvider)) {
          return html(400, `<h2>That didn't connect</h2><p>unknown provider</p><p><a href="/">Back</a></p>`);
        }
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "idlink:" });
        if (rl.limited) return html(429, "<h2>Too many attempts</h2><p>Wait a minute and try again.</p>");
        const params = new URL(request.url).searchParams;
        const code = params.get("code") ?? "";
        const state = params.get("state") ?? "";
        if (!/^[0-9a-f]{32}$/.test(state) || code.length === 0 || code.length > 2048) {
          return html(400, `<h2>That didn't connect</h2><p>that connection did not complete</p><p><a href="/">Back</a></p>`);
        }
        const done = await finishOAuth(provider, code, state);
        if (!done.ok) {
          return html(400, `<h2>That didn't connect</h2><p>${done.reason}</p><p><a href="/">Back</a></p>`);
        }
        return new Response(null, { status: 302, headers: { location: done.redirectTo, ...corsHeaders() } });
      }

      /**
       * The four operations over a proved identity. `readProof` turns the request into an identity
       * or into nothing — and everything below refuses on nothing, so no route can be reached
       * without control of the identity it names.
       */
      if (
        method === "POST" &&
        (url === "/identity-check" || url === "/identity-attach" || url === "/identity-fetch" || url === "/identity-detach")
      ) {
        const rl = await enforceRateLimit(clientIp(request), undefined, { ipPrefix: "idlink:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const b = (await readJson(request)) as Record<string, unknown>;
        const proof = b.proof as IdentityProof | undefined;
        if (!proof || typeof proof !== "object" || typeof (proof as { kind?: unknown }).kind !== "string") {
          return json(400, { error: "proof is required" });
        }
        const resolved = await resolveProof(proof, {
          verifyEmailOtp: async (email, code) => verifyOtp(await idForEmail(email), code, clientIp(request)),
        });
        if (!resolved) return json(401, { error: "we could not confirm that is yours" });

        if (url === "/identity-check") {
          return json(200, await checkIdentity(resolved, config.network));
        }
        if (url === "/identity-fetch") {
          const found = await fetchByIdentity(resolved);
          return found ? json(200, found) : json(404, { error: "not found" });
        }
        const accountProof = b.accountProof && typeof b.accountProof === "object" ? (b.accountProof as AccountProof) : undefined;
        if (url === "/identity-detach") {
          // The identity alone (an inbox code, say) is not standing to cut a link off an account:
          // the account it leads to has to sign too, exactly as it does to attach one.
          const done = await detachIdentity(resolved, config.network, accountProof);
          if (done.ok) return json(200, done);
          return done.unauthorized ? json(401, { error: done.reason }) : json(404, { error: done.reason });
        }
        /* One email, one account, in both registries. An email that backs up one account must not
         * become a way back in to another: "find my account" and "restore my backup" would then
         * open two different keys for the same address. The inbox code was just verified above, so
         * saying the email is taken tells the caller nothing they may not know. */
        const address = String(b.address ?? "");
        if (resolved.provider === "email" && resolved.label && StrKey.isValidEd25519PublicKey(address)) {
          const row = await rowState(await idForEmail(resolved.label));
          if (row.ownerHash !== undefined && row.ownerHash !== (await ownerHashOf(address))) {
            return json(409, { error: "That email already backs up another account." });
          }
        }
        // Two different proofs, so two different keys: `proof` above is the identity's, and
        // `accountProof` is the account agreeing to be what that identity opens. attachIdentity
        // refuses without the second, so a route that never forwarded it could never attach.
        const attached = await attachIdentity(
          resolved,
          address,
          config.network,
          b.box,
          accountProof,
        );
        return attached.ok ? json(200, attached) : json(409, { error: attached.reason, conflict: attached.conflict });
      }

      /**
       * Disconnect a provider from an account, authorized by the ACCOUNT's own signature. The
       * identity-proof route above still exists for the other direction ("take my passkey off
       * whatever it opens"); this one is what a settings screen needs, because re-proving a Google
       * account just to remove it — or a passkey you have lost — is either friction or impossible.
       */
      if (method === "POST" && url === "/identity-detach-mine") {
        const b = (await readJson(request)) as {
          pubkey?: unknown;
          ts?: unknown;
          nonce?: unknown;
          proof?: unknown;
          provider?: unknown;
        };
        const pubkey = String(b.pubkey ?? "");
        const provider = String(b.provider ?? "");
        if (!StrKey.isValidEd25519PublicKey(pubkey)) return json(400, { error: "pubkey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), pubkey, { ipPrefix: "idlink:" });
        if (rl.limited) return json(429, { error: rl.reason });
        if (!PROVIDERS.includes(provider as Provider)) return json(400, { error: "unknown provider" });
        const okProof = await verifyHandleProof({
          action: "links",
          name: "",
          pubkey,
          ts: Number(b.ts),
          nonce: String(b.nonce ?? ""),
          network: config.network,
          proof: String(b.proof ?? ""),
        });
        if (okProof.ok !== true) return json(401, { error: okProof.reason });
        return json(200, await detachProviderByAccount(pubkey, config.network, provider as Provider));
      }

      /**
       * Which connections does THIS account have? Signed by the account, because a list of
       * somebody's ways back in is not public information about an address.
       */
      if (method === "POST" && url === "/identity-links") {
        const b = (await readJson(request)) as { pubkey?: unknown; ts?: unknown; nonce?: unknown; proof?: unknown };
        const pubkey = String(b.pubkey ?? "");
        if (!StrKey.isValidEd25519PublicKey(pubkey)) return json(400, { error: "pubkey must be a G... account" });
        const rl = await enforceRateLimit(clientIp(request), pubkey, { ipPrefix: "idlink:" });
        if (rl.limited) return json(429, { error: rl.reason });
        const okProof = await verifyHandleProof({
          action: "links",
          name: "",
          pubkey,
          ts: Number(b.ts),
          nonce: String(b.nonce ?? ""),
          network: config.network,
          proof: String(b.proof ?? ""),
        });
        if (okProof.ok !== true) return json(401, { error: okProof.reason });
        return json(200, { links: await listLinks(pubkey, config.network) });
      }

      return json(404, { error: "not found" });
    } catch (e) {
      if (e instanceof BodyTooLarge) return json(413, { error: "request body too large" });
      if (e instanceof BodyNotJson) return json(400, { error: "the request body must be a JSON object" });
      /* The mail routes (lib/mail-budget.ts): a spent day budget is a 429 with no mail sent, a
       * refusal from Resend a 503; both on every network, both saying only that. */
      if (isMailBudgetExceeded(e)) return json(429, MAIL_BUDGET_BODY);
      if (isMailNotSent(e)) return json(503, MAIL_UNAVAILABLE_BODY);
      /* The sponsor could not sign (a KMS outage, a disabled key): nothing was signed and nothing
       * moved. 503 with a public sentence on every network (SOW 3 D1), never the KMS detail, which
       * stays in the Worker's log. There is no fallback signer. */
      if (isSignerUnavailable(e)) {
        console.error(`[signer] ${new URL(request.url).pathname}: ${oneLogLine((e as Error).message, LOG_REASON_MAX)}`);
        return json(503, SIGNER_UNAVAILABLE_BODY);
      }
      // The reason text is genuinely useful while building against testnet — anti-drain says
      // exactly which rule rejected a transaction. On mainnet the same channel hands an attacker a
      // precise oracle (config state, Horizon internals, the sponsor's own address, which policy
      // clause tripped), so there it becomes a reference the operator can look up in the log.
      const message = (e as Error).message;
      // A refusal the caller is entitled to understand — a cap or a floor — keeps its text on
      // every network. Only the reasons that would help someone map the validator get hidden.
      if (isPublicRefusal(e)) {
        const code = (e as { code?: unknown }).code;
        return json(400, { error: message, ...(typeof code === "string" ? { code } : {}) });
      }
      /* A submission Horizon never ruled on is not a failure and must not be reported as one, on
       * any network. The mainnet redaction below used to turn it into a bare "request failed",
       * which the client could only read as "nothing moved" — and on /payout a retry on that
       * reading is a second payment to an exchange. 202 says what is true: accepted, undecided,
       * here is the hash to settle it against the ledger. The web client already treats 202 and
       * the words "submit unconfirmed" as exactly that. */
      if (e instanceof PostedBeforeError) return answerCopy(url, e.hash!);
      if (isSubmitUnconfirmed(e)) return answerUndecided((e as { hash?: string }).hash);
      /* The RPC declined to queue a relayed transaction (TRY_AGAIN_LATER): nothing is on the
       * network and the budget was given back. 503 with a public sentence, on every network: the
       * claim screen reads "shortly" as a short wait worth a retry, never as a failure. */
      if (isRelayBusy(e)) return json(503, { error: message });
      if (process.env.STELLAR_NETWORK === "mainnet") {
        const ref = crypto.randomUUID().slice(0, 8);
        /* The log keeps the reason, as ONE line: every full address in it cut to four characters,
           nothing past the first line or LOG_REASON_MAX. The refusals that could carry an address,
           a link id or an amount are trimmed where they are thrown (a simulation's event log in
           lib/soroban-relay.ts and lib/cctp-relay.ts, the payout and sweep reasons in
           lib/anti-drain.ts, Horizon's envelope in lib/stellar.ts); this is the belt behind them. */
        console.error(`[error ${ref}] ${new URL(request.url).pathname}: ${oneLogLine(message, LOG_REASON_MAX)}`);
        return json(400, { error: "request failed", ref });
      }
      return json(400, { error: message });
    }
  },

  /**
   * Cron Trigger — the watchdog (lib/watchdog.ts): sponsor float, sponsor sourcing value, and
   * escrow governance calls. Alerts land in `wrangler tail` and, with RESEND_API_KEY +
   * ALERT_NOTIFY_TO, by email. Schedule lives in wrangler.toml.
   */
  async scheduled(event: unknown, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void> {
    hydrateEnv(env);
    /* Each job has an invocation of its own, so its subrequests never share a budget with the
       watchdog's (lib/schedule.ts decides which job a trigger runs). The two sweeps can only ever
       send money home: v2 links to their senders, practice links to the practice balance. */
    const fired = event as { cron?: unknown; scheduledTime?: unknown } | null;
    const job = scheduledJob(fired?.cron, fired?.scheduledTime);
    if (job === "near-practice-sweep") {
      // Testnet's two jobs about practice money: old demo links first (about four requests), then NEAR's.
      const sweep = withSubrequestMeter(async () => {
        await runDemoSweep();
        await runPracticeSweep();
      });
      ctx.waitUntil(sweep);
      await sweep;
      return;
    }
    if (job === "return-sweep") {
      /* Under the meter, so the run stops while it still has room for what must follow (lib/subrequests.ts).
         The Worker's own mints on Base follow in the same invocation, inside what the return sweep left. */
      const sweep = withSubrequestMeter(async () => {
        await runReturnSweep();
        await runBaseMintSweepJob();
      });
      ctx.waitUntil(sweep);
      await sweep;
      flushLatencyAfter(ctx);
      return;
    }
    if (job === "expiry-keeper") {
      const keep = withSubrequestMeter(() => runExpiryKeeper());
      ctx.waitUntil(keep);
      await keep;
      flushLatencyAfter(ctx);
      return;
    }
    /* The watchdog needs the ACCOUNT, never the signer: built without a signer and without a single
       KMS call, so a KMS outage cannot stop the one stop that needs no store (lib/service.ts). This
       is the Worker's own scheduled run, the only caller that may halt and write the heartbeat:
       `runWatchdog` is read-only without both flags (lib/watchdog.ts, contract 5). The run is both
       handed to waitUntil and awaited, so it is covered by the cron's own duration either way.
       Under the meter, like the sweeps: the channel scan takes only the requests the run has left. */
    const { config } = serviceConfigFromEnv();
    const run = withSubrequestMeter(() => runWatchdog(config, config.sponsorAccountId, { autoHalt: true, heartbeat: true })).then((r) => {
      console.log(`[watchdog] checked ${r.checked.join(", ")}: ${r.alerts.length} alert(s); heartbeat ${r.lastRun}; full run ${r.lastFullRun}`);
      if (r.autoHalted) console.error("[watchdog] AUTO-HALT written: every value route answers 503 until an operator clears it");
    });
    ctx.waitUntil(run);
    await run;
  },
};

/**
 * One run of the return sweep (lib/return-sweep.ts): expired, unclaimed v2 links go back to the
 * accounts that funded them. Both networks. Skipped with no escrow configured, while the sponsor is
 * halted (the halt means this key signs nothing), and when the signer cannot be built. Never throws.
 */
async function runReturnSweep(): Promise<void> {
  try {
    const { config } = serviceConfigFromEnv();
    if (!config.lumendropContract) return;
    if (await isHalted()) {
      console.log("[return-sweep] skipped: the sponsor is halted");
      return;
    }
    const svc = await getServiceAsync();
    const run = await sweepReturns(svc.config, svc.signer, svc.channels);
    console.log(
      `[return-sweep] looked at ${run.looked}: ${run.returned} returned, ${run.unconfirmed} undecided, ${run.settled} already settled, ` +
        `${run.waiting} waiting, ${run.parked} parked${run.stopped ? `; stopped: ${run.stopped}` : ""}`,
    );
  } catch (e) {
    console.error(`[return-sweep] ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * One run of the demo-link sweep (lib/demo-sweep.ts): practice money in links nobody claimed goes
 * back to the practice account. Testnet only, with the faucet's key, and not while the sponsor is
 * halted. Never throws.
 */
async function runDemoSweep(): Promise<void> {
  try {
    const { config } = serviceConfigFromEnv();
    if (config.network !== "testnet" || !config.faucetSecret || (await isHalted())) return;
    const run = await sweepDemoLinks(horizon(config), config, signerFromSecret(config.faucetSecret));
    console.log(`[demo-sweep] looked at ${run.looked}: ${run.taken} taken back${run.hash ? ` in ${run.hash}` : ""}`);
  } catch (e) {
    console.error(`[demo-sweep] ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * One run of the Worker's own mints on Base (lib/cctp-base-mint.ts `runBaseMintSweep`): the plain
 * burns POST /cctp-burn listed, minted once Circle attests them when no claim screen stayed to poll.
 * Skipped without CCTP_BASE_MINTER_KEY, with the outbound route switched off, and while the sponsor
 * is halted (checked inside). Never throws.
 */
async function runBaseMintSweepJob(): Promise<void> {
  // Without the minter key there is nothing to do: nothing is built, read or logged.
  if (!baseMintEnabled(process.env.STELLAR_NETWORK === "mainnet" ? "mainnet" : "testnet")) return;
  try {
    const { config } = serviceConfigFromEnv();
    if (!cctpBurnEnabled(config.network)) return;
    // The live signer's key, so the mint can check whose signature a listed burn's fee bump carries, as
    // the status route does. The return sweep just before this has built the service already; while the
    // signer cannot be built nobody is named and the burn's hash decides.
    const signerKey = await getServiceAsync().then(
      (svc) => svc.signer.publicKey(),
      () => undefined,
    );
    // Iris at its pinned URL, as GET /cctp-burn/status reads it.
    const run = await runBaseMintSweep(config, signerKey ? { sponsorKeys: [signerKey] } : {});
    console.log(
      `[base-mint-sweep] looked at ${run.looked}: ${run.minted} minted, ${run.submitted} submitted, ${run.forgotten} forgotten` +
        `${run.skipped ? `; skipped: ${run.skipped}` : ""}${run.stopped ? `; stopped: ${run.stopped}` : ""}`,
    );
  } catch (e) {
    console.error(`[base-mint-sweep] ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * One run of the state-expiry keeper (lib/expiry-keeper.ts): the escrow's instance, code, USDC balance
 * entry and a pending upgrade's code are extended before they archive, inside the month's budget, or a
 * person is paged with the simulated cost. Mainnet's default budget is zero: a dry run that signs
 * nothing, and the signer is not even built until a payment is about to be made. Skipped while the
 * sponsor is halted (the halt means this key signs nothing; the watchdog still pages 21 days ahead).
 * Never throws.
 */
async function runExpiryKeeper(): Promise<void> {
  try {
    const { config } = serviceConfigFromEnv();
    if (!config.lumendropContract) return;
    if (await isHalted()) {
      console.log("[keeper] skipped: the sponsor is halted");
      return;
    }
    const outcome = await runKeeper(config, {
      signer: async () => {
        const svc = await getServiceAsync();
        return { signer: svc.signer, channels: svc.channels };
      },
    });
    console.log(`[keeper] ${describeKeeperOutcome(outcome)}`);
    const mailed = await mailEventAlerts(keeperAlerts(outcome, config.network), config.network, { holdMs: KEEPER_MAIL_HOLD_MS });
    if (mailed.length > 0) console.log(`[keeper] mailed: ${mailed.map((a) => a.title).join(", ")}`);
  } catch (e) {
    console.error(`[keeper] ${e instanceof Error ? e.message : String(e)}`);
  }
}

/**
 * One run of the sweep of expired links (every funder's, sent home with `return_expired`): testnet
 * Worker, NEAR configured with the relayer's key, sponsor not halted. Logs one line per decision
 * (lib/near-practice-sweep.ts) and never throws.
 */
async function runPracticeSweep(): Promise<void> {
  try {
    const { config } = serviceConfigFromEnv();
    if (config.network !== "testnet") return;
    const near = nearConfigFromEnv();
    if (!near.configured || !near.secret) {
      console.log(`[near-sweep] skipped: ${near.configured ? "NEAR_RELAYER_PRIVATE_KEY is not set" : near.reason}`);
      return;
    }
    if (await isHalted()) {
      console.log("[near-sweep] skipped: the sponsor is halted");
      return;
    }
    await sweepExpiredLinks({ config: near.config, secret: near.secret, rpc: nearRpc(near.config.rpcUrl) });
  } catch (e) {
    console.error(`[near-sweep] ${e instanceof Error ? e.message : String(e)}`);
  }
}

export default {
  /**
   * Every request runs under the subrequest meter (lib/subrequests.ts): each fetch it makes is
   * counted, and a relay stops polling while it still has room for what follows the poll, five
   * under the 50 a Worker invocation may make on the Free plan.
   *
   * And what a request started is finished whether or not its visitor stays. Cloudflare cancels the
   * work of a request whose connection drops. Seen on the testnet Worker on 2026-12-14: a status read
   * cut after a quarter of a second left an attested burn unminted on Base, and a sender who left two
   * seconds into a deposit had a funded link that was on no return list. `waitUntil` carries the work
   * on for up to 30 seconds after the visitor has gone
   * (developers.cloudflare.com/workers/runtime-apis/context/). What has to hold even past that is
   * written down when a transaction is sent, not when it is seen to land (`onSent`,
   * lib/soroban-relay.ts). test-cancelled-request.ts proves both in the real runtime.
   */
  async fetch(request: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    hydrateEnv(env);
    const answered = () => unlessToldBefore(request, async () => unlessPostedBefore(request, await handlers.fetch(request, env, ctx)), ctx);
    const work = withSubrequestMeter(answered).finally(() => flushLatencyAfter(ctx));
    ctx?.waitUntil?.(work.then(() => undefined, () => undefined));
    return work;
  },
  scheduled: handlers.scheduled,
};
