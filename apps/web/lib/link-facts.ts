/**
 * The parts of a money link that are plain arithmetic, text and names: what a send screen needs
 * while somebody is still typing, long before anything is signed.
 *
 * Moved out of lib/lumendrop.ts, which talks to the escrow and so brings @stellar/stellar-sdk with
 * it (about 100 KB compressed), because /send and /group are drawn with these and were waiting for
 * all of that before their first picture. lib/lumendrop.ts imports them from here and re-exports
 * the public ones, so there is still one copy of each and every existing import keeps working.
 */
import { MAX_POOL_SLOTS } from "./link-fragment";

const UNIT = 10_000_000n; // 1 USDC = 1e7 stroops

/* Split the decimal string; never multiply a float by 1e7. Past ~$900M that product crosses
   MAX_SAFE_INTEGER before the rounding can catch it, and the escrow would be handed an amount that
   is not the one the sender typed. Same conversion lib/horizon.ts sums balances with. */
export const usdcStroops = (amount: string): bigint => {
  const [whole, frac = ""] = amount.trim().split(".");
  return BigInt(whole || "0") * UNIT + BigInt(`${frac}0000000`.slice(0, 7));
};
export const stroopsToUsdc = (s: bigint): string => {
  const neg = s < 0n;
  const a = neg ? -s : s;
  const whole = a / UNIT;
  const frac = (a % UNIT).toString().padStart(7, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
};

/* REAL MONEY: mainnet pools are bounded far tighter than practice ones, because every share
   claimed opens a sponsored account out of a float measured in tens of onboardings. The sponsor
   enforces the same six and refuses to read anything above eight, whatever its configuration says;
   this is the copy of that number the screen can show BEFORE the sender signs. */
export const MAINNET_MAX_POOL_SLOTS = 6;

/** The ceiling that applies on a given network. */
export function maxPoolSlots(isMainnet: boolean): number {
  return isMainnet ? MAINNET_MAX_POOL_SLOTS : MAX_POOL_SLOTS;
}

/**
 * The exact pot for `slots` shares of `perShare`.
 *
 * The contract floor-divides `amount / slots`, so a pot that is not an exact multiple leaves dust
 * that nobody can claim and that sits there until the sender takes it back. Multiplying in stroops is
 * the only way to stay exact; a float reintroduces the dust this is here to avoid.
 */
export function groupTotal(perShare: string, slots: number): string {
  return stroopsToUsdc(usdcStroops(perShare) * BigInt(slots));
}

/**
 * The origin a claim link is minted against: the deployment's public site URL when the build has
 * one, otherwise the origin the page is running on.
 *
 * Minted against `window.location.origin` alone, a link made on a preview deployment or on the www
 * host pointed there: behind bot protection, on a deployment that can disappear, with a keystore of
 * its own per origin. The caller reads the env value (Next inlines `process.env.NEXT_PUBLIC_SITE_URL`
 * at build time only where it is written out in full), and it has to be an http(s) URL: anything
 * else leaves the fallback, and a path, a query or a trailing slash on it is dropped.
 */
export function linkOrigin(siteUrl: string | null | undefined, fallback: string): string {
  if (typeof siteUrl === "string" && siteUrl.trim() !== "") {
    try {
      const u = new URL(siteUrl.trim());
      if (u.protocol === "https:" || u.protocol === "http:") return u.origin;
    } catch {
      /* not a URL: the page's own origin below */
    }
  }
  return fallback.replace(/\/$/, "");
}

/**
 * Thrown when a deposit could not be confirmed. `landed` carries what we actually established, so
 * the UI can tell the truth instead of asserting the comfortable thing.
 */
export class DepositUncertainError extends Error {
  constructor(
    readonly linkHex: string,
    /** The claim URL this attempt would produce. Carried because the deposit may yet land, and a
     *  recipient cannot be paid with a drop whose link we threw away. */
    readonly link: string,
    /** Unix ms after which the signed deposit can no longer be included, so an empty escrow is at
     *  last proof that nothing moved. A re-check before this can only ever answer "not yet"; only
     *  past it may the UI offer to send again. */
    readonly retrySafeAfter: number,
  ) {
    super("deposit submitted but not confirmed");
    this.name = "DepositUncertainError";
  }
}

/**
 * What a send screen may put in the console about a failed deposit: the error's class, nothing
 * else. DepositUncertainError carries the whole claim URL, bearer key included, and a logged error
 * object is one copy away from a bug report or a support screenshot; the claim route logs the same
 * way (V2ClaimButton.tsx, through classifyClaimError).
 */
export function errorName(e: unknown): string {
  return e instanceof Error ? e.name : typeof e;
}

/**
 * A floor for claim passwords, softer than the recovery-password floor on purpose:
 * this one is spoken aloud on the phone or typed into a second app, so a 10-character
 * mixed-class rule would push people back to no password at all. Four characters of
 * anything is still theatre, though, so the floor is real.
 */
export function claimPasswordProblem(pw: string): string | null {
  if (pw.length < 6) return "Use at least 6 characters.";
  if (/^\d+$/.test(pw) && pw.length < 8) return "A short number is easy to guess. Make it longer, or add letters.";
  if (/^(.)\1+$/.test(pw)) return "That's one character repeated. Pick something else.";
  return null;
}
