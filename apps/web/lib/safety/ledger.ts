/**
 * The /safety page's ledger reading, pure: the three ledger keys it asks for, built exactly as the
 * contract and the Stellar Asset Contract store them, and the readers that turn the entries the RPC
 * returns into what the page shows. The sponsor builds the same keys in
 * apps/sponsor/src/lib/escrow-snapshot.ts and lib/expiry-keeper.ts; the web build cannot import
 * across that boundary, so they are restated here and held by lib/safety/safety.selftest.ts
 * against keys and entries read from the live networks.
 */
import { Address, scValToNative, xdr } from "@stellar/stellar-sdk";
import { contractMeta, parseBalance, type BalanceView, type MetaEntry } from "./parse";

/* ------------------------------------ keys ------------------------------------ */

const persistentData = (contract: string, key: xdr.ScVal): xdr.LedgerKey =>
  xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contract).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );

/** A contract's instance entry: the code it runs, its instance storage, and that entry's expiry. */
export const instanceKey = (contract: string): xdr.LedgerKey => persistentData(contract, xdr.ScVal.scvLedgerKeyContractInstance());

/** A wasm's code entry, by its sha256 (hex). */
export const codeKey = (wasmHashHex: string): xdr.LedgerKey => {
  if (!/^[0-9a-f]{64}$/i.test(wasmHashHex)) throw new Error("a wasm hash is 64 hex characters");
  return xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash: Buffer.from(wasmHashHex, "hex") }));
};

/** A Stellar Asset Contract's balance entry for a holder: the persistent `Balance(holder)` key. */
export const sacBalanceKey = (token: string, holder: string): xdr.LedgerKey =>
  persistentData(token, xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(holder).toScVal()]));

/* ------------------------------------ entries ------------------------------------ */

export interface FoundEntry {
  data: xdr.LedgerEntryData;
  /** The entry's expiry ledger, when the RPC reported one. */
  liveUntil: number | null;
}

/**
 * RPC `getLedgerEntries`' result as a map from each key (re-encoded, so a match never depends on
 * how the RPC spelled it) to its entry. Records that cannot be decoded are skipped, which the
 * caller then sees as "no entry".
 */
export function entriesByKey(result: unknown): Map<string, FoundEntry> {
  const out = new Map<string, FoundEntry>();
  const list = (result as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(list)) return out;
  for (const e of list as Array<{ key?: unknown; xdr?: unknown; liveUntilLedgerSeq?: unknown }>) {
    if (typeof e?.key !== "string" || typeof e.xdr !== "string") continue;
    try {
      const key = xdr.LedgerKey.fromXDR(e.key, "base64").toXDR("base64");
      const liveUntil = typeof e.liveUntilLedgerSeq === "number" && Number.isSafeInteger(e.liveUntilLedgerSeq) ? e.liveUntilLedgerSeq : null;
      out.set(key, { data: xdr.LedgerEntryData.fromXDR(e.xdr, "base64"), liveUntil });
    } catch {
      /* an undecodable record is no record */
    }
  }
  return out;
}

export interface InstanceRead {
  /** Null when the instance runs something other than uploaded wasm. */
  wasmHash: string | null;
  /** The USDC contract the escrow pins (`DataKey::Token`), when its instance storage names one. */
  token: string | null;
  liveUntil: number | null;
}

/** A contract instance entry: the wasm it runs and the token it pins. Throws on an entry of another kind. */
export function readInstance(entry: FoundEntry): InstanceRead {
  const instance = entry.data.contractData().val().instance();
  const exe = instance.executable();
  const wasmHash = exe.switch().name === "contractExecutableWasm" ? exe.wasmHash().toString("hex") : null;
  let token: string | null = null;
  for (const e of instance.storage() ?? []) {
    const key = e.key();
    if (key.switch().name !== "scvVec") continue;
    const items = key.vec() ?? [];
    if (items.length === 1 && items[0]!.switch().name === "scvSymbol" && items[0]!.sym().toString() === "Token") {
      token = Address.fromScVal(e.val()).toString();
    }
  }
  return { wasmHash, token, liveUntil: entry.liveUntil };
}

export interface CodeRead {
  wasmHash: string;
  /** Null when the network holds no live copy of the code entry. */
  bytes: number | null;
  liveUntil: number | null;
  meta: MetaEntry[];
  /** Set when the wasm's metadata could not be parsed. */
  metaError: string | null;
}

/** A code entry (or its absence) with the wasm's own metadata. Throws on an entry of another kind. */
export function readCode(wasmHash: string, entry: FoundEntry | undefined): CodeRead {
  if (!entry) return { wasmHash, bytes: null, liveUntil: null, meta: [], metaError: null };
  const wasm = entry.data.contractCode().code();
  let meta: MetaEntry[] = [];
  let metaError: string | null = null;
  try {
    meta = contractMeta(new Uint8Array(wasm));
  } catch (e) {
    metaError = (e as Error).message.slice(0, 120);
  }
  return { wasmHash, bytes: wasm.length, liveUntil: entry.liveUntil, meta, metaError };
}

/** A SAC balance entry's `{amount, authorized, clawback}`; null when it is not one. */
export function readBalance(entry: FoundEntry): BalanceView | null {
  try {
    return parseBalance(scValToNative(entry.data.contractData().val()));
  } catch {
    return null;
  }
}
