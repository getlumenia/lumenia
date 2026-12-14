/**
 * ONE TRANSACTION OF THE PRACTICE ACCOUNT (testnet), and again when two of them collided.
 *
 * The faucet, the demo links and the sweep that takes old demo links back all spend the same
 * account's sequence number, and nothing lines them up: a visitor's tap while the demo stock refills
 * builds on the same number, and the ledger takes one of the two. The other is refused with
 * `tx_bad_seq`, which is a decision: that envelope can never be included, so building it again on
 * the new number cannot pay twice. Any other refusal, and any answer that decided nothing, goes to
 * the caller as it is.
 */
import { TransactionBuilder, type Horizon, type xdr } from "@stellar/stellar-sdk";
import type { SponsorConfig } from "./config.js";
import type { SponsorSigner } from "./signer.js";
import { CLASSIC_BID_PER_OP_STROOPS, isSubmitUnconfirmed, submit } from "./stellar.js";

/** Tries in all: the first, and two more on a new sequence number. */
export const PRACTICE_TX_TRIES = 3;

export async function submitPracticeTx(
  server: Horizon.Server,
  config: SponsorConfig,
  practice: SponsorSigner,
  operations: xdr.Operation[],
): Promise<{ hash: string; ledger: number; resultXdr?: string }> {
  for (let attempt = 1; ; attempt++) {
    const account = await server.loadAccount(practice.publicKey());
    const builder = new TransactionBuilder(account, { fee: String(CLASSIC_BID_PER_OP_STROOPS), networkPassphrase: config.networkPassphrase });
    for (const operation of operations) builder.addOperation(operation);
    const tx = builder.setTimeout(180).build();
    await practice.sign(tx);
    try {
      return await submit(server, tx);
    } catch (e) {
      if (attempt >= PRACTICE_TX_TRIES || isSubmitUnconfirmed(e) || !/tx_bad_seq/.test((e as Error).message)) throw e;
    }
  }
}
