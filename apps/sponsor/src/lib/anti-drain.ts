/**
 * Anti-drain validator — the sponsor's server-side gate, run BEFORE it fee-bumps
 * a client-supplied tx. It lives inside apps/sponsor (not packages/shared) because
 * it is a SPONSOR concern — the web builds the inner tx, only the sponsor validates
 * it — and because the deployed function must bundle it from within its own dir.
 *
 * Not a denylist but an ALLOWLIST: a single unknown op — or an allowed op with an
 * unexpected parameter — = REJECT. This is the sponsor's only defense against
 * draining its reserve + fee. Stellar isolates the *fee* (via fee-bump); we isolate
 * the *reserve* and any value movement. Op-type allowlisting alone is NOT enough:
 * `createAccount(startingBalance > 0)`, `changeTrust` sourced by the sponsor, or a
 * `payment` to an arbitrary destination all drain the sponsor while passing a
 * type-only check. So we validate every op's SOURCE and its sensitive PARAMETERS.
 *
 * Covered by the full test-antidrain.ts suite — the same file that tests the deployed gate.
 * Includes an exact op-SEQUENCE matcher (defense-in-depth) + a GOLDEN-policy snapshot
 * that fails CI if any allowlist silently widens.
 */
import { StrKey } from "@stellar/stellar-sdk";
import type { Asset, Transaction, xdr } from "@stellar/stellar-sdk";

/**
 * The longest reclaim window a sponsored send may carry, in seconds: the 7 days the product builds
 * (apps/web/lib/send.ts, RECLAIM_AFTER_SECONDS; the extension sends through the same module).
 *
 * The /send-link policy pins the claimant SHAPE, not only the count: the recipient claimant is
 * unconditional and the sender claimant carries `not(beforeRelativeTime(<= this))`. Before the
 * shape was pinned a sender could name ITS OWN key as the unconditional claimant and put a
 * far-future predicate on the other, so the sponsor's reserve (about 1 XLM per balance) stayed
 * locked until the sender chose to act, for the price of the $0.01 minimum the sender gets back.
 * A shorter window than the product's is still the product's shape; a longer one, an absolute
 * time, or any other predicate on the sender is not.
 */
export const SEND_RECLAIM_AFTER_MAX_SECONDS = 7 * 24 * 60 * 60;

/** The XDR arm name of a parsed claim predicate, or "" for anything that is not one. */
function predicateName(p: unknown): string {
  return (p as { switch?(): { name: string } } | undefined)?.switch?.().name ?? "";
}

/** `not(beforeRelativeTime(seconds))` with 0 < seconds <= max: the sender's reclaim-after shape. */
function isReclaimAfterPredicate(p: unknown, maxSeconds: number): boolean {
  if (predicateName(p) !== "claimPredicateNot") return false;
  const inner = (p as xdr.ClaimPredicate).notPredicate();
  if (!inner || inner.switch().name !== "claimPredicateBeforeRelativeTime") return false;
  const seconds = BigInt(inner.relBefore().toString());
  return seconds > 0n && seconds <= BigInt(maxSeconds);
}

export const ALLOWED_INNER_OP_TYPES = new Set<string>([
  "beginSponsoringFutureReserves",
  "createAccount",
  "changeTrust",
  "endSponsoringFutureReserves",
  "claimClaimableBalance",
  "payment", // only to allow-listed destinations, never sourced by the sponsor
]);

/** Ops the sponsor account is allowed to be the op-source of. Any other
 *  sponsor-sourced op is a drain attempt. */
const SPONSOR_SOURCEABLE_OPS = new Set<string>([
  "beginSponsoringFutureReserves",
  "createAccount",
]);

/**
 * The tight op allowlist for the /send path (a 0-XLM sender creates a dual-predicate
 * Claimable Balance; the sponsor sponsors the reserve + fee-bumps). Kept SEPARATE
 * from the claim allowlist so /feebump can NEVER accept a createClaimableBalance —
 * the send has its own endpoint + policy. `createClaimableBalance` is deliberately
 * NOT in SPONSOR_SOURCEABLE_OPS, so the generic source check forces it to be
 * sender-sourced (a sponsor-sourced CB would spend the sponsor's own USDC).
 */
export const ALLOWED_SEND_OP_TYPES = new Set<string>([
  "beginSponsoringFutureReserves",
  "createClaimableBalance",
  "endSponsoringFutureReserves",
]);

/**
 * The address the sponsor SIGNS with, when it is not the sponsor account itself: since SOW 2 D3
 * item h the signer can be a KMS key added to the account as a signer (lib/kms-signer.ts). That key
 * is also its OWN address's master key, so a sponsor signature over a transaction that has an
 * operation sourced by that address authorizes the operation too. A review showed what that buys
 * once the key is public (on /health and in the account's signer list): a /send-link naming the
 * KMS address as sender moved any USDC held there, and a /create-account naming it opened an
 * account whose only signer is the sponsor's key. So the signing address is sponsor-controlled
 * exactly like the account: it may source nothing and stand in for nobody. Equal to the sponsor
 * account (the env hot key today) it adds nothing. It has to be named either way: a caller that
 * forgot it would lose this check without noticing, so an empty one refuses.
 */
interface SignerAware {
  sponsor: string;
  sponsorSigner: string;
}

/**
 * Is `value` exactly the asset `expected`? `Asset.equals` asks the other one for its code and its
 * issuer, and what a changeTrust names is not always an asset: a liquidity-pool trustline has neither,
 * so the comparison threw a TypeError out of the validator where a refusal with its reason belongs.
 */
function isExactly(expected: Asset, value: unknown): boolean {
  const asset = value as Partial<Asset> | null | undefined;
  return typeof asset?.getCode === "function" && typeof asset.getIssuer === "function" && expected.equals(asset as Asset);
}

/** Refuse a transaction that names the sponsor's separate signing address anywhere it could act. */
function signerRefusal(tx: Transaction, policy: SignerAware, roles: Array<[string, string | undefined]>): ValidationResult | null {
  const key = policy.sponsorSigner;
  if (!key) return { ok: false, reason: "the policy does not name the sponsor's signing key" };
  if (key === policy.sponsor) return null;
  for (const [label, value] of roles) {
    if (value === key) return { ok: false, reason: `${label} is the sponsor's signing key (drain attempt)` };
  }
  if (tx.source === key) return { ok: false, reason: "tx source is the sponsor's signing key (drain attempt)" };
  for (const op of tx.operations) {
    if (opSource(op as { source?: string }, tx.source) === key) {
      return { ok: false, reason: `op '${op.type}' sourced from the sponsor's signing key (drain attempt)` };
    }
  }
  return null;
}

export interface InnerTxPolicy {
  /** Expected tx source (the recipient account). */
  expectedSource: string;
  /** Sponsor account — pays the fee and may ONLY source begin/createAccount. */
  sponsor: string;
  /** The sponsor's signing address when it differs from `sponsor` (see `SignerAware`). */
  sponsorSigner: string;
  /**
   * The exact asset `changeTrust` is allowed to add (e.g. USDC).
   * STRICT DEFAULT: if a `changeTrust` op is present and this is omitted, the tx
   * is REJECTED (a forgotten field must fail closed, not silently allow any asset).
   * To intentionally accept any asset, set `allowUncheckedAsset: true`.
   */
  expectedAsset?: Asset;
  /**
   * The exact Claimable Balance id that may be claimed.
   * STRICT DEFAULT: if a `claimClaimableBalance` op is present and this is omitted,
   * the tx is REJECTED. To intentionally accept any balanceId, set
   * `allowUncheckedBalanceId: true`.
   */
  expectedBalanceId?: string;
  /** Escape hatch: allow a `changeTrust` with no `expectedAsset` set (default false). */
  allowUncheckedAsset?: boolean;
  /** Escape hatch: allow a `claimClaimableBalance` with no `expectedBalanceId` set (default false). */
  allowUncheckedBalanceId?: boolean;
  /** Allowed `payment` destinations. If a payment appears and this is omitted/empty, the payment is REJECTED. */
  allowedPaymentDestinations?: Set<string>;
  /** Max `createAccount` startingBalance (default "0" — sponsor funds zero XLM). */
  maxStartingBalance?: string;
  /** Maximum number of ops accepted in a single tx. */
  maxOps?: number;
  /**
   * Override the allowed op-type set (defaults to the claim ALLOWED_INNER_OP_TYPES).
   * The /send path passes ALLOWED_SEND_OP_TYPES so the claim allowlist is never widened.
   */
  allowedOpTypes?: Set<string>;
  /**
   * For `createClaimableBalance`: the EXACT number of claimants allowed. This BOUNDS
   * the sponsor's reserve lock (reserve = baseReserve × numClaimants, otherwise
   * attacker-controlled). STRICT: if a createClaimableBalance is present and this is
   * omitted, the tx is REJECTED.
   */
  expectedClaimantCount?: number;
  /**
   * The EXACT ordered op-type sequence the tx must match (defense-in-depth, ON TOP of
   * the per-op allowlist). Pins the tx to its known shape so a reordered set of
   * individually-allowed ops — e.g. a send with `createClaimableBalance` BEFORE its
   * `beginSponsoring` wrapper — is rejected even though every op passes on its own.
   * Omit to skip the ordered check (the per-op allowlist still applies). The live claim
   * policy pins `["claimClaimableBalance"]`; the send policy pins
   * `[begin, createClaimableBalance, end]`.
   */
  expectedOpSequence?: readonly string[];
}

export interface ValidationResult {
  ok: boolean;
  reason?: string;
}

/** op.source if set, otherwise the tx source (Stellar's default op source). */
function opSource(op: { source?: string }, txSource: string): string {
  return op.source ?? txSource;
}

/**
 * Every source and destination check in this file is a string `===` against a `G…` account. A
 * MUXED address (`M…`, SEP-23) wraps the same underlying ed25519 key in a different string, so
 * `M…(sponsor) === policy.sponsor` is false and the "sponsor may not source this op" check —
 * the drain check — would simply not fire.
 *
 * That is not exploitable today, for reasons that are luck rather than design: the two policies
 * that could carry it never get the sponsor's signature on the inner transaction, and the one that
 * does (`/send-link`) is saved because `beginSponsoringFutureReserves.sponsoredId` is an XDR
 * `AccountID`, which cannot hold a muxed address at all. Relying on an accident is how a later
 * refactor turns a non-issue into a drain, so this rejects the ambiguity outright: this validator
 * only reasons about plain ed25519 accounts, and anything else is refused before comparison.
 */
function assertPlainAccount(label: string, value: string): ValidationResult | null {
  if (StrKey.isValidEd25519PublicKey(value)) return null;
  return { ok: false, reason: `${label} must be a plain G... account, got ${value.slice(0, 12)}...` };
}

export function validateInnerTransaction(
  tx: Transaction,
  policy: InnerTxPolicy,
): ValidationResult {
  const maxOps = policy.maxOps ?? 6;
  const maxStarting = Number.parseFloat(policy.maxStartingBalance ?? "0");
  const allowedTypes = policy.allowedOpTypes ?? ALLOWED_INNER_OP_TYPES;

  if (tx.operations.length === 0) {
    return { ok: false, reason: "no operations" };
  }
  if (tx.operations.length > maxOps) {
    return { ok: false, reason: `too many ops (${tx.operations.length} > ${maxOps})` };
  }
  if (tx.source !== policy.expectedSource) {
    return { ok: false, reason: `unexpected tx source ${tx.source}` };
  }

  // Refuse muxed/non-ed25519 addresses before any === comparison happens (see assertPlainAccount).
  for (const [label, value] of [
    ["tx source", tx.source],
    ["expectedSource", policy.expectedSource],
    ["sponsor", policy.sponsor],
  ] as const) {
    const bad = assertPlainAccount(label, value);
    if (bad) return bad;
  }
  const signerBad = signerRefusal(tx, policy, [["expectedSource", policy.expectedSource]]);
  if (signerBad) return signerBad;

  // Exact op-sequence match (when pinned): the tx must be its known ORDERED shape, not
  // just a bag of individually-allowed ops. Defense-in-depth on top of the per-op checks
  // below — catches a reordering of otherwise-valid ops.
  if (policy.expectedOpSequence) {
    const actual = tx.operations.map((o) => o.type);
    const expected = policy.expectedOpSequence;
    if (actual.length !== expected.length || actual.some((t, i) => t !== expected[i])) {
      return { ok: false, reason: `op sequence [${actual.join(", ")}] != expected [${expected.join(", ")}]` };
    }
  }

  for (const op of tx.operations) {
    if (!allowedTypes.has(op.type)) {
      return { ok: false, reason: `disallowed op type: ${op.type}` };
    }

    const src = opSource(op as { source?: string }, tx.source);
    const badSrc = assertPlainAccount(`op '${op.type}' source`, src);
    if (badSrc) return badSrc;

    // Sponsor may only be the source of begin/createAccount. Any other
    // sponsor-sourced op (payment, changeTrust, ...) drains the sponsor.
    if (src === policy.sponsor && !SPONSOR_SOURCEABLE_OPS.has(op.type)) {
      return { ok: false, reason: `op '${op.type}' sourced from sponsor (drain attempt)` };
    }
    // Conversely, begin/createAccount must be sourced by the sponsor; every
    // other op must be sourced by the recipient (expectedSource).
    if (SPONSOR_SOURCEABLE_OPS.has(op.type)) {
      if (src !== policy.sponsor) {
        return { ok: false, reason: `op '${op.type}' must be sourced by the sponsor, got ${src}` };
      }
    } else if (src !== policy.expectedSource) {
      return { ok: false, reason: `op '${op.type}' must be sourced by the recipient, got ${src}` };
    }

    switch (op.type) {
      case "createAccount": {
        const o = op as { destination?: string; startingBalance?: string };
        if (o.destination !== policy.expectedSource) {
          return { ok: false, reason: `createAccount destination ${o.destination} != recipient` };
        }
        if (Number.parseFloat(o.startingBalance ?? "0") > maxStarting) {
          return {
            ok: false,
            reason: `createAccount startingBalance ${o.startingBalance} > max ${maxStarting} (drain attempt)`,
          };
        }
        break;
      }
      case "beginSponsoringFutureReserves": {
        const o = op as { sponsoredId?: string };
        if (o.sponsoredId !== policy.expectedSource) {
          return { ok: false, reason: `beginSponsoring sponsoredId ${o.sponsoredId} != recipient` };
        }
        break;
      }
      case "changeTrust": {
        const o = op as { line?: Asset; limit?: string };
        // Reject liquidity-pool trustlines and any asset other than the expected one.
        if (policy.expectedAsset) {
          const line = o.line;
          if (!isExactly(policy.expectedAsset, line)) {
            return { ok: false, reason: "changeTrust asset is not the expected asset" };
          }
        } else if (!policy.allowUncheckedAsset) {
          // Strict default: an unconstrained changeTrust fails closed (a forgotten
          // expectedAsset must not silently sponsor a trustline for any/LP asset).
          return { ok: false, reason: "changeTrust present but no expectedAsset set (strict mode)" };
        }
        break;
      }
      case "claimClaimableBalance": {
        const o = op as { balanceId?: string };
        if (policy.expectedBalanceId) {
          if (o.balanceId !== policy.expectedBalanceId) {
            return { ok: false, reason: `claim balanceId ${o.balanceId} != expected` };
          }
        } else if (!policy.allowUncheckedBalanceId) {
          // Strict default: an unconstrained claim fails closed (a forgotten
          // expectedBalanceId must not let any claimable balance be claimed).
          return { ok: false, reason: "claim present but no expectedBalanceId set (strict mode)" };
        }
        break;
      }
      case "createClaimableBalance": {
        // The /send shape: a sender-sourced CB whose reserve the sponsor sponsors.
        // The sponsor never loses value (the USDC is the sender's) — the only new
        // surface is the RESERVE LOCK, controlled by claimant count + predicates.
        const o = op as {
          asset?: Asset;
          claimants?: Array<{ destination?: string; predicate?: { switch(): { name: string } } }>;
        };
        // asset must be the expected one (strict fail-closed, like changeTrust)
        if (policy.expectedAsset) {
          const asset = o.asset;
          if (!isExactly(policy.expectedAsset, asset)) {
            return { ok: false, reason: "createClaimableBalance asset is not the expected asset" };
          }
        } else if (!policy.allowUncheckedAsset) {
          return { ok: false, reason: "createClaimableBalance present but no expectedAsset set (strict mode)" };
        }
        const claimants = o.claimants ?? [];
        // EXACT claimant count — bounds the sponsor's reserve lock (baseReserve ×
        // numClaimants). Strict: a forgotten count must fail closed.
        if (policy.expectedClaimantCount === undefined) {
          return { ok: false, reason: "createClaimableBalance present but no expectedClaimantCount set (strict mode)" };
        }
        if (claimants.length !== policy.expectedClaimantCount) {
          return {
            ok: false,
            reason: `createClaimableBalance has ${claimants.length} claimants, expected ${policy.expectedClaimantCount}`,
          };
        }
        // At least one UNCONDITIONAL claimant → the CB is always claimable → the
        // sponsored reserve is always releasable (closes "locked forever" griefing).
        const hasUnconditional = claimants.some(
          (c) => c.predicate?.switch?.().name === "claimPredicateUnconditional",
        );
        if (!hasUnconditional) {
          return { ok: false, reason: "createClaimableBalance has no unconditional claimant (reserve could lock forever)" };
        }
        // The sender must be a claimant (the reclaim path — money returns to them).
        if (!claimants.some((c) => c.destination === policy.expectedSource)) {
          return { ok: false, reason: "createClaimableBalance missing the sender as a reclaim claimant" };
        }
        // WHICH claimant is which (SEND_RECLAIM_AFTER_MAX_SECONDS): the sender's claimant carries the
        // reclaim-after predicate and every other claimant is unconditional, so the balance can
        // always be claimed by somebody who is not the sender and the sponsor's reserve never waits
        // on the sender's goodwill. The two checks above stay as they are: they name the cheaper
        // mistakes, and the tests pin their words.
        const senderClaimants = claimants.filter((c) => c.destination === policy.expectedSource);
        if (senderClaimants.length !== 1) {
          return { ok: false, reason: `createClaimableBalance names the sender ${senderClaimants.length} times, expected once` };
        }
        if (!isReclaimAfterPredicate(senderClaimants[0]!.predicate, SEND_RECLAIM_AFTER_MAX_SECONDS)) {
          return {
            ok: false,
            reason: `createClaimableBalance sender claimant must carry not(beforeRelativeTime(<= ${SEND_RECLAIM_AFTER_MAX_SECONDS}s)), the reclaim-after shape`,
          };
        }
        for (const c of claimants) {
          if (c.destination === policy.expectedSource) continue;
          if (predicateName(c.predicate) !== "claimPredicateUnconditional") {
            return { ok: false, reason: "createClaimableBalance recipient claimant must be unconditional" };
          }
        }
        break;
      }
      case "payment": {
        const o = op as { destination?: string };
        // A payment is only allowed to an explicitly allow-listed destination.
        // No allowlist provided → no payment allowed.
        if (
          !policy.allowedPaymentDestinations ||
          policy.allowedPaymentDestinations.size === 0 ||
          !o.destination ||
          !policy.allowedPaymentDestinations.has(o.destination)
        ) {
          return { ok: false, reason: `payment to non-allowlisted destination ${o.destination}` };
        }
        break;
      }
      // endSponsoringFutureReserves: no extra params to check (source already enforced).
    }
  }

  return { ok: true };
}

/* ============================================================================
 * PAYOUT policy — the user sends their OWN USDC straight out to an address they
 * name (an exchange deposit address, a friend's account). A SEPARATE, tight
 * allowlist: the claim, send and sweep policies above are never touched.
 *
 * Why this can't reuse the /send-link shape: a Claimable Balance is not a
 * payment. Exchanges credit a deposit when a `payment` operation with the right
 * MEMO lands on their address; a Claimable Balance addressed to them just sits
 * there unclaimed. So a payout has to be a real payment op, which is its own
 * policy — and the memo has to survive the sponsor's fee-bump untouched (a
 * fee-bump wraps the inner transaction whole, memo included; asserted in
 * test-antidrain.ts).
 *
 * What the sponsor risks here is the FEE and nothing else: the USDC is the
 * user's own, the sponsor sources no op, and the asset is pinned to the one
 * configured USDC. It never enforces the memo — the network doesn't either
 * (SEP-29 memo-required is a client-side convention), which is exactly why the
 * web flow makes the memo mandatory and checks the destination for the flag.
 * ============================================================================ */

export const ALLOWED_PAYOUT_OP_TYPES = new Set<string>(["payment"]);

/**
 * An address as a payout or sweep refusal may name it: four characters. Those refusals reach the
 * mainnet error log (worker.ts), and they sit on money that is leaving: the reason says WHICH field
 * did not match, never the address in full and never the amount (a refused payout used to log
 * "payout amount 999 != declared 25.50" next to the destination). The caller sent both and already
 * knows them; an operator reading the log needs the rule that tripped, not the money.
 */
const short = (address: string | undefined): string => (address ? `${address.slice(0, 4)}...` : String(address));

export interface PayoutPolicy {
  /** The user's account: the tx source AND the payment's op source. */
  sender: string;
  /** Sponsor account — sources NOTHING here (it only fee-bumps). */
  sponsor: string;
  /** The sponsor's signing address when it differs from `sponsor` (see `SignerAware`). */
  sponsorSigner: string;
  /** The one asset a payout may move (the configured USDC). */
  usdc: Asset;
  /** The destination the client declared — a G… account or a muxed M… address. */
  expectedDestination: string;
  /** The exact amount the client declared. */
  expectedAmount: string;
}

/**
 * Validate a payout inner tx before the sponsor fee-bumps it: exactly one
 * sender-sourced `payment`, in the configured USDC, to the declared destination,
 * for the declared amount. Anything else = REJECT.
 */
export function validatePayoutTransaction(tx: Transaction, policy: PayoutPolicy): ValidationResult {
  const ops = tx.operations;
  if (ops.length !== 1) {
    return { ok: false, reason: `payout must be exactly one payment op, got ${ops.length}` };
  }
  const op = ops[0]!;
  if (!ALLOWED_PAYOUT_OP_TYPES.has(op.type)) {
    return { ok: false, reason: `disallowed op type: ${op.type}` };
  }
  if (tx.source !== policy.sender) {
    return { ok: false, reason: `unexpected tx source ${short(tx.source)}` };
  }
  const signerBad = signerRefusal(tx, policy, [["sender", policy.sender]]);
  if (signerBad) return signerBad;
  const src = opSource(op as { source?: string }, tx.source);
  if (src === policy.sponsor) {
    return { ok: false, reason: "payout payment sourced from sponsor (drain attempt)" };
  }
  if (src !== policy.sender) {
    return { ok: false, reason: `payout payment must be sourced by the sender, got ${short(src)}` };
  }

  const pay = op as { destination?: string; asset?: Asset; amount?: string };
  if (!pay.destination || pay.destination !== policy.expectedDestination) {
    return { ok: false, reason: `payout destination ${short(pay.destination)} != declared destination` };
  }
  if (!isExactly(policy.usdc, pay.asset)) {
    return { ok: false, reason: "payout asset is not the expected USDC" };
  }
  // The amounts stay out of both reasons (see `short`): the rule is what the log needs.
  const amount = Number.parseFloat(pay.amount ?? "0");
  if (!Number.isFinite(amount) || amount <= 0) {
    return { ok: false, reason: "payout amount must be greater than zero" };
  }
  if (amount !== Number.parseFloat(policy.expectedAmount)) {
    return { ok: false, reason: "payout amount != the declared amount" };
  }

  return { ok: true };
}

/* ============================================================================
 * SWEEP policy — consolidate an incoming per-link account into the user's ONE
 * persistent "home" account (see docs/RECOVERY_ARCHITECTURE.md). This is a
 * SEPARATE, tight allowlist: the claim (ALLOWED_INNER_OP_TYPES) and send
 * (ALLOWED_SEND_OP_TYPES) policies above are NEVER touched or widened.
 *
 * The per-link THROWAWAY account sources ALL ops; the sponsor sources NONE and
 * only fee-bumps. The sponsor can never lose value — funds move only between the
 * user's OWN accounts (throwaway → home) — and it RECLAIMS the throwaway's
 * sponsored reserves on the accountMerge (net positive; also relieves the
 * reserve-lock risk). Proven end-to-end on testnet by Spike #7.
 * ============================================================================ */

export const ALLOWED_SWEEP_OP_TYPES = new Set<string>([
  "claimClaimableBalance",
  "payment",
  "changeTrust",
  "accountMerge",
]);

/**
 * The sweep TAIL — always required, in this exact order. An OPTIONAL
 * claimClaimableBalance may precede it:
 *   - 3 ops [payment, changeTrust, accountMerge]  → the throwaway already holds
 *     plain USDC (the current frozen /c/[id] route CLAIMS the CB at claim time,
 *     so by the time we consolidate there is no open CB left). This is the
 *     PRODUCTION shape today.
 *   - 4 ops [claimClaimableBalance, payment, changeTrust, accountMerge] → the
 *     throwaway still holds an unclaimed CB (a future deferred-claim flow, or the
 *     "claim failed but the account exists" symptom). Requires expectedBalanceId.
 */
const SWEEP_TAIL = ["payment", "changeTrust", "accountMerge"] as const;

export interface SweepPolicy {
  /** The per-link throwaway account: the tx source AND the source of every op. */
  throwaway: string;
  /** Sponsor account — must source NOTHING here (it only fee-bumps). */
  sponsor: string;
  /** The sponsor's signing address when it differs from `sponsor` (see `SignerAware`). */
  sponsorSigner: string;
  /** The user's persistent home account: the payment + accountMerge destination. */
  home: string;
  /** The one USDC asset (the payment asset + the trustline being removed). */
  usdc: Asset;
  /** The exact amount being swept (must equal the throwaway's balance / claimed amount). */
  expectedAmount: string;
  /**
   * The incoming Claimable Balance the sweep may claim. Provide ONLY for the
   * 4-op (unclaimed-CB) shape. If a claim op is present and this is omitted, the
   * tx is REJECTED (strict fail-closed). For the 3-op already-claimed shape, omit it.
   */
  expectedBalanceId?: string;
}

/**
 * Validate a sweep inner tx before the sponsor fee-bumps it. Strict + order-pinned.
 * Accepts the 3-op (already-claimed) or 4-op (with claim) shape; all ops sourced by
 * the throwaway; the sponsor sources nothing. Anything else = REJECT.
 */
export function validateSweepTransaction(tx: Transaction, policy: SweepPolicy): ValidationResult {
  const ops = tx.operations;
  const hasClaim = ops.length === 4 && ops[0]!.type === "claimClaimableBalance";
  const seq = hasClaim ? (["claimClaimableBalance", ...SWEEP_TAIL] as const) : SWEEP_TAIL;
  if (ops.length !== seq.length) {
    return {
      ok: false,
      reason: `sweep must be [payment,changeTrust,accountMerge] (optionally led by a claim), got ${ops.length} ops`,
    };
  }
  if (tx.source !== policy.throwaway) {
    return { ok: false, reason: `unexpected tx source ${short(tx.source)}` };
  }
  const signerBad = signerRefusal(tx, policy, [
    ["throwaway", policy.throwaway],
    ["home", policy.home],
  ]);
  if (signerBad) return signerBad;
  /* A sweep into ITSELF is malformed (an account cannot merge into itself), and stellar-core refuses
     it while validating with txFAILED, a code it also gives a transaction that was included and
     failed. The fee is then settled only after asking the ledger (lib/stellar.ts), but a shape that
     can never succeed has no business reaching the signer at all: refused here. */
  if (policy.home === policy.throwaway) {
    return { ok: false, reason: "sweep home must differ from the throwaway (a merge into itself is malformed)" };
  }

  for (let i = 0; i < ops.length; i++) {
    const op = ops[i]!;
    if (op.type !== seq[i]) {
      return { ok: false, reason: `sweep op ${i} must be ${seq[i]}, got ${op.type}` };
    }
    // Every op MUST be sourced by the throwaway; the sponsor sources nothing here.
    const src = (op as { source?: string }).source ?? tx.source;
    if (src === policy.sponsor) {
      return { ok: false, reason: `sweep op '${op.type}' sourced from sponsor (not allowed)` };
    }
    if (src !== policy.throwaway) {
      return { ok: false, reason: `sweep op '${op.type}' must be sourced by the throwaway account, got ${short(src)}` };
    }
  }

  const off = hasClaim ? 1 : 0;

  if (hasClaim) {
    const claim = ops[0] as { balanceId?: string };
    if (policy.expectedBalanceId === undefined) {
      return { ok: false, reason: "sweep has a claim op but no expectedBalanceId set (strict mode)" };
    }
    if (claim.balanceId !== policy.expectedBalanceId) {
      // A balance id reads back to its claimants and its amount on the ledger: it is cut like an address.
      return { ok: false, reason: `sweep claim balanceId ${short(claim.balanceId)} != expected` };
    }
  }

  const pay = ops[off] as { destination?: string; asset?: Asset; amount?: string };
  if (pay.destination !== policy.home) {
    return { ok: false, reason: `sweep payment destination ${short(pay.destination)} != home` };
  }
  if (!isExactly(policy.usdc, pay.asset)) {
    return { ok: false, reason: "sweep payment asset is not the expected USDC" };
  }
  // A zero payment is malformed too (core refuses it while validating), whatever the client declared.
  // Neither reason names an amount (see `short`).
  if (!(Number.parseFloat(pay.amount ?? "0") > 0)) {
    return { ok: false, reason: "sweep payment amount must be positive" };
  }
  if (Number.parseFloat(pay.amount ?? "0") !== Number.parseFloat(policy.expectedAmount)) {
    return { ok: false, reason: "sweep payment amount != the expected amount" };
  }

  const ct = ops[off + 1] as { line?: Asset; limit?: string };
  if (!isExactly(policy.usdc, ct.line)) {
    return { ok: false, reason: "sweep changeTrust asset is not the expected USDC" };
  }
  // limit MUST be 0 — the sweep only REMOVES the throwaway's trustline, never adds trust.
  if (Number.parseFloat(ct.limit ?? "-1") !== 0) {
    return { ok: false, reason: "sweep changeTrust must remove the trustline (limit 0)" };
  }

  const merge = ops[off + 2] as { destination?: string };
  if (merge.destination !== policy.home) {
    return { ok: false, reason: `sweep accountMerge destination ${short(merge.destination)} != home` };
  }

  return { ok: true };
}
