/**
 * OLD DEMO LINKS GO BACK TO THE PRACTICE ACCOUNT (testnet).
 *
 * Every demo link (lib/demo-link.ts) is a Claimable Balance the practice account paid for, and most
 * are never claimed: a visitor looks at the page and leaves, or the link waits in the stock until it
 * is too old to hand out (lib/demo-pool.ts). The balance names the practice account as its second
 * claimant from one hour on, and until this module nothing ever used that. Read on 2026-12-14: 509
 * of them held 515.5 practice dollars, a quarter of the faucet's money, and about 508 XLM of
 * reserve, the oldest since July.
 *
 * One run reads the oldest balances that name the practice account and takes back, in ONE
 * transaction, at most DEMO_SWEEP_BATCH that (a) the practice account itself created, so a stranger's
 * balance is never pulled in, (b) have been its own to take for an hour, so a visitor still reading
 * the page keeps the link, and (c) are in an asset it still trusts, because one claim the ledger
 * refuses fails the whole transaction. A link somebody claims in between fails that run too, and the
 * next one reads the list again.
 *
 * It runs in a slot of its own, minutes 7, 22, 37 and 52 of the testnet Worker's second trigger
 * (lib/schedule.ts), for about four requests. The Worker's scheduled handler is its one caller, and
 * test-practice-money.ts drives that handler to hold the slot.
 */
import { Operation, type Horizon } from "@stellar/stellar-sdk";
import type { SponsorConfig } from "./config.js";
import { submitPracticeTx } from "./practice-tx.js";
import type { SponsorSigner } from "./signer.js";

/** Balances taken back in one run; the ledger allows 100 operations in a transaction. */
export const DEMO_SWEEP_BATCH = 50;
/** How long a link is left alone after the practice account may take it back (so two hours from its making). */
export const DEMO_SWEEP_GRACE_SECONDS = 3600;
/** Horizon's largest page; oldest first. */
const PAGE = 200;

/** The fields of a Horizon claimable balance this job reads. */
export interface DemoBalance {
  id: string;
  asset: string;
  sponsor?: string;
  claimants: { destination: string; predicate?: { not?: { abs_before_epoch?: string } } }[];
}

/** The ids of the balances this run may take back, oldest first. Pure: the unit of the suite. */
export function oldDemoLinks(balances: DemoBalance[], practice: string, trusted: ReadonlySet<string>, nowSeconds: number): string[] {
  return balances
    .filter((b) => {
      if (b.sponsor !== practice || !trusted.has(b.asset)) return false;
      const from = Number(b.claimants.find((c) => c.destination === practice)?.predicate?.not?.abs_before_epoch);
      return Number.isFinite(from) && from > 0 && from + DEMO_SWEEP_GRACE_SECONDS <= nowSeconds;
    })
    .slice(0, DEMO_SWEEP_BATCH)
    .map((b) => b.id);
}

export async function sweepDemoLinks(
  server: Horizon.Server,
  config: SponsorConfig,
  practice: SponsorSigner,
  now = Date.now(),
): Promise<{ looked: number; taken: number; hash?: string }> {
  const page = await server.claimableBalances().claimant(practice.publicKey()).limit(PAGE).call();
  const balances = page.records as unknown as DemoBalance[];
  if (balances.length === 0) return { looked: 0, taken: 0 };
  const account = await server.loadAccount(practice.publicKey());
  const trusted = new Set(account.balances.flatMap((b) => ("asset_code" in b && "asset_issuer" in b ? [`${b.asset_code}:${b.asset_issuer}`] : [])));
  const ids = oldDemoLinks(balances, practice.publicKey(), trusted, Math.floor(now / 1000));
  if (ids.length === 0) return { looked: balances.length, taken: 0 };
  const { hash } = await submitPracticeTx(server, config, practice, ids.map((balanceId) => Operation.claimClaimableBalance({ balanceId })));
  return { looked: balances.length, taken: ids.length, hash };
}
