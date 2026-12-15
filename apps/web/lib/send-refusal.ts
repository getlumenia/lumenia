/**
 * WHAT A REFUSED SEND TELLS THE SENDER.
 *
 * The sponsor answers a refusal in one plain sentence (apps/sponsor/src/lib, PublicRefusal), and the
 * send screens used to show one line for all of them: "We couldn't finish. Your money hasn't moved.
 * Try again." For a spent day limit the last two words are false: trying again cannot work until
 * tomorrow. The pot screen showed the sponsor's own words instead, which were written for an operator
 * ("canary cap: ... exceeds the daily escrow cap").
 *
 * Every refusal below is given before anything is submitted, and the code that raises it has asked the
 * ledger once whether an earlier copy of the same request got through (lib/lumendrop.ts, postDeposit).
 * So "your money hasn't moved" is true but for one rare case, a copy still on its way into a ledger at
 * that moment: such a send is set aside and asked about again, and the app corrects itself when it
 * lands (lib/refused-sends.ts).
 *
 * A sentence this module does not know answers null and the screen keeps its general line. The escrow's
 * own refusals, read before anything is signed, are lib/deposit-refusal.ts, and the pilot's, a 403, is
 * pilotRefusal below: it comes with what the person can do about it.
 */
import { shortAddress } from "./account-label";
import { copy } from "./copy";
import { formatUsd } from "./money";
import { standingCopy } from "./pilot-access";

/** The sponsor's own sentence in an error the send code raised ("/v2-deposit -> 400: {"error":"..."}"). */
export function sponsorReason(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e ?? "");
  return /"error"\s*:\s*"((?:[^"\\]|\\.)*)"/.exec(message)?.[1] ?? "";
}

/**
 * The pilot's refusal of an account that HAS used real money: every send it was given is spent. `limit`
 * is how many that was, null when the sentence does not say. Null for any other error.
 */
export function pilotLimitReached(e: unknown): { limit: number | null } | null {
  const why = /pilot limit reached(?:: (\d{1,6}))?/i.exec(sponsorReason(e));
  return why ? { limit: why[1] ? Number(why[1]) : null } : null;
}

/**
 * The pilot's refusal in words, and which offer belongs under it: more sends for an account that used
 * what it was given, a look at where it stands for one that was never let in or was taken off. Null
 * for any other error. `payer` is the account that signed: the Lumenia one, or an outside wallet's.
 */
export function pilotRefusal(e: unknown, payer: string, limit: number | null = null): { words: string; offer: "no-sends" | "not-approved" } | null {
  const spent = pilotLimitReached(e);
  if (spent) {
    const w = standingCopy("no-sends", { short: shortAddress(payer), limit: spent.limit ?? limit });
    return { words: `${w.title} ${w.line}`, offer: "no-sends" };
  }
  // Its list or its counter could not be read: that is a service's bad moment, and has its own words.
  if (!/\bpilot\b/i.test(sponsorReason(e)) || sendRefusalWords(e)) return null;
  return { words: copy.sendRefusals.inviteOnly(shortAddress(payer)), offer: "not-approved" };
}

const whole = (usd: string): string => formatUsd(usd).replace(/\.00$/, "");

/** The sender's words for a refusal of the sponsor, or null when it is not one this screen knows. */
export function sendRefusalWords(e: unknown): string | null {
  const message = e instanceof Error ? e.message : String(e ?? "");
  const why = sponsorReason(e);
  const w = copy.sendRefusals;
  // What the send code raises when no answer came and the escrow stayed empty past the deadline.
  if (message === "couldn't reach the sponsor") return w.offline;
  if (/(?:->|→) 429:/.test(message)) return w.tooMany;
  if (!why) return null;
  // The halt refuses claims too, so it never says that links already out keep working.
  if (/\bhalted\b/i.test(why)) return w.halted;
  if (/network is busy/i.test(why)) return w.busy;
  if (/has expired; build and sign it again/i.test(why)) return w.tooLate;
  if (/stays valid for too long/i.test(why)) return w.clockAhead;
  // One sender's share of the day: dollars in links, or payments sent straight to an account.
  const dollars = /per-sender limit of (\d{1,9}(?:\.\d+)?) USDC/i.exec(why)?.[1];
  if (dollars) return w.yourDay(whole(dollars));
  const payments = /per-sender limit of (\d{1,6}) sponsored balances/i.exec(why)?.[1];
  if (payments) return w.yourPayments(Number(payments));
  if (/fee budget is spent|daily escrow cap|sponsored balances is spent/i.test(why)) return w.ourDay;
  if (/per-drop cap/i.test(why)) return copy.errors.linkLimit;
  const least = /below the minimum we will sponsor \((\d{1,9}(?:\.\d+)?) USDC\)/i.exec(why)?.[1];
  if (/each share is below/i.test(why)) return least ? w.shareTooSmall(formatUsd(least)) : w.tooSmall;
  if (/below the minimum/i.test(why)) return w.tooSmall;
  const shares = /group link holds between (\d{1,4}) and (\d{1,4}) shares/i.exec(why);
  if (shares) return w.shares(Number(shares[1]), Number(shares[2]));
  if (/fail-closed/i.test(why)) return w.notNow;
  return null;
}

/** The words for practice money that did not come, whatever went wrong (lib/receive.ts getTestMoney). */
export function practiceMoneyWords(e: unknown): string {
  const message = e instanceof Error ? e.message : String(e ?? "");
  const why = sponsorReason(e);
  const w = copy.practiceMoney;
  if (/today's \d{1,6} practice dollars|practice money was taken from this connection/i.test(why)) return w.today;
  if (/\bhalted\b/i.test(why)) return w.paused;
  return /(?:->|→) 429:/.test(message) ? w.tooMany : w.later;
}
