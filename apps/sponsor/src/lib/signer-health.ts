/**
 * When the sponsor cannot sign (SOW 3 D1: "a KMS outage must fail closed: value routes answer 503
 * and /health reports the signer unavailable").
 *
 * `SignerUnavailableError` is what the KMS signer throws for anything that stops a signature: a
 * transport failure, a KMS error answer (a disabled key, denied access, throttling), a missed
 * deadline, an answer that is not a 64-byte signature. The Worker answers it with 503 on every
 * network, a public sentence and the code `signer-unavailable`: nothing was signed, nothing moved,
 * and a retry later is the right reading. There is still no fallback signer.
 *
 * `SignerProbe` is what /health reports in KMS mode: one cheap KMS call (GetPublicKey, which the
 * sponsor's IAM policy allows), its answer kept for SIGNER_PROBE_TTL_MS so /health cannot be used
 * to spend KMS requests. A failed signature anywhere in the isolate marks the signer unavailable at
 * once (`noteFailure`), so /health does not say "available" between a failed claim and the next
 * probe; a later success or a passing probe clears it.
 */
import { SharedRead } from "./shared-read.js";

export class SignerUnavailableError extends Error {
  readonly code = "signer-unavailable";
  constructor(message: string) {
    super(message);
    this.name = "SignerUnavailableError";
  }
}

/** True for a SignerUnavailableError, also across module copies (checked by name and code). */
export function isSignerUnavailable(e: unknown): e is SignerUnavailableError {
  if (e instanceof SignerUnavailableError) return true;
  const o = e as { name?: unknown; code?: unknown } | null;
  return !!o && o.name === "SignerUnavailableError" && o.code === "signer-unavailable";
}

/** The public body of the 503: says what is true and nothing about the key or the provider. */
export const SIGNER_UNAVAILABLE_BODY = {
  error: "The sponsor cannot sign right now. Nothing was sent; try again in a few minutes.",
  code: "signer-unavailable",
} as const;

/** How long one probe answer stands. */
export const SIGNER_PROBE_TTL_MS = 30_000;
/** How long /health waits for another request's probe: a KMS call gives up after 5 s (KMS_TIMEOUT_MS). */
const SIGNER_PROBE_JOIN_MS = 6_000;

export class SignerProbe {
  private checkedAt = Number.NEGATIVE_INFINITY;
  private last: boolean | null = null;
  /** The probe in flight. The answer is kept in `last` above, which a signature's outcome also writes. */
  private readonly probing = new SharedRead<boolean>(0, SIGNER_PROBE_JOIN_MS);

  constructor(
    private readonly probe: () => Promise<boolean>,
    private readonly now: () => number = () => Date.now(),
    private readonly ttlMs: number = SIGNER_PROBE_TTL_MS,
  ) {}

  /** A signature failed: report unavailable until a success or a passing probe after the TTL. */
  noteFailure(): void {
    this.last = false;
    this.checkedAt = this.now();
  }

  /** A signature went through: the signer is available. */
  noteSuccess(): void {
    this.last = true;
    this.checkedAt = this.now();
  }

  /** Whether the signer can sign, from the cached answer or one fresh probe (never throws). */
  async available(): Promise<boolean> {
    if (this.last !== null && this.now() - this.checkedAt < this.ttlMs) return this.last;
    return this.probing.get(async () => {
      let ok = false;
      try {
        ok = await this.probe();
      } catch {
        ok = false;
      }
      this.last = ok;
      this.checkedAt = this.now();
      return ok;
    });
  }
}
