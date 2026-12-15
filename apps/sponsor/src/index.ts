/**
 * Sponsor HTTP service (Instawards SOW, D1).
 *
 * A standalone Node service holding the hot sponsor key — its own env/IAM
 * boundary, deliberately NOT a Next API route. Endpoints:
 *
 *   GET  /health          → liveness + public sponsor identity (no secrets)
 *   POST /create-account  → sponsored 0-XLM account + USDC trustline (sponsor-signed XDR)
 *   POST /feebump         → validate (anti-drain CLAIM policy) + fee-bump + submit the claim
 *   POST /send-link       → validate (anti-drain SEND policy) + sponsor-sign + fee-bump the onward CB
 *   POST /payout          → validate (anti-drain PAYOUT policy) + fee-bump a plain USDC payment out (memo intact)
 *   POST /sweep           → validate (anti-drain SWEEP policy) + fee-bump: consolidate a per-link account into home
 *   POST /v2-claim        → relay a v2 (Soroban LumenDrop) claim: submit + pay the Soroban fee (walletless/gasless)
 *   POST /v2-deposit      → relay a v2 deposit: fee-bump the sender-signed deposit so a 0-XLM sender pays no gas
 *   POST /faucet          → dispense test-USDC (separate faucet key; recipient must already hold the trustline)
 *   POST /demo-link       → faucet mints a real demo Claimable Balance + returns the bearer secret
 *   POST /waitlist        → store a notify-me email (isolated, never joined to a pubkey)
 *   POST /feedback        → store a "report a problem" entry (isolated, never joined to a pubkey)
 *   POST /events          → allowlisted funnel beacon (no PII; always 200)
 *   POST /recovery-otp    → email a single-use code proving control of the box's email
 *   POST /recovery        → store a ciphertext-only recovery box (OTP-gated; isolated; signs nothing)
 *   POST /recovery-fetch  → fetch a ciphertext-only recovery box (OTP-gated)
 *   POST /recovery-check  → does this email back up the account that signs? (no code; the account's proof)
 *   POST /recovery-release → the account lets go of its backup email (the account's proof)
 *   POST /recovery-alias-fetch → fetch a box by its PRF-derived id (find-my-account; no OTP, separate namespace)
 *
 * The request handlers live in lib/* and are platform-agnostic, so the same core
 * runs behind this node:http server (local dev + CLI) and behind a Vercel function
 * adapter (api/*) when deployed. Per-IP + per-account rate limiting and the fee cap
 * are enforced on both paths (lib/rate-limit.ts); durable cross-instance limiting is
 * already live (checkRateLimitDurable → Upstash/KV, degrades to in-memory on error).
 */
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { getService, enforceRateLimit } from "./lib/service.js";
import { isHalted } from "./lib/kill-switch.js";
import { createAccountHandler } from "./lib/create-account.js";
import { feebumpHandler } from "./lib/feebump.js";
import { sendLinkHandler } from "./lib/send.js";
import { payoutHandler } from "./lib/payout.js";
import { sweepHandler } from "./lib/sweep.js";
import { relayClaimHandler, relayDepositHandler, relayReclaimHandler, isRelayBusy } from "./lib/soroban-relay.js";
import { isSubmitUnconfirmed } from "./lib/stellar.js";
import { isPublicRefusal } from "./lib/caps.js";
import { faucetHandler } from "./lib/faucet.js";
import { demoLinkHandler } from "./lib/demo-link.js";
import { saveContact } from "./lib/waitlist.js";
import { saveFeedback } from "./lib/feedback.js";
import { handleEvent } from "./lib/events.js";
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
  ACCOUNT_NOT_CONFIRMED_ERROR,
  NOT_YOURS_ERROR,
  type OwnerProof,
} from "./lib/recovery-store.js";
import { requestOtp, verifyOtpDetailed, isOtpBudgetExceeded, OTP_BUDGET_BODY } from "./lib/recovery-otp.js";

const { config, signer, faucet, server, channels } = getService();
const allowedOrigin = process.env.ALLOWED_ORIGIN ?? "*";

/* ------------------------------- helpers ---------------------------------- */
function send(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": allowedOrigin,
    "access-control-allow-methods": "GET,POST,OPTIONS",
    "access-control-allow-headers": "content-type",
  });
  res.end(json);
}

async function readJson(req: IncomingMessage, limitBytes = 4096): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > limitBytes) throw new Error("request body too large");
    chunks.push(chunk as Buffer);
  }
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

function clientIp(req: IncomingMessage): string {
  const fwd = req.headers["x-forwarded-for"];
  if (typeof fwd === "string" && fwd.length > 0) return fwd.split(",")[0]!.trim();
  return req.socket.remoteAddress ?? "unknown";
}

/* -------------------------------- router ---------------------------------- */
const httpServer = createServer(async (req, res) => {
  const method = req.method ?? "GET";
  const url = (req.url ?? "/").split("?")[0];

  if (method === "OPTIONS") return send(res, 204, {});

  if (method === "GET" && url === "/health") {
    return send(res, 200, {
      ok: true,
      service: "lumenia-sponsor",
      network: config.network,
      sponsorPublicKey: config.sponsorAccountId,
      usdcCode: config.usdc.getCode(),
      usdcIssuer: config.usdc.getIssuer(),
    });
  }

  // Kill-switch parity with the Worker: one flip halts every value-moving route.
  const VALUE_ROUTES = new Set([
    "/create-account", "/feebump", "/send-link", "/payout", "/sweep",
    "/v2-claim", "/v2-deposit", "/v2-reclaim", "/faucet", "/demo-link",
  ]);
  if (method === "POST" && VALUE_ROUTES.has(url) && (await isHalted())) {
    return send(res, 503, { error: "sponsor temporarily halted" });
  }

  try {
    if (method === "POST" && url === "/create-account") {
      const body = (await readJson(req)) as { recipientPublicKey?: string };
      if (!body.recipientPublicKey) return send(res, 400, { error: "recipientPublicKey is required" });
      const rl = await enforceRateLimit(clientIp(req), body.recipientPublicKey);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await createAccountHandler(
        server,
        config,
        signer,
        { recipientPublicKey: body.recipientPublicKey },
        channels,
      );
      return send(res, 200, result);
    }

    if (method === "POST" && url === "/feebump") {
      const body = (await readJson(req)) as { xdr?: string; recipientPublicKey?: string; balanceId?: string };
      if (!body.xdr || !body.recipientPublicKey || !body.balanceId) {
        return send(res, 400, { error: "xdr, recipientPublicKey and balanceId are required" });
      }
      const rl = await enforceRateLimit(clientIp(req), body.recipientPublicKey);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await feebumpHandler(server, config, signer, {
        xdr: body.xdr,
        recipientPublicKey: body.recipientPublicKey,
        balanceId: body.balanceId,
      });
      return send(res, 200, result);
    }

    if (method === "POST" && url === "/send-link") {
      const body = (await readJson(req)) as { xdr?: string; senderPublicKey?: string };
      if (!body.xdr || !body.senderPublicKey) {
        return send(res, 400, { error: "xdr and senderPublicKey are required" });
      }
      const rl = await enforceRateLimit(clientIp(req), body.senderPublicKey);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await sendLinkHandler(server, config, signer, {
        xdr: body.xdr,
        senderPublicKey: body.senderPublicKey,
      });
      return send(res, 200, result);
    }

    if (method === "POST" && url === "/payout") {
      const body = (await readJson(req)) as {
        xdr?: string;
        senderPublicKey?: string;
        destination?: string;
        amount?: string;
      };
      if (!body.xdr || !body.senderPublicKey || !body.destination || !body.amount) {
        return send(res, 400, { error: "xdr, senderPublicKey, destination and amount are required" });
      }
      const rl = await enforceRateLimit(clientIp(req), body.senderPublicKey);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await payoutHandler(server, config, signer, {
        xdr: body.xdr,
        senderPublicKey: body.senderPublicKey,
        destination: body.destination,
        amount: body.amount,
      });
      return send(res, 200, result);
    }

    if (method === "POST" && url === "/sweep") {
      const body = (await readJson(req)) as {
        xdr?: string;
        throwawayPublicKey?: string;
        homePublicKey?: string;
        balanceId?: string;
        amount?: string;
      };
      if (!body.xdr || !body.throwawayPublicKey || !body.homePublicKey || !body.amount) {
        return send(res, 400, {
          error: "xdr, throwawayPublicKey, homePublicKey and amount are required (balanceId optional)",
        });
      }
      const rl = await enforceRateLimit(clientIp(req), body.throwawayPublicKey);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await sweepHandler(server, config, signer, {
        xdr: body.xdr,
        throwawayPublicKey: body.throwawayPublicKey,
        homePublicKey: body.homePublicKey,
        balanceId: body.balanceId,
        amount: body.amount,
      });
      return send(res, 200, result);
    }

    if (method === "POST" && url === "/v2-claim") {
      const body = (await readJson(req)) as { method?: string; linkHex?: string; payout?: string; sigHex?: string; contract?: string };
      if (!body.method || !body.linkHex || !body.payout || !body.sigHex) {
        return send(res, 400, { error: "method, linkHex, payout and sigHex are required" });
      }
      const rl = await enforceRateLimit(clientIp(req), body.payout);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await relayClaimHandler(
        config,
        signer,
        {
          method: body.method,
          linkHex: body.linkHex,
          payout: body.payout,
          sigHex: body.sigHex,
          contract: body.contract, // optional: a superseded escrow, for links minted pre-upgrade
        },
        channels,
      );
      // Same answers as the Worker (src/worker.ts): an accepted but unobserved claim is a 202.
      return send(res, result.confirmed === false ? 202 : 200, result);
    }

    if (method === "POST" && url === "/v2-deposit") {
      const body = (await readJson(req)) as { xdr?: string; senderPublicKey?: string };
      if (!body.xdr || !body.senderPublicKey) return send(res, 400, { error: "xdr and senderPublicKey are required" });
      const rl = await enforceRateLimit(clientIp(req), body.senderPublicKey);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await relayDepositHandler(config, signer, { xdr: body.xdr, senderPublicKey: body.senderPublicKey });
      return send(res, result.confirmed === false ? 202 : 200, result);
    }

    if (method === "POST" && url === "/v2-reclaim") {
      const body = (await readJson(req)) as { xdr?: string; senderPublicKey?: string };
      if (!body.xdr || !body.senderPublicKey) return send(res, 400, { error: "xdr and senderPublicKey are required" });
      const rl = await enforceRateLimit(clientIp(req), body.senderPublicKey);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await relayReclaimHandler(config, signer, { xdr: body.xdr, senderPublicKey: body.senderPublicKey });
      return send(res, result.confirmed === false ? 202 : 200, result);
    }

    if (method === "POST" && url === "/faucet") {
      if (!faucet) return send(res, 503, { error: "faucet not configured" });
      const body = (await readJson(req)) as { recipientPublicKey?: string };
      if (!body.recipientPublicKey) return send(res, 400, { error: "recipientPublicKey is required" });
      const rl = await enforceRateLimit(clientIp(req), body.recipientPublicKey);
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await faucetHandler(server, config, faucet, { recipientPublicKey: body.recipientPublicKey, caller: clientIp(req) });
      return send(res, 200, result);
    }

    if (method === "POST" && url === "/demo-link") {
      if (!faucet) return send(res, 503, { error: "demo not configured" });
      const rl = await enforceRateLimit(clientIp(req), undefined, { ipPrefix: "demo:" });
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const result = await demoLinkHandler(server, config, faucet);
      return send(res, 200, result);
    }

    if (method === "POST" && url === "/waitlist") {
      const rl = await enforceRateLimit(clientIp(req), undefined, { ipPrefix: "wl:" });
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const body = (await readJson(req)) as { list?: string; email?: string };
      if (!body.list || !body.email) return send(res, 400, { error: "list and email are required" });
      const saved = await saveContact(body.list, body.email);
      return saved.ok ? send(res, 200, { ok: true }) : send(res, 503, { error: saved.reason });
    }

    if (method === "POST" && url === "/feedback") {
      // Its OWN limiter bucket ("fb:" prefix): the dialog mounts on error states whose
      // plausible cause IS the shared per-IP window — the problem-report channel must
      // not be closed by the very throttling being reported. Spam here also cannot
      // consume the money-path window.
      const rl = await enforceRateLimit(clientIp(req), undefined, { ipPrefix: "fb:" });
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const body = (await readJson(req)) as { category?: string; message?: string; contact?: string };
      await saveFeedback(body);
      return send(res, 200, { ok: true });
    }

    if (method === "POST" && url === "/events") {
      const rl = await enforceRateLimit(clientIp(req));
      if (rl.limited) return send(res, 429, { error: rl.reason });
      try {
        handleEvent((await readJson(req)) as { event?: string; cid?: string });
      } catch {
        /* ignore an unknown/bad event — the beacon is fire-and-forget */
      }
      return send(res, 200, { ok: true });
    }

    if (method === "POST" && url === "/recovery-otp") {
      // Email a single-use code (proves control of the email that keys the box).
      const rl = await enforceRateLimit(clientIp(req), undefined, { ipPrefix: "rec:" });
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const body = (await readJson(req)) as { email?: unknown; purpose?: unknown };
      try {
        await requestOtp(body.email, body.purpose === "pilot" ? "pilot" : "recovery", clientIp(req));
      } catch (e) {
        if (isOtpBudgetExceeded(e)) return send(res, 429, OTP_BUDGET_BODY);
        throw e;
      }
      return send(res, 200, { ok: true });
    }

    if (method === "POST" && url === "/recovery") {
      // Store a ciphertext-only box AFTER verifying the emailed code (or a ticket a 409 handed out),
      // exactly as the Worker does (worker.ts /recovery). Its OWN limiter bucket ("rec:"); signs
      // nothing and touches no anti-drain policy.
      const rl = await enforceRateLimit(clientIp(req), undefined, { ipPrefix: "rec:" });
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const body = (await readJson(req)) as {
        id?: unknown; box?: unknown; code?: unknown; ticket?: unknown; owner?: unknown; replace?: unknown;
        aliasId?: unknown; aliasProof?: unknown;
      };
      const present = (v: unknown) => v !== undefined && v !== null && v !== "";
      if (present(body.code) === present(body.ticket)) return send(res, 401, { error: "invalid or expired code" });
      if (present(body.ticket)) {
        if (!(await consumeRecoveryTicket(body.ticket, body.id))) return send(res, 401, { error: "invalid or expired code" });
      } else {
        const verdict = await verifyOtpDetailed(body.id, body.code, clientIp(req));
        if (verdict === "budget") return send(res, 429, OTP_BUDGET_BODY);
        if (verdict !== "ok") return send(res, 401, { error: "invalid or expired code" });
      }
      // Optional PRF alias behind the SAME verified code, checked before the email row is touched.
      // aliasId === id is refused: it would drop an email-derived (low-entropy) id into the
      // namespace whose fetch has no OTP. The code proves control of `id` alone, so the alias write
      // carries its own ownership proof.
      if (body.aliasId !== undefined) {
        if (body.aliasId === body.id) return send(res, 400, { error: "aliasId must differ from id" });
        await assertAliasWritable(body.aliasId, body.aliasProof);
      }
      let bound: boolean;
      try {
        const owner = body.owner && typeof body.owner === "object" ? (body.owner as OwnerProof) : undefined;
        ({ bound } = await putBox(body.id, body.box, owner, { replace: body.replace === true }));
      } catch (e) {
        if (e instanceof BackupConflict) {
          // A fresh ticket only for a write a CODE let in, as on the Worker: a ticket never renews itself.
          const ticket = e.unbound && !present(body.ticket) ? await mintRecoveryTicket(body.id) : undefined;
          return send(res, 409, { error: e.message, code: "email-taken", unbound: e.unbound, box: e.box, ...(ticket ? { ticket } : {}) });
        }
        throw e;
      }
      if (body.aliasId !== undefined) await putAliasBox(body.aliasId, body.box, body.aliasProof);
      return send(res, 200, { ok: true, bound });
    }

    // Find-my-account: fetch by PRF-derived alias id. Never OTP-gated; reads ONLY the alias
    // namespace. See lib/recovery-store.ts for why the separation IS the security control.
    if (method === "POST" && url === "/recovery-alias-fetch") {
      const body = (await readJson(req)) as { id?: unknown };
      const rl = await enforceRateLimit(clientIp(req), typeof body.id === "string" ? body.id : undefined, { ipPrefix: "recpk:" });
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const box = await getAliasBox(body.id);
      if (!box) return send(res, 404, { error: "not found" });
      return send(res, 200, { box });
    }

    if (method === "POST" && url === "/recovery-fetch") {
      const rl = await enforceRateLimit(clientIp(req), undefined, { ipPrefix: "rec:" });
      if (rl.limited) return send(res, 429, { error: rl.reason });
      const body = (await readJson(req)) as { id?: unknown; code?: unknown };
      const verdict = await verifyOtpDetailed(body.id, body.code, clientIp(req));
      if (verdict === "budget") return send(res, 429, OTP_BUDGET_BODY);
      if (verdict !== "ok") return send(res, 401, { error: "invalid or expired code" });
      const found = await getBoxState(body.id);
      if (!found) return send(res, 404, { error: "not found" });
      const ticket = found.bound ? undefined : await mintRecoveryTicket(body.id);
      return send(res, 200, { box: found.box, bound: found.bound, ...(ticket ? { ticket } : {}) });
    }

    // The account's own questions about its backup email, exactly as the Worker answers them
    // (worker.ts /recovery-check and /recovery-release): no code, a `links` proof instead.
    if (method === "POST" && (url === "/recovery-check" || url === "/recovery-release")) {
      const body = (await readJson(req)) as { id?: unknown; owner?: unknown };
      const owner = body.owner && typeof body.owner === "object" ? (body.owner as OwnerProof) : undefined;
      const signer = typeof owner?.pubkey === "string" ? owner.pubkey : undefined;
      const rl = await enforceRateLimit(clientIp(req), signer, { ipPrefix: "rc:", accountPrefix: "rc:" });
      if (rl.limited) return send(res, 429, { error: rl.reason });
      if (typeof body.id !== "string" || !/^[0-9a-f]{64}$/.test(body.id) || !owner) {
        return send(res, 400, { error: "id and owner are required" });
      }
      if (url === "/recovery-check") {
        const checked = await checkMine(body.id, owner);
        if (!checked.ok) return send(res, 401, { error: ACCOUNT_NOT_CONFIRMED_ERROR });
        return send(res, 200, { mine: checked.mine });
      }
      const released = await releaseBox(body.id, owner);
      if (!released.ok) return send(res, 401, { error: ACCOUNT_NOT_CONFIRMED_ERROR });
      if (!released.released) return send(res, 409, { error: NOT_YOURS_ERROR, code: "not-yours" });
      return send(res, 200, { ok: true });
    }

    return send(res, 404, { error: "not found" });
  } catch (e) {
    /* The Worker's answers, so a local or integration run sees what production sends (SOW 2 D3
     * item g): an undecided submission is a 202 with its hash (it may still land), and an RPC that
     * declined to queue is a 503 (nothing moved, retry shortly). Everything else stays a 400. */
    if (isSubmitUnconfirmed(e)) {
      return send(res, 202, { error: "submit unconfirmed", hash: (e as { hash?: string }).hash });
    }
    if (isRelayBusy(e)) return send(res, 503, { error: (e as Error).message });
    // A refusal that names a reason a client branches on (owner-required) keeps it, as on the Worker.
    const code = isPublicRefusal(e) ? (e as { code?: unknown }).code : undefined;
    return send(res, 400, { error: (e as Error).message, ...(typeof code === "string" ? { code } : {}) });
  }
});

httpServer.listen(config.port, () => {
  console.log(`lumenia-sponsor listening on :${config.port} (${config.network}, sponsor ${config.sponsorAccountId}, signer ${signer.publicKey()})`);
});
