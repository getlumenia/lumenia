/**
 * CANARY ACCOUNTS: the two builder-owned accounts the canary (lib/canary.ts) moves one cent
 * between, twice a day, through the same public routes a user's browser calls. Their transfers
 * are a probe, not usage, so every usage number has to drop them.
 *
 * `CANARY_ACCOUNTS` is a comma-separated list of their PUBLIC keys (G...). Public keys rather than
 * hashed ids on purpose: the same list then serves the event funnel here (hashed below, exactly as
 * the beacon hashes an account) and anyone counting transfers from Horizon by hand, who needs the
 * addresses themselves. Nothing in it is secret.
 *
 * Where it is read:
 *   - lib/events.ts `excludedAids()` merges these accounts' hashed ids into `EVENTS_EXCLUDE_AIDS`,
 *     so a beacon carrying one of them is dropped before any counter is touched, and the summary's
 *     `excludedAccounts` counts them. The canary itself never sends a beacon; this is the
 *     belt-and-braces half for anyone who opens the web app with a canary key.
 *   - lib/pilot.ts `budgetOf` counts these accounts' value operations per UTC day instead of for life.
 *   - /stats (apps/web/lib/stats.ts) counts only sponsor-sourced `create_account` and
 *     `create_claimable_balance` operations. The canary creates no account and no claimable
 *     balance (a v2 deposit and claim are contract calls), so it is outside that number by
 *     construction, not by a list.
 *   - A count read from Horizon by hand (the pilot's "real transfers") must drop every transaction
 *     whose inner source, or whose claim payout, is one of these addresses.
 *
 * The hash is SHA-256 of the address, first 8 bytes, hex: the derivation of src/aid.ts and
 * apps/web/lib/events.ts::hashId. It uses the Stellar SDK's synchronous `hash` because the Worker
 * already runs that code for every transaction hash it computes.
 */
import { hash } from "@stellar/stellar-sdk";

const G_ADDRESS = /^G[A-Z2-7]{55}$/;

/** The event beacon's hashed account id (`aid`) for a Stellar address. */
export function aidOf(address: string): string {
  return hash(Buffer.from(address)).toString("hex").slice(0, 16);
}

/**
 * The canary's public keys. Read per call (a `wrangler` var change needs no code change); an entry
 * that is not a G address is ignored rather than guessed at, so a typo can never exclude a stranger.
 */
export function canaryAccounts(raw: string | undefined = process.env.CANARY_ACCOUNTS): string[] {
  return [...new Set((raw ?? "").split(",").map((s) => s.trim()).filter((s) => G_ADDRESS.test(s)))];
}

/** The hashed ids of the canary accounts, for the event funnel's exclusion set. */
export function canaryAids(raw?: string): string[] {
  return canaryAccounts(raw).map(aidOf);
}

/** Whether an address is one of the canary accounts (for counters that see addresses, not aids). */
export function isCanaryAccount(address: string, raw?: string): boolean {
  return canaryAccounts(raw).includes(address.trim());
}
