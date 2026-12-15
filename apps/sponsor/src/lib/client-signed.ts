/**
 * Did the account a request names really sign its transaction, and can the ledger still take it?
 *
 * Every relay here reserves something for the account in the request before the network has judged
 * the transaction: a share of the day's escrow, a pilot place, a bid from the fee budget, and then a
 * signature by the sponsor's key. An address is public, so without this check a stranger could post
 * somebody else's account with a transaction that account never signed, and hold that account's
 * place until the network turned it down, with the give-back resting on the store answering. The
 * check costs no read: it is one Ed25519 verification of bytes already in the request.
 *
 * It asks for the account's OWN key, not for any of its signers. Every Lumenia client signs with it
 * (the website refuses a connected wallet that signs with another, apps/web/lib/
 * wallets-kit-envelope.ts), and reading an account's signers would be a ledger read per request.
 * /cctp-burn asks for more on top of it: exactly one signature (lib/cctp-outbound.ts, rule 2).
 */
import { Buffer } from "node:buffer";
import { Keypair, Transaction, TransactionBuilder } from "@stellar/stellar-sdk";
import { PublicRefusal } from "./caps.js";

export const NOT_SIGNED = "that transaction is not signed by the account it names";
export const NOT_ITS_OWN = "that transaction belongs to another account than the one it names";
export const TOO_LATE = "that transaction has expired; build and sign it again";

export function signedBy(tx: Transaction, account: string): boolean {
  const key = Keypair.fromPublicKey(account);
  const hint = Buffer.from(key.signatureHint());
  // An envelope may carry twenty signatures; only those that claim to be this key's are verified.
  return tx.signatures.some((s) => hint.equals(Buffer.from(s.hint())) && key.verify(tx.hash(), s.signature()));
}

/** Refuse before anything is reserved or signed. Both sentences are safe to show on any network. */
export function refuseUnsigned(tx: Transaction, account: string, now = Date.now()): void {
  if (!signedBy(tx, account)) throw new PublicRefusal(NOT_SIGNED);
  // A signed transaction is public once it has landed. Its time window is what keeps an old one from
  // being posted again in its account's name; inside the window, lib/posted-once.ts does.
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  if (maxTime !== 0 && maxTime * 1000 < now) throw new PublicRefusal(TOO_LATE);
}

/**
 * The same check on the envelope itself, for a route that leaves the transaction's mark before its
 * handler has read it (worker.ts, signedOnce). Returns the transaction it read.
 *
 * It has to be the account's OWN transaction, not only one that the account signed. A hash covers no
 * signature, so a stranger could build the claim somebody is about to send (its sequence number, its
 * balance and its second are guessable), sign it with a key of their own and name themselves: the mark
 * would lie under the owner's hash, and the owner's first post would be taken for a copy.
 */
export function refuseUnsignedEnvelope(envelope: string, networkPassphrase: string, account: string): Transaction {
  let tx: ReturnType<typeof TransactionBuilder.fromXDR>;
  try {
    tx = TransactionBuilder.fromXDR(envelope, networkPassphrase);
  } catch {
    throw new PublicRefusal("that transaction does not parse");
  }
  if (!(tx instanceof Transaction)) throw new PublicRefusal("send the signed transaction itself, not a fee bump");
  if (tx.source !== account) throw new PublicRefusal(NOT_ITS_OWN);
  refuseUnsigned(tx, account);
  return tx;
}
