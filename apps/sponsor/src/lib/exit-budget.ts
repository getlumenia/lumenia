/**
 * HOW MANY TIMES A DAY THE SPONSOR PAYS FOR ONE ACCOUNT'S WAY OUT.
 *
 * /payout (a cash-out), /sweep (a link's money brought home) and /feebump (a claim) are open to
 * every account on both networks, on purpose: the approved list covers money going in, and nobody is
 * ever refused their own money (lib/pilot.ts). That also let one account have the sponsor pay for as
 * many as it liked, bounded only by the day's fee budget it shares with everybody. This is its own
 * share: far above what a person does in a day, and low enough that one account cannot spend the
 * day.
 *
 * What is counted is the signed transaction, by its hash, not the request. The account signed it
 * (lib/client-signed.ts), but from the moment it lands anybody can read it on the ledger and post a
 * copy, and Horizon answers a copy with the first one's success (measured 2026-12-14). Counted per
 * request, fifty copies closed somebody else's way out until midnight.
 *
 * It fails OPEN (lib/day-count.ts). Every accepted transaction counts, one the ledger refuses
 * included: each costs the sponsor a signature and may cost it a fee.
 */
import type { Transaction } from "@stellar/stellar-sdk";
import { PublicRefusal } from "./caps.js";
import { countToday, dayCountKey } from "./day-count.js";

export const MAX_DAY_EXITS_PER_ACCOUNT = 50;

/** Count `tx` as one way out for `account`, or throw the sentence that says today's are used. */
export async function countExit(account: string, tx: Transaction, now = Date.now()): Promise<void> {
  const verdict = await countToday(
    [
      {
        key: dayCountKey("exits", now, account),
        name: tx.hash().toString("hex"),
        max: MAX_DAY_EXITS_PER_ACCOUNT,
        refusal: `this account has used today's ${MAX_DAY_EXITS_PER_ACCOUNT} free transactions; try again tomorrow`,
      },
    ],
    { counter: "the day's exit counter", now },
  );
  if (!verdict.ok) throw new PublicRefusal(verdict.reason!);
}
