/**
 * The escrow's governance history, read from Stellar RPC `getEvents` within the window the RPC keeps
 * (about seven days on the public RPCs: `ledgerRetentionWindow` 120,960 ledgers, read 2026-12-11).
 * The /safety page lists the recent ones and its Atom feed carries them.
 *
 * Which events: the ones a person watching the owner would want to see, named exactly as the
 * contract and the OpenZeppelin modules it uses emit them (the same set as the sponsor's
 * lib/watchdog.ts GOVERNANCE_EVENTS): pause and resume, the three ownership events, the upgrade
 * timelock's three (0.3.0 on) and the four limits events (0.4.0 on). An upgrade on 0.2.0 emits
 * nothing at all, which is why the page also shows the running code's hash.
 *
 * Cost: the RPC scans a bounded range of ledgers per call (10,000 on the public testnet RPC,
 * measured 2026-12-11) and hands back a cursor, so a full window is about thirteen calls of ~150 ms.
 * The scan follows the cursor up to a call and time budget and says how far it got: a partial
 * scan is reported as partial, never as "nothing happened".
 *
 * Pure apart from the injected RPC caller, so lib/safety/safety.selftest.ts drives it offline.
 */
import { xdr, scValToNative } from "@stellar/stellar-sdk";
import { unitsToDecimal, moneyWords, momentWords } from "./parse";

export const GOVERNANCE_NAMES = [
  "upgrade_proposed",
  "upgrade_cancelled",
  "upgraded",
  "paused",
  "unpaused",
  "ownership_transfer",
  "ownership_transfer_completed",
  "ownership_renounced",
  "limits_proposed",
  "limits_applied",
  "limits_lowered",
  "limits_cancelled",
] as const;

export type GovernanceName = (typeof GOVERNANCE_NAMES)[number];

const isGovernanceName = (s: string): s is GovernanceName => (GOVERNANCE_NAMES as readonly string[]).includes(s);

/**
 * getEvents filters for those names on one contract: five topic filters per filter (the RPC's
 * limit), each "this first topic, then any number of topics" (`**`, documented on
 * developers.stellar.org for getEvents and `stellar events`).
 */
export function governanceFilters(contract: string): Array<{ type: "contract"; contractIds: string[]; topics: string[][] }> {
  const out: Array<{ type: "contract"; contractIds: string[]; topics: string[][] }> = [];
  for (let i = 0; i < GOVERNANCE_NAMES.length; i += 5) {
    out.push({
      type: "contract",
      contractIds: [contract],
      topics: GOVERNANCE_NAMES.slice(i, i + 5).map((name) => [xdr.ScVal.scvSymbol(name).toXDR("base64"), "**"]),
    });
  }
  return out;
}

/** One governance event, decoded to plain JSON (it is cached between the page and the feed). */
export interface GovernanceEvent {
  /** The RPC's event id: stable, so a feed entry keeps its id. */
  id: string;
  name: GovernanceName;
  ledger: number;
  /** When the ledger closed (ISO-8601), when the RPC said. */
  at: string | null;
  txHash: string | null;
  /** upgrade_*: the wasm sha256 the event names (its second topic). */
  wasmHash: string | null;
  /** upgrade_proposed, limits_proposed: ledger seconds before which nothing can be applied. */
  notBefore: number | null;
  /** limits_*: the two limits, in the token's smallest unit. */
  perLink: string | null;
  total: string | null;
  /** ownership_*: the addresses the event carries. */
  newOwner: string | null;
  oldOwner: string | null;
}

function nativeOf(b64: unknown): unknown {
  if (typeof b64 !== "string") return undefined;
  try {
    return scValToNative(xdr.ScVal.fromXDR(b64, "base64"));
  } catch {
    return undefined;
  }
}

const field = (data: unknown, key: string): unknown =>
  data !== null && typeof data === "object" && !Array.isArray(data) ? (data as Record<string, unknown>)[key] : undefined;

function units(v: unknown): string | null {
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "number" && Number.isSafeInteger(v)) return String(v);
  return null;
}

function seconds(v: unknown): number | null {
  const b = typeof v === "bigint" ? v : typeof v === "number" && Number.isSafeInteger(v) ? BigInt(v) : null;
  return b !== null && b >= 0n && b <= 253_402_300_799n ? Number(b) : null;
}

const addr = (v: unknown): string | null => (typeof v === "string" && /^[GC][A-Z2-7]{55}$/.test(v) ? v : null);

/**
 * One getEvents record as a governance event, or null when it is not one (a name outside the set,
 * a record this code cannot read). Topics and value are base64 ScVals, never plain strings.
 */
export function decodeGovernanceEvent(raw: unknown): GovernanceEvent | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const topics = Array.isArray(r.topic) ? r.topic : [];
  const name = nativeOf(topics[0]);
  if (typeof name !== "string" || !isGovernanceName(name)) return null;
  const id = typeof r.id === "string" && /^[0-9-]{1,64}$/.test(r.id) ? r.id : null;
  const ledger = typeof r.ledger === "number" && Number.isSafeInteger(r.ledger) ? r.ledger : null;
  if (!id || ledger === null) return null;
  const second = nativeOf(topics[1]);
  const data = nativeOf(r.value);
  const at = typeof r.ledgerClosedAt === "string" && Number.isFinite(Date.parse(r.ledgerClosedAt)) ? new Date(r.ledgerClosedAt).toISOString() : null;
  return {
    id,
    name,
    ledger,
    at,
    txHash: typeof r.txHash === "string" && /^[0-9a-f]{64}$/.test(r.txHash) ? r.txHash : null,
    wasmHash: second instanceof Uint8Array && second.length === 32 ? Buffer.from(second).toString("hex") : null,
    notBefore: seconds(field(data, "not_before")),
    perLink: units(field(data, "per_link")),
    total: units(field(data, "total")),
    newOwner: addr(field(data, "new_owner")),
    oldOwner: addr(field(data, "old_owner")),
  };
}

const short = (s: string) => `${s.slice(0, 8)}...${s.slice(-4)}`;

/** An event in plain words: a title for a feed entry or a list row, and one line of detail. */
export function eventWords(ev: GovernanceEvent, mainnet: boolean): { title: string; detail: string } {
  const money = (u: string | null) => {
    const d = u === null ? null : unitsToDecimal(u);
    return d === null ? "an unreadable amount" : moneyWords(d, mainnet);
  };
  const limits = `${money(ev.perLink)} per link, ${money(ev.total)} in total`;
  const from = ev.notBefore === null ? "after its waiting period" : `from ${momentWords(ev.notBefore)}`;
  const code = ev.wasmHash ? ` (code ${short(ev.wasmHash)})` : "";
  switch (ev.name) {
    case "paused":
      return { title: "Paused: no new links", detail: "The owner paused the escrow. Claims and returns of existing links keep working." };
    case "unpaused":
      return { title: "Resumed: new links accepted again", detail: "The owner lifted the pause." };
    case "upgrade_proposed":
      return { title: `New code proposed${code}`, detail: `It can be installed ${from}, and not before.` };
    case "upgrade_cancelled":
      return { title: `Proposed code withdrawn${code}`, detail: "Nothing can be installed until a new proposal waits out its own notice." };
    case "upgraded":
      return { title: `New code installed${code}`, detail: "The escrow now runs the proposed code." };
    case "ownership_transfer":
      return {
        title: "Owner change started",
        detail: ev.newOwner ? `The proposed new owner is ${ev.newOwner}. It takes effect only when that account accepts.` : "It takes effect only when the new owner accepts.",
      };
    case "ownership_transfer_completed":
      return { title: "Owner changed", detail: ev.newOwner ? `The owner is now ${ev.newOwner}.` : "A new owner accepted." };
    case "ownership_renounced":
      return { title: "Owner role given up", detail: "Nobody can change the code or pause the escrow any more." };
    case "limits_proposed":
      return { title: "Higher limits proposed", detail: `${limits}, ${from}.` };
    case "limits_applied":
      return { title: "Proposed limits now in force", detail: `${limits}.` };
    case "limits_lowered":
      return { title: "Limits lowered at once", detail: `${limits}.` };
    case "limits_cancelled":
      return { title: "Proposed limits withdrawn", detail: `${limits} will not apply.` };
  }
}

/* ------------------------------------ the scan ------------------------------------ */

export type RpcCaller = (method: string, params?: unknown) => Promise<unknown>;

export interface GovernanceScan {
  /** Newest first. */
  events: GovernanceEvent[];
  /** The ledgers the scan covered. */
  fromLedger: number;
  toLedger: number;
  /** The RPC's window when read: the oldest and latest ledger it holds. */
  oldestLedger: number;
  latestLedger: number;
  /** False when the call or time budget ran out before the cursor reached the latest ledger. */
  complete: boolean;
}

/** The ledger a getEvents cursor points at (the cursor is a TOID: the ledger in the high 32 bits). */
export function cursorLedger(cursor: unknown): number | null {
  if (typeof cursor !== "string") return null;
  const m = /^(\d{1,20})(?:-\d+)?$/.exec(cursor);
  if (!m) return null;
  try {
    return Number(BigInt(m[1]!) >> 32n);
  } catch {
    return null;
  }
}

/**
 * Read every governance event on `contract` in the RPC's window, oldest ledger first, following the
 * cursor until it reaches the latest ledger or a budget runs out. Throws only when the very first
 * answer is unusable (the page then says the history could not be read); a later failure ends the
 * scan as partial.
 */
export async function scanGovernance(
  call: RpcCaller,
  contract: string,
  budget: { maxCalls: number; deadlineMs: number; now?: () => number },
): Promise<GovernanceScan> {
  const now = budget.now ?? Date.now;
  const started = now();
  const health = (await call("getHealth")) as Record<string, unknown> | null;
  const oldest = typeof health?.oldestLedger === "number" ? health.oldestLedger : null;
  const latest = typeof health?.latestLedger === "number" ? health.latestLedger : null;
  if (oldest === null || latest === null || oldest <= 0 || latest < oldest) throw new Error("getHealth gave no ledger window");
  // One past the oldest: a startLedger exactly on the window's edge is refused once the edge moves.
  const fromLedger = Math.min(oldest + 1, latest);
  const filters = governanceFilters(contract);
  const seen = new Map<string, GovernanceEvent>();
  let params: Record<string, unknown> = { startLedger: fromLedger, filters, pagination: { limit: 100 } };
  let reached = fromLedger;
  let lastLatest = latest;
  let complete = false;
  for (let calls = 0; calls < budget.maxCalls; calls++) {
    if (calls > 0 && now() - started > budget.deadlineMs) break;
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
      const ev = decodeGovernanceEvent(raw);
      if (ev) seen.set(ev.id, ev);
    }
    if (typeof res?.latestLedger === "number") lastLatest = res.latestLedger;
    const at = cursorLedger(res?.cursor);
    // No cursor: nothing to follow, and nothing proves the rest of the window was read.
    if (at === null) break;
    /* Only the cursor says how far the window was READ: an event's own ledger proves that event, not
       that nothing between the cursor and it was missed, so it never moves the "read up to" mark. */
    if (at > reached) reached = at;
    // A cursor at or past the latest ledger is the end of the window.
    if (at >= lastLatest) {
      complete = true;
      break;
    }
    params = { filters, pagination: { cursor: res!.cursor, limit: 100 } };
  }
  const list = [...seen.values()].sort((a, b) => b.ledger - a.ledger || (a.id < b.id ? 1 : -1));
  return { events: list, fromLedger, toLedger: complete ? lastLatest : Math.min(reached, lastLatest), oldestLedger: oldest, latestLedger: lastLatest, complete };
}
