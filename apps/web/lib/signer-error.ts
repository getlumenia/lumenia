/**
 * The one signing failure that is not a failure: the account is intact, it simply has no password
 * on it yet (Phase 1).
 *
 * Every money screen catches a signer error and sends the person to /unlock, and /unlock turns any
 * account without a password straight back to /home — so somebody who restored with Face ID, which
 * deliberately lands in Phase 1, can neither send nor open a trustline, and no screen ever names
 * the errand. Telling THIS cause apart from a locked-out or mismatched key is what lets a caller
 * route to setting a password instead.
 *
 * Deliberately dependency-free: lib/ and app/ files both import it, and it must not drag the wallet
 * provider (or React) in behind it.
 */
export class NeedsPasswordError extends Error {
  /** The brand isNeedsPassword reads; see the note there. */
  readonly needsPassword = true;

  constructor(message = "Set a password first — it's what keeps this account yours if this phone is lost.") {
    super(message);
    this.name = "NeedsPasswordError";
  }
}

/**
 * `instanceof` alone is not enough. A client bundle and a server bundle can each hold their own
 * copy of this module, and an error crossing that boundary is the same error while failing the
 * identity check; the brand and the name are what actually survive the trip.
 *
 * Every caller runs this inside a catch block, so — like the claim classifier — it must not throw,
 * whatever it is handed.
 */
export function isNeedsPassword(e: unknown): e is NeedsPasswordError {
  if (e instanceof NeedsPasswordError) return true;
  try {
    const candidate = e as { name?: unknown; needsPassword?: unknown } | null | undefined;
    return candidate?.needsPassword === true || candidate?.name === "NeedsPasswordError";
  } catch {
    return false;
  }
}

/**
 * The other signing refusal that is an errand, not a failure: on real money, with the pilot retired,
 * this account is not backed up yet (lib/pilot-access.ts backupBlocksRealMoney).
 *
 * The pilot's precondition was that real money never sits under a key that exists on one phone
 * only, and approval enforced it, because a wallet could only ask to join once it was locked AND
 * backed up. Retiring the allowlist removed that backstop, so the wallet refuses to sign a money
 * movement itself until the backup exists. Told apart from a locked key for the same reason as
 * NeedsPasswordError: /unlock cannot do this errand, and sending the person there would loop.
 * Every screen that moves money routes it to /pilot, where the one step that locks AND backs up
 * lives (RecoveryFlow, "secure").
 */
export class NeedsBackupError extends Error {
  /** The brand isNeedsBackup reads, for the same reason as `needsPassword` above. */
  readonly needsBackup = true;

  constructor(message = "Back up this account first: real money needs a password lock and a backup.") {
    super(message);
    this.name = "NeedsBackupError";
  }
}

/** Brand-and-name check, like isNeedsPassword, and like it never throws. */
export function isNeedsBackup(e: unknown): e is NeedsBackupError {
  if (e instanceof NeedsBackupError) return true;
  try {
    const candidate = e as { name?: unknown; needsBackup?: unknown } | null | undefined;
    return candidate?.needsBackup === true || candidate?.name === "NeedsBackupError";
  } catch {
    return false;
  }
}

/**
 * An outside wallet signed with another of its accounts (lib/wallets-kit-envelope.ts). The message is
 * written for the person and names the account to switch to: trying again without switching fails the
 * same way, so a screen that says only "try again" keeps them there.
 */
export class WrongWalletAccountError extends Error {
  /** The brand isWrongWalletAccount reads, for the same reason as `needsPassword` above. */
  readonly wrongWalletAccount = true;

  constructor(address: string) {
    super(`That wallet signed with another account. Your money hasn't moved. Switch it to ${address.slice(0, 6)}...${address.slice(-6)}, then try again.`);
    this.name = "WrongWalletAccountError";
  }
}

/** Brand-and-name check, like isNeedsPassword, and like it never throws. */
export function isWrongWalletAccount(e: unknown): e is WrongWalletAccountError {
  if (e instanceof WrongWalletAccountError) return true;
  try {
    const candidate = e as { name?: unknown; wrongWalletAccount?: unknown } | null | undefined;
    return candidate?.wrongWalletAccount === true || candidate?.name === "WrongWalletAccountError";
  } catch {
    return false;
  }
}
