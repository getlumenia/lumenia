/**
 * The protocol tripwire (SOW 3 D3): "a tripwire pages when testnet runs a newer protocol than
 * mainnet." Stellar upgrades testnet first and mainnet weeks later, by a validator vote on a
 * published date. On 2026-11-18 the pinned SDK (16.3.0) could not decode a protocol 30 ledger header
 * while testnet already ran 30 and mainnet was days from its vote: nothing told us, a reading of the
 * docs did. Two alerts, from one read of each network's latest ledger:
 *
 *   - "Testnet runs a newer protocol than mainnet" (testnet N > mainnet M): the heads-up that a
 *     mainnet vote is coming. A one-shot event, keyed by the pair, mailed once and held for
 *     PROTOCOL_HEADS_UP_HOLD_MS, so a gap of several weeks is one mail, not one every six hours.
 *   - "A network runs a protocol this build was not verified against" (either network above
 *     VERIFIED_PROTOCOL): a condition that pages on every run until someone verifies the SDK and the
 *     contract on the new protocol and raises VERIFIED_PROTOCOL with the SDK bump.
 *
 * Runs in the testnet Worker's watchdog only: the signal is the same for every deployment, and one
 * mail is enough (the second watcher on its own host repeats it).
 */
import type { StellarNetwork } from "./config.js";
import { defaultSorobanRpc } from "./config.js";

/**
 * The highest protocol the pinned @stellar/stellar-sdk (16.4.1) was verified to decode end to end:
 * 2026-11-18, getLatestLedger + getLedgers + a claim on testnet at protocol 30. Raise it in the same
 * change that bumps the SDK after verifying the next protocol on testnet.
 */
export const VERIFIED_PROTOCOL = 30;

export const PROTOCOL_AHEAD_TITLE = "Testnet runs a newer protocol than mainnet";
export const PROTOCOL_UNVERIFIED_TITLE = "A network runs a protocol this build was not verified against";
/** How long one heads-up for the same pair of versions stays mailed. */
export const PROTOCOL_HEADS_UP_HOLD_MS = 14 * 24 * 60 * 60 * 1000;

export interface ProtocolReading {
  testnet: number | null;
  mainnet: number | null;
}

export interface ProtocolAlert {
  severity: "page";
  title: string;
  detail: string;
  key?: string;
}

/** One network's protocol version from its RPC's getLatestLedger; null if it could not be read. */
export async function readProtocol(url: string, fetchImpl: typeof fetch = fetch): Promise<number | null> {
  try {
    const r = await fetchImpl(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestLedger" }),
      signal: AbortSignal.timeout(8_000),
    });
    if (!r.ok) return null;
    const v = ((await r.json()) as { result?: { protocolVersion?: unknown } }).result?.protocolVersion;
    return typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;
  } catch {
    return null;
  }
}

export async function readProtocols(
  urls: Partial<Record<StellarNetwork, string>> = {},
  fetchImpl: typeof fetch = fetch,
): Promise<ProtocolReading> {
  const [testnet, mainnet] = await Promise.all([
    readProtocol(urls.testnet ?? defaultSorobanRpc("testnet"), fetchImpl),
    readProtocol(urls.mainnet ?? defaultSorobanRpc("mainnet"), fetchImpl),
  ]);
  return { testnet, mainnet };
}

export function protocolAlerts(r: ProtocolReading, verified = VERIFIED_PROTOCOL): ProtocolAlert[] {
  const alerts: ProtocolAlert[] = [];
  if (r.testnet !== null && r.mainnet !== null && r.testnet > r.mainnet) {
    alerts.push({
      severity: "page",
      title: PROTOCOL_AHEAD_TITLE,
      key: `t${r.testnet}-m${r.mainnet}`,
      detail:
        `Testnet runs protocol ${r.testnet} and mainnet ${r.mainnet}: mainnet's validators vote on the upgrade on a published ` +
        `date (developers.stellar.org/docs/networks/software-versions). Before it: run the offline gate and the nightly ` +
        `claim regression against testnet, and check that the pinned SDK decodes a protocol ${r.testnet} ledger ` +
        `(getLatestLedger, getLedgers) and that the escrow's wasm still simulates.`,
    });
  }
  const above = (["testnet", "mainnet"] as const).filter((n) => r[n] !== null && (r[n] as number) > verified);
  if (above.length > 0) {
    alerts.push({
      severity: "page",
      title: PROTOCOL_UNVERIFIED_TITLE,
      detail:
        `${above.map((n) => `${n} runs protocol ${r[n]}`).join(", ")}, above ${verified}, the newest this build's SDK was ` +
        `verified against. An SDK that cannot decode the new ledger header breaks every read that touches it (it happened ` +
        `with 16.3.0 and protocol 30). Verify on testnet, bump @stellar/stellar-sdk if needed and raise VERIFIED_PROTOCOL ` +
        `(apps/sponsor/src/lib/protocol-tripwire.ts) in the same change.`,
    });
  }
  return alerts;
}
