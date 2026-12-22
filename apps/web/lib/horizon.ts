/**
 * Client-side Horizon reads for the app shell (FRONTEND_PLAN §0/§9: /home reads
 * straight from Horizon, no proxy, no DB — "status from the ledger, not our
 * server"). Balance + activity are REAL testnet data (no-mock-data rule); an
 * account that doesn't exist yet returns an honest null / empty list.
 */
import type { Horizon } from "@stellar/stellar-sdk";
import { failoverFetch } from "./failover";
import { failoverHorizon, primaryHorizon } from "./failover-clients";
import { activeNetwork, LEGACY_TESTNET_USDC_ISSUER, mainnetConfig, testnetConfig, USDC_ISSUER, type NetworkConfig } from "./network";
import { pinnedUsdcIssuer } from "./tx-guard";
import { isAccountAddress } from "./strkey";
import type { Opening } from "./lookalike";

export interface Balance {
  /** USDC balance the recipient holds, as a decimal string. Only the pinned issuer's dollars count. */
  usd: string;
  /** The trustline's issuer — lets other reads pin the exact asset, not just the code. */
  issuer?: string;
  /**
   * Dollars of the RETIRED testnet issuer, when the account still holds any. Practice accounts
   * opened before 2026-09-06 carry the product's old self-issued USDC; the product now moves
   * Circle's testnet USDC only, so those old units cannot be sent anywhere. Reported separately
   * so a screen can say so, instead of showing them as spendable and failing at the ledger.
   */
  legacyUsd?: string;
}

export interface IncomingClaim {
  balanceId: string;
  usd: string;
  at: string; // ISO timestamp (last modified)
}

export interface ActivityItem {
  id: string;
  direction: "in" | "out";
  usd: string;
  at: string; // ISO timestamp
  /**
   * Money in that is a link of this device's own coming back: the link's id. Never set by these
   * readers, because the ledger shows a return like any other payment; lib/link-return.ts
   * `withReturns` sets it from this device's receipts.
   */
  cameBack?: string;
}

export interface ReclaimableSend {
  balanceId: string;
  usd: string;
  at: string; // ISO (last modified)
  /** ISO time the reclaim window opened (already in the past for a reclaimable send). */
  reclaimableAt: string;
}

/** The active network's Horizon, failing over to the second provider behind it (lib/failover.ts). */
function server(net: NetworkConfig = activeNetwork()): Horizon.Server {
  return failoverHorizon(net.horizonUrl);
}

// USDC carries 7 decimals; sum in integer stroops so many small balances add up
// without float drift, then render back to a decimal string.
function usdToStroops(dec: string): bigint {
  const [whole, frac = ""] = dec.split(".");
  const fracPadded = (frac + "0000000").slice(0, 7);
  return BigInt(whole || "0") * 10_000_000n + BigInt(fracPadded || "0");
}
function stroopsToUsd(s: bigint): string {
  const whole = s / 10_000_000n;
  const frac = (s % 10_000_000n).toString().padStart(7, "0");
  return `${whole}.${frac}`;
}

/**
 * ONE total USDC across several accounts — the home account plus any not-yet-swept
 * throwaway accounts (RECOVERY_ARCHITECTURE §3.1). The user always sees a single
 * number; the split into multiple accounts is plumbing, never UI. Returns the total
 * as a decimal string plus the per-account breakdown (so /home can consolidate each
 * throwaway and pin the right trustline issuer). Missing accounts count as 0.
 */
export async function loadTotalUsd(
  addresses: string[],
): Promise<{ usd: string; perAccount: { address: string; usd: string; issuer?: string }[] }> {
  const perAccount = await Promise.all(
    addresses.map(async (address) => {
      const b = await loadBalance(address);
      return { address, usd: b?.usd ?? "0", issuer: b?.issuer };
    }),
  );
  const total = perAccount.reduce((sum, p) => sum + usdToStroops(p.usd), 0n);
  return { usd: stroopsToUsd(total), perAccount };
}

/**
 * Does any of these accounts hold dollars, on any network this build serves? For the one screen that is
 * about to wipe their keys: a link claimed in real money leaves its account on that ledger while the app
 * may be reading the practice one, where the same account is empty or does not exist. Asked of the
 * primary (lib/failover.ts rule 9): a second provider a ledger behind shows an account that was paid a
 * moment ago as empty, and here empty means "take the key". Throws when one of them could not be read.
 */
export async function holdDollarsAnywhere(addresses: string[]): Promise<boolean> {
  const nets = [testnetConfig(), mainnetConfig()].filter((n): n is NetworkConfig => n !== null);
  const held = await Promise.all(nets.flatMap((net) => addresses.map((a) => loadBalance(a, "primary", net))));
  return held.some((b) => b !== null && usdToStroops(b.usd) > 0n);
}

/** The account's USDC balance, or null if the account doesn't exist yet. */
export async function loadBalance(address: string, from: "any" | "primary" = "any", net: NetworkConfig = activeNetwork()): Promise<Balance | null> {
  try {
    // "primary": for the caller about to say that nothing arrived (lib/failover.ts rule 9). A second
    // provider a few ledgers behind still shows the balance from before.
    const acc = await (from === "primary" ? primaryHorizon(net.horizonUrl) : server(net)).loadAccount(address);
    /* Pinned by issuer, not by code. Picking "the first USDC" showed a practice account's old
     * self-issued dollars as its balance after the 2026-09-06 repoint to Circle's testnet issuer,
     * and the cash-out screen then let the person try to send dollars they did not hold. The
     * balance shown is the balance the product can move; anything else is named as what it is. */
    const pinned = USDC_ISSUER[net.id];
    const lines = acc.balances.filter((b) => "asset_code" in b && b.asset_code === "USDC") as {
      balance: string;
      asset_issuer?: string;
    }[];
    const usdc = lines.find((b) => b.asset_issuer === pinned);
    const legacy = net.id === "testnet" ? lines.find((b) => b.asset_issuer === LEGACY_TESTNET_USDC_ISSUER) : undefined;
    return {
      usd: usdc?.balance ?? "0",
      issuer: usdc?.asset_issuer,
      ...(legacy && Number.parseFloat(legacy.balance) > 0 ? { legacyUsd: legacy.balance } : {}),
    };
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404) return null;
    throw e;
  }
}

/**
 * The account's XLM and the reserve facts that say how much of it is actually spendable.
 *
 * A SIBLING of loadBalance, never a change to it: that reader's issuer-pinned USDC-only filter is
 * the product's single-number invariant (one balance, the dollars this build can move), and the
 * 2026-09-06 repoint incident its comment records is what happens when it widens. XLM is not that
 * number and never appears as it. It is read here only so lib/swap.ts can answer one question --
 * is there XLM sitting in this account that cannot reach any rail as it is?
 *
 * The three reserve fields come straight from Horizon's account record; the arithmetic that turns
 * them into a spendable figure lives in lib/swap.ts::spendableXlm, because it is a product rule
 * (how much headroom to keep) rather than a ledger fact.
 */
export interface XlmBalance {
  /** Native balance, decimal string, exactly as Horizon renders it. */
  xlm: string;
  subentryCount: number;
  numSponsoring: number;
  numSponsored: number;
}

/** The account's XLM, or null if the account isn't on the ledger yet. */
export async function loadXlmBalance(address: string): Promise<XlmBalance | null> {
  try {
    const acc = await server().loadAccount(address);
    const native = acc.balances.find((b) => b.asset_type === "native");
    return {
      xlm: native?.balance ?? "0",
      subentryCount: acc.subentry_count,
      numSponsoring: acc.num_sponsoring,
      numSponsored: acc.num_sponsored,
    };
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404) return null;
    throw e;
  }
}

/**
 * Money waiting to be collected: open Claimable Balances where THIS account is an
 * UNCONDITIONAL claimant (a paid request, or any transfer straight to the address).
 * The account's own outgoing sends never match — there it is the reclaim claimant,
 * whose predicate is time-locked, not unconditional. Pinned to the account's own
 * trustline asset (code + issuer), so a look-alike token can't pose as money.
 *
 * Horizon's claimant filter matches CBs where the address is ANY claimant, so the
 * account's own open outgoing sends occupy page rows before the client-side
 * filter runs. limit(200) is Horizon's max page; an active sender's open links
 * can no longer bury a genuinely-waiting payment behind a 20-row page. Residual:
 * beyond 200 open rows (deliberate dust-spam) needs pagination — noted, not built.
 */
export async function loadIncomingClaims(address: string, issuer: string): Promise<IncomingClaim[]> {
  try {
    const page = await server().claimableBalances().claimant(address).limit(200).order("desc").call();
    return page.records
      .filter((cb) => {
        const mine = cb.claimants.find((c) => c.destination === address);
        return (
          cb.asset === `USDC:${issuer}` &&
          (mine?.predicate as { unconditional?: boolean } | undefined)?.unconditional === true
        );
      })
      .map((cb) => ({
        balanceId: cb.id,
        usd: cb.amount,
        at: (cb as unknown as { last_modified_time?: string }).last_modified_time ?? "",
      }));
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404) return [];
    throw e;
  }
}

/**
 * Your OWN sends that have come back to you: open Claimable Balances where THIS account is
 * the SENDER-RECLAIM claimant — a `not(before-time)` predicate — whose window has already
 * PASSED (the recipient never claimed and the reclaim window is up). You can take that money
 * back gaslessly via /feebump (a reclaim IS a claimClaimableBalance sourced by you — proven
 * by spike9). Still present in Horizon ⇒ unclaimed. This is the exact mirror of
 * loadIncomingClaims: incoming = your UNCONDITIONAL claimant; reclaimable = your time-locked
 * claimant with an elapsed window. Pinned to the account's own trustline asset.
 */
export async function loadReclaimableSends(address: string, issuer: string): Promise<ReclaimableSend[]> {
  try {
    const now = Date.now();
    const page = await server().claimableBalances().claimant(address).limit(200).order("desc").call();
    const out: ReclaimableSend[] = [];
    for (const cb of page.records) {
      if (cb.asset !== `USDC:${issuer}`) continue;
      const mine = cb.claimants.find((c) => c.destination === address);
      const not = (mine?.predicate as { not?: { abs_before?: string; abs_before_epoch?: string } } | undefined)?.not;
      if (!not) continue; // not the time-locked reclaim claimant (unconditional = incoming, handled elsewhere)
      // Horizon resolves the relative predicate to an absolute cutoff: reclaimable once now >= it.
      const openMs = not.abs_before
        ? Date.parse(not.abs_before)
        : not.abs_before_epoch
          ? Number.parseInt(not.abs_before_epoch, 10) * 1000
          : NaN;
      if (!Number.isFinite(openMs) || openMs > now) continue; // window not open yet
      out.push({
        balanceId: cb.id,
        usd: cb.amount,
        at: (cb as unknown as { last_modified_time?: string }).last_modified_time ?? "",
        reclaimableAt: not.abs_before ?? new Date(openMs).toISOString(),
      });
    }
    return out;
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404) return [];
    throw e;
  }
}

/**
 * A public transfer record by its transaction hash (for /tools/verify). Returns
 * null if there's no such transaction. Plain "was it real + when", no jargon.
 */
export async function loadTransfer(
  hash: string,
): Promise<{ successful: boolean; createdAt: string } | null> {
  try {
    const tx = await server().transactions().transaction(hash).call();
    return { successful: tx.successful, createdAt: tx.created_at };
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404) return null;
    throw e;
  }
}

/**
 * A sent link's status straight from the ledger (FRONTEND_PLAN §1: /sent status =
 * Horizon reads on the claimable-balance id — no DB). "pending" = the balance still
 * exists (waiting to be claimed); "settled" = it's gone (claimed by the recipient,
 * or reclaimed by the sender after 7 days). `net` for a link that names its own network; without
 * it, the one this browser is on.
 */
export async function loadLinkStatus(balanceId: string, net?: NetworkConfig): Promise<"pending" | "settled" | "unknown"> {
  try {
    await server(net).claimableBalances().claimableBalance(balanceId).call();
    return "pending";
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404) return "settled";
    // Anything else (rate limit, outage, a malformed id) is a read we could not complete. It used
    // to throw, and callers turned that into "pending" — reporting an unfinished read as an
    // outstanding payment. Say we don't know instead.
    return "unknown";
  }
}

/**
 * What the v1 claim page (/c/[id]) may print about the money behind its link. Three values and no
 * fourth: the amount the ledger holds, "gone" (Horizon answered 404: claimed, returned to the
 * sender, or never there), or "unknown" (anything else). Unknown is never rounded to either of the
 * other two: an unfinished read shown as money would be a guess, and shown as gone it would tell
 * someone their money had vanished when we simply could not ask.
 */
export type ClaimableAmount = { state: "amount"; usd: string } | { state: "gone" } | { state: "unknown" };

const UNKNOWN: ClaimableAmount = { state: "unknown" };

/* A Stellar amount as Horizon renders it: digits, at most 7 decimals. Anything else is not printed. */
const LEDGER_AMOUNT = /^\d{1,12}(\.\d{1,7})?$/;

/**
 * Map one Horizon claimable-balance record to what the claim page may print. Pure, so the
 * self-test drives it with no network.
 *
 * `issuer` pins the asset by code AND issuer, to the dollar the v1 claim itself accepts: runClaim
 * opens a trustline to exactly that asset (tx-guard's pinnedUsdcIssuer), so a balance of anything
 * else, a look-alike "USDC" or the retired practice issuer included, is money this link cannot
 * deliver and is never shown as money. `claimant`, when given, must hold an UNCONDITIONAL claim on
 * the balance (the bearer key of the link being read), so a link that pairs somebody else's
 * balance id with its own key cannot print that balance as "verified".
 */
export function claimableAmountFrom(record: unknown, issuer: string, claimant?: string): ClaimableAmount {
  const cb = record as { asset?: unknown; amount?: unknown; claimants?: unknown } | null;
  if (!cb || cb.asset !== `USDC:${issuer}`) return UNKNOWN;
  if (claimant !== undefined) {
    const list = Array.isArray(cb.claimants) ? (cb.claimants as { destination?: unknown; predicate?: unknown }[]) : [];
    const bound = list.some(
      (c) => c?.destination === claimant && (c.predicate as { unconditional?: unknown } | undefined)?.unconditional === true,
    );
    if (!bound) return UNKNOWN;
  }
  if (typeof cb.amount !== "string" || !LEDGER_AMOUNT.test(cb.amount) || !(Number.parseFloat(cb.amount) > 0)) {
    return UNKNOWN;
  }
  return { state: "amount", usd: cb.amount };
}

/**
 * Read a claim link's amount from the ledger by its claimable balance id.
 *
 * The network is PASSED, never read off the device (activeNetwork): a v1 link lives on the test
 * network whatever this phone is switched to, exactly as runClaim is told. Plain fetch rather than
 * Horizon.Server, so the 404 that means "gone" is read off the response itself, and so a read that
 * hangs can be abandoned: after `timeoutMs` it is "unknown", never an endless skeleton. The default
 * fetch is lib/failover.ts failoverFetch, so a primary that is down is read past.
 * `fetchImpl` exists for the self-test; the page never passes it.
 */
export async function loadClaimableAmount(
  balanceId: string,
  net: Pick<NetworkConfig, "id" | "horizonUrl">,
  opts: { claimant?: string; timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<ClaimableAmount> {
  // Destructured, never called as `opts.fetchImpl(...)`: a browser's fetch invoked as a method of
  // another object throws "Illegal invocation".
  const { claimant, timeoutMs = 10_000, fetchImpl = failoverFetch } = opts;
  if (!balanceId) return UNKNOWN;
  // AbortController + setTimeout rather than AbortSignal.timeout, which older in-app browsers lack.
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetchImpl(
      `${net.horizonUrl.replace(/\/$/, "")}/claimable_balances/${encodeURIComponent(balanceId)}`,
      { signal: abort.signal, headers: { accept: "application/json" } },
    );
    if (res.status === 404) return { state: "gone" };
    if (!res.ok) return UNKNOWN;
    return claimableAmountFrom(await res.json(), pinnedUsdcIssuer(net.id), claimant);
  } catch {
    return UNKNOWN; // offline, aborted, refused, or a body that is not JSON
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Who emptied a claim link's balance, for a balance the ledger no longer holds:
 *
 *   "claimed"    the ledger's history names the account that took it: the link's own account when the
 *                link was used, the sender's when the sender took the money back
 *   "waiting"    the history answered and nobody has taken it
 *   "unknown"    we could not finish asking, or the answer did not read
 *
 * The balance's own record is gone the moment it is claimed (a 404), and that 404 used to be read as
 * "you already have this money" whoever had taken it (review P1-27). Its history stays. A list of
 * history is the PRIMARY's alone to answer (lib/failover.ts rule 8), which failoverFetch knows by the
 * path. `fetchImpl` exists for the self-test.
 */
export type BalanceClaimer = { state: "claimed"; by: string } | { state: "waiting" } | { state: "unknown" };

export async function loadBalanceClaimer(
  balanceId: string,
  net: Pick<NetworkConfig, "horizonUrl">,
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch } = {},
): Promise<BalanceClaimer> {
  const { timeoutMs = 10_000, fetchImpl = failoverFetch } = opts;
  if (!balanceId) return { state: "unknown" };
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  try {
    const res = await fetchImpl(
      `${net.horizonUrl.replace(/\/$/, "")}/claimable_balances/${encodeURIComponent(balanceId)}/operations?order=desc&limit=10`,
      { signal: abort.signal, headers: { accept: "application/json" } },
    );
    if (!res.ok) return { state: "unknown" };
    const body = (await res.json()) as { _embedded?: { records?: unknown } };
    const records = body?._embedded?.records;
    // An empty history is not "nobody took it": a balance that was ever made has at least its creation.
    if (!Array.isArray(records) || records.length === 0) return { state: "unknown" };
    for (const r of records as { type?: unknown; claimant?: unknown; source_account?: unknown; transaction_successful?: unknown }[]) {
      if (r?.type !== "claim_claimable_balance" || r.transaction_successful === false) continue;
      const by = typeof r.claimant === "string" ? r.claimant : r.source_account;
      return typeof by === "string" && by ? { state: "claimed", by } : { state: "unknown" };
    }
    return records.some((r) => (r as { type?: unknown })?.type === "create_claimable_balance") ? { state: "waiting" } : { state: "unknown" };
  } catch {
    return { state: "unknown" };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * When an account was opened, as the ledger shows it, for lib/lookalike.ts (its Opening type says
 * what each half means), asked when an account resembles one this device knows, and by /send and
 * /send-out about the account they are about to pay (is it open?). The screens reach it through
 * lib/lookalike-memory.ts readAndKeep, which keeps what it reads on the device. One read, and a second
 * one only for an account that is not open now:
 *
 *   - THE ACCOUNT ITSELF (/accounts/<G>): an account opened in ledger N starts with sequence number
 *     N << 32, and nothing lowers a sequence number (a bump only raises it; an account closed and
 *     opened again starts from the later ledger). So `sequence >> 32` can make an account look
 *     younger than it is, never older, and it needs no history. This is all an open account needs, on
 *     either side of a comparison, so whether an account may be paid never rests on a history read.
 *     Horizon's 404 is "not an account now" (never opened, or closed since); a second provider's 404 is
 *     not taken for one (lib/failover.ts rule 7).
 *   - THE OLDEST RECORD OF ITS HISTORY (/accounts/<G>/operations?order=asc, the first few records),
 *     asked only when the account is not open now, because then nothing else dates it: for an account on
 *     record this phone never saw open (lib/lookalike.ts recordOpenedAt). NOT its opening in general.
 *     Horizon lists every operation that NAMES an address, and a claimable balance can name any address
 *     before anyone opened it: on testnet on 2026-12-20 an address that was never opened (/accounts
 *     answers 404) listed a create_claimable_balance as its first operation. So the oldest record counts
 *     as the account's opening only when a create_account of this very address is in that same ledger (a
 *     sponsored opening lists begin_sponsoring first, in the same transaction). Read from the PRIMARY
 *     alone (rule 8): a provider that keeps less history would show a later record as the oldest. A 404 is
 *     a history with nothing in it. When this read fails the answer still says "not open now", without
 *     `first`: that half is unknown, never "nothing".
 *
 * Null when the account read fails (offline, a timeout, a server error, a body that is not what Horizon
 * sends): that is "could not check", and the next ask reads again. An answer for an account that is
 * open is kept for the session; one for an account that is not open is not, so a later look sees it
 * opened. `fetchImpl` and `cache` exist for the self-test; the screens reach this through
 * lib/on-demand.ts and pass neither.
 */
const OPENINGS = new Map<string, Opening>();

/**
 * The ledger in the upper 32 bits of a sequence number (the ledger its account was opened in) or of
 * an operation id (the ledger it is in), written as Horizon writes both: a decimal string. Null for
 * anything else.
 */
function ledgerOf(value: unknown): number | null {
  if (typeof value !== "string" || !/^\d{1,19}$/.test(value)) return null;
  const ledger = Number(BigInt(value) >> 32n);
  return Number.isSafeInteger(ledger) ? ledger : null;
}

export async function loadAccountOpening(
  address: string,
  net: Pick<NetworkConfig, "horizonUrl"> = activeNetwork(),
  opts: { timeoutMs?: number; fetchImpl?: typeof fetch; cache?: Map<string, Opening> } = {},
): Promise<Opening | null> {
  const { timeoutMs = 10_000, fetchImpl = failoverFetch, cache = OPENINGS } = opts;
  if (!isAccountAddress(address)) return null;
  const base = net.horizonUrl.replace(/\/$/, "");
  const key = `${base} ${address}`;
  const kept = cache.get(key);
  if (kept !== undefined) return kept;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), timeoutMs);
  const ask = (path: string) => fetchImpl(`${base}${path}`, { signal: abort.signal, headers: { accept: "application/json" } });
  const at = `/accounts/${encodeURIComponent(address)}`;
  try {
    const account = await ask(at);
    if (account.status !== 404) {
      if (!account.ok) return null;
      const now = ledgerOf(((await account.json()) as { sequence?: unknown } | null)?.sequence);
      if (now === null) return null;
      const opening: Opening = { now };
      cache.set(key, opening);
      return opening;
    }
    return { now: null, ...(await oldestRecord(ask(`${at}/operations?order=asc&limit=10`), address)) };
  } catch {
    return null; // offline, aborted, refused, or a body that is not JSON
  } finally {
    clearTimeout(timer);
  }
}

/** `first` of an account that is not open now, or nothing when its history could not be read. */
async function oldestRecord(reply: Promise<Response>, address: string): Promise<Pick<Opening, "first">> {
  try {
    const history = await reply;
    if (history.status === 404) return { first: null };
    if (!history.ok) return {};
    const records = ((await history.json()) as { _embedded?: { records?: unknown } } | null)?._embedded?.records;
    if (!Array.isArray(records)) return {};
    if (records.length === 0) return { first: null };
    const ledgerOfRecord = (r: unknown) => ledgerOf((r as { id?: unknown } | null)?.id);
    const ledger = ledgerOfRecord(records[0]);
    if (ledger === null) return {};
    const opened = records.some((r) => {
      const op = r as { type?: unknown; account?: unknown } | null;
      return ledgerOfRecord(r) === ledger && op?.type === "create_account" && op.account === address;
    });
    return { first: { ledger, opened } };
  } catch {
    return {}; // the history could not be read: unknown, not empty
  }
}

/**
 * What the ledger did with a transaction the sponsor accepted and stopped watching (its 202,
 * lib/unconfirmed.ts):
 *
 *   "landed"   it is in a ledger and it succeeded (for a sweep: the account it closes is gone)
 *   "failed"   it can no longer move anything: it was applied and failed, or no ledger can include it
 *              any more (its time bound has passed and its sequence number was never used, or another
 *              transaction of the same account used that number)
 *   "pending"  not seen yet, and it may still be included: say so and wait, never "send it again"
 *   "unknown"  we could not finish asking, or the answer would be a guess
 *
 * THREE READS, AND SOMETIMES A FOURTH. A 404 for the hash is both "not yet" and "never" until the
 * transaction's own time bound has passed, so the latest LEDGER's close time is read first (ledger
 * time decides a time bound, and this device's clock can be minutes off), then each hash, then the
 * source account: a transaction applies only while its sequence number is the account's next one, so
 * an account that has moved past it has applied SOMETHING with that number. Which one is the fourth
 * read, the account's own list (numberTakenBy): this transaction after all, or another one of the
 * same account, after which this one can never land. A list that does not show the number answers
 * "unknown", never a guess. The margin covers one Horizon instance behind a load balancer lagging
 * the one that answered the ledger read.
 *
 * `closesSource` is for the sweep, whose success merges its own source away: a 404 for that account
 * is the merge, and an account still there with its sequence used means the sweep did not land.
 * A 404 is the merge only on a Horizon that has seen the account exist: a new account's sequence
 * number starts at its creation ledger shifted left 32 bits, so the sweep's own sequence number
 * names that ledger, and the newest ledger must be past it by the margin. Before that the answer
 * is "pending": a Horizon instance a few ledgers behind says 404 for an account that was only just
 * created, and "landed" here deletes the only key to the money.
 *
 * WHO IS ASKED (lib/failover.ts rules 7 and 9). A record of the transaction is a fact, so the hash
 * is looked up with failover: these are the reads that settle a send whose answer was lost, and
 * the primary that lost it is the one most likely to be down. "It did not happen" is read off the
 * ledger time and the account, and those are asked of the primary alone, so the reads
 * never mix a fresh provider's clock with a stale provider's account. With the primary down the
 * answer is "landed", "pending" or "unknown", and "failed" for one reason only: some provider shows
 * the transaction that used the number, and it is another one. That too is a record, not an absence.
 * Without it one refused payment held back every later one for hours, on any connection the primary
 * was turning away, after the number had long been used. `fetchImpl` and `primaryFetchImpl`
 * exist for the self-tests; one `fetchImpl` alone stands for one provider and answers every read.
 */
export type SubmitOutcome = "landed" | "failed" | "pending" | "unknown";

/** The reads behind "it did not happen": the primary alone, cooling down or not. */
const primaryOnlyFetch: typeof fetch = (input, init) => failoverFetch(input, init, { primaryOnly: true });
/** For the one record that says who used a number, from whichever provider has it. */
const anyHistoryFetch: typeof fetch = (input, init) => failoverFetch(input, init, { historyFromAny: true });

/** The ledger a new account was created in, read off a sequence number of its early life. */
function createdInLedger(sequence: string): number | null {
  try {
    const ledger = Number(BigInt(sequence) >> 32n);
    return Number.isSafeInteger(ledger) && ledger > 0 ? ledger : null;
  } catch {
    return null;
  }
}

/**
 * Whose transaction used `sequence` of `source`, read off one page of the account's newest ones:
 * "failed" ones are asked for too, because a transaction that fails uses up its number all the same.
 * Null when the page does not show that number, which is no answer.
 */
async function numberTakenBy(
  ask: (path: string) => Promise<Response>,
  source: string,
  sequence: string,
): Promise<{ hashes: string[]; successful: boolean } | null> {
  const res = await ask(`/accounts/${encodeURIComponent(source)}/transactions?order=desc&limit=200&include_failed=true`);
  if (!res.ok) return null;
  const page = (await res.json()) as { _embedded?: { records?: unknown } };
  const records = Array.isArray(page?._embedded?.records) ? (page._embedded.records as Record<string, unknown>[]) : [];
  // The list also holds what others sent TO this account; only its own transactions use its numbers.
  const tx = records.find((r) => r?.source_account === source && String(r?.source_account_sequence) === sequence);
  if (!tx || typeof tx.successful !== "boolean") return null;
  // Under a fee bump the record is named by the outer hash, and carries both.
  const hashOf = (v: unknown) => (v as { hash?: unknown } | null | undefined)?.hash;
  const hashes = [tx.hash, hashOf(tx.inner_transaction), hashOf(tx.fee_bump_transaction)].filter((h): h is string => typeof h === "string");
  return hashes.length > 0 ? { hashes, successful: tx.successful } : null;
}

export async function loadSubmitOutcome(
  check: { hashes: string[]; source: string; sequence: string; maxTime: number; closesSource?: boolean },
  net: Pick<NetworkConfig, "horizonUrl">,
  opts: { fetchImpl?: typeof fetch; primaryFetchImpl?: typeof fetch; marginS?: number } = {},
): Promise<SubmitOutcome> {
  // Destructured, never called as a method of `opts`: see loadClaimableAmount.
  const { fetchImpl = failoverFetch, marginS = 60 } = opts;
  const primaryFetchImpl = opts.primaryFetchImpl ?? opts.fetchImpl ?? primaryOnlyFetch;
  const base = net.horizonUrl.replace(/\/$/, "");
  const init = { headers: { accept: "application/json" } };
  const fromAny = (path: string) => fetchImpl(`${base}${path}`, init);
  const fromPrimary = (path: string) => primaryFetchImpl(`${base}${path}`, init);
  const fromAnyHistory = (path: string) => (opts.fetchImpl ?? anyHistoryFetch)(`${base}${path}`, init);

  // 1. The primary's newest ledger, first. Without it this can still say "landed" or "pending", never "failed".
  let closedAt: number | null = null;
  let ledger: number | null = null;
  try {
    const res = await fromPrimary("/ledgers?order=desc&limit=1");
    if (res.ok) {
      const page = (await res.json()) as { _embedded?: { records?: { closed_at?: unknown; sequence?: unknown }[] } };
      const top = page?._embedded?.records?.[0];
      const t = Date.parse(String(top?.closed_at ?? ""));
      if (Number.isFinite(t)) closedAt = Math.floor(t / 1000);
      const n = Number(top?.sequence);
      if (Number.isSafeInteger(n) && n > 0) ledger = n;
    }
  } catch {
    /* no ledger time */
  }

  // 2. The transaction, by every hash it may be known by, from any provider. Only a record is an answer here.
  for (const hash of check.hashes) {
    try {
      const res = await fromAny(`/transactions/${encodeURIComponent(hash)}`);
      if (!res.ok) continue;
      const tx = (await res.json()) as { successful?: unknown };
      if (tx?.successful === true) return "landed";
      if (tx?.successful === false) return "failed";
    } catch {
      /* not answered: the account below still can */
    }
  }

  /** Whose transaction used its number: this one, or another one of the same account that took its place. */
  const byWhoTookIt = async (ask: typeof fromPrimary): Promise<SubmitOutcome> => {
    const took = await numberTakenBy(ask, check.source, check.sequence).catch(() => null);
    if (!took) return "unknown";
    const ours = check.hashes.some((h) => took.hashes.includes(h.toLowerCase()));
    return ours && took.successful ? "landed" : "failed";
  };

  // 3. The source account's sequence number, from the primary.
  let used: boolean;
  try {
    const res = await fromPrimary(`/accounts/${encodeURIComponent(check.source)}`);
    if (res.status === 404) {
      if (!check.closesSource) return "unknown";
      const created = createdInLedger(check.sequence);
      if (ledger === null || created === null) return "unknown";
      return ledger >= created + Math.ceil(marginS / 5) ? "landed" : "pending";
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const acc = (await res.json()) as { sequence?: unknown };
    used = BigInt(String(acc?.sequence)) >= BigInt(check.sequence);
  } catch {
    // The primary does not say. Another provider may still show who used the number, and that decides.
    return check.closesSource ? "unknown" : byWhoTookIt(fromAnyHistory);
  }
  if (used) {
    if (check.closesSource) return "failed";
    // 4. Its number is gone: which transaction used it.
    return byWhoTookIt(fromPrimary);
  }
  if (check.maxTime > 0 && closedAt !== null && closedAt > check.maxTime + marginS) return "failed";
  return "pending";
}

/**
 * Is this effect a movement of the EXACT dollars this account holds?
 *
 * The issuer check is not pedantry. Anyone can issue an asset and call it USDC; matching on the
 * code alone would render a stranger's look-alike token as money in someone's activity list.
 * loadIncomingClaims already pins the issuer, and this now matches it. The parameter stays
 * optional so an older call site degrades to the previous behaviour rather than throwing, but
 * every call site in this repo passes it.
 */
export function isUsdcMovement(effect: unknown, issuer?: string): boolean {
  const e = effect as { type?: string; asset_code?: string; asset_issuer?: string };
  if (e.type !== "account_credited" && e.type !== "account_debited") return false;
  if (e.asset_code !== "USDC") return false;
  return issuer ? e.asset_issuer === issuer : true;
}

/** Map a matching effect to the UI shape. Pure, so the self-test can drive it with no network. */
export function toActivityItem(effect: unknown): ActivityItem {
  const e = effect as { id: string; type: string; amount: string; created_at: string };
  return {
    id: e.id,
    direction: e.type === "account_credited" ? "in" : "out",
    usd: e.amount,
    at: e.created_at,
  };
}

/**
 * Page Horizon's effects until we have `want` MATCHES, or run out.
 *
 * The bug this exists to kill: Horizon applies `.limit()` on the server and the USDC filter runs
 * here, afterwards. A freshly claimed account's newest effects are its CREATION effects
 * (account_created, trustline_created, two sponsorship effects, signer_created), so asking for 8
 * rows and filtering returned an empty list for an account that had just received $20 — /account
 * said "No money in or out yet" while the balance above it said $20.
 *
 * Cost: the common case (an account with recent movement) still takes ONE request, because we only
 * page when the first page came back short. maxPages bounds a noisy account so this can never spin.
 */
async function pageActivity(
  address: string,
  want: number,
  issuer?: string,
  maxPages = 4,
): Promise<ActivityItem[]> {
  const out: ActivityItem[] = [];
  let page = await server().effects().forAccount(address).order("desc").limit(200).call();
  for (let i = 0; i < maxPages; i++) {
    for (const rec of page.records) {
      if (isUsdcMovement(rec, issuer)) out.push(toActivityItem(rec));
      if (out.length >= want) return out;
    }
    if (page.records.length === 0) break;
    page = await page.next();
  }
  return out;
}

/**
 * Money in/out for ONE account, newest first — derived from ledger effects.
 * `issuer` is optional for backward compatibility; pass it (see isUsdcMovement).
 */
export async function loadActivity(address: string, limit = 20, issuer?: string): Promise<ActivityItem[]> {
  try {
    return await pageActivity(address, limit, issuer);
  } catch (e) {
    if ((e as { response?: { status?: number } })?.response?.status === 404) return [];
    throw e;
  }
}

/** The most accounts we will ever read in one aggregate pass — a rate-limit guard. */
const MAX_READ_ACCOUNTS = 8;

/**
 * Merge per-account activity into one list, newest first.
 *
 * The double-entry trap this handles: consolidating a per-link throwaway into home DEBITS the
 * throwaway and CREDITS home for the same money. Both are real effects with distinct ids, so
 * de-duplicating cannot catch it, and the user would see "Sent $20" next to "Received $20" for
 * money that never left them. A throwaway only ever debits when sweeping home, so dropping
 * non-home debits removes the phantom without hiding anything genuine.
 */
export function mergeActivity(
  perAccount: { items: ActivityItem[]; isHome: boolean }[],
  limit: number,
): ActivityItem[] {
  const seen = new Set<string>();
  const all: ActivityItem[] = [];
  for (const { items, isHome } of perAccount) {
    for (const it of items) {
      if (!isHome && it.direction === "out") continue;
      if (seen.has(it.id)) continue;
      seen.add(it.id);
      all.push(it);
    }
  }
  return all.sort((a, b) => b.at.localeCompare(a.at)).slice(0, limit);
}

/**
 * Money in/out across EVERY stored account, newest first.
 *
 * Each claim link creates its own throwaway account. Money paid to one that hasn't been swept yet
 * is still the user's money, and reading only `home` meant it counted in the balance total but
 * never appeared as a movement — the balance went up and the activity list stayed empty. Reads run
 * in parallel; one account failing never blanks the whole list.
 */
export async function loadActivityForAccounts(
  accounts: { address: string; issuer?: string; isHome: boolean }[],
  limit = 20,
): Promise<ActivityItem[]> {
  const capped = accounts.slice(0, MAX_READ_ACCOUNTS);
  const per = await Promise.all(
    capped.map(async (a) => ({
      isHome: a.isHome,
      items: await loadActivity(a.address, limit, a.issuer).catch(() => [] as ActivityItem[]),
    })),
  );
  return mergeActivity(per, limit);
}
