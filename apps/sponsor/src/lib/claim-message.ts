/**
 * The exact bytes a link key signs to release its money to `payout`, as LumenDrop's `message()`
 * builds them (contracts/lumen-drop/src/lib.rs, pinned there by the test
 * `claim_message_layout_binds_full_context`):
 *
 *   tag (1 byte: 0x01 a single link, 0x02 a group share)
 *   network id (32 bytes: SHA-256 of the network passphrase)
 *   the escrow's address, as ScVal XDR
 *   the link's public key (32 bytes)
 *   the payout address, as ScVal XDR
 *
 * A copy of `claimMessageBytes` in apps/web/lib/lumendrop.ts, which cannot be imported here
 * (apps/web/lib pulls in browser-only modules). Both are held to the same vectors, taken from the
 * deployed escrows' own `claim_message` on 2026-12-11: lumendrop.selftest.ts there, test-canary.ts
 * here. Whoever signs with a link key builds these bytes itself and never signs bytes a server
 * returned: a server that answered with a message naming its own payout, and could see the
 * signature, would hold a valid claim on the link.
 */
import { Address, hash } from "@stellar/stellar-sdk";

export function claimMessageBytes(o: { group: boolean; passphrase: string; contract: string; linkPublicKey: Uint8Array; payout: string }): Buffer {
  if (o.linkPublicKey.length !== 32) throw new Error("a link key is 32 bytes");
  return Buffer.concat([
    Buffer.from([o.group ? 0x02 : 0x01]),
    hash(Buffer.from(o.passphrase, "utf8")),
    Address.fromString(o.contract).toScVal().toXDR(),
    Buffer.from(o.linkPublicKey),
    Address.fromString(o.payout).toScVal().toXDR(),
  ]);
}
