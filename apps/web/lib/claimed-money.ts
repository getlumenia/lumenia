/**
 * Money a claim left on this device when no home account could be opened for it.
 *
 * A v1 practice claim ends in two steps (lib/claim-home.ts): the money lands in the link's own
 * account, then a home account is opened on this device and the money moves into it. When the home
 * could not be opened (the sponsor's day for this connection was full, the line dropped, the tab was
 * closed in between), the claim said "It's in your account", which was true, and /home answered
 * "No money here yet", which was not: /home gathers money INTO a home, and nothing made one. Found
 * on 2026-12-14 by e2e/recovery.spec.ts, on a connection that had used up its new accounts.
 *
 * This is that missing step. /home runs it when the device keeps accounts and none of them is a
 * home (components/brand/ClaimedMoney.tsx); once one is open, /home's own gathering moves the money
 * in. Practice money only: such an account can only come from a practice link, and on real money an
 * account is opened by /welcome, after an approval.
 */
import { Keypair } from "@stellar/stellar-sdk";
import { classifyClaimError, type ClaimErrorInfo } from "./claim-error";
import { openHome, type HomeDeps } from "./claim-home";
import { loadTotalUsd } from "./horizon";
import { getHome, savePhase1 } from "./keystore";
import { activeNetwork } from "./network";
import { localSignerFromSeed } from "./signer";
import { prepareAccount } from "./sponsor";

/** The real steps, on the network this device is on. */
const steps: HomeDeps = {
  getHome,
  saveAccount: (pubkey, seed, kind) => savePhase1(pubkey, seed, kind),
  openAccount: async (seed) => {
    const net = activeNetwork();
    if (net.isMainnet) throw new Error("not on the practice network");
    await prepareAccount({ sponsorUrl: net.sponsorUrl, signer: localSignerFromSeed(seed), net });
  },
  newKeypair: () => Keypair.random(),
};

/**
 * What these accounts hold together, or null when they hold nothing. Throws when the ledger could
 * not be read: that is not an answer, and must not be shown as "no money".
 */
export async function readClaimedMoney(
  addresses: string[],
  totalOf: (addresses: string[]) => Promise<{ usd: string }> = loadTotalUsd,
): Promise<string | null> {
  if (addresses.length === 0) return null;
  const { usd } = await totalOf(addresses);
  return Number.parseFloat(usd) > 0 ? usd : null;
}

export type HomeOpened =
  /** This device has a home now (opened here, or by another tab first). */
  | { opened: true }
  /** It could not be opened; the money has not moved and the next try starts from nothing. */
  | { opened: false; why: ClaimErrorInfo };

let opening: Promise<HomeOpened> | null = null;

/** Open the home account this device is missing. Two callers at once share one try, and one account. */
export function openHomeForClaimedMoney(deps: HomeDeps = steps): Promise<HomeOpened> {
  opening ??= (async (): Promise<HomeOpened> => {
    try {
      if (!(await deps.getHome())) await openHome(deps);
      return { opened: true };
    } catch (e) {
      return { opened: false, why: classifyClaimError(e) };
    }
  })().finally(() => {
    opening = null;
  });
  return opening;
}
