/**
 * An escrow's live state, written for the contract's upgrade rehearsal (SOW 3 D2).
 *
 * contracts/lumen-drop/src/rehearsal.rs loads this file into a test environment and walks the real
 * upgrade path over what the network holds today: 0.2.0 -> 0.3.0 (one step) -> the seven-day
 * proposal -> 0.4.0, then sends every expired link home. The entries come from RPC
 * `getLedgerEntries` (cli/escrow-snapshot.ts); this module holds the pure parts: the storage keys,
 * exactly as the contract and the USDC contract encode them, the two reads of a stored value the
 * collection needs, and the file format.
 *
 * FORMAT (plain text, one record per line, so the Rust side needs no JSON dependency):
 *
 *   lumendrop-escrow-snapshot 1
 *   network <testnet|mainnet>
 *   network_id <hex sha256 of the passphrase>
 *   protocol <n>  sequence <n>  timestamp <unix s>  base_reserve <stroops>
 *   min_persistent_ttl <n>  min_temp_ttl <n>  max_entry_ttl <n>          (one per line)
 *   escrow <C...>
 *   token <C...>
 *   link <drop|pool> <hex> <open|settled|missing>
 *   entry <live_until|-> <LedgerKey hex XDR> <LedgerEntry hex XDR>
 *
 * Every value in it is public ledger data. The file is still kept out of git (sender addresses,
 * bundled): see contracts/lumen-drop/rehearsal/README.md.
 */
import { Address, Asset, StrKey, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { IndexedLink } from "./return-index.js";

export const SNAPSHOT_FORMAT = "lumendrop-escrow-snapshot 1";

const contractData = (contract: string, key: xdr.ScVal) =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({ contract: Address.fromString(contract).toScAddress(), key, durability: xdr.ContractDataDurability.persistent() }),
  );

/** A contract's instance entry. */
export const instanceKey = (contract: string): xdr.LedgerKey => contractData(contract, xdr.ScVal.scvLedgerKeyContractInstance());

/** The escrow's record of one link: `DataKey::Drop(link)` / `DataKey::Pool(link)` (`#[contracttype]`: a vector of the variant's name and its field). */
export const linkKey = (contract: string, link: IndexedLink): xdr.LedgerKey =>
  contractData(contract, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(link.kind === "drop" ? "Drop" : "Pool"), xdr.ScVal.scvBytes(Buffer.from(link.linkHex, "hex"))]));

/** A Stellar Asset Contract's balance entry for a contract holder: `Balance(holder)`. A G-address holds its balance in a trustline instead. */
export const sacBalanceKey = (token: string, holder: string): xdr.LedgerKey =>
  contractData(token, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(holder).toScVal()]));

export const codeKey = (wasmHash: Buffer): xdr.LedgerKey => xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: wasmHash }));

export const accountKey = (account: string): xdr.LedgerKey =>
  xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(account)) }));

export const trustlineKey = (account: string, asset: Asset): xdr.LedgerKey =>
  xdr.LedgerKey.trustline(
    new xdr.LedgerKeyTrustLine({ accountId: xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(account)), asset: asset.toTrustLineXDRObject() }),
  );

export const stateArchivalKey = (): xdr.LedgerKey =>
  xdr.LedgerKey.configSetting(new xdr.LedgerKeyConfigSetting({ configSettingId: xdr.ConfigSettingId.configSettingStateArchival() }));

/** An upgrade waiting out its notice (LumenDrop 0.3.0 on): the wasm it would install and when it may. */
export interface PendingUpgradeRead {
  wasmHash: Buffer;
  /** Ledger seconds; the install is refused before it. */
  notBefore: number;
}

/**
 * What an escrow instance pins: the code it runs, the USDC contract (`DataKey::Token`) and, from
 * 0.3.0 on, the upgrade waiting out its seven-day notice (`DataKey::PendingUpgrade`, stored as
 * `UpgradeEntry::V1(PendingUpgrade { wasm_hash, not_before, proposed_at })`). The pending wasm's
 * code entry has rent of its own, and the install fails if it archives first (lib/expiry-keeper.ts).
 */
export function readInstance(data: xdr.LedgerEntryData): { wasmHash: Buffer | null; token: string | null; pendingUpgrade: PendingUpgradeRead | null } {
  const instance = data.contractData().val().instance();
  const exe = instance.executable();
  const wasmHash = exe.switch().name === "contractExecutableWasm" ? exe.wasmHash() : null;
  let token: string | null = null;
  let pendingUpgrade: PendingUpgradeRead | null = null;
  for (const e of instance.storage() ?? []) {
    const name = unitVariant(e.key());
    if (name === "Token") token = Address.fromScVal(e.val()).toString();
    if (name === "PendingUpgrade") pendingUpgrade = readPendingUpgrade(e.val());
  }
  return { wasmHash, token, pendingUpgrade };
}

/** The name of a `#[contracttype]` enum variant without fields (a one-symbol vector), else null. */
function unitVariant(key: xdr.ScVal): string | null {
  if (key.switch().name !== "scvVec") return null;
  const items = key.vec() ?? [];
  return items.length === 1 && items[0]!.switch().name === "scvSymbol" ? items[0]!.sym().toString() : null;
}

/** `UpgradeEntry::V1(PendingUpgrade)`; anything else (a layout this code does not know) reads as none. */
function readPendingUpgrade(value: xdr.ScVal): PendingUpgradeRead | null {
  const native = scValToNative(value) as unknown;
  if (!Array.isArray(native) || native[0] !== "V1") return null;
  const fields = native[1] as { wasm_hash?: unknown; not_before?: unknown } | undefined;
  const hash = fields?.wasm_hash;
  if (!(hash instanceof Uint8Array) || hash.length !== 32) return null;
  const notBefore = Number(fields?.not_before);
  return { wasmHash: Buffer.from(hash), notBefore: Number.isFinite(notBefore) ? notBefore : 0 };
}

/** One stored link record, `DropEntry::V1(Drop)` / `PoolEntry::V1(Pool)`: who sent it and whether anything is left in it. */
export function readRecord(kind: IndexedLink["kind"], data: xdr.LedgerEntryData): { sender: string; open: boolean; amount: bigint; expiry: number } {
  const native = scValToNative(data.contractData().val()) as unknown;
  const rec = (Array.isArray(native) && native[0] === "V1" ? native[1] : native) as Record<string, unknown>;
  const sender = String(rec.sender);
  const expiry = Number(rec.expiry);
  if (kind === "drop") {
    const amount = BigInt(rec.amount as bigint);
    return { sender, open: rec.claimed !== true && amount > 0n, amount, expiry };
  }
  const remaining = BigInt(rec.remaining as bigint);
  return { sender, open: remaining > 0n, amount: remaining, expiry };
}

export interface SnapshotMeta {
  network: string;
  networkIdHex: string;
  protocol: number;
  sequence: number;
  timestamp: number;
  baseReserve: number;
  minPersistentTtl: number;
  minTempTtl: number;
  maxEntryTtl: number;
  escrow: string;
  token: string;
}

export interface SnapshotEntry {
  key: xdr.LedgerKey;
  data: xdr.LedgerEntryData;
  lastModified: number;
  liveUntil?: number;
}

export interface SnapshotLink extends IndexedLink {
  state: "open" | "settled" | "missing";
}

/** The file, deterministic for the same inputs: links and entries sorted by their hex. */
export function formatSnapshot(meta: SnapshotMeta, links: SnapshotLink[], entries: SnapshotEntry[]): string {
  const lines = [
    SNAPSHOT_FORMAT,
    `network ${meta.network}`,
    `network_id ${meta.networkIdHex}`,
    `protocol ${meta.protocol}`,
    `sequence ${meta.sequence}`,
    `timestamp ${meta.timestamp}`,
    `base_reserve ${meta.baseReserve}`,
    `min_persistent_ttl ${meta.minPersistentTtl}`,
    `min_temp_ttl ${meta.minTempTtl}`,
    `max_entry_ttl ${meta.maxEntryTtl}`,
    `escrow ${meta.escrow}`,
    `token ${meta.token}`,
  ];
  for (const l of [...links].sort((a, b) => (a.kind + a.linkHex < b.kind + b.linkHex ? -1 : 1))) lines.push(`link ${l.kind} ${l.linkHex} ${l.state}`);
  const rows = entries.map((e) => {
    const entry = new xdr.LedgerEntry({ lastModifiedLedgerSeq: e.lastModified, data: e.data, ext: new xdr.LedgerEntryExt(0) });
    return `entry ${e.liveUntil ?? "-"} ${e.key.toXDR("hex")} ${entry.toXDR("hex")}`;
  });
  rows.sort();
  return [...lines, ...rows, ""].join("\n");
}
