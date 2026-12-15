/**
 * HOW MUCH PRACTICE MONEY ONE PERSON MAY TAKE IN A DAY (testnet).
 *
 * The faucet pays one practice dollar a tap, and its own supply is finite and shared: Circle's
 * testnet faucet gives 20 to an address every two hours. The per-minute limits only slow a loop
 * down, so one script could empty it by leaving a tab open, and then nobody can try the product.
 * Two counts bound that: the account's and the caller's. It fails OPEN (lib/day-count.ts): a store
 * that cannot be read costs practice money, and refusing would stop everybody's first try.
 *
 * Env: MAX_DAY_FAUCET_PER_ACCOUNT (default 10) and MAX_DAY_FAUCET_PER_CALLER (default 120, what one
 * address may open in accounts a day).
 */
import { PublicRefusal } from "./caps.js";
import { countToday, dayCountKey } from "./day-count.js";
import { ipBucket } from "./rate-limit.js";

export const DEFAULT_FAUCET_PER_ACCOUNT = 10;
export const DEFAULT_FAUCET_PER_CALLER = 120;

function positiveInt(name: string, fallback: number): number {
  const n = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Count one tap. Throws a PublicRefusal when a limit is spent; `release` undoes a tap that paid nothing. */
export async function chargeFaucetTap(recipientPublicKey: string, caller: string, now = Date.now()): Promise<{ release: () => Promise<void> }> {
  const perAccount = positiveInt("MAX_DAY_FAUCET_PER_ACCOUNT", DEFAULT_FAUCET_PER_ACCOUNT);
  const perCaller = positiveInt("MAX_DAY_FAUCET_PER_CALLER", DEFAULT_FAUCET_PER_CALLER);
  const verdict = await countToday(
    [
      {
        key: dayCountKey("faucet", now, `to:${recipientPublicKey}`),
        max: perAccount,
        refusal: `this account has taken today's ${perAccount} practice dollars; try again tomorrow`,
      },
      {
        key: dayCountKey("faucet", now, `src:${ipBucket(caller.trim() || "unknown")}`),
        max: perCaller,
        refusal: "too much practice money was taken from this connection today; try again tomorrow",
      },
    ],
    { counter: "the day's practice money counter", now },
  );
  if (!verdict.ok) throw new PublicRefusal(verdict.reason!);
  return { release: verdict.release! };
}
