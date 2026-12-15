/**
 * /faucet — test-USDC dispenser (testnet only). Owner directive + FRONTEND_PLAN §3:
 * the faucet is NOT the sponsor key — a SEPARATE distribution account, endpoint and
 * rate limit (two keys, two blast radii). The sponsor key never sources value ops;
 * the faucet only ever pays a fixed test-USDC amount to an account that ALREADY has
 * a USDC trustline (created via /create-account first — owner caveat C4 ordering).
 * A faucet drain is bounded by its own pre-minted USDC balance; it can never touch
 * the sponsor's reserve or the issuer.
 */
import { Operation, StrKey, type Horizon } from "@stellar/stellar-sdk";
import type { SponsorConfig } from "./config.js";
import { chargeFaucetTap } from "./faucet-budget.js";
import { submitPracticeTx } from "./practice-tx.js";
import type { SponsorSigner } from "./signer.js";
import { isSubmitUnconfirmed } from "./stellar.js";

export interface FaucetInput {
  recipientPublicKey: string;
  /** The caller's address, for the day's count (lib/faucet-budget.ts). */
  caller: string;
}

export interface FaucetResult {
  hash: string;
  ledger: number;
  amount: string;
}

/**
 * Fixed test-USDC dispense amount.
 *
 * Dropped from 20 to 0.5 on 2026-09-06, when testnet moved onto Circle's testnet USDC. This
 * project used to issue its own practice asset and could mint as much as it liked; Circle's
 * faucet gives 20 USDC per address every two hours, so the supply is now finite and shared.
 * At 0.5 a single top-up onboards forty people instead of one, which is what a room full of
 * strangers actually needs. Nobody trying the flow is counting the dollars.
 */
/* Raised to 1.0 on 2026-09-10 (owner decision): one tap, one practice dollar. At this amount a
 * single top-up from Circle's faucet (20 USDC per address every two hours) serves twenty people. */
export const FAUCET_AMOUNT = "1";

export async function faucetHandler(
  server: Horizon.Server,
  config: SponsorConfig,
  faucet: SponsorSigner,
  input: FaucetInput,
): Promise<FaucetResult> {
  if (!StrKey.isValidEd25519PublicKey(input.recipientPublicKey)) {
    throw new Error(`invalid recipientPublicKey: ${input.recipientPublicKey}`);
  }
  // The recipient must already hold the USDC trustline (create-account runs first).
  const recipient = await server.loadAccount(input.recipientPublicKey);
  const hasTrustline = recipient.balances.some(
    (b) =>
      "asset_code" in b &&
      b.asset_code === config.usdc.getCode() &&
      "asset_issuer" in b &&
      b.asset_issuer === config.usdc.getIssuer(),
  );
  if (!hasTrustline) throw new Error("recipient has no USDC trustline (create the account first)");

  const tap = await chargeFaucetTap(input.recipientPublicKey, input.caller);
  try {
    const { hash, ledger } = await submitPracticeTx(server, config, faucet, [
      Operation.payment({ destination: input.recipientPublicKey, asset: config.usdc, amount: FAUCET_AMOUNT }),
    ]);
    return { hash, ledger, amount: FAUCET_AMOUNT };
  } catch (e) {
    // A payment nobody has ruled on may still land, so its tap stays counted.
    if (!isSubmitUnconfirmed(e)) await tap.release();
    throw e;
  }
}
