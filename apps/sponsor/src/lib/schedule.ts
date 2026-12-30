/**
 * WHICH JOB A CRON TRIGGER RUNS.
 *
 * The Worker has three scheduled jobs and a Cloudflare account on the Free plan has five Cron
 * Triggers in all, shared by the testnet and the mainnet Worker
 * (developers.cloudflare.com/workers/platform/limits, "Number of Cron Triggers per account").
 * Each job gets an invocation of its own, because an invocation may make 50 subrequests and the
 * watchdog alone uses most of them:
 *
 *   - the WATCHDOG, every quarter hour, on both networks (lib/watchdog.ts);
 *   - the RETURN SWEEP, three minutes after it, on both networks: expired v2 links go back to the
 *     accounts that funded them (lib/return-sweep.ts);
 *   - the DEMO LINK SWEEP, seven minutes after the watchdog, testnet only: old demo links go back
 *     to the practice account, for about four requests (lib/demo-sweep.ts);
 *   - the STATE-EXPIRY KEEPER, four times a day on both networks (lib/expiry-keeper.ts). It needs no
 *     trigger of its own: at 48 minutes past 03, 09, 15 and 21 UTC it takes the return sweep's slot
 *     over, and the sweep runs again fifteen minutes later. Its reads, simulation and payment get an
 *     invocation, and so a subrequest budget, of their own.
 *
 * So mainnet has two triggers and testnet has two: its second one carries BOTH sweeps and the
 * minute of the run tells them apart. Four of the five are used, and one is left.
 *
 * The demo link sweep used to share its minutes, and its invocation, with a second sweep for links
 * on another network. That sweep is no longer in this code. The three trigger strings did not change
 * when it left, and the suite holds them to the letter (test-practice-money.ts).
 *
 * `scheduledJob` is the whole decision, and it is pure: wrangler.toml holds the same three strings,
 * and the suite checks the two against each other.
 */

/** The watchdog's trigger, on both Workers. */
export const WATCHDOG_CRON = "*/15 * * * *";
/** The mainnet Worker's second trigger: the return sweep alone. */
export const MAINNET_SWEEP_CRON = "3,18,33,48 * * * *";
/** The testnet Worker's second trigger: the return sweep at 3, 18, 33, 48 and the demo link sweep at 7, 22, 37, 52. */
export const TESTNET_SWEEP_CRON = "3,7,18,22,33,37,48,52 * * * *";

/** Minutes past each quarter hour. */
export const RETURN_SWEEP_OFFSET_MINUTES = 3;
export const DEMO_SWEEP_OFFSET_MINUTES = 7;

/** The keeper's slots: the return sweep's minute 48 at these hours (UTC). */
export const KEEPER_HOURS_UTC: readonly number[] = [3, 9, 15, 21];
export const KEEPER_MINUTE = 48;

export type ScheduledJob = "watchdog" | "return-sweep" | "demo-sweep" | "expiry-keeper";

/**
 * The job for one scheduled event. `cron` is the trigger's own expression and `scheduledTime` the
 * time it was due, in milliseconds (the Workers runtime passes both on the event). An expression
 * this module does not know runs the watchdog: a trigger added by hand must never go unwatched.
 * On the shared testnet trigger a time that does not read as the demo link sweep's minute runs the
 * return sweep, which can only ever pay a link's own sender.
 */
export function scheduledJob(cron: unknown, scheduledTime: unknown): ScheduledJob {
  if (cron !== MAINNET_SWEEP_CRON && cron !== TESTNET_SWEEP_CRON) return "watchdog";
  const at = typeof scheduledTime === "number" ? new Date(scheduledTime) : null;
  const minute = at ? at.getUTCMinutes() : Number.NaN;
  if (minute === KEEPER_MINUTE && at && KEEPER_HOURS_UTC.includes(at.getUTCHours())) return "expiry-keeper";
  if (cron === TESTNET_SWEEP_CRON && minute % 15 === DEMO_SWEEP_OFFSET_MINUTES) return "demo-sweep";
  return "return-sweep";
}
