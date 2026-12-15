/**
 * Collect money waiting for the LOCAL account — the returning asker's half of
 * request money (REQUEST_MONEY.md §10 / §5.1). A paid request arrives as a
 * Claimable Balance whose unconditional claimant is this account's ADDRESS; the
 * account signs a bare claimClaimableBalance and the sponsor fee-bumps it through
 * the UNCHANGED /feebump claim policy (maxOps 1) — the same live endpoint the
 * bearer-link claim uses. Proven on testnet by Spike #6.
 *
 * Not to be confused with the claim-LINK flow (lib/sponsor.ts::runClaim), which
 * onboards a brand-new bearer account first. Here the account already exists.
 */
import { BASE_FEE, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import type { Signer } from "./signer";
import { failoverHorizon } from "./failover-clients";
import { activeNetwork } from "./network";
import { signedFacts, throwIfUnconfirmed } from "./unconfirmed";

/**
 * A 202 from /feebump is NOT a collected balance: the sponsor handed the claim to the network and
 * stopped watching before the ledger ruled on it. It throws lib/unconfirmed.ts's typed error, so the
 * screen can say "asked, not confirmed yet" and re-read the list, never "collected" on no evidence.
 * Asking again is safe: a balance can be claimed once, so a second claim of one that landed is
 * refused by the ledger with nothing moved.
 */
export async function collectIncoming(opts: {
  sponsorUrl: string;
  signer: Signer;
  balanceId: string;
}): Promise<{ hash: string }> {
  const { horizonUrl: HORIZON_URL, passphrase: NETWORK } = activeNetwork();
  const server = failoverHorizon(HORIZON_URL);
  const me = opts.signer.publicKey();
  const acc = await server.loadAccount(me);
  const inner = await opts.signer.sign(
    new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: NETWORK })
      .addOperation(Operation.claimClaimableBalance({ balanceId: opts.balanceId }))
      .setTimeout(180)
      .build(),
  );

  const res = await fetch(`${opts.sponsorUrl.replace(/\/$/, "")}/feebump`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ xdr: inner.toXDR(), recipientPublicKey: me, balanceId: opts.balanceId }),
  });
  const text = await res.text();
  throwIfUnconfirmed(res.status, text, "/feebump", signedFacts(inner));
  if (!res.ok) throw new Error(`/feebump → ${res.status}: ${text}`);
  return { hash: (JSON.parse(text) as { hash: string }).hash };
}
