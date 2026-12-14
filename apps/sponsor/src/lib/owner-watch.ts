/**
 * WHO CONTROLS THE ESCROW: its owner, and who can sign for that owner.
 *
 * The escrow's owner may pause new escrow and propose an upgrade (contracts/lumen-drop). Two things
 * decide who that really is, and until 2026-12-12 nothing watched either as STATE:
 *
 *   1. the owner address the escrow's instance holds. A transfer of ownership emits an event the
 *      governance scan pages, but an event is read once, in the run that scans its ledger; the
 *      address in the instance is there on every run;
 *   2. when that owner is a classic account, its signers, their weights and its thresholds. A
 *      signer added, a weight raised or a threshold lowered changes who can act as the owner and
 *      touches the escrow not at all: no contract event, no change of code, nothing the other
 *      checks read. It is also how somebody who holds enough keys today locks the others out
 *      before an upgrade they proposed can be cancelled.
 *
 * This module is the pure half: it reads both out of ledger entries the watchdog already has or
 * fetches in a batch it makes anyway, puts them in one line a person can review in a diff, and
 * says in words what differs between two such lines. It makes no request and knows no alert; the
 * check that raises the pages is `checkOwner` in lib/watchdog.ts.
 *
 * WHAT THE LEDGER HOLDS, read from both live escrows on 2026-12-11:
 *   - the instance's storage has a key `["Owner"]` (a one-symbol vector, OpenZeppelin
 *     stellar-access 0.7.2 `OwnableStorageKey::Owner`) whose value is the owner's address. A
 *     contract whose ownership was renounced has no such key;
 *   - an account entry carries `thresholds`, four bytes: the master key's weight, then the low,
 *     medium and high thresholds; and `signers`, each a key and a weight.
 * A contract call authorized by a classic account must carry signatures whose weights add up to the
 * MEDIUM threshold, and only Ed25519 signers of the account count (soroban-env-host 30.0.1,
 * builtin_contracts/account_contract.rs). Changing the signers themselves takes the HIGH threshold.
 */
import { Address, SignerKey, StrKey, xdr } from "@stellar/stellar-sdk";

/** One signer of an account, by its address form (G... for a key; T..., X... or P... for the other kinds). */
export interface OwnerSigner {
  key: string;
  weight: number;
}

/**
 * Who controls the escrow:
 *   none      the instance names no owner (ownership renounced): nothing can be paused or upgraded
 *   contract  the owner is a contract; its own rules decide, and this module cannot read them
 *   account   the owner is a classic account, with what its entry says about signing for it
 */
export type OwnerControl =
  | { kind: "none" }
  | { kind: "contract"; owner: string }
  | { kind: "account"; owner: string; master: number; low: number; med: number; high: number; signers: OwnerSigner[] };

/** The instance storage key OpenZeppelin's Ownable keeps the owner under. */
const OWNER_KEY = "Owner";

/**
 * The owner address in an escrow's instance entry: an address, `null` when the storage has no
 * `["Owner"]` key (renounced), or `undefined` when the entry is not a contract instance this code
 * can read at all. The last two are different facts and are never folded together: one is a state
 * of the escrow, the other a read that told us nothing.
 */
export function ownerOfInstance(instanceEntryXdr: string): string | null | undefined {
  try {
    const val = xdr.LedgerEntryData.fromXDR(instanceEntryXdr, "base64").contractData().val();
    if (val.switch().name !== "scvContractInstance") return undefined;
    for (const entry of val.instance().storage() ?? []) {
      const key = entry.key();
      if (key.switch().name !== "scvVec") continue;
      const parts = key.vec() ?? [];
      if (parts.length !== 1 || parts[0]!.switch().name !== "scvSymbol" || parts[0]!.sym().toString() !== OWNER_KEY) continue;
      const value = entry.val();
      return value.switch().name === "scvAddress" ? Address.fromScVal(value).toString() : undefined;
    }
    return null;
  } catch {
    return undefined;
  }
}

/** Whether an owner address is a classic account (G...), which has an account entry to read. */
export function isAccountOwner(owner: string): boolean {
  return StrKey.isValidEd25519PublicKey(owner);
}

/** The ledger key of an account's entry, for `getLedgerEntries`. */
export function accountLedgerKey(accountId: string): xdr.LedgerKey {
  return xdr.LedgerKey.account(
    new xdr.LedgerKeyAccount({ accountId: xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(accountId)) }),
  );
}

/** Whether a ledger entry (base64 `LedgerEntryData`) is an account entry. */
export function isAccountEntry(entryXdr: string): boolean {
  try {
    return xdr.LedgerEntryData.fromXDR(entryXdr, "base64").switch().name === "account";
  } catch {
    return false;
  }
}

const bySignerKey = (a: OwnerSigner, b: OwnerSigner): number => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);

/**
 * What an account entry says about signing for `owner`, or null when the entry is not that
 * account's (another account's entry, or not an account entry at all).
 */
export function controlOfAccount(owner: string, accountEntryXdr: string): OwnerControl | null {
  try {
    const data = xdr.LedgerEntryData.fromXDR(accountEntryXdr, "base64");
    if (data.switch().name !== "account") return null;
    const account = data.account();
    if (StrKey.encodeEd25519PublicKey(account.accountId().ed25519()) !== owner) return null;
    const thresholds = account.thresholds();
    if (thresholds.length !== 4) return null;
    const signers = account
      .signers()
      .map((s) => ({ key: SignerKey.encodeSignerKey(s.key()), weight: s.weight() }))
      .sort(bySignerKey);
    return { kind: "account", owner, master: thresholds[0]!, low: thresholds[1]!, med: thresholds[2]!, high: thresholds[3]!, signers };
  } catch {
    return null;
  }
}

/** What one reading of the ledger says about the escrow's owner. */
export type OwnerObservation =
  /** The owner, and for an account what it takes to act as it. */
  | { state: "read"; control: OwnerControl }
  /** The instance's Owner key holds something that is no address: who owns the escrow is unobserved. */
  | { state: "owner-unread" }
  /** The owner is a classic account and the ledger holds no entry for it. */
  | { state: "account-missing"; owner: string }
  /** The entry answered for the owner's account is not that account's: its signers are unobserved. */
  | { state: "account-unread"; owner: string };

/**
 * Turn the two things a reader fetched (the owner an instance names, as `ownerOfInstance` returns
 * it, and that owner's account entry when it asked for one) into one observation. The watchdog and
 * the `owner-pin` CLI both go through here, so the line a person pins is read by the same rules
 * the check applies to it.
 */
export function observeOwner(owner: string | null | undefined, ownerAccountEntryXdr: string | undefined): OwnerObservation {
  if (owner === undefined) return { state: "owner-unread" };
  if (owner === null) return { state: "read", control: { kind: "none" } };
  if (!isAccountOwner(owner)) return { state: "read", control: { kind: "contract", owner } };
  if (!ownerAccountEntryXdr) return { state: "account-missing", owner };
  const control = controlOfAccount(owner, ownerAccountEntryXdr);
  return control ? { state: "read", control } : { state: "account-unread", owner };
}

/** How many keys act as this owner, in words; for the info line and the CLI. */
export function describeActing(control: OwnerControl): string {
  if (control.kind === "contract") return "the owner is a contract, whose own rules this check does not read";
  if (control.kind === "none") return "nothing can pause or upgrade this escrow";
  const keys = fewestKeysToAct(control);
  if (keys === null) return "no set of its keys reaches the medium threshold, so nobody can act as the owner";
  return keys === 1 ? "ONE key alone can act as the owner" : `${keys} keys together act as the owner`;
}

/**
 * One line for a pin, a baseline and a page. Versioned, in a fixed order, signers sorted by key, so
 * two readings of the same state are the same text:
 *
 *   v1 owner=G... master=1 thresholds=2/2/2 signers=GA...:1,GB...:1
 *   v1 owner=C... contract
 *   v1 owner=none
 */
export function describeControl(control: OwnerControl): string {
  if (control.kind === "none") return "v1 owner=none";
  if (control.kind === "contract") return `v1 owner=${control.owner} contract`;
  const signers = [...control.signers].sort(bySignerKey).map((s) => `${s.key}:${s.weight}`).join(",");
  return `v1 owner=${control.owner} master=${control.master} thresholds=${control.low}/${control.med}/${control.high} signers=${signers || "-"}`;
}

/** A weight or a threshold: one byte. */
function byteOf(text: string | undefined): number | null {
  if (text === undefined || !/^\d{1,3}$/.test(text)) return null;
  const n = Number(text);
  return n <= 255 ? n : null;
}

const SIGNER_PREFIXES = new Set(["G", "T", "X", "P"]);

/**
 * Read a line `describeControl` wrote. Strict: anything else is null, so a mistyped pin is reported
 * as a pin that does not parse and never as a pin that happens to match.
 */
export function parseControl(text: string): OwnerControl | null {
  const parts = text.trim().split(/\s+/);
  if (parts[0] !== "v1" || !parts[1]?.startsWith("owner=")) return null;
  const owner = parts[1].slice("owner=".length);
  if (owner === "none") return parts.length === 2 ? { kind: "none" } : null;
  if (StrKey.isValidContract(owner)) return parts.length === 3 && parts[2] === "contract" ? { kind: "contract", owner } : null;
  if (!StrKey.isValidEd25519PublicKey(owner) || parts.length !== 5) return null;
  const master = parts[2]!.startsWith("master=") ? byteOf(parts[2]!.slice("master=".length)) : null;
  const levels = parts[3]!.startsWith("thresholds=") ? parts[3]!.slice("thresholds=".length).split("/") : [];
  const [low, med, high] = levels.length === 3 ? levels.map(byteOf) : [null, null, null];
  if (master === null || low === null || med === null || high === null || low === undefined || med === undefined || high === undefined) return null;
  if (!parts[4]!.startsWith("signers=")) return null;
  const list = parts[4]!.slice("signers=".length);
  const signers: OwnerSigner[] = [];
  if (list !== "-") {
    for (const item of list.split(",")) {
      const cut = item.lastIndexOf(":");
      const key = cut > 0 ? item.slice(0, cut) : "";
      const weight = cut > 0 ? byteOf(item.slice(cut + 1)) : null;
      if (weight === null || !/^[A-Z2-7]{56,}$/.test(key) || !SIGNER_PREFIXES.has(key[0]!)) return null;
      if (key[0] === "G" && !StrKey.isValidEd25519PublicKey(key)) return null;
      if (signers.some((s) => s.key === key)) return null;
      signers.push({ key, weight });
    }
  }
  return { kind: "account", owner, master, low, med, high, signers: signers.sort(bySignerKey) };
}

/** A short form of an address for a sentence: enough to find it, not the whole key. */
const short = (address: string): string => (address.length > 12 ? `${address.slice(0, 6)}...${address.slice(-4)}` : address);

/**
 * How many of the account's own keys a contract call by it needs, at the fewest: the smallest set
 * of Ed25519 keys (the master key and the G... signers) whose weights reach the medium threshold.
 * Null when no set does, which is an owner nobody can act as. A medium threshold of 0 is met by any
 * one signature of a key that has weight (the host requires at least one).
 */
export function fewestKeysToAct(control: OwnerControl): number | null {
  if (control.kind !== "account") return null;
  const weights = [control.master, ...control.signers.filter((s) => s.key.startsWith("G")).map((s) => s.weight)]
    .filter((w) => w > 0)
    .sort((a, b) => b - a);
  let sum = 0;
  for (let i = 0; i < weights.length; i++) {
    sum += weights[i]!;
    if (sum >= Math.max(control.med, 1)) return i + 1;
  }
  return null;
}

/**
 * What differs between the reading we expect and the one the ledger gives, in words, the change of
 * owner first. Empty when the two are the same state.
 */
export function controlChanges(expected: OwnerControl, observed: OwnerControl): string[] {
  if (describeControl(expected) === describeControl(observed)) return [];
  const ownerOf = (c: OwnerControl): string => (c.kind === "none" ? "none" : c.owner);
  if (ownerOf(expected) !== ownerOf(observed)) {
    if (observed.kind === "none") return [`the escrow has NO owner any more (it was ${ownerOf(expected)}): ownership was renounced, and nothing can pause or upgrade it again`];
    if (expected.kind === "none") return [`the escrow has an owner again, ${observed.owner}, where none was expected`];
    return [`the escrow's owner is now ${observed.owner}, expected ${ownerOf(expected)}`];
  }
  if (expected.kind !== "account" || observed.kind !== "account") {
    return [`the owner ${ownerOf(observed)} reads as ${observed.kind === "account" ? "a classic account" : `a ${observed.kind}`}, expected ${expected.kind === "account" ? "a classic account" : `a ${expected.kind}`}`];
  }
  const changes: string[] = [];
  const before = new Map(expected.signers.map((s) => [s.key, s.weight]));
  const after = new Map(observed.signers.map((s) => [s.key, s.weight]));
  for (const [key, weight] of after) {
    if (!before.has(key)) changes.push(`signer ${key} was ADDED with weight ${weight}`);
    else if (before.get(key) !== weight) changes.push(`signer ${key} went from weight ${before.get(key)} to ${weight}`);
  }
  for (const [key, weight] of before) if (!after.has(key)) changes.push(`signer ${key} (weight ${weight}) was REMOVED`);
  if (expected.master !== observed.master) changes.push(`the master key's weight went from ${expected.master} to ${observed.master}`);
  if (expected.med !== observed.med) changes.push(`the medium threshold, which a call on the escrow must meet, went from ${expected.med} to ${observed.med}`);
  if (expected.high !== observed.high) changes.push(`the high threshold, which changing the signers must meet, went from ${expected.high} to ${observed.high}`);
  if (expected.low !== observed.low) changes.push(`the low threshold went from ${expected.low} to ${observed.low}`);
  const was = fewestKeysToAct(expected);
  const now = fewestKeysToAct(observed);
  if (was !== now) {
    const say = (n: number | null): string => (n === null ? "no set of its keys" : n === 1 ? "ONE key alone" : `${n} keys together`);
    changes.push(`acting as the owner (${short(observed.owner)}) took ${say(was)} and now takes ${say(now)}`);
  }
  return changes;
}
