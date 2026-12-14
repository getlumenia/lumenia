/**
 * WHAT A REFUSED SEND TELLS THE SENDER.
 *
 * The sponsor answers a refusal in one plain sentence (apps/sponsor/src/lib, PublicRefusal), and the
 * send screens used to show one line for all of them: "We couldn't finish. Your money hasn't moved.
 * Try again." For a spent day limit the last two words are false: trying again cannot work until
 * tomorrow. The pot screen showed the sponsor's own words instead, which were written for an operator
 * ("canary cap: ... exceeds the daily escrow cap").
 *
 * Every refusal below is raised before anything is submitted, so "your money hasn't moved" is true of
 * all of them. A sentence this module does not know answers null and the screen keeps its general
 * line. The escrow's own refusals, read before anything is signed, are lib/deposit-refusal.ts, and the
 * pilot's, a 403, are the standings (lib/pilot-access.ts): pilotLimitReached below tells the one that
 * means "this account has used what it was given" from "this account was never let in".
 */
import { copy } from "./copy";
import { formatUsd } from "./money";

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
