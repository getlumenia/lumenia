/**
 * Why a claim failed — in words the recipient can act on.
 *
 * The claim route used to catch every failure without binding it (`catch {}`) and render one
 * sentence: "We couldn't finish — your money is still safe. Try again." That is wrong in the most
 * common case. When a link has already been claimed there is nothing to retry and the money is not
 * "waiting" — it is already the recipient's, sitting in their account. Two different people, a
 * month apart, reported the product as broken when it had in fact already paid them.
 *
 * So: classify, then say the true thing. The kinds below are the ones a recipient can distinguish
 * by their next action — claim again, wait, or stop.
 *
 * Group links raised the stakes on the "stop" half. A pool is claimed by a room of people at once,
 * each tap mints a sponsored account before the escrow is asked, and the escrow's refusals are all
 * final - so a group claim that came back FAILED is terminal here, always, and the relayer's tokens
 * are mapped one by one so the screen can name the actual answer instead of inviting a retry.
 *
 * Robustness rule for this file: it runs inside the claim's catch block, so it must never throw.
 * Every reader is defensive and the fallback is the old retryable message, which is safe advice
 * when we genuinely do not know.
 */
import { isUnconfirmedSubmit } from "./unconfirmed";

export type ClaimErrorKind =
  /** The balance is already claimed — usually by this same person, on an earlier tap. */
  | "already-claimed"
  /* GROUP LINKS. The escrow's revert reaches us as a token from the relayer, and every one of them
     is the pool's settled answer about this claim: asking again cannot change it, and each retry
     would mint another sponsored account (about 1.5 XLM) for the same refusal. */
  /** This exact payout already holds a share - only this device has that address, so it is theirs. */
  | "already-yours"
  /** Every share has been taken. */
  | "pool-empty"
  /** The link closed. Claims are refused from the deadline on; only the sender can act now. */
  | "expired"
  /** The link and the money it points at do not match - the signature was not accepted. */
  | "link-mismatch"
  /** A group claim that reached the escrow and was refused for a reason we cannot name. */
  | "group-failed"
  /**
   * The relayer stopped watching before the ledger answered. The claim may still be landing, so
   * this is the one failure that must not offer a button: reopening the link looks at the account
   * and the link and then says what actually happened.
   */
  | "uncertain"
  /** Rate limited. Real, temporary, and retrying in a moment works. */
  | "busy"
  /**
   * The network declined to queue the transaction ("the network is busy; try again shortly"): nothing
   * moved, and a tap in a moment is the right move. Not Lumenia pausing anything.
   */
  | "network-busy"
  /**
   * A published day limit is spent ("today's sponsor fee budget is spent; try again tomorrow", the
   * day's new-account limits, the day's escrow cap): nothing moved, and nothing changes before
   * midnight UTC, so there is no button. Not "a short while".
   */
  | "day-limit"
  /**
   * THIS CONNECTION's share of the day's new accounts is spent (a venue's Wi-Fi, an office): nothing
   * moved, and the same tap works from another connection right now, so unlike "day-limit" it keeps
   * its button.
   */
  | "connection-limit"
  /** The service is deliberately paused (the operator's halt). Whether a retry is worth offering depends on how long. */
  | "paused"
  /** The device is offline or the service is unreachable. */
  | "offline"
  /** The link itself is incomplete — no bearer key or no balance id. */
  | "link-invalid"
  /** The device refused to sign what the server sent back. Nothing moved; nothing to retry. */
  | "refused"
  /** Anything we could not identify. Retryable advice, because we do not know better. */
  | "unknown";

/**
 * Does this answer rule the claim out for good? Only the escrow's own word about the link does, and it
 * comes with the claim path's look at the account it would have paid (lib/lumendrop.ts). A busy relay, a
 * limit, a pause or a dead line is about ONE post, and the browser may have sent another by itself that
 * is landing right now.
 */
export function claimRuledOut(kind: ClaimErrorKind): boolean {
  return kind === "already-claimed" || kind === "pool-empty" || kind === "expired" || kind === "link-mismatch" || kind === "group-failed" || kind === "link-invalid" || kind === "refused";
}

export interface ClaimErrorInfo {
  kind: ClaimErrorKind;
  /**
   * Short string, safe to display — our own label, or the server's own wording where that carries
   * a next step the recipient can take. Both claim screens render it. Never contains the bearer key.
   */
  detail: string;
  /** Whether tapping the button again could plausibly succeed. */
  retryable: boolean;
}

/**
 * Horizon reports operation failures inside `extras.result_codes`, and the SDK hangs that off the
 * thrown error's `response.data`. The shape varies across error classes, so rather than trusting one
 * path we flatten the whole thing to a string once and look for the codes we know. Cheap, and it
 * survives an SDK refactor that moves the field.
 */
/**
 * Strip anything that could be a bearer credential before it reaches a screen or a console.
 *
 * The unknown-cause branch renders the raw error text so a bug report can name what happened, and
 * the claim's own key is one string substitution away from any message built along that path. The
 * self-test asserts this, and it caught a real leak here before this existed: keep it.
 *
 * Two shapes matter — a raw Ed25519 secret (`S…`, 56 chars of StrKey base32) and a password-locked
 * link fragment (`p1.<seed>`). Public keys are deliberately left alone; they are public, and
 * redacting them would cost real debuggability for nothing.
 */
function redact(s: string): string {
  return s.replace(/\bS[A-Z2-7]{55}\b/g, "S…").replace(/\bp1\.[A-Za-z0-9_-]{8,}/g, "p1.…");
}

function flatten(err: unknown): string {
  const parts: string[] = [];
  // Each distinct part once. A plain Error satisfies both of the first two readers, so an
  // un-deduplicated join prints its message twice — and the message is exactly what the server
  // wrote for the recipient to read on screen, so the doubling is visible, not just untidy.
  const push = (s: string) => {
    if (!parts.includes(s)) parts.push(s);
  };
  try {
    if (err instanceof Error) push(err.message);
    const anyErr = err as { response?: { status?: number; data?: unknown }; message?: string };
    if (typeof anyErr?.message === "string") push(anyErr.message);
    if (anyErr?.response?.status) push(`status:${anyErr.response.status}`);
    if (anyErr?.response?.data !== undefined) push(JSON.stringify(anyErr.response.data));
    if (parts.length === 0) push(String(err));
  } catch {
    /* a value that resists both String() and JSON — fall through to whatever we collected */
  }
  return redact(parts.join(" ")).slice(0, 2000);
}

/**
 * The server's own words for a refusal, when they carry a next step.
 *
 * The sponsor writes its cap and budget refusals for the person who hits them — they name the
 * limit and say when to come back — and marks them so they survive the redaction that collapses
 * every other reason to a reference (apps/sponsor/src/lib/caps.ts). Replacing one with a fixed
 * label discards the only part a recipient can act on: "paused for today … try again tomorrow"
 * and "paused right now; try again shortly" are hours apart and this screen showed both as a
 * short wait.
 *
 * Only a sentence that tells the recipient what to do next is forwarded — the class the sponsor
 * writes deliberately. An operator-facing string ("sponsor temporarily halted") is not one, and
 * stays behind our own label rather than reaching a money screen.
 *
 * Two wire shapes arrive here: lib/sponsor.ts formats a non-2xx as "/path → 400: <body>", while
 * lib/lumendrop.ts rethrows the body's `error` field on its own. The blob is already redacted.
 */
function actionableRefusal(blob: string): string | null {
  const wrapped = blob.match(/"error"\s*:\s*"((?:[^"\\]|\\.)*)"/);
  const sentence = (wrapped ? wrapped[1]!.replace(/\\(.)/g, "$1") : blob).trim();
  if (!/try again/i.test(sentence)) return null;
  // A refusal written to be read is one sentence long; anything longer is some other error that
  // happens to contain the phrase, and belongs in the fallback.
  return sentence.length <= 160 ? sentence : null;
}

/** HTTP status, from either our own `postJson` message ("/feebump → 429: …") or an SDK error. */
function statusOf(blob: string): number | null {
  const arrow = blob.match(/→\s*(\d{3})/);
  if (arrow) return Number(arrow[1]);
  const tagged = blob.match(/status:(\d{3})/);
  if (tagged) return Number(tagged[1]);
  return null;
}

export function classifyClaimError(err: unknown): ClaimErrorInfo {
  /* A Horizon route's 202 (/feebump, /sweep, ...), as lib/sponsor.ts and lib/claim.ts now throw it
     (lib/unconfirmed.ts): the claim is on the network and undecided. By the type first, so no
     message wording can move it; the words "submit unconfirmed" below catch every other shape. */
  if (isUnconfirmedSubmit(err)) {
    return {
      kind: "uncertain",
      detail: "the network hasn't confirmed this yet - open the link again in a moment to check",
      retryable: false,
    };
  }
  const blob = flatten(err);
  const status = statusOf(blob);

  // Explicitly thrown by the claim button before any network call.
  if (/missing key|missing balance/i.test(blob)) {
    return { kind: "link-invalid", detail: blob.slice(0, 120), retryable: false };
  }

  /* A tx-guard refusal (or the /health canary). It carries no HTTP status and no result code, so
   * without this it landed in "unknown" — which offers a retry that refuses identically forever.
   * The one phrase both refusals end on is the marker; keep it in step with lib/tx-guard.ts. */
  if (/nothing was signed/i.test(blob)) {
    return { kind: "refused", detail: "the server's answer did not match what this app asked for", retryable: false };
  }

  /* A ONE-TO-ONE claim LumenDrop 0.4.0 refused at the link's expiry (the relayer's `link-expired`,
   * apps/sponsor/src/lib/soroban-relay.ts): the money is going back to its sender by itself, and
   * asking again cannot change that. Terminal, like every pool refusal below. */
  if (/\blink-expired\b/i.test(blob)) {
    return { kind: "expired", detail: "this link expired, so it can't be claimed any more", retryable: false };
  }

  /* A GROUP claim the escrow refused (the relayer's tokens - apps/sponsor/src/lib/soroban-relay.ts).
   *
   * The blanket rule first, because it is the part that matters: a group claim that reached the
   * escrow and came back FAILED is TERMINAL. Before this, every one of these landed in the fallback
   * as `unknown`, retryable TRUE - which on a pool is not a wasted tap but a queue of students each
   * burning a fresh sponsored account to be told the same thing, while the person on stage taps
   * again. The sub-tokens then say WHICH answer it was, because "every share has been taken" and
   * "your share is already in your account" send someone to completely different next steps.
   *
   * Matched by token, not by prefix: the relayer may send a bare token or a `group-claim-failed:`
   * one, and a token missed here would fall through to a retry loop. */
  if (/group-claim-failed|already-claimed-this|drop-empty|bad-link-key/i.test(blob)) {
    if (/already-claimed-this/i.test(blob)) {
      return { kind: "already-yours", detail: "your share is already in your account on this phone", retryable: false };
    }
    if (/drop-empty/i.test(blob)) {
      return { kind: "pool-empty", detail: "every share on this link has been taken", retryable: false };
    }
    if (/\bexpired\b/i.test(blob)) {
      return { kind: "expired", detail: "this link closed, so it can't pay out any more", retryable: false };
    }
    if (/bad-link-key/i.test(blob)) {
      return { kind: "link-mismatch", detail: "this link doesn't match the money it points at", retryable: false };
    }
    return { kind: "group-failed", detail: "the link refused this claim", retryable: false };
  }

  /* The relayer polls for about a minute; a transaction that is still in the queue after that comes
   * back NOT_FOUND. It is NOT a refusal and it is NOT a success - the claim may be landing right
   * now. "Try again" is the wrong advice for it: on a pool the same tap used to present a brand new
   * payout address, which the contract's per-payout dedupe cannot recognise, and the pool paid one
   * person twice. Reopening the link is the honest next step, because that path reads the account
   * and the escrow before it says anything (lib/lumendrop.ts::readClaimProgress). */
  /* The same answer now arrives as a 202 from every relay (`{hash, confirmed:false}`, or the
   * Horizon routes' `{error:"submit unconfirmed", hash}`), which survives the mainnet redaction
   * because a returned 202 is not a thrown error (SOW 2, D3 item g). */
  if (/v2-claim tx NOT_FOUND|submit unconfirmed|"confirmed"\s*:\s*false|\u2192\s*202\b|status:202/i.test(blob)) {
    return {
      kind: "uncertain",
      detail: "the network hasn't confirmed this yet - open the link again in a moment to check",
      retryable: false,
    };
  }

  /* Already claimed, seen from either end of runClaim:
   *   - `op_already_exists` — createAccount for an account that exists, i.e. this key claimed before
   *   - `op_does_not_exist` / CLAIMABLE_BALANCE_DOES_NOT_EXIST — the balance is gone, i.e. claimed
   * Both mean the same thing to the recipient: the money already moved.
   *
   * `op_no_trust` does NOT belong here, though it sat here for a while: it means the destination
   * has no USDC trustline yet, and telling someone they already have money they do not is the one
   * thing this screen must never do. It falls through to the retryable fallback, which is true —
   * a retry re-opens the missing trustline. */
  if (/op_already_exists|op_does_not_exist|CLAIMABLE_BALANCE_DOES_NOT_EXIST/i.test(blob)) {
    return { kind: "already-claimed", detail: "balance already claimed", retryable: false };
  }

  if (status === 429 || /rate limit|too many/i.test(blob)) {
    return { kind: "busy", detail: "rate limited", retryable: true };
  }

  /* Three waits that used to share one kind, and one sentence: "We've paused claiming for a short
   * while". A recipient blocked by the spent fee budget was told it was a short pause while the
   * detail line said "try again tomorrow", and a congested network read as Lumenia pausing. Each is
   * now its own kind, told apart by the sponsor's own sentence (apps/sponsor/src/lib/caps.ts,
   * soroban-relay.ts), the only thing that knows which wait this is.
   *
   * THE NETWORK IS BUSY (the relay's 503 when the RPC declined to queue, or the sponsor's look at a
   * new account that nobody answered in time): nothing moved, retry soon. */
  if (/network is busy|could not check whether G/i.test(blob)) {
    return { kind: "network-busy", detail: "the network is busy right now", retryable: true };
  }

  /* THIS CONNECTION'S SHARE of the day's new accounts. The sponsor counts them per address as well as
   * in total (apps/sponsor/src/lib/caps.ts), so a full room behind one Wi-Fi meets this one long
   * before anybody meets the total. Read before the day limits, whose words it also carries. */
  if (/new accounts from this connection are paused/i.test(blob)) {
    return { kind: "connection-limit", detail: actionableRefusal(blob) ?? "this connection's limit for today is reached", retryable: true };
  }

  /* A DAY LIMIT (the fee budget, the day's new-account limits, the day's escrow cap): a published
   * rule in the sponsor's own words, forwarded as the detail, and nothing changes until midnight
   * UTC, so no button. Matched on the sentence, whatever the status: these arrive as 400s. */
  if (/try again tomorrow|budget is spent|paused for today/i.test(blob)) {
    return { kind: "day-limit", detail: actionableRefusal(blob) ?? "today's limit is reached", retryable: false };
  }

  /* What is left: an operator halt (indefinite) and a counter the sponsor could not read. Only a
   * sentence that says "shortly" is worth a button - the screens hide the retry when `retryable`
   * is false, and on the claim route a reload is no substitute, because the bearer key was
   * stripped from the address.
   *
   * In the SPONSOR's words only. An answer with a status and no `error` is a page of the platform's
   * or Horizon's own ("Service Unavailable"): nobody paused anything, and a tap in a moment works, so
   * it falls through to the retryable answer below. */
  const sponsorSaid = status === null || /"error"\s*:\s*"/.test(blob);
  if (sponsorSaid && (status === 503 || /halt|paused|unavailable/i.test(blob))) {
    const said = actionableRefusal(blob);
    return {
      kind: "paused",
      detail: said ?? "service paused",
      retryable: said !== null && /\bshortly\b|\bin a moment\b/i.test(said),
    };
  }

  // A fetch that never reached a server throws a TypeError with no status.
  if (status === null && /failed to fetch|networkerror|load failed|timeout|aborted/i.test(blob)) {
    return { kind: "offline", detail: "could not reach the service", retryable: true };
  }

  return { kind: "unknown", detail: (status ? `${status} ` : "") + blob.slice(0, 120), retryable: true };
}
