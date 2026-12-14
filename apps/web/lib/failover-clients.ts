/**
 * The Horizon and Soroban RPC clients of @stellar/stellar-sdk, with the failover of lib/failover.ts
 * underneath. Every client this app builds is one of these four (lib/failover.selftest.ts holds that
 * against the source).
 *
 * In a file of their own for one reason: the rules and failoverFetch need no library, and they are
 * reached from lib/network.ts, which every screen imports for an address or a URL. Beside these
 * constructors they would bring @stellar/stellar-sdk (about 100 KB compressed) in front of the first
 * picture of every one of those screens (lib/on-demand.ts, lib/app-weight.selftest.ts).
 */
import { Horizon, rpc } from "@stellar/stellar-sdk";
import { isLoopbackUrl, withFailover } from "./failover";

/** A Soroban RPC client for `url` with failover to the endpoints registered behind it. */
export function failoverRpc(url: string): rpc.Server {
  return withFailover(new rpc.Server(url, isLoopbackUrl(url) ? { allowHttp: true } : undefined), url);
}

/** A Horizon client for `url` with failover to the endpoints registered behind it. */
export function failoverHorizon(url: string): Horizon.Server {
  return withFailover(new Horizon.Server(url, isLoopbackUrl(url) ? { allowHttp: true } : undefined), url);
}

/**
 * A Soroban RPC client that asks the primary alone (rule 9), for the read whose "nothing there"
 * decides something. It shares the cooldowns: a primary that fails here is skipped by the others.
 */
export function primaryRpc(url: string): rpc.Server {
  return withFailover(new rpc.Server(url, isLoopbackUrl(url) ? { allowHttp: true } : undefined), url, { primaryOnly: true });
}

/** A Horizon client that asks the primary alone (rule 9). */
export function primaryHorizon(url: string): Horizon.Server {
  return withFailover(new Horizon.Server(url, isLoopbackUrl(url) ? { allowHttp: true } : undefined), url, { primaryOnly: true });
}
