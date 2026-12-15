/**
 * Which passkey opens each account's Face ID backup, as far as this browser knows.
 *
 * A phone keeps ONE Lumenia passkey per account: making another replaces it, and a backup sealed
 * under the old one can then be opened by nobody's face. So a second backup has to use the passkey
 * that is already there, and making one is only for an account that has none. This record is how the
 * app tells the two apart. The id it keeps is public, and opens nothing without the device that
 * holds the key.
 *
 * `stored` is false from the moment a passkey is made until a backup sealed under it has landed. A
 * backup that stopped half way (a wrong code, a lost connection, a closed page) therefore shows as
 * unfinished, and the next one finishes it with the same passkey.
 *
 * WHAT IT CANNOT SEE: a passkey made before this record existed, or one that another phone synced
 * here. Backing up with Face ID still replaces that one, and what is left is the moment between the
 * Face ID prompt and the answer of the server that stores the backup.
 *
 * This file only keeps the record and imports nothing: lib/backup-record.ts, and with it the
 * browser extension, forgets a passkey with its account and has no use for the Face ID prompt. The
 * prompt itself is lib/passkey-prf.ts facePrf.
 *
 * localStorage "lumenia.facekeys" = {"<G...>": {"id": "<credential id, hex>", "stored": boolean}}
 */

export interface FaceKey {
  credentialId: Uint8Array;
  /** Has a backup sealed under this passkey been stored? */
  stored: boolean;
}

const KEY = "lumenia.facekeys";

type Rows = Record<string, { id: string; stored: boolean }>;

function readRows(): Rows {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as unknown;
    return all && typeof all === "object" && !Array.isArray(all) ? (all as Rows) : {};
  } catch {
    return {}; // blocked or unreadable storage: no passkey is known
  }
}

function writeRows(rows: Rows): void {
  try {
    if (Object.keys(rows).length) localStorage.setItem(KEY, JSON.stringify(rows));
    else localStorage.removeItem(KEY);
  } catch {
    /* blocked storage: the next backup makes a passkey, as it did before this record */
  }
}

/** The passkey known for this account, or null. */
export function faceKeyOf(address: string): FaceKey | null {
  const row = readRows()[address];
  if (!row || typeof row.id !== "string" || !/^([0-9a-f]{2})+$/.test(row.id)) return null;
  return { credentialId: Uint8Array.from(row.id.match(/../g)!, (b) => Number.parseInt(b, 16)), stored: row.stored === true };
}

export function rememberFaceKey(address: string, credentialId: Uint8Array, stored: boolean): void {
  const id = [...credentialId].map((b) => b.toString(16).padStart(2, "0")).join("");
  writeRows({ ...readRows(), [address]: { id, stored } });
}

/** A backup sealed under this account's passkey has landed. */
export function markFaceKeyStored(address: string): void {
  const known = faceKeyOf(address);
  if (known) rememberFaceKey(address, known.credentialId, true);
}

export function forgetFaceKey(address: string): void {
  const rows = readRows();
  delete rows[address];
  writeRows(rows);
}

/** The browser is being left (lib/backup-record.ts forgetAllBackupRecords). */
export function forgetAllFaceKeys(): void {
  writeRows({});
}
