/**
 * THE LAST CANARY, read from the escrow's own events.
 *
 * A canary run is one cent funded behind a link from one of two known accounts and claimed into the
 * other, through the same public routes a browser calls (apps/sponsor/src/lib/canary.ts). The
 * contract emits `deposit` (the link, the sender, the amount) and `claim` (the link, the payout)
 * for it like for any other link, so the page reads the run from Stellar RPC `getEvents` and not
 * from anything the canary's host says about itself:
 *
 *   started   the close time of the ledger that holds the funding;
 *   took      the claim's ledger close time minus that (ledger resolution, about five seconds);
 *   failed    a link a canary account funded that nobody claimed within the grace period, or one
 *             that was claimed into an account that is not the canary's.
 *
 * What this cannot see: a run that failed BEFORE its funding reached the ledger leaves no event.
 * The page then shows the last run that did, with its age, and says when that age is past the
 * canary's schedule. Which accounts are the canary's comes from the sponsor's public /health
 * (`canary.accounts`, the same list that keeps canary transfers out of every usage number); a
 * network whose service names none has no canary, and the page says so in as many words.
 *
 * Pure apart from the injected RPC caller, so lib/safety/safety.selftest.ts drives it offline.
 */
import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { cursorLedger, type RpcCaller } from "./events";

/** How far back the page looks: a little over a day, so two missed runs of a twice-daily canary still show the last one. */
export const CANARY_WINDOW_LEDGERS = 18_720;
/** A funded link is given this long to be claimed before the run counts as failed (the canary itself gives up sooner). */
export const CANARY_GRACE_S = 600;
/** The canary runs at least twice a day: a last run older than this is behind schedule. */
export const CANARY_LATE_S = 13 * 3600;

export interface CanaryRun {
  /** When the ledger holding the funding closed (ISO-8601 UTC). */
  startedAt: string;
  /** Whether the link was claimed into one of the canary's accounts. */
  ok: boolean;
  /** From the funding's ledger close to the claim's; null for a run that did not finish. */
  seconds: number | null;
  /** The escrow's key for the link (a public hash, hex). */
  link: string;
  fundingTx: string | null;
  claimTx: string | null;
  /** The step that failed, in plain words, when one did. */
  failedStep: string | null;
}

export type CanaryRead =
  /** The service names no canary accounts on this network. */
  | { state: "off" }
  /** Accounts are named, and no run of theirs is in the window. */
  | { state: "none"; accounts: string[]; fromLedger: number; toLedger: number; complete: boolean }
  | { state: "run"; accounts: string[]; run: CanaryRun; fromLedger: number; toLedger: number; complete: boolean };

interface LinkEvent {
  name: "deposit" | "claim";
  id: string;
  link: string;
  ledger: number;
  /** Unix milliseconds of the ledger close, when the RPC said. */
  at: number | null;
  txHash: string | null;
  /** deposit: the sender; claim: the payout. */
  account: string | null;
}

const ACCOUNT = /^[GC][A-Z2-7]{55}$/;

function nativeOf(b64: unknown): unknown {
  if (typeof b64 !== "string") return undefined;
  try {
    return scValToNative(xdr.ScVal.fromXDR(b64, "base64"));
  } catch {
    return undefined;
  }
}

/** One getEvents record as a link's deposit or claim, or null when it is neither or not readable. */
export function decodeLinkEvent(raw: unknown): LinkEvent | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const topics = Array.isArray(r.topic) ? r.topic : [];
  const name = nativeOf(topics[0]);
  if (name !== "deposit" && name !== "claim") return null;
  const key = nativeOf(topics[1]);
  if (!(key instanceof Uint8Array) || key.length !== 32) return null;
  const id = typeof r.id === "string" && /^[0-9-]{1,64}$/.test(r.id) ? r.id : null;
  const ledger = typeof r.ledger === "number" && Number.isSafeInteger(r.ledger) && r.ledger > 0 ? r.ledger : null;
  if (!id || ledger === null) return null;
  const data = nativeOf(r.value);
  const field = data !== null && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>)[name === "deposit" ? "sender" : "payout"] : undefined;
  const at = typeof r.ledgerClosedAt === "string" ? Date.parse(r.ledgerClosedAt) : NaN;
  return {
    name,
    id,
    link: Buffer.from(key).toString("hex"),
    ledger,
    at: Number.isFinite(at) && at > 0 ? at : null,
    txHash: typeof r.txHash === "string" && /^[0-9a-f]{64}$/.test(r.txHash) ? r.txHash : null,
    account: typeof field === "string" && ACCOUNT.test(field) ? field : null,
  };
}

/** getEvents filter: every deposit and every claim on one contract (the sender and the payout are data, not topics). */
export function linkEventFilters(contract: string): Array<{ type: "contract"; contractIds: string[]; topics: string[][] }> {
  const sym = (s: string) => xdr.ScVal.scvSymbol(s).toXDR("base64");
  return [{ type: "contract", contractIds: [contract], topics: [[sym("deposit"), "*"], [sym("claim"), "*"]] }];
}

/**
 * The newest canary run among `events` that can be judged, or null when there is none.
 * A run is a deposit whose sender is a canary account. Newest first:
 *   - claimed into a canary account: it passed, and took the time between the two ledger closes;
 *   - claimed into any other account: it failed (the canary never pays out anywhere else);
 *   - not claimed, and the events were read to more than the grace period past it: it failed;
 *   - not claimed, and read to less than that: still under way (or its claim is in ledgers this
 *     read did not reach), so the run before it is the last one that can be judged.
 * `readUpToMs` is the time up to which `events` is known to be everything: now for a scan that
 * reached the latest ledger, the newest event's own time for one that stopped short. A deposit
 * whose ledger carries no close time cannot be timed and is skipped, never guessed.
 */
export function lastCanaryRun(events: readonly unknown[], accounts: readonly string[], readUpToMs: number, graceS: number = CANARY_GRACE_S): CanaryRun | null {
  const known = new Set(accounts);
  const deposits: LinkEvent[] = [];
  const claims = new Map<string, LinkEvent>();
  for (const raw of events) {
    const ev = decodeLinkEvent(raw);
    if (!ev) continue;
    if (ev.name === "deposit") {
      if (ev.account && known.has(ev.account)) deposits.push(ev);
    } else if (!claims.has(ev.link)) claims.set(ev.link, ev); // a link is claimed once: the contract deletes it
  }
  deposits.sort((a, b) => b.ledger - a.ledger || (a.id < b.id ? 1 : -1));
  for (const d of deposits) {
    if (d.at === null) continue;
    const base = { startedAt: new Date(d.at).toISOString(), link: d.link, fundingTx: d.txHash };
    const c = claims.get(d.link);
    if (c && c.ledger >= d.ledger) {
      if (c.account && known.has(c.account) && c.at !== null) {
        return { ...base, ok: true, seconds: Math.max(0, Math.round((c.at - d.at) / 1000)), claimTx: c.txHash, failedStep: null };
      }
      return { ...base, ok: false, seconds: null, claimTx: c.txHash, failedStep: "its link was claimed into an account that is not the canary's" };
    }
    if (readUpToMs - d.at > graceS * 1000) {
      return { ...base, ok: false, seconds: null, claimTx: null, failedStep: "its link was funded and not claimed" };
    }
  }
  return null;
}

/**
 * Read the canary's last run on `contract`: every deposit and claim in the last
 * `windowLedgers` (clamped to what the RPC keeps), following the cursor until it reaches the latest
 * ledger or the call budget runs out. Throws only when the first answer is unusable; a later
 * failure ends the scan as partial, and a partial scan is reported as partial.
 */
export async function scanCanary(
  call: RpcCaller,
  contract: string,
  accounts: readonly string[],
  opts: { windowLedgers?: number; maxCalls?: number; now?: () => number } = {},
): Promise<CanaryRead> {
  const named = [...new Set(accounts.filter((a) => /^G[A-Z2-7]{55}$/.test(a)))];
  // One account cannot send a link to "the other": fewer than two is no canary.
  if (named.length < 2) return { state: "off" };
  const now = opts.now ?? Date.now;
  const health = (await call("getHealth")) as Record<string, unknown> | null;
  const oldest = typeof health?.oldestLedger === "number" ? health.oldestLedger : null;
  const latest = typeof health?.latestLedger === "number" ? health.latestLedger : null;
  if (oldest === null || latest === null || oldest <= 0 || latest < oldest) throw new Error("getHealth gave no ledger window");
  // One past the oldest: a startLedger exactly on the window's edge is refused once the edge moves.
  const fromLedger = Math.min(Math.max(latest - (opts.windowLedgers ?? CANARY_WINDOW_LEDGERS), oldest + 1), latest);
  const filters = linkEventFilters(contract);
  const seen = new Map<string, unknown>();
  let params: Record<string, unknown> = { startLedger: fromLedger, filters, pagination: { limit: 200 } };
  let reached = fromLedger;
  let lastLatest = latest;
  let complete = false;
  const maxCalls = opts.maxCalls ?? 6;
  for (let calls = 0; calls < maxCalls; calls++) {
    let res: Record<string, unknown> | null;
    try {
      res = (await call("getEvents", params)) as Record<string, unknown> | null;
    } catch (e) {
      if (calls === 0) throw e;
      break;
    }
    const events = Array.isArray(res?.events) ? res.events : null;
    if (!events) {
      if (calls === 0) throw new Error("getEvents answered without events");
      break;
    }
    for (const raw of events) {
      const id = raw !== null && typeof raw === "object" ? (raw as Record<string, unknown>).id : null;
      if (typeof id === "string") seen.set(id, raw);
    }
    if (typeof res?.latestLedger === "number") lastLatest = res.latestLedger;
    const at = cursorLedger(res?.cursor);
    if (at === null) break;
    if (at > reached) reached = at; // only the cursor says how far the window was read
    if (at >= lastLatest) {
      complete = true;
      break;
    }
    params = { filters, pagination: { cursor: res!.cursor, limit: 200 } };
  }
  const toLedger = complete ? lastLatest : Math.min(reached, lastLatest);
  const all = [...seen.values()];
  // A scan that stopped short proves nothing past its newest event: an unclaimed link is judged only against that.
  const newest = all.reduce<number>((m, raw) => {
    const t = Date.parse(String((raw as Record<string, unknown>).ledgerClosedAt ?? ""));
    return Number.isFinite(t) && t > m ? t : m;
  }, 0);
  const run = lastCanaryRun(all, named, complete ? now() : newest);
  return run ? { state: "run", accounts: named, run, fromLedger, toLedger, complete } : { state: "none", accounts: named, fromLedger, toLedger, complete };
}
