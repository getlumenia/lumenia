/**
 * Reading a Stellar account address (G...) without the payment library.
 *
 * Every app screen has to know whether a string is an account address: the request screens check
 * the one in the link, and the passkey flows compare it with the key the passkey names. Taking that
 * from @stellar/stellar-sdk put the whole library (about 100 KB compressed) in front of the first
 * picture of screens that sign nothing. An address is small enough to read here: base32 of one
 * version byte, the 32-byte public key and a CRC-16 of those 33 bytes.
 *
 * Same answer as the library's StrKey on every input, which lib/strkey.selftest.ts checks with
 * random keys and with every way of damaging one. Nothing here makes a signature or a transaction.
 */

/** A G... address is version byte 6 << 3 ("ed25519PublicKey"), which is what makes it start with G. */
const ACCOUNT_VERSION = 6 << 3;
const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

/** CRC-16/XMODEM, the checksum Stellar addresses end with (stored low byte first). */
function crc16(bytes: Uint8Array): number {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

/** The 32-byte public key inside a G... address, or null when it is not a valid one. */
export function accountKeyOf(address: unknown): Uint8Array | null {
  if (typeof address !== "string" || address.length !== 56) return null;
  // 56 characters of 5 bits are exactly the 35 bytes: no padding and no spare bits to check.
  const raw = new Uint8Array(35);
  let buffer = 0;
  let bits = 0;
  let at = 0;
  for (const char of address) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) return null;
    buffer = ((buffer << 5) | value) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      raw[at++] = (buffer >> bits) & 0xff;
    }
  }
  if (raw[0] !== ACCOUNT_VERSION) return null;
  const crc = crc16(raw.subarray(0, 33));
  if (raw[33] !== (crc & 0xff) || raw[34] !== crc >> 8) return null;
  return raw.slice(1, 33);
}

/** Is this a valid account address? The same question as the library's isValidEd25519PublicKey. */
export function isAccountAddress(address: unknown): address is string {
  return accountKeyOf(address) !== null;
}

/**
 * A muxed address (M...) is version byte 12 << 3, then the account's 32-byte key, then an 8-byte id
 * (SEP-23): one account, with the reference tag written into the address. 69 characters: the 43
 * bytes and one spare bit, which must be zero.
 */
const MUXED_VERSION = 12 << 3;

/** Base32 without padding, or null for a character outside the alphabet or spare bits that are not zero. */
function bytesOf(text: string): Uint8Array | null {
  const out = new Uint8Array(Math.floor((text.length * 5) / 8));
  let buffer = 0;
  let bits = 0;
  let at = 0;
  for (const char of text) {
    const value = ALPHABET.indexOf(char);
    if (value < 0) return null;
    buffer = ((buffer << 5) | value) & 0xfff;
    bits += 5;
    if (bits >= 8) {
      bits -= 8;
      out[at++] = (buffer >> bits) & 0xff;
    }
  }
  // One address has one spelling: a spare bit that is set would be a second one.
  return (buffer & ((1 << bits) - 1)) === 0 ? out : null;
}

function textOf(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = ((buffer << 8) | byte) & 0xfff;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += ALPHABET[(buffer >> bits) & 31];
    }
  }
  return bits > 0 ? out + ALPHABET[(buffer << (5 - bits)) & 31] : out;
}

/** The G... address of a 32-byte public key. */
function accountAddressOf(key: Uint8Array): string {
  const raw = new Uint8Array(35);
  raw[0] = ACCOUNT_VERSION;
  raw.set(key, 1);
  const crc = crc16(raw.subarray(0, 33));
  raw[33] = crc & 0xff;
  raw[34] = crc >> 8;
  return textOf(raw);
}

/**
 * The account an address pays: a G... address itself, or for a muxed M... address the G... address
 * of the account inside it. Null for anything that is neither. Two M addresses with another tag on
 * the same account give the same G, which is what lets lib/lookalike.ts tell another tag at the same
 * exchange from a copy of the account. The same answer as the library's MuxedAccount.baseAccount(),
 * which lib/lookalike.selftest.ts checks with random keys and ids and with damaged addresses.
 */
export function baseAccountOf(address: unknown): string | null {
  if (typeof address !== "string") return null;
  if (address.length === 56) return accountKeyOf(address) ? address : null;
  if (address.length !== 69) return null;
  const raw = bytesOf(address);
  if (!raw || raw.length !== 43 || raw[0] !== MUXED_VERSION) return null;
  const crc = crc16(raw.subarray(0, 41));
  if (raw[41] !== (crc & 0xff) || raw[42] !== crc >> 8) return null;
  return accountAddressOf(raw.subarray(1, 33));
}
