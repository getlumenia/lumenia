/**
 * Arithmetic on the XLM an account holds: reading an amount, showing one, and what can be spent of
 * it after the ledger's own minimum. Integers all the way through, nothing fetched and nothing
 * signed. Out of lib/swap.ts, which builds the conversion itself and brings @stellar/stellar-sdk
 * with it, because /add-money only asks whether there is anything to convert. swap.ts re-exports it.
 */
/**
 * Below this there is nothing worth a transaction: the network fee and a thin book eat it, and the
 * screen says so instead of offering a button that spends more than it moves.
 */
export const MIN_CONVERT_XLM = "1";

const SCALE = 10_000_000n;
/** One base reserve on both networks today (0.5 XLM). */
const BASE_RESERVE_STROOPS = 5_000_000n;
/**
 * Kept back on top of the ledger's own minimum. It pays the fee for this transaction and the next
 * few, and it is what stops "convert everything" from leaving an account that cannot pay to move.
 */
const FEE_HEADROOM_STROOPS = 5_000_000n;

/** Decimal string to integer stroops. Money never crosses a module boundary as a float. */
export function toStroops(dec: string): bigint {
  const raw = (dec ?? "").trim();
  if (!/^\d+(\.\d{1,7})?$/.test(raw)) throw new Error(`not an amount this app can read: ${raw || "(empty)"}`);
  const [whole, frac = ""] = raw.split(".");
  return BigInt(whole) * SCALE + BigInt((frac + "0000000").slice(0, 7));
}

/** Integer stroops back to the 7dp string Horizon and the XDR both speak. */
export function fromStroops(s: bigint): string {
  const whole = s / SCALE;
  const frac = (s % SCALE).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}

/**
 * The same number, readable. Trailing zeros only: the value itself is never rounded for display,
 * because the figure on screen is the figure that gets signed.
 */
export function formatXlm(dec: string): string {
  const trimmed = dec.includes(".") ? dec.replace(/0+$/, "").replace(/\.$/, "") : dec;
  return trimmed || "0";
}

/** The ledger facts a reserve calculation needs (lib/horizon.ts::loadXlmBalance reads them). */
export interface XlmHolding {
  xlm: string;
  subentryCount: number;
  numSponsoring: number;
  numSponsored: number;
}

/**
 * What this account can actually spend, from the reserves the LEDGER holds against it.
 *
 * A flat buffer is wrong here, and wrong in the direction that fails on the last and most visible
 * tap. A fully sponsored Lumenia account owes nothing (its account entry and its USDC trustline are
 * both paid for by the sponsor: 2 + 1 + 0 - 3 = 0 entries of its own, verified on testnet), while
 * an account funded from an outside wallet owes 1.5 XLM for the same two things. A flat 1.0 floor
 * would offer the second account a conversion it cannot pay for, and `op_underfunded` is the
 * answer after it has been signed.
 *
 * min balance = (2 + subentries + sponsoring - sponsored) * base reserve, then half a lumen more of
 * headroom for the fee. Always a 7dp string, "0.0000000" when there is nothing to spend.
 */
export function spendableXlm(holding: XlmHolding): string {
  const entries = 2 + holding.subentryCount + holding.numSponsoring - holding.numSponsored;
  const owed = (entries > 0 ? BigInt(entries) : 0n) * BASE_RESERVE_STROOPS;
  const spendable = toStroops(holding.xlm) - owed - FEE_HEADROOM_STROOPS;
  return fromStroops(spendable > 0n ? spendable : 0n);
}

/** Is there enough here to be worth one transaction? */
export function shouldOfferConversion(spendable: string): boolean {
  return toStroops(spendable) >= toStroops(MIN_CONVERT_XLM);
}
