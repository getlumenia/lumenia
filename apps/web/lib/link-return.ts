/**
 * A link nobody claims goes back to its sender by itself (LumenDrop 0.4.0, SOW 3 D2).
 *
 * The escrow's `return_drop` / `return_pool` may be called by anyone once a link has expired, and
 * pay only the sender the escrow stored: there is nothing for the sender to sign. The sponsor's
 * 15-minute sweep sends the links it relayed home on its own; this module is the sender's side of
 * the same thing:
 *
 *   - `askForReturn` asks the sponsor's /v2-return for one link and reads the answer strictly
 *     (`readReturnAnswer`): "returned" is only ever said with the transaction that did it.
 *   - `escrowSendsLinksHome` (lib/lumendrop.ts) asks the escrow itself whether it CAN: an escrow
 *     older than 0.4.0 has no return entrypoint, and on it every screen must keep saying that the
 *     money does not come back by itself. The answer comes from a read-only simulation, never from a
 *     setting someone could forget to flip.
 *   - `returnExpiredOnOpen` runs when the app opens: if the sweep is behind or down, the sender's
 *     own expired links are asked for, a few at a time, at most every ten minutes. It also asks what
 *     became of the links that ended while the app was closed (`unexplainedSends`): the sweep's
 *     return reaches this device only as money in, and only the sponsor can say that it was a return.
 *   - the receipts (`rememberReturn`, `returnReceiptOf`) keep, on this device, the transaction that
 *     sent a link home, so /sent can show it. The escrow keeps one flag for claimed, taken back and
 *     returned, so a receipt is the only thing that licenses "came back to you". Learning of one
 *     fires `RETURNS_EVENT`, which the money screens listen to (lib/use-returns-learned.ts).
 *   - `markCameBack` pairs the receipts with the money-in rows they explain, so the activity list
 *     and the notifications say "came back" instead of "received" (lib/horizon.ts `cameBack`).
 *   - `homeView` decides what /sent says about a link's way home, and `askOnceAboutSent` lets /sent
 *     ask the sponsor about a link past its expiry, once per page load.
 *
 * The app's shell imports this module on every screen, so it reaches the escrow client only when it
 * is about to ask the escrow something: lib/lumendrop.ts brings @stellar/stellar-sdk with it (about
 * 100 KB compressed), and nothing here may put that in front of a first picture
 * (lib/app-weight.selftest.ts).
 */
import type { ActivityItem } from "./horizon";
import type { ReclaimableV2, ReturnSupport } from "./lumendrop";
import { activeNetwork, type NetworkConfig } from "./network";
import { netKey } from "./scoped-store";
import { readSentRecords, type SentRecord } from "./sent-links";

/* ----------------------------------- the answer ----------------------------------- */

/** What the sponsor said about one link, read strictly. */
export type ReturnAnswer =
  /** Sent home, by this ask, an earlier one, or the sweep; with the transaction that did it. */
  | { status: "returned"; hash: string; at?: number }
  /** Not expired yet, or a return of it is on its way: it is due again from `dueAt` (unix seconds). */
  | { status: "waiting"; dueAt: number }
  /** Nothing left to send back: claimed, taken back, or already returned (one flag for all three). */
  | { status: "nothing" }
  /** Sent, not seen to land yet: the hash settles it on the ledger. */
  | { status: "unconfirmed"; hash: string }
  /** It cannot go back through the sponsor right now; the sender's own take-back still can. */
  | { status: "refused"; why: "blocked" | "failed" | "unsupported" | "not-listed"; hash?: string }
  /** The sponsor could not answer (down, busy, out of today's budget, or no answer at all). */
  | { status: "unavailable" };

const HASH = /^[0-9a-f]{64}$/;
const LINK = /^[0-9a-f]{64}$/;

const isSeconds = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 0;

/**
 * The sponsor's reply as an answer. Pure. Anything this cannot read as exactly one of the shapes
 * the route sends is "unavailable": a garbled 200 is no evidence that money moved.
 */
export function readReturnAnswer(http: number, text: string): ReturnAnswer {
  let body: Record<string, unknown> = {};
  try {
    const v = JSON.parse(text) as unknown;
    if (v && typeof v === "object" && !Array.isArray(v)) body = v as Record<string, unknown>;
  } catch {
    return { status: "unavailable" };
  }
  const hash = typeof body.hash === "string" && HASH.test(body.hash) ? body.hash : undefined;
  if (http === 200) {
    if (body.status === "returned" && hash) return isSeconds(body.at) ? { status: "returned", hash, at: body.at } : { status: "returned", hash };
    if (body.status === "waiting" && isSeconds(body.dueAt)) return { status: "waiting", dueAt: body.dueAt };
    if (body.status === "nothing") return { status: "nothing" };
    return { status: "unavailable" };
  }
  if (http === 202 && body.status === "unconfirmed" && hash) return { status: "unconfirmed", hash };
  if (http === 404 && body.status === "not-listed") return { status: "refused", why: "not-listed" };
  if (http === 409) {
    if (body.status === "failed" && hash) return { status: "refused", why: "failed", hash };
    if (body.status === "blocked") return { status: "refused", why: "blocked" };
    if (body.status === "unsupported") return { status: "refused", why: "unsupported" };
  }
  return { status: "unavailable" };
}

/** How long one ask may take: the sponsor watches its transaction for up to about twenty seconds. */
export const RETURN_ASK_TIMEOUT_MS = 30_000;

/** Ask the sponsor to send one expired link home. Never throws: no answer is "unavailable". */
export async function askForReturn(
  opts: { sponsorUrl: string; linkHex: string; group?: boolean },
  fetchImpl: typeof fetch = fetch,
): Promise<ReturnAnswer> {
  const linkHex = opts.linkHex.toLowerCase();
  if (!LINK.test(linkHex) || !opts.sponsorUrl) return { status: "unavailable" };
  const ctl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctl ? setTimeout(() => ctl.abort(), RETURN_ASK_TIMEOUT_MS) : null;
  try {
    const res = await fetchImpl(`${opts.sponsorUrl.replace(/\/$/, "")}/v2-return`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ linkHex, kind: opts.group ? "pool" : "drop" }),
      ...(ctl ? { signal: ctl.signal } : {}),
    });
    return readReturnAnswer(res.status, await res.text());
  } catch {
    return { status: "unavailable" };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/* --------------------------------- the receipts --------------------------------- */

/** The transaction that sent a link home, kept on this device so /sent can show it. */
export interface LinkReturnReceipt {
  hash: string;
  /** Unix seconds it happened (the sponsor's word for it), or when this device learned of it. */
  at: number;
}

/** The newest receipts kept: far more than one person's open links. */
export const MAX_RECEIPTS = 200;

const RECEIPTS_KEY = () => netKey("lumenia.returns");

/** Every receipt on this network, read strictly. */
export function readReturnReceipts(): Record<string, LinkReturnReceipt> {
  try {
    const raw = JSON.parse(localStorage.getItem(RECEIPTS_KEY()) ?? "{}") as unknown;
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out: Record<string, LinkReturnReceipt> = {};
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
      const r = v as Partial<LinkReturnReceipt> | null;
      if (LINK.test(k) && r && typeof r.hash === "string" && HASH.test(r.hash) && isSeconds(r.at)) out[k] = { hash: r.hash, at: r.at };
    }
    return out;
  } catch {
    return {};
  }
}

/** The receipt for one link, or null. */
export function returnReceiptOf(linkHex: string): LinkReturnReceipt | null {
  return readReturnReceipts()[linkHex.toLowerCase()] ?? null;
}

/** Keep a receipt. Storage failures are non-fatal: the return happened on the ledger either way. */
export function rememberReturn(linkHex: string, receipt: LinkReturnReceipt): void {
  const k = linkHex.toLowerCase();
  if (!LINK.test(k) || !HASH.test(receipt.hash) || !isSeconds(receipt.at)) return;
  try {
    const all = readReturnReceipts();
    all[k] = { hash: receipt.hash, at: receipt.at };
    const kept = Object.entries(all)
      .sort((a, b) => b[1].at - a[1].at)
      .slice(0, MAX_RECEIPTS);
    localStorage.setItem(RECEIPTS_KEY(), JSON.stringify(Object.fromEntries(kept)));
  } catch {
    /* storage blocked */
  }
}

/** A receipt out of an answer that carries one, or null. */
export function receiptOfAnswer(answer: ReturnAnswer, nowSeconds: number): LinkReturnReceipt | null {
  return answer.status === "returned" ? { hash: answer.hash, at: answer.at ?? nowSeconds } : null;
}

/* ------------------------------ links nobody explained ------------------------------ */

/** How long after its expiry a link is given before it is asked about: the sponsor waits as long (v2-return.ts). */
const SETTLE_GRACE_SECONDS = 30;
/** A link without a recorded expiry is past it by now: the escrow takes no longer one than seven days and an hour. */
const LONGEST_LINK_SECONDS = 7 * 86_400 + 3_600;
/** The sponsor keeps a return's receipt for ninety days; asking later can only be told "nothing". */
const RECEIPT_KEPT_SECONDS = 90 * 86_400;

/** Links the sponsor said it has no return for. Asked once, never again. */
const NOTHING_KEY = () => netKey("lumenia.returns.nothing");

/** The links this device already knows there is no return of. */
export function readNothingNotes(): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(NOTHING_KEY()) ?? "[]") as unknown;
    return Array.isArray(raw) ? raw.filter((k): k is string => typeof k === "string" && LINK.test(k)) : [];
  } catch {
    return [];
  }
}

/** Note that there is no return to learn of for this link. Storage failures only mean it is asked again. */
export function noteNothing(linkHex: string): void {
  const k = linkHex.toLowerCase();
  if (!LINK.test(k)) return;
  try {
    const kept = readNothingNotes().filter((n) => n !== k);
    localStorage.setItem(NOTHING_KEY(), JSON.stringify([...kept, k].slice(-MAX_RECEIPTS)));
  } catch {
    /* storage blocked */
  }
}

/** One of this device's links that ended, and that nothing on this device says the end of. */
export interface UnexplainedSend {
  linkHex: string;
  group: boolean;
  /** Unix seconds it stopped paying out (the latest it can have been, when the record does not say). */
  expiry: number;
}

/**
 * Pure. This device's links past their expiry without a word here about how they ended: no receipt of
 * a return, no take-back made on this device, and no earlier answer that there was no return. The
 * newest first. A record still "submitted" is in it too: its deposit may have landed after the tab
 * died, and then its return is the first this device hears of it.
 */
export function unexplainedSends(
  nowSec: number,
  records: Record<string, SentRecord>,
  receipts: Record<string, LinkReturnReceipt>,
  noted: readonly string[],
): UnexplainedSend[] {
  const skip = new Set(noted);
  const out = new Map<string, UnexplainedSend>();
  for (const r of Object.values(records)) {
    if (!r || typeof r !== "object" || typeof r.balanceId !== "string") continue;
    const linkHex = r.balanceId.toLowerCase();
    if (!LINK.test(linkHex) || r.tookBackUsd || linkHex in receipts || skip.has(linkHex)) continue;
    const made = Date.parse(r.at);
    const expiry = isSeconds(r.expiry) && r.expiry > 0 ? r.expiry : Number.isFinite(made) ? Math.floor(made / 1000) + LONGEST_LINK_SECONDS : null;
    if (expiry === null || nowSec < expiry + SETTLE_GRACE_SECONDS || nowSec > expiry + RECEIPT_KEPT_SECONDS) continue;
    out.set(linkHex, { linkHex, group: typeof r.slots === "number", expiry });
  }
  return [...out.values()].sort((a, b) => b.expiry - a.expiry);
}

/* -------------------------- which money in was money back -------------------------- */

/** A plain decimal amount in the smallest unit (seven places, like the asset), or null. */
function unitsOf(amount: string): bigint | null {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount);
  return m ? BigInt(m[1] ?? "0") * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0")) : null;
}

/**
 * Pure. The money-in rows that are a link coming back, marked with the link's id.
 *
 * The ledger shows a return as money in, like any other. What tells them apart is this device's
 * receipt, whose second is the second the ledger closed with the return in it, the same one the row
 * carries. Inside that second a one-to-one link comes back whole, so its row has exactly its amount;
 * what a group link gives back is anything up to its pot, so it is named only when one pot and one
 * row are left in that second. Whatever could be read two ways keeps saying "received": a plain word
 * is never wrong, a wrong "came back" is.
 *
 * `addresses` are the accounts the rows were read from; a link sent from another one went back there.
 */
export function markCameBack(
  items: readonly ActivityItem[],
  receipts: Record<string, LinkReturnReceipt>,
  records: Record<string, SentRecord>,
  addresses?: readonly string[],
): ActivityItem[] {
  const bySecond = new Map<number, { linkHex: string; amount: bigint; group: boolean }[]>();
  for (const r of Object.values(records)) {
    if (!r || typeof r !== "object" || typeof r.balanceId !== "string") continue;
    const linkHex = r.balanceId.toLowerCase();
    const receipt = receipts[linkHex];
    const amount = unitsOf(String(r.amount));
    if (!receipt || amount === null || r.tookBackUsd) continue;
    if (addresses && r.fromAddress && !addresses.includes(r.fromAddress)) continue;
    const same = bySecond.get(receipt.at) ?? [];
    if (!same.some((x) => x.linkHex === linkHex)) same.push({ linkHex, amount, group: typeof r.slots === "number" });
    bySecond.set(receipt.at, same);
  }
  if (bySecond.size === 0) return [...items];

  const cameBack = new Map<ActivityItem, string>();
  for (const [second, links] of bySecond) {
    const rows = items
      .filter((i) => i.direction === "in" && Math.floor(Date.parse(i.at) / 1000) === second)
      .map((item) => ({ item, amount: unitsOf(item.usd) }));
    const singles = links.filter((l) => !l.group);
    for (const amount of new Set(singles.map((l) => l.amount))) {
      const back = singles.filter((l) => l.amount === amount);
      const paid = rows.filter((r) => r.amount === amount);
      // As many rows as links: each is one of them. Any other count, and a row could be somebody's payment.
      if (back.length === paid.length) paid.forEach((r, i) => cameBack.set(r.item, back[i]!.linkHex));
    }
    const pots = links.filter((l) => l.group);
    const left = rows.filter((r) => !cameBack.has(r.item));
    const [pot] = pots;
    const [row] = left;
    if (pots.length === 1 && left.length === 1 && pot && row && row.amount !== null && row.amount > 0n && row.amount <= pot.amount) {
      cameBack.set(row.item, pot.linkHex);
    }
  }
  return items.map((i) => {
    const linkHex = cameBack.get(i);
    return linkHex ? { ...i, cameBack: linkHex } : i;
  });
}

/** `markCameBack` from what this device keeps. Reads storage only: no request, and no receipt means no change. */
export function withReturns(items: ActivityItem[], addresses?: readonly string[]): ActivityItem[] {
  const receipts = readReturnReceipts();
  return Object.keys(receipts).length === 0 ? items : markCameBack(items, receipts, readSentRecords(), addresses);
}

/* ------------------------------- when the app opens ------------------------------- */

/** Fired on `window` when this device has learned that a link came back. */
export const RETURNS_EVENT = "lumenia:returns";

function announceReturns(): void {
  if (typeof window !== "undefined") window.dispatchEvent(new Event(RETURNS_EVENT));
}

/** How often one device asks on open: the sweep runs every fifteen minutes anyway. */
export const RETURN_ASK_INTERVAL_MS = 10 * 60_000;
/** How many links one opening asks about: each ask may wait for a transaction. */
export const MAX_RETURNS_PER_OPEN = 5;

const ASKED_KEY = () => netKey("lumenia.returns.asked");

export interface OnOpenResult {
  ran: boolean;
  /** Why it did not run, or why it stopped. */
  why?: string;
  asked: number;
  returned: number;
}

export interface OnOpenDeps {
  now?: () => number;
  net?: NetworkConfig;
  support?: (net: NetworkConfig) => Promise<ReturnSupport>;
  /** The sender's own expired, unclaimed links (lumendrop.ts `loadReclaimableV2`). */
  list?: (address: string) => Promise<ReclaimableV2[]>;
  ask?: typeof askForReturn;
  /** Tells the open screens that a link came back. */
  announce?: () => void;
}

/**
 * Ask for the sender's own expired links to come home: what the app does when it opens, so a link
 * still goes back while the sponsor's sweep is behind or down. With asks to spare it then asks about
 * the links that ended without this device hearing how, so a return the sweep made is told as one.
 * Never throws, never asks for a signature, at most `MAX_RETURNS_PER_OPEN` asks every
 * `RETURN_ASK_INTERVAL_MS` per device.
 */
export async function returnExpiredOnOpen(address: string, deps: OnOpenDeps = {}): Promise<OnOpenResult> {
  const now = deps.now ?? Date.now;
  const net = deps.net ?? activeNetwork();
  const result: OnOpenResult = { ran: false, asked: 0, returned: 0 };
  try {
    const last = Number(localStorage.getItem(ASKED_KEY()) ?? "0");
    if (Number.isFinite(last) && now() - last < RETURN_ASK_INTERVAL_MS) return { ...result, why: "asked a moment ago" };
    // Written before the asks, so a second tab opened meanwhile does not ask for the same links.
    localStorage.setItem(ASKED_KEY(), String(now()));
  } catch {
    return { ...result, why: "no storage to pace the asks with" };
  }
  try {
    const support = await (deps.support ?? (async (n: NetworkConfig) => (await import("./lumendrop")).escrowSendsLinksHome(n)))(net);
    if (support !== "yes") return { ...result, why: support === "no" ? "this escrow does not send links home" : "could not tell whether this escrow sends links home" };
    const held = await (deps.list ?? (async (a: string) => (await import("./lumendrop")).loadReclaimableV2(a, { net })))(address);
    result.ran = true;
    const ask = deps.ask ?? askForReturn;
    const nowSec = () => Math.floor(now() / 1000);
    const stillHeld = new Set(held.map((l) => l.linkHex.toLowerCase()));
    const ended = unexplainedSends(nowSec(), readSentRecords(), readReturnReceipts(), readNothingNotes()).filter((l) => !stillHeld.has(l.linkHex));
    // Money still on a link first: it is the one the ask can move.
    const asks = [...held.map((l) => ({ linkHex: l.linkHex, group: l.group === true, held: true })), ...ended.map((l) => ({ ...l, held: false }))];
    for (const link of asks.slice(0, MAX_RETURNS_PER_OPEN)) {
      const answer = await ask({ sponsorUrl: net.sponsorUrl, linkHex: link.linkHex, group: link.group });
      result.asked += 1;
      const receipt = receiptOfAnswer(answer, nowSec());
      if (receipt) {
        rememberReturn(link.linkHex, receipt);
        result.returned += 1;
      } else if (!link.held && (answer.status === "nothing" || (answer.status === "refused" && answer.why === "not-listed"))) {
        // It was claimed, or taken back elsewhere: no later ask can answer more. Never for a link with
        // money still on it, which the sponsor may list tomorrow.
        noteNothing(link.linkHex);
      }
      // A sponsor that cannot answer will not answer the next one either.
      if (answer.status === "unavailable") {
        result.why = "the sponsor could not answer";
        break;
      }
    }
  } catch (e) {
    result.why = `stopped: ${(e as Error).message}`.slice(0, 200);
  }
  if (result.returned > 0) (deps.announce ?? announceReturns)();
  return result;
}

/* ------------------------------- what /sent says ------------------------------- */

/** What a sent link's screen says about its way home. */
export type HomeView =
  /** It came back by itself: this device holds the transaction that did it. */
  | { kind: "came-back"; receipt: LinkReturnReceipt }
  /** Still claimable until `expiry` (unix seconds), then it comes back by itself. */
  | { kind: "comes-back"; expiry: number }
  /** Past its expiry with money still on it: on its way back, and nobody has to sign anything. */
  | { kind: "on-its-way" }
  /** Nothing licensed beyond what every escrow allows: the take-back sentence. */
  | { kind: "take-back" };

/** What /sent knows about one link when it decides. */
export interface HomeFacts {
  /** Money still on it: true; none (claimed, every share taken, returned or taken back): false; unread: null. */
  held: boolean | null;
  /** Unix seconds it stops paying out, from this device's record of the send. */
  expiry?: number;
  nowSec: number;
  support: ReturnSupport;
  receipt: LinkReturnReceipt | null;
}

/**
 * Pure. A receipt is evidence on its own, whatever the escrow says today; every other promise needs
 * the escrow's "yes", a known expiry and a read that found money still on the link.
 */
export function homeView(f: HomeFacts): HomeView {
  if (f.receipt) return { kind: "came-back", receipt: f.receipt };
  if (f.support !== "yes" || !f.expiry || f.held !== true) return { kind: "take-back" };
  return f.nowSec < f.expiry ? { kind: "comes-back", expiry: f.expiry } : { kind: "on-its-way" };
}

/**
 * Pure. Whether /sent should ask the sponsor about this link: past its expiry, on an escrow that
 * sends links home, with no receipt yet, and read. A link with money still on it is asked to go home
 * now; a settled one is asked because only the sponsor can say whether a return settled it (one
 * that was claimed answers "nothing" and nothing on screen changes).
 */
export function shouldAskOnSent(f: HomeFacts): boolean {
  return f.support === "yes" && f.receipt === null && !!f.expiry && f.nowSec >= f.expiry && f.held !== null;
}

const askedOnSent = new Set<string>();

/**
 * Ask the sponsor about one link, at most once per page load (a re-render, or React running an
 * effect twice, asks nothing more). A "returned" answer is kept as this device's receipt and handed
 * back; anything else hands back null. Never throws.
 */
export async function askOnceAboutSent(
  linkHex: string,
  opts: { group?: boolean; net?: NetworkConfig; ask?: typeof askForReturn; now?: () => number } = {},
): Promise<LinkReturnReceipt | null> {
  const k = linkHex.toLowerCase();
  if (!LINK.test(k) || askedOnSent.has(k)) return null;
  askedOnSent.add(k);
  try {
    const net = opts.net ?? activeNetwork();
    const answer = await (opts.ask ?? askForReturn)({ sponsorUrl: net.sponsorUrl, linkHex: k, group: opts.group === true });
    const receipt = receiptOfAnswer(answer, Math.floor((opts.now ?? Date.now)() / 1000));
    if (receipt) rememberReturn(k, receipt);
    return receipt;
  } catch {
    return null;
  }
}
