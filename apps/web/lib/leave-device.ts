/**
 * Leaving this device, and removing one account from it, decided in one pure place (W5).
 *
 * "Leave this device" wipes EVERY account on this browser (lib/keystore.ts clearKeystore), but its
 * confirmation used to look at the active account alone: a second deliberate account that was never
 * backed up, or a claimed link's money still on its way into the active account, went with it after
 * a single tap. And "backed up" meant "a box was stored from here once", which stays true after the
 * email's row has gone on to back up another account.
 *
 * So the one-tap tier is for exactly one case: EVERY deliberate account here has a backup the
 * server confirmed is tied to it (lib/backup-record.ts isConfirmedBackup), no account is known to
 * be untied by a fresh check, and no claim account still holds money. Anything else is typed.
 *
 * WHAT IS REMOVED IS READ WHEN IT IS REMOVED. The wipe empties the keystore, and the question used to
 * be put about the accounts this tab had known when it opened: a link claimed in another tab since then
 * went with its money after one tap. `whatLeavingTakes` reads the keystore itself, once when the
 * question is put and once more at the answer, and `stillAgreed` compares the two.
 */
import type { BackupRecord } from "./backup-record";

export type DisconnectTier = "one-tap" | "typed";

export function disconnectTier(opts: {
  /** The deliberate accounts on this device, the active one included. */
  userAccounts: readonly string[];
  records: Readonly<Record<string, BackupRecord | undefined>>;
  /** A claim account still holds money, or that could not be read (unknown counts as yes). */
  throwawayWithMoney: boolean;
  /** Accounts a fresh /recovery-check answered "not mine" for. */
  notMine?: readonly string[];
}): DisconnectTier {
  if (opts.throwawayWithMoney) return "typed";
  for (const a of opts.userAccounts) {
    if (opts.records[a]?.bound !== true) return "typed";
    if (opts.notMine?.includes(a)) return "typed";
  }
  return "one-tap";
}

/** The accounts the typed tier names, as "{short}: no confirmed backup". */
export function unconfirmedAccounts(opts: {
  userAccounts: readonly string[];
  records: Readonly<Record<string, BackupRecord | undefined>>;
  notMine?: readonly string[];
}): string[] {
  return opts.userAccounts.filter((a) => opts.records[a]?.bound !== true || opts.notMine?.includes(a));
}

/** What leaving takes from this browser. */
export interface Leaving {
  tier: DisconnectTier;
  /** The accounts the person meant to have, and every account whose key goes with them. */
  userAccounts: string[];
  everyAccount: string[];
  /** The ones the typed tier names. */
  unconfirmed: string[];
  /** Money of a claimed link sits in an account of its own here, or may be on its way into one. */
  claimMoney: boolean;
}

export async function whatLeavingTakes(read: {
  /** The keystore's accounts (lib/keystore.ts listAccounts), as they are now. */
  accounts: () => Promise<readonly { pubkey: string; kind: string }[]>;
  /** Whether any of these holds dollars, on any network (lib/horizon.ts holdDollarsAnywhere). Throws when it cannot say. */
  holdDollars: (addresses: string[]) => Promise<boolean>;
  /** Accounts a claim was asked into a short while ago, with no answer yet (lib/claim-latch.ts claimsUnderWay). */
  underWay: () => readonly string[];
  records: () => Readonly<Record<string, BackupRecord | undefined>>;
  notMine?: readonly string[];
}): Promise<Leaving> {
  const held = await read.accounts().catch(() => null);
  // A keystore that cannot be read may hold anything.
  if (held === null) return { tier: "typed", userAccounts: [], everyAccount: [], unconfirmed: [], claimMoney: true };
  const everyAccount = held.map((a) => a.pubkey);
  const userAccounts = held.filter((a) => a.kind === "user").map((a) => a.pubkey);
  const fromLinks = everyAccount.filter((a) => !userAccounts.includes(a));
  const asked = read.underWay();
  // Unknown counts as money: a read that failed must never earn the one-tap tier.
  const claimMoney = fromLinks.length > 0 && (fromLinks.some((a) => asked.includes(a)) || (await read.holdDollars(fromLinks).catch(() => true)));
  const about = { userAccounts, records: read.records(), notMine: read.notMine };
  return { tier: disconnectTier({ ...about, throwawayWithMoney: claimMoney }), userAccounts, everyAccount, unconfirmed: unconfirmedAccounts(about), claimMoney };
}

/** Is what would go now what the person agreed to? Not when an account was added, or one tap would no longer do. */
export function stillAgreed(agreed: Leaving, now: Leaving): boolean {
  const added = now.everyAccount.some((a) => !agreed.everyAccount.includes(a));
  return !added && (agreed.tier === "typed" || now.tier === "one-tap");
}
