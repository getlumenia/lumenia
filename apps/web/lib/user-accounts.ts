"use client";

/**
 * What the screens know about a person's deliberate accounts without the payment library: how many
 * one device holds, keeping the active one from being demoted (the second hole lib/account-add.ts
 * describes), and the sentence for a backup that a password does not open.
 *
 * In a file of its own because lib/wallet.tsx and the account cards need these on every screen, and
 * lib/new-account.ts and lib/account-add.ts, which do the work, both need @stellar/stellar-sdk.
 * Those two import from here and re-export, so there is one copy of each.
 */
import { getActive, pinKindIfMissing } from "./keystore";

/** A device holds at most this many deliberate accounts. A bound against a stuck loop, not a target. */
export const MAX_USER_ACCOUNTS = 8;

/** The sentence a wrong password on somebody's own backup shows (contract 5.4). */
export const WRONG_BACKUP_PASSWORD = "That password doesn't open this backup.";

/** Pin the active account as deliberate when its record carries no kind. Returns whether it wrote. */
export async function pinActiveAsUser(): Promise<boolean> {
  const active = await getActive();
  if (!active) return false;
  return pinKindIfMissing(active.pubkey, "user");
}
