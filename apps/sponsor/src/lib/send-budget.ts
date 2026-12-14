/**
 * SPONSORED-BALANCE BUDGET: how many Claimable Balances the sponsor will reserve for in one UTC day.
 *
 * /send-link makes the sponsor the reserve payer of a Claimable Balance the sender creates: about
 * 1 XLM (two claimants at the base reserve) locked until somebody claims it or the sender takes it
 * back, and returned to the sponsor only then. The escrow caps (lib/caps.ts) bound the DOLLARS in
 * it; nothing bounded the NUMBER of them, and the number is what spends the sponsor's float. The
 * claimant shape is pinned beside this (lib/anti-drain.ts, SEND_RECLAIM_AFTER_MAX_SECONDS), so a
 * balance can always be released by somebody other than the sender; this budget bounds how much of
 * the float can be waiting on that at once. Two counters, as the onboarding budget keeps them: the
 * day's total and the sender's share of it, moved together in one pipeline and given back together.
 *
 * It fails CLOSED where the escrow caps do (CAPS_FAIL_CLOSED=1, which every mainnet deployment sets,
 * and mainnet regardless): a counter that cannot be read refuses the send. A send is value IN, and a
 * refused send costs the sender a retry, never money; the budgets that fail open are the ones on a
 * recipient's way to money already escrowed (lib/caps.ts says why). Off that flag, and in local runs
 * and suites with no store configured, a per-isolate counter holds the same two bounds
 * (lib/day-count.ts), so the budget never disappears entirely.
 *
 * Env: MAX_DAY_SENDS (default 200 on testnet, 40 on mainnet, about 40 XLM of reserve in flight at
 * most) and MAX_DAY_SENDS_PER_SENDER (default a fifth of the day with a floor of 10 on testnet, an
 * eighth on mainnet; clamped to the day).
 */
import { __resetDayCountsForTests, countToday, dayCountKey, type DayCountVerdict } from "./day-count.js";

export interface SendBudget {
  /** Largest number of sponsored Claimable Balances in one UTC day, across all senders. */
  maxDaySends: number;
  /** Largest number from ONE sender in that same day. */
  maxDaySenderSends: number;
  /** An unreadable counter refuses the send (true) or counts against the per-isolate counter (false). */
  failClosed: boolean;
}

const DEFAULT_MAX_DAY_SENDS = 200;
const MAINNET_DEFAULT_MAX_DAY_SENDS = 40;

function positiveInt(name: string): number | null {
  const raw = process.env[name];
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function sendBudgetFromEnv(network = process.env.STELLAR_NETWORK ?? "testnet"): SendBudget {
  const maxDaySends = positiveInt("MAX_DAY_SENDS") ?? (network === "mainnet" ? MAINNET_DEFAULT_MAX_DAY_SENDS : DEFAULT_MAX_DAY_SENDS);
  const defaultShare = network === "mainnet" ? Math.ceil(maxDaySends / 8) : Math.max(10, Math.ceil(maxDaySends / 5));
  const perSender = positiveInt("MAX_DAY_SENDS_PER_SENDER") ?? defaultShare;
  return {
    maxDaySends,
    maxDaySenderSends: Math.min(perSender, maxDaySends),
    failClosed: network === "mainnet" || process.env.CAPS_FAIL_CLOSED === "1",
  };
}

/** The day's counter of sponsored balances, per network. */
export function sendDayKey(now: number, network = process.env.STELLAR_NETWORK ?? "testnet"): string {
  return dayCountKey("sends", now, undefined, network);
}

/** One sender's share of that day. */
export function senderSendDayKey(now: number, sender: string, network = process.env.STELLAR_NETWORK ?? "testnet"): string {
  return dayCountKey("sends", now, `sender:${sender}`, network);
}

/** Tests only: forget the per-isolate counters. */
export function __resetSendBudgetForTests(): void {
  __resetDayCountsForTests();
}

/**
 * Reserve one sponsored balance for `senderPublicKey` today. On `ok: false` nothing is reserved.
 * On `ok: true` the caller MUST call `release()` if the send definitely did not happen (and must
 * NOT for a submission the network never ruled on, which may still land).
 */
export async function checkSendBudget(budget: SendBudget, senderPublicKey: string, now = Date.now()): Promise<DayCountVerdict> {
  return countToday(
    [
      // The sender's own share first: the sentence has to tell the sender that THEY are at a limit.
      {
        key: senderSendDayKey(now, senderPublicKey.trim()),
        max: budget.maxDaySenderSends,
        refusal: `your sends today reached the per-sender limit of ${budget.maxDaySenderSends} sponsored balances; try again tomorrow`,
      },
      {
        key: sendDayKey(now),
        max: budget.maxDaySends,
        refusal: `today's budget of ${budget.maxDaySends} sponsored balances is spent; try again tomorrow`,
      },
    ],
    { counter: "the day's send counter", now, ...(budget.failClosed ? { failClosed: "no sponsored send is made" } : {}) },
  );
}
