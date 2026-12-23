/**
 * What the operator CLIs share when they read a live deployment (read-only, no keys):
 *
 *   readDeployment       the escrow, the sponsor (fee) account and the USDC issuer, as the
 *                        deployment's own /health reports them, checked against the network asked for
 *   feePaidTransactions  the history of an account on Horizon, newest first, bounded by a date and a
 *                        page count: every relayed deposit is a fee-bump that account paid for
 *   wranglerVar(s)       what wrangler.toml gives the Worker of one network
 *   runningCode          the sha256 of the code an escrow runs, read from the ledger
 *   argValue / argFail   the two argv helpers every one of these CLIs repeats
 *
 * Used by return-backfill (list links deposited before the return index existed) and
 * escrow-snapshot (write an escrow's live state for the contract's upgrade rehearsal).
 */
import { readFileSync } from "node:fs";
import { Horizon, rpc, xdr } from "@stellar/stellar-sdk";
import type { StellarNetwork } from "../lib/config.js";
import { readInstance } from "../lib/escrow-snapshot.js";

export const SPONSOR_URL: Record<StellarNetwork, string> = {
  testnet: "https://lumenia-sponsor.avakit.workers.dev",
  mainnet: "https://lumenia-sponsor-mainnet.avakit.workers.dev",
};

/**
 * The accounts a deployment paid its relayed fees from before the one its /health names today. What they
 * relayed is this service's to send home too, and only their own histories name it. Mainnet's first
 * sponsor account was replaced on 2026-08-08, and three links it carried on 2026-07-26 are still open.
 */
const EARLIER_SPONSORS: Record<StellarNetwork, readonly string[]> = {
  testnet: [],
  mainnet: ["GDPKVOT7VIFJLTZR6QRLOXISA4EWORAPVHB23LSGZEBMF4KYBHJ4JWWO"],
};

/**
 * One `NAME = "value"` line of wrangler.toml as the named Worker would receive it: the top-level
 * [vars] for testnet, [env.mainnet.vars] for mainnet (vars do not inherit between the two).
 * Undefined when that Worker's block declares no such line. `toml` is for tests.
 */
export function wranglerVar(network: StellarNetwork, name: string, toml: string = readFileSync(new URL("../../wrangler.toml", import.meta.url), "utf8")): string | undefined {
  const [testnetPart = "", mainnetPart = ""] = toml.split("\n[env.mainnet]\n");
  const line = new RegExp(`^${name.replace(/[^A-Z0-9_]/g, "")}[ \\t]*=[ \\t]*"([^"]*)"[ \\t]*$`, "m").exec(network === "mainnet" ? mainnetPart : testnetPart);
  return line?.[1];
}

/** Every `NAME = "value"` line of the same block, for a local run that has to see what the Worker sees. */
export function wranglerVars(network: StellarNetwork, toml: string = readFileSync(new URL("../../wrangler.toml", import.meta.url), "utf8")): Record<string, string> {
  const header = network === "mainnet" ? "\n[env.mainnet.vars]\n" : "\n[vars]\n";
  const at = `\n${toml}`.indexOf(header);
  if (at < 0) return {};
  const block = `\n${toml}`.slice(at + header.length).split(/\n\[/)[0]!;
  return Object.fromEntries([...block.matchAll(/^([A-Z][A-Z0-9_]*)[ \t]*=[ \t]*"([^"]*)"[ \t]*$/gm)].map((m) => [m[1]!, m[2]!]));
}

/** The sha256 of the code a contract runs, from the first of these endpoints that has it; null when none had. */
export async function runningCode(rpcUrls: readonly string[], contract: string): Promise<string | null> {
  for (const url of rpcUrls) {
    try {
      const entry = await new rpc.Server(url).getContractData(contract, xdr.ScVal.scvLedgerKeyContractInstance());
      const hash = readInstance(entry.val).wasmHash?.toString("hex");
      if (hash) return hash;
    } catch {
      // the next endpoint is asked
    }
  }
  return null;
}

export function argValue(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

/** Print a usage error under the CLI's name and exit 2 (1 is kept for a run that failed). */
export function argFail(cli: string, message: string): never {
  console.error(`${cli}: ${message}`);
  process.exit(2);
}

/** `--network testnet|mainnet`, required. */
export function networkArg(cli: string): StellarNetwork {
  const n = argValue("--network");
  return n === "testnet" || n === "mainnet" ? n : argFail(cli, "--network testnet|mainnet is required");
}

export interface Deployment {
  network: StellarNetwork;
  sponsorUrl: string;
  /** The escrow (LumenDrop) the deployment relays into. */
  contract: string;
  /** The account that pays the relayed fees: the sponsor account. */
  feeAccount: string;
  /** Every account whose history can hold a deposit this service relayed: that one, then the earlier ones. */
  feeAccounts: string[];
  usdcIssuer?: string;
}

/**
 * Ask the deployment what it runs. `--contract` and `--fee-account` override what /health says; a
 * deployment that serves another network is refused rather than read.
 */
export async function readDeployment(
  cli: string,
  network: StellarNetwork,
  over: { sponsorUrl?: string; contract?: string; feeAccount?: string } = {},
): Promise<Deployment> {
  const sponsorUrl = (over.sponsorUrl ?? SPONSOR_URL[network]).replace(/\/$/, "");
  const res = await fetch(`${sponsorUrl}/health`);
  if (!res.ok) argFail(cli, `${sponsorUrl}/health answered ${res.status}`);
  const health = (await res.json()) as { network?: string; account?: string; sponsorPublicKey?: string; contract?: string; usdcIssuer?: string };
  if (health.network !== network) argFail(cli, `${sponsorUrl} serves ${String(health.network)}, not ${network}`);
  const contract = over.contract ?? health.contract;
  const feeAccount = over.feeAccount ?? health.account ?? health.sponsorPublicKey;
  if (!contract || !/^C[A-Z2-7]{55}$/.test(contract)) argFail(cli, "no escrow contract (pass --contract)");
  if (!feeAccount || !/^G[A-Z2-7]{55}$/.test(feeAccount)) argFail(cli, "no fee account (pass --fee-account)");
  const feeAccounts = over.feeAccount ? [feeAccount] : [feeAccount, ...EARLIER_SPONSORS[network]];
  return { network, sponsorUrl, contract, feeAccount, feeAccounts, ...(health.usdcIssuer ? { usdcIssuer: health.usdcIssuer } : {}) };
}

/**
 * An account's successful transactions, newest first: their hash and envelope. Stops at `sinceMs`
 * (older ones are not read) and after `maxPages` pages of 200, saying so through `log`.
 */
export async function* feePaidTransactions(
  horizon: Horizon.Server,
  account: string,
  opts: { sinceMs?: number; maxPages: number; log?: (line: string) => void },
): AsyncIterable<{ hash: string; envelopeXdr: string }> {
  const since = opts.sinceMs ?? Number.NEGATIVE_INFINITY;
  let page = await horizon.transactions().forAccount(account).order("desc").limit(200).includeFailed(false).call();
  for (let n = 1; page.records.length > 0; n++) {
    for (const t of page.records) {
      if (Date.parse(t.created_at) < since) return;
      yield { hash: t.hash, envelopeXdr: t.envelope_xdr };
    }
    if (n >= opts.maxPages) {
      opts.log?.(`  stopped at ${opts.maxPages} pages; older history was not read`);
      return;
    }
    if (n % 10 === 0) opts.log?.(`  ...${n * 200} transactions read`);
    page = await page.next();
  }
}

/** The same for several accounts, one after the other: the bounds hold for each of them. */
export async function* relayedTransactions(horizon: Horizon.Server, accounts: readonly string[], opts: Parameters<typeof feePaidTransactions>[2]): ReturnType<typeof feePaidTransactions> {
  for (const account of accounts) yield* feePaidTransactions(horizon, account, opts);
}

/** `--since YYYY-MM-DD` as milliseconds (undefined when absent), `--max-pages N` (default 250). */
export function historyArgs(cli: string): { sinceMs?: number; since?: string; maxPages: number } {
  const maxPages = Number(argValue("--max-pages") ?? "250");
  if (!Number.isSafeInteger(maxPages) || maxPages <= 0) argFail(cli, "--max-pages must be a positive whole number");
  const since = argValue("--since");
  if (since === undefined) return { maxPages };
  const sinceMs = Date.parse(`${since}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(since) || !Number.isFinite(sinceMs)) argFail(cli, "--since must be YYYY-MM-DD");
  return { sinceMs, since, maxPages };
}
