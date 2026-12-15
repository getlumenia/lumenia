"use client";

/**
 * Creating a brand-new account — the one path into Lumenia that does not start with somebody
 * sending you money (docs/IDENTITY_AND_ACCOUNTS.md §4.4).
 *
 * Mechanically it is the sponsored onboarding sandwich with no claim attached: a keypair is
 * generated on this device, the sponsor opens the account with a USDC trustline and covers both
 * reserves, and the account's own key co-signs. The account holds 0 XLM and is ready to receive.
 *
 * ORDER IS THE SAFETY PROPERTY. The key is written to the keystore BEFORE anything is spent on
 * chain. If the network call fails after the account exists, the worst case is a record for an
 * account that is fine; the reverse order's worst case is an account funded with reserves whose
 * key nobody has. That has cost real money on this project before, and it is why the write comes
 * first here even though it makes the failure path slightly noisier.
 *
 * A failure BEFORE the opening transaction leaves this device is the other case, and there the record
 * is taken back (2026-12-14): no such account exists or ever will. It used to stay, as the home
 * account of a phone whose account was not on the ledger, and the next try made a second one beside
 * it.
 *
 * A failure AFTER it was sent is not a failure of this function: the account may be on the ledger
 * whatever the error says, so it becomes the one in use and the result carries no `hash`. Told as an
 * error it read as "that didn't work", and the next press opened a second account beside the first.
 * The app shell opens an account that turns out not to be there (KeepAccountReceivable).
 *
 * The new account lands at Phase 1 (device key, no password), exactly like a Face-ID restore, and
 * the caller is expected to offer the password step immediately. Real money cannot be sent from a
 * Phase-1 account at all — getSigner() refuses on mainnet — so the prompt is not cosmetic.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { savePhase1, setActive, listAccounts, dropNeverOpened } from "./keystore";
import { localSignerFromSeed } from "./signer";
import { prepareAccount } from "./sponsor";
import { MAX_USER_ACCOUNTS } from "./user-accounts";

export { MAX_USER_ACCOUNTS };

export interface CreateAccountResult {
  address: string;
  /** The transaction that opened it; absent when it was sent and its outcome never came back. */
  hash?: string;
}

export async function createUserAccount({
  sponsorUrl,
  makeActive = true,
  open = prepareAccount,
}: {
  sponsorUrl: string;
  makeActive?: boolean;
  /** Opens the account on chain; the self-test passes its own. */
  open?: typeof prepareAccount;
}): Promise<CreateAccountResult> {
  const existing = (await listAccounts()).filter((a) => a.kind === "user");
  if (existing.length >= MAX_USER_ACCOUNTS) {
    throw new Error(`You already have ${MAX_USER_ACCOUNTS} accounts on this phone.`);
  }

  const kp = Keypair.random();
  const address = kp.publicKey();
  /**
   * An EXPLICIT copy. `Keypair.rawSecretKey()` hands back the live buffer rather than a copy, so
   * zeroing what it returns destroys the keypair itself — every later signature would be made by a
   * key of zeros, for an account nobody owns. Copy once, hand the copy around, wipe the copy.
   */
  const seed = Uint8Array.from(kp.rawSecretKey());
  // The signer takes its own copy of the bytes (localSignerFromSeed → Buffer.from), so it survives
  // the wipe below. Built before anything is spent, and used only after the key is stored.
  const signer = localSignerFromSeed(seed);

  // WRITE FIRST — see the note at the top of this file.
  try {
    await savePhase1(address, seed, "user");
  } finally {
    seed.fill(0);
  }

  /* Once the opening transaction is out, the account may exist whatever the error says, so its key
     stays: the keystore is the source of truth for "this account is mine". Everything thrown from here
     on happened before that, so a caller's "we couldn't open it" is always true. */
  let sent = false;
  let hash: string | undefined;
  try {
    ({ hash } = await open({ sponsorUrl, signer, onSubmitting: () => (sent = true) }));
  } catch (e) {
    if (!sent) {
      await dropNeverOpened(address);
      throw e;
    }
  }

  if (makeActive) await setActive(address);
  return { address, hash };
}
