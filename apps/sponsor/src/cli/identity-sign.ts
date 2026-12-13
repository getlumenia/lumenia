/**
 * Sign a transaction envelope with stellar CLI identities, for the operator scripts that act as
 * the escrow's owner (a 2-of-3 account: every owner transaction needs two of its three keys).
 *
 * The secret keys never enter this process. Each signature is made by `stellar tx sign
 * --sign-with-key <identity>`, which reads the identity from ~/.config/stellar/identity (0600) and
 * writes the signed envelope back; this module only passes base64 XDR in and out. That is the same
 * trust boundary the shell rehearsal (ops/testnet-owner-rehearsal.sh) uses, so a script cannot log,
 * leak or keep a key it was never given.
 *
 * Scripts only: it shells out, so nothing the Worker imports may import it.
 */
import { execFileSync } from "node:child_process";
import type { StellarNetwork } from "../lib/config.js";

/** The CLI the scripts call. `~/.cargo/bin/stellar` is a stale 22.8.1 that wins in non-interactive shells. */
export const STELLAR_CLI = process.env.STELLAR ?? "/opt/homebrew/bin/stellar";

function cli(args: string[], input?: string): string {
  return execFileSync(STELLAR_CLI, args, {
    input,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
    maxBuffer: 8 * 1024 * 1024,
  }).trim();
}

/** The G... address of a CLI identity (public data only). */
export function identityAddress(name: string): string {
  const address = cli(["keys", "address", name]);
  if (!/^G[A-Z2-7]{55}$/.test(address)) throw new Error(`identity ${name} has no account address`);
  return address;
}

/**
 * Add one signature per identity, in order, and return the signed envelope (base64 XDR).
 * Throws with the CLI's own message when an identity is missing or the envelope does not parse;
 * that message never carries a key.
 */
export function signWithIdentities(envelope: string, identities: string[], network: StellarNetwork): string {
  if (identities.length === 0) throw new Error("no identity to sign with");
  let current = envelope.trim();
  for (const name of identities) {
    try {
      current = cli(["tx", "sign", "--sign-with-key", name, "--network", network], current);
    } catch (e) {
      const stderr = String((e as { stderr?: unknown }).stderr ?? (e as Error).message).split("\n")[0];
      throw new Error(`stellar tx sign with ${name} failed: ${stderr.slice(0, 200)}`);
    }
  }
  return current;
}
