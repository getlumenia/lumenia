/**
 * Client-side onward-send — the second turn of the loop (Stage 5). A recipient who
 * claimed holds a sponsored 0-XLM account with USDC; to send onward they create a
 * dual-predicate Claimable Balance. Since they hold 0 XLM, the sponsor sponsors the
 * reserve (begin/end sandwich) and fee-bumps — proven by Spike #5.
 *
 * The client builds + signs the send inner tx (create + end, sender-sourced; the
 * begin op is sponsor-sourced and gets the sponsor's signature server-side), POSTs
 * it to /send-link, and builds the claim link from the returned balanceId + a fresh
 * bearer key. No seed leaves the Signer.
 *
 * Request money (REQUEST_MONEY.md §10) adds `payToAddress`: the SAME sponsored-CB
 * shape, but the unconditional claimant is the ASKER'S ADDRESS instead of a fresh
 * bearer key — so there is no link and no secret; the asker collects it on /home
 * with her own account. The /send-link policy accepts this unchanged (Spike #6).
 */
import {
  Asset,
  BASE_FEE,
  Claimant,
  Keypair,
  Operation,
  TransactionBuilder,
} from "@stellar/stellar-sdk";
import type { Signer } from "./signer";
import { failoverHorizon } from "./failover-clients";
import { loadTransfer } from "./horizon";
import { activeNetwork } from "./network";
import { claimFragment } from "./link-fragment";
import { decidesNothing } from "./sponsor-answer";
import { assertHealthMatchesPin, pinnedUsdcIssuer } from "./tx-guard";
import { SendUnconfirmedError, UnconfirmedSubmitError, isUnconfirmedSubmit, signedFacts, throwIfUnconfirmed, type SignedFacts } from "./unconfirmed";
export { SendUnconfirmedError };

const RECLAIM_AFTER_SECONDS = (7 * 24 * 60 * 60).toString(); // money comes back after 7 days

export interface SendResult {
  link: string;
  balanceId: string;
  hash: string;
}

async function postJson(url: string, body: unknown, signed?: SignedFacts): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  } catch (e) {
    /* A request carrying a signed payment that got no answer may still have been submitted: the
       connection can drop after the sponsor took it. Only the ledger can say which, so it is the
       same undecided outcome as a 202, settled by the same reads. */
    if (signed) throw new UnconfirmedSubmitError(new URL(url).pathname, "", signed);
    throw e;
  }
  const route = new URL(url).pathname;
  let text: string;
  try {
    text = await res.text();
  } catch (e) {
    /* The reply died halfway through: the same undecided outcome as one that never came. */
    if (signed) throw new UnconfirmedSubmitError(route, "", signed);
    throw e;
  }
  throwIfUnconfirmed(res.status, text, route, signed ?? null);
  /* An answer that is not the sponsor's word (lib/sponsor-answer.ts) can arrive AFTER it submitted
     the payment, so it is the ledger's to settle, like the 202, and never "nothing moved". */
  if (signed && decidesNothing(res.status, text)) throw new UnconfirmedSubmitError(route, "", signed);
  if (!res.ok) throw new Error(`${new URL(url).pathname} → ${res.status}: ${text}`);
  try {
    return JSON.parse(text) as Record<string, unknown>;
  } catch (e) {
    /* A 2xx that is not the sponsor's JSON (a proxy's page) is not its word either way. */
    if (signed) throw new UnconfirmedSubmitError(route, "", signed);
    throw e;
  }
}

/**
 * A payment that is signed and about to be posted. Keep it before the request leaves: the sponsor may
 * submit the payment and its answer never arrive, and then this is all there is to ask the ledger with.
 */
export interface PreparedPayment {
  /** the id of the claimable balance this payment creates, if it lands */
  balanceId: string;
  signed: SignedFacts;
}

/**
 * The shared sponsored-CB submit: build the begin/create/end inner tx with
 * [claimantDestination: unconditional, sender: reclaim-7d], sign, POST /send-link.
 * Exactly the shape the sponsor's send policy pins (2 claimants, unconditional +
 * sender-reclaim) — for both the bearer-link send and the pay-to-address send.
 */
async function submitSponsoredCB(opts: {
  sponsorUrl: string;
  signer: Signer;
  amount: string;
  claimantDestination: string;
  onPrepared?: (p: PreparedPayment) => void | Promise<void>;
}): Promise<{ hash: string; balanceId: string; usdcIssuer: string }> {
  const net = activeNetwork();
  const { horizonUrl: HORIZON_URL, passphrase: NETWORK } = net;
  const base = opts.sponsorUrl.replace(/\/$/, "");
  // Pinned, not reported: the sender is signing away real dollars here, so the asset is a
  // compile-time constant and /health only gets to disagree loudly.
  const health = (await (await fetch(`${base}/health`)).json()) as {
    sponsorPublicKey: string;
    usdcIssuer: string;
    usdcCode: string;
  };
  assertHealthMatchesPin(health, net.id);
  const issuer = pinnedUsdcIssuer(net.id);
  const USDC = new Asset("USDC", issuer);
  const sender = opts.signer.publicKey();

  const server = failoverHorizon(HORIZON_URL);
  const acc = await server.loadAccount(sender);
  const claimants = [
    new Claimant(opts.claimantDestination, Claimant.predicateUnconditional()),
    new Claimant(sender, Claimant.predicateNot(Claimant.predicateBeforeRelativeTime(RECLAIM_AFTER_SECONDS))),
  ];
  // The sender signs the middle and the end; the sponsor adds its own signature for the beginning.
  const inner = await opts.signer.sign(
    new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: NETWORK })
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: sender, source: health.sponsorPublicKey }))
      .addOperation(Operation.createClaimableBalance({ asset: USDC, amount: opts.amount, claimants, source: sender }))
      .addOperation(Operation.endSponsoringFutureReserves({ source: sender }))
      .setTimeout(180)
      .build(),
  );

  // Fixed by the transaction itself, so it is known before the reply (see SendUnconfirmedError).
  // Index 1 is the createClaimableBalance op, the shape the sponsor's send policy pins.
  const expectedId = inner.getClaimableBalanceId(1);
  const signed = signedFacts(inner);
  await opts.onPrepared?.({ balanceId: expectedId, signed });
  let res: { hash: string; balanceId: string };
  try {
    res = (await postJson(
      `${base}/send-link`,
      { xdr: inner.toXDR(), senderPublicKey: sender },
      signed,
    )) as { hash: string; balanceId: string };
  } catch (e) {
    if (isUnconfirmedSubmit(e)) throw new SendUnconfirmedError(e, expectedId);
    /* Refused, and then one look all the same: the browser may have sent this payment before by itself
       and kept that answer from us (lib/lumendrop.ts, postDeposit). Horizon finds it by our own hash. */
    const landed = (await loadTransfer(signed.innerHash).catch(() => null))?.successful === true;
    if (!landed) throw e;
    res = { hash: signed.innerHash, balanceId: expectedId };
  }

  return { hash: res.hash, balanceId: res.balanceId || expectedId, usdcIssuer: issuer };
}

export async function createSendLink(opts: {
  sponsorUrl: string;
  signer: Signer;
  /** amount of USDC to send (the sender's own balance) */
  amount: string;
  /** the sender's display name — shown as "<from> sent you money" on the claim page */
  from: string;
  /** origin to build the claim link against (e.g. window.location.origin) */
  webOrigin: string;
}): Promise<SendResult> {
  const bearer = Keypair.random();
  const res = await submitSponsoredCB({
    sponsorUrl: opts.sponsorUrl,
    signer: opts.signer,
    amount: opts.amount,
    claimantDestination: bearer.publicKey(),
  });

  const id = res.balanceId.slice(-8);
  // Private shape (D2): the claim page reads the amount from the ledger by `b`, so the URL carries
  // none, and the name rides behind the key in the fragment, which no request ever sends.
  const query = `b=${res.balanceId}&i=${res.usdcIssuer}`;
  const link = `${opts.webOrigin.replace(/\/$/, "")}/c/${id}?${query}#${claimFragment({ key: bearer.secret(), from: opts.from })}`;
  return { link, balanceId: res.balanceId, hash: res.hash };
}

export interface PayResult {
  balanceId: string;
  hash: string;
}

/**
 * Pay a returning asker's request straight to her ADDRESS. No bearer key, no link,
 * no secret — she collects it on /home. The payer keeps the same 7-day reclaim as
 * every send ("if it isn't collected, it comes back to you").
 */
export async function payToAddress(opts: {
  sponsorUrl: string;
  signer: Signer;
  amount: string;
  /** the asker's account address (the request link's `to` param, validated). */
  to: string;
  /** Awaited after the payment is signed and before anything is sent; if it throws, nothing is posted. */
  onPrepared?: (p: PreparedPayment) => void | Promise<void>;
}): Promise<PayResult> {
  const res = await submitSponsoredCB({
    sponsorUrl: opts.sponsorUrl,
    signer: opts.signer,
    amount: opts.amount,
    claimantDestination: opts.to,
    onPrepared: opts.onPrepared,
  });
  return { balanceId: res.balanceId, hash: res.hash };
}
