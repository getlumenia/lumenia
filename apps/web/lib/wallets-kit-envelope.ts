/**
 * Reading back what an outside wallet signed (lib/wallets-kit.ts externalWalletSigner).
 *
 * The wallet is handed XDR and hands XDR back, so the envelope is parsed with this app's own SDK
 * against the expected passphrase and has to be the same transaction, by its hash before
 * signatures: a wallet that swapped the envelope is refused here rather than relayed. It also has to
 * carry the signature of the address the person connected. A wallet with several accounts signs with
 * whichever one is in use in it, and the ledger would refuse that only after the sponsor had put its
 * own signature and fee around it. Its own file so that the module the send screen imports for the
 * on/off flag does not bring the SDK with it.
 */
import { FeeBumpTransaction, Keypair, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";

export function readSignedEnvelope(signedTxXdr: string, passphrase: string, expectedHash: string, address: string): Transaction {
  const signed = TransactionBuilder.fromXDR(signedTxXdr, passphrase);
  if (signed instanceof FeeBumpTransaction) throw new Error("the wallet returned a fee-bump envelope, not the transaction it was given");
  if (signed.hash().toString("hex") !== expectedHash) throw new Error("the wallet returned a different transaction than the one it was given");
  if (signed.signatures.length === 0) throw new Error("the wallet returned the transaction unsigned");
  const owner = Keypair.fromPublicKey(address);
  if (!signed.signatures.some((s) => owner.verify(signed.hash(), s.signature()))) {
    throw new Error(`That wallet signed with another account. Switch it to ${address.slice(0, 6)}...${address.slice(-6)} and try again.`);
  }
  return signed;
}
