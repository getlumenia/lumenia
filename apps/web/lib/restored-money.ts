/**
 * WHICH MONEY AN ACCOUNT BROUGHT TO THIS BROWSER OPENS ON.
 *
 * Which network the app reads is a flag of ONE browser. A real link claimed in a chat app's own browser
 * sets it there, and the claim screen then says to back the account up and bring it back in Safari or
 * Chrome. There the flag had never been set: the app opened on practice money, showed $0.00 over the real
 * dollars, and refused the switch as invite-only to anybody the pilot had not let in. So the ledger is
 * asked once, when an account arrives, whether it holds real dollars.
 */
import { activeNetwork, mainnetConfig, rememberRealMoney, setActiveNetwork } from "./network";
import { loadBalance } from "./on-demand";

/** Whoever waits for their account back is not kept for a slow read: the way to real money then stays open. */
const PATIENCE_MS = 6_000;

/**
 * Called once an account has been brought here. `active`: it is the one the app shows from now on; an
 * account put beside the one in use moves nothing. Answers whether the app is on real money because of
 * it. Never throws.
 */
export async function openOnItsMoney(address: string, active: boolean, read: typeof loadBalance = loadBalance, patienceMs = PATIENCE_MS): Promise<boolean> {
  const real = mainnetConfig();
  if (!real || activeNetwork().isMainnet) return false;
  const held = await Promise.race([
    read(address, "any", real).then((b) => (b ? Number.parseFloat(b.usd) > 0 : false), () => "unread" as const),
    new Promise<"unread">((r) => setTimeout(() => r("unread"), patienceMs)),
  ]);
  if (held === false) return false;
  if (held === true && active) {
    setActiveNetwork(real.id);
    return true;
  }
  rememberRealMoney();
  return false;
}
