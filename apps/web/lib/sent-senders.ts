/**
 * Who funded each send this device recorded, settled for the one reader that must never get it
 * wrong: /home's merge of throwaway accounts.
 *
 * A link's return (LumenDrop 0.4.0), its take-back and a classic balance's reclaim all pay the
 * account that funded the send and nobody else, and the merge CLOSES the account it empties. So the
 * merge skips every account a send was funded from (lib/sent-links.ts `sentFrom`). Until 2026-12-12
 * a record did not hold that account: its `from` is the name the sender typed, so the skip compared
 * an address with a display name and never matched. A record now carries `fromAddress`, written
 * from the signed deposit itself.
 *
 * This module settles the records written before that. It asks the ledger, once per record, who
 * funded it, writes the answer onto the record, and tells the merge how many records are still
 * unsettled. While that number is not zero the merge closes nothing on this visit: any account on
 * the device could be the one a return has to pay. Nothing is lost by waiting, because an unmerged
 * balance keeps counting in the total.
 *
 * What the ledger can say about one record:
 *   - a link an escrow still holds money for: its stored sender (any provider may say so);
 *   - a link no escrow holds an entry for, or whose entry is spent (claimed, taken back or
 *     returned): nothing of it can come back, so no account needs keeping for it. Only the primary
 *     may say this, and never about a deposit that is signed and may still land;
 *   - a classic balance that is still there: its reclaim claimant;
 *   - a classic balance that is gone (claimed or taken back): nothing can come back;
 *   - anything that could not be read: unknown, asked again on the next visit.
 */
import { failoverFetch } from "./failover";
import { activeNetwork, type NetworkConfig } from "./network";
import { readSentRecords, sendersUnknown, setSender, type SentRecord } from "./sent-links";
import { isAccountAddress } from "./strkey";

/** The account that funded a send, "nothing" when no account can be paid back for it, or "unknown". */
export type SenderAnswer = { sender: string } | "nothing" | "unknown";

/** How long after its own deadline a signed deposit may still show up before an empty escrow is believed. */
export const LANDING_MARGIN_MS = 60_000;

/** How many records one visit asks the ledger about. A device with more settles the rest on later visits. */
export const MAX_SENDERS_PER_VISIT = 25;

const V2_ID = /^[0-9a-f]{64}$/i;
const CLASSIC_ID = /^[0-9a-f]{72}$/i;

export interface SenderDeps {
  /** The escrow's stored sender of a link that still holds money; null when the primary says nothing of it can come back. */
  v2Sender: (linkHex: string, group: boolean) => Promise<string | null | "unknown">;
  /** A classic balance's reclaim claimant; null when the balance is gone. */
  classicSender: (balanceId: string, toAddress: string | undefined) => Promise<string | null | "unknown">;
  now: () => number;
  records: () => Record<string, SentRecord>;
  save: (id: string, fromAddress: string) => void;
}

/**
 * The reclaim claimant of a classic claimable balance: the one that may claim only later. Null when
 * the balance is gone. A 404 that comes back through failoverFetch is the primary's own: a second
 * provider's is never returned (lib/failover.ts rule 7).
 */
export async function classicSenderOf(balanceId: string, toAddress: string | undefined, net: NetworkConfig = activeNetwork()): Promise<string | null | "unknown"> {
  let res: Response;
  try {
    res = await failoverFetch(`${net.horizonUrl.replace(/\/$/, "")}/claimable_balances/${balanceId}`, { headers: { accept: "application/json" } });
  } catch {
    return "unknown";
  }
  if (res.status === 404) return null;
  if (!res.ok) return "unknown";
  let body: { claimants?: unknown };
  try {
    body = (await res.json()) as { claimants?: unknown };
  } catch {
    return "unknown";
  }
  const claimants = (Array.isArray(body.claimants) ? body.claimants : []) as { destination?: unknown; predicate?: { unconditional?: unknown } | null }[];
  const later = claimants.filter((c) => c && typeof c.destination === "string" && c.predicate?.unconditional !== true);
  const others = claimants.filter((c) => c && typeof c.destination === "string" && c.destination !== toAddress);
  const pick = later.length === 1 ? later[0].destination : others.length === 1 ? others[0].destination : undefined;
  return isAccountAddress(pick) ? pick : "unknown";
}

/* The escrow client is fetched for the first record that needs it: /home runs this on every visit,
   and a device whose records all name their account asks nothing (lib/on-demand.ts says why that
   matters). A fetch that fails counts like a ledger that could not be read. */
const liveDeps = (): SenderDeps => ({
  v2Sender: async (linkHex, group) => (await import("./lumendrop")).v2SenderOf(linkHex, { group }),
  classicSender: (balanceId, toAddress) => classicSenderOf(balanceId, toAddress),
  now: () => Date.now(),
  records: () => readSentRecords(),
  save: (id, fromAddress) => setSender(id, fromAddress),
});

/** What the ledger says about who funded one record. Never a guess: what cannot be read is "unknown". */
export async function askSender(rec: SentRecord, deps: Pick<SenderDeps, "v2Sender" | "classicSender" | "now">): Promise<SenderAnswer> {
  const id = typeof rec.balanceId === "string" ? rec.balanceId : "";
  if (V2_ID.test(id)) {
    const sender = await deps.v2Sender(id.toLowerCase(), typeof rec.slots === "number");
    if (sender === "unknown") return "unknown";
    if (sender !== null) return { sender };
    // No entry. A deposit that is signed and may still land has none yet either, so its empty
    // escrow is believed only once the deposit can no longer be included, and never without a deadline.
    if (rec.phase === "submitted") {
      const deadline = rec.retrySafeAfter;
      if (typeof deadline !== "number" || !Number.isFinite(deadline) || deps.now() <= deadline + LANDING_MARGIN_MS) return "unknown";
    }
    return "nothing";
  }
  if (CLASSIC_ID.test(id)) {
    const sender = await deps.classicSender(id.toLowerCase(), typeof rec.toAddress === "string" ? rec.toAddress : undefined);
    if (sender === "unknown") return "unknown";
    return sender === null ? "nothing" : { sender };
  }
  return "unknown"; // an id of no known shape: nothing can be asked about it
}

/**
 * Ask the ledger about every record that does not name its funding account, write each answer onto
 * its record, and say how many are left unsettled. A device with no such record makes no request.
 * Never throws: a record that could not be settled is counted as unknown.
 */
export async function settleSenders(overrides: Partial<SenderDeps> = {}): Promise<{ settled: number; unknown: number }> {
  const deps = { ...liveDeps(), ...overrides };
  let open: [string, SentRecord][];
  try {
    open = sendersUnknown(deps.records());
  } catch {
    return { settled: 0, unknown: 1 };
  }
  let settled = 0;
  let unknown = Math.max(0, open.length - MAX_SENDERS_PER_VISIT);
  for (const [id, rec] of open.slice(0, MAX_SENDERS_PER_VISIT)) {
    let answer: SenderAnswer;
    try {
      answer = await askSender(rec, deps);
    } catch {
      answer = "unknown";
    }
    if (answer === "unknown") {
      unknown += 1;
      continue;
    }
    deps.save(id, answer === "nothing" ? "" : answer.sender);
    settled += 1;
  }
  // What was written is what counts: a store that refused the write leaves the record unknown.
  try {
    unknown = Math.max(unknown, sendersUnknown(deps.records()).length);
  } catch {
    unknown = Math.max(unknown, 1);
  }
  return { settled, unknown };
}
