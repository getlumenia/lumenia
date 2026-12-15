/**
 * A REFUSED SEND, KEPT FOR ANOTHER LOOK.
 *
 * A refusal is the sponsor's word about one request, and a browser can post one payment twice by
 * itself (lib/lumendrop.ts, postDeposit). So the code that sends asks the ledger once, the moment it
 * is refused, whether an earlier copy got through. Two answers to that are not proof that nothing
 * moved: "not there yet", because the first copy may still be on its way into a ledger, and no answer
 * at all. The screens took both for proof: they said that the money had not moved and dropped the
 * record, and a send that landed seconds later was listed nowhere and was paid a second time.
 *
 * The words on the screen stay what they were, because they are right almost every time. What changes
 * is that the send is set aside here, out of every list, until the ledger has ruled on it:
 *
 *   landed   it goes back to the sent list as a confirmed one (its link never left the encrypted
 *            store), and the app says so (components/brand/LateSends.tsx)
 *   failed   it is dropped: it can never land
 *   neither  it is asked about again
 *
 * and the next payment does not leave before that is settled (`clearToPost`).
 *
 * Nothing here is a key. An entry holds what the sent record held, and the four facts the ledger is
 * asked by. The extension keeps the same rule in its own records (apps/extension/src/lib/links.ts).
 */
import { copy } from "./copy";
import { sendEvent } from "./events";
import { formatUsd } from "./money";
import { activeNetwork } from "./network";
import { loadSubmitOutcome } from "./on-demand";
import { netKey } from "./scoped-store";
import { UNCONFIRMED_SEND_WINDOW_MS, confirmedSentRecord, forgetSent, saveSent, type SentRecord } from "./sent-links";
import type { PreparedDeposit } from "./lumendrop";
import type { SubmitOutcome } from "./horizon";
import type { SignedFacts } from "./unconfirmed";

const KEY = () => netKey("lumenia.refused");

/** Newest kept. A refusal is rare, and one the ledger never answers for must not pile up. */
const KEEP = 20;
const KEEP_MS = 30 * 24 * 60 * 60_000;

/** The list changed: something was set aside, settled or acknowledged. */
export const REFUSED_EVENT = "lumenia:refused-sends";
/** One of them is on the ledger after all. The screen that said otherwise takes its words back. */
export const LANDED_EVENT = "lumenia:landed-after-all";

/**
 * One refused try. What tells two of them apart is the hash of what was signed, never `id`: a claimable
 * balance's id is made from the payer and its sequence number, so two tries signed with one number,
 * which is what pressing again after a refusal gives, share a record id.
 */
export interface RefusedSend {
  /** The sent record's id, or the end of the payment's hash for a cash-out, which has no record. */
  id: string;
  /** Unix ms of the refusal. */
  at: number;
  /** Dollars as the person sent them: the whole pot of a group link. */
  amount: string;
  signed: SignedFacts;
  /** A link, a pot or a payment to a person: its record, as it was written before the post. */
  record?: SentRecord;
  /** The ledger has it. Kept until the person has said that they saw it. */
  landed?: true;
  /** It has held back one new payment already; the next one is the person's own choice. */
  stopped?: true;
}

type Look = (check: { hashes: string[]; source: string; sequence: string; maxTime: number }, net: ReturnType<typeof activeNetwork>) => Promise<SubmitOutcome>;

function announce(event: string): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(event));
}

function isEntry(e: unknown): e is RefusedSend {
  const x = e as RefusedSend | null;
  const s = x?.signed as SignedFacts | undefined;
  return (
    typeof x?.id === "string" && typeof x.at === "number" && typeof x.amount === "string" &&
    typeof s?.innerHash === "string" && typeof s.source === "string" && /^\d{1,19}$/.test(String(s.sequence)) && typeof s.maxTime === "number"
  );
}

function stored(): RefusedSend[] {
  try {
    const all = JSON.parse(localStorage.getItem(KEY()) ?? "[]") as unknown;
    return Array.isArray(all) ? all.filter(isEntry) : [];
  } catch {
    return [];
  }
}

/**
 * Everything set aside on this network, oldest first; none when storage is blocked or holds something
 * else. One dated in the future was refused while this phone's clock was ahead, which is a reason a
 * payment is refused for: it counts from now on.
 */
export function readRefused(now = Date.now()): RefusedSend[] {
  return stored()
    .map((e) => (e.at > now ? { ...e, at: now } : e))
    .filter((e) => now - e.at < KEEP_MS);
}

/** Read, changed and written in one step, so another tab's entry is not lost to a list read earlier. */
function change(edit: (all: RefusedSend[]) => RefusedSend[], now = Date.now()): void {
  try {
    localStorage.setItem(KEY(), JSON.stringify(edit(readRefused(now)).slice(-KEEP)));
  } catch {
    /* storage blocked: the screen's own words are all there is, as before */
  }
  announce(REFUSED_EVENT);
}

/** What the ledger is asked by about a deposit, from what createV2Link and createV2GroupLink hand over. */
export function depositFacts(p: Pick<PreparedDeposit, "innerHash" | "sender" | "sequence" | "retrySafeAfter">): SignedFacts {
  return { innerHash: p.innerHash, source: p.sender, sequence: p.sequence, maxTime: Number.isFinite(p.retrySafeAfter) ? Math.floor(p.retrySafeAfter / 1000) : 0 };
}

/** Set a refused send aside. Its record leaves the sent list, which must not show money that was never sent. */
export function setAside(send: Pick<RefusedSend, "id" | "amount" | "signed" | "record">, now = Date.now()): void {
  change((all) => [...all.filter((e) => e.signed.innerHash !== send.signed.innerHash), { ...send, at: now }], now);
  if (send.record) forgetSent(send.id);
}

/** The ones the person has not been told about yet. */
export function landedAfterAll(now = Date.now()): RefusedSend[] {
  return readRefused(now).filter((e) => e.landed);
}

/** The person has seen it. */
export function acknowledge(innerHash: string): void {
  change((all) => all.filter((e) => e.signed.innerHash !== innerHash));
}

function ask(e: RefusedSend, look: Look): Promise<SubmitOutcome> {
  const { innerHash, source, sequence, maxTime } = e.signed;
  return look({ hashes: [innerHash], source, sequence, maxTime }, activeNetwork()).catch(() => "unknown" as const);
}

/**
 * A transaction of this phone is on the ledger. A ledger takes one transaction of an account with one
 * number, so whatever was refused before and signed with the same number can never land: it is let go
 * here, with nobody asked. Left in the list it held back every later payment for as long as nobody
 * answered, although this phone knew.
 */
export function numberIsUsed(by: Pick<SignedFacts, "innerHash" | "source" | "sequence">): void {
  const dead = (x: RefusedSend) => !x.landed && x.signed.innerHash !== by.innerHash && x.signed.source === by.source && x.signed.sequence === by.sequence;
  if (readRefused().some(dead)) change((all) => all.filter((x) => !dead(x)));
}

function settle(e: RefusedSend, outcome: SubmitOutcome): void {
  const same = (x: RefusedSend) => x.signed.innerHash === e.signed.innerHash;
  if (outcome === "failed") return change((all) => all.filter((x) => !same(x)));
  if (outcome !== "landed") return;
  // Another look, in this tab or the next one, may have settled it while this one was being answered.
  if (!readRefused().some((x) => same(x) && !x.landed)) return;
  if (e.record) {
    saveSent(e.id, confirmedSentRecord(e.record));
    if (e.record.nonce) void sendEvent("request_paid", e.record.nonce); // the request it answered is paid
  }
  numberIsUsed(e.signed);
  change((all) => all.map((x) => (same(x) ? { ...x, landed: true as const } : x)));
  announce(LANDED_EVENT);
}

/** Ask the ledger about everything here it has not ruled on. Never throws. */
export async function lookAgain(look: Look = loadSubmitOutcome): Promise<void> {
  if (stored().some((e) => e.at > Date.now())) change((all) => all); // dated anew, so it grows old from here
  for (const e of readRefused().filter((x) => !x.landed)) settle(e, await ask(e, look));
}

/** A ledger closes every five seconds or so: by now an early copy has landed, if it was going to. */
const FIRST_LOOK_MS = 20_000;
/** Past the payment's own time bound, plus the minute loadSubmitOutcome waits before it rules on absence. */
const LAST_LOOK_MARGIN_MS = 75_000;
const AGAIN_MS = 5 * 60_000;

/**
 * When to look next while the app stays open, or null with nothing to look for. An entry older than
 * the six hours an undecided send holds back another one is left to the next time the app opens.
 *
 * Never further away than AGAIN_MS: a payment signed with a clock a month ahead runs out in a month,
 * and a browser's timer takes 24 days at most. Past that it fires at once, and the app asked the ledger
 * as fast as it answered for as long as it stayed open.
 */
export function nextLookAt(now: number): number | null {
  const latest = now + AGAIN_MS;
  const times = readRefused(now)
    .filter((e) => !e.landed && now - e.at < UNCONFIRMED_SEND_WINDOW_MS)
    .map((e) => Math.min(latest, [e.at + FIRST_LOOK_MS, e.signed.maxTime * 1000 + LAST_LOOK_MARGIN_MS].find((t) => t > now) ?? latest));
  return times.length > 0 ? Math.min(...times) : null;
}

/** A refused send of this account turned out to matter, so the new one was not posted. Its message is for the person. */
export class EarlierSendError extends Error {
  /** The brand isEarlierSend reads: an `instanceof` does not survive two bundles. */
  readonly earlierSend = true;

  constructor(message: string) {
    super(message);
    this.name = "EarlierSendError";
  }
}

export function isEarlierSend(e: unknown): e is EarlierSendError {
  return (e as { earlierSend?: unknown } | null | undefined)?.earlierSend === true;
}

/**
 * The last check before a new payment is posted, with what was just signed for it. Returns when
 * nothing that was refused can be paid twice by it, and throws EarlierSendError otherwise: nothing
 * has been posted then, and nothing written.
 *
 * Almost always it returns without asking anybody. A refused payment that has not landed still has
 * its account's next number free, so the new one was signed with the SAME number, and a ledger takes
 * one transaction a number: at most one of the two can ever land. Only a HIGHER number says that the
 * refused one's was used, by it or by something else, and then the ledger is asked which. An answer
 * that cannot be had holds the new payment back, for as long as any undecided send does.
 *
 * A payment signed by ANOTHER account shares no numbers with it. It is asked about all the same, and
 * only a proven landing holds the new one back: an account that was refused for good, whose owner now
 * pays from a second one, must not wait out the first one's time bound.
 */
export async function clearToPost(next: Pick<SignedFacts, "source" | "sequence">, look: Look = loadSubmitOutcome, now = Date.now()): Promise<void> {
  const w = copy.lateSends;
  for (const e of readRefused(now).filter((x) => !x.stopped)) {
    const sameAccount = e.signed.source === next.source;
    let outcome: SubmitOutcome = "landed";
    if (!e.landed) {
      if (sameAccount && BigInt(next.sequence) <= BigInt(e.signed.sequence)) continue;
      outcome = await ask(e, look);
      settle(e, outcome);
    }
    if (outcome === "landed") {
      // Once is enough: whoever presses again after reading this means a second payment.
      change((all) => all.map((x) => (x.signed.innerHash === e.signed.innerHash ? { ...x, stopped: true as const } : x)));
      throw new EarlierSendError(w.stopped(formatUsd(e.amount)));
    }
    if (outcome !== "failed" && sameAccount && now - e.at < UNCONFIRMED_SEND_WINDOW_MS) throw new EarlierSendError(w.unread);
  }
}

/** Whether a refused send of `address` may still turn up: the account must then stay open for its return. */
export function mayStillLand(address: string): boolean {
  return Boolean(address) && readRefused().some((e) => e.signed.source === address && !e.landed);
}
