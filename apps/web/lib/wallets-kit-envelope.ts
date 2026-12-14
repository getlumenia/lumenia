/**
 * Reading back what an outside wallet signed (lib/wallets-kit.ts externalWalletSigner).
 *
 * The wallet is handed XDR and hands XDR back, so the envelope is parsed with this app's own SDK
 * against the expected passphrase and has to be the same transaction, by its hash before
 * signatures: a wallet that swapped the envelope is refused here rather than relayed. Its own file
 * so that the module the send screen imports for the on/off flag does not bring the SDK with it.
 */
import { FeeBumpTransaction, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";

export function readSignedEnvelope(signedTxXdr: string, passphrase: string, expectedHash: string): Transaction {
  const signed = TransactionBuilder.fromXDR(signedTxXdr, passphrase);
  if (signed instanceof FeeBumpTransaction) throw new Error("the wallet returned a fee-bump envelope, not the transaction it was given");
  if (signed.hash().toString("hex") !== expectedHash) throw new Error("the wallet returned a different transaction than the one it was given");
  if (signed.signatures.length === 0) throw new Error("the wallet returned the transaction unsigned");
  return signed;
}
