/**
 * WHAT BECAME OF A SEND THIS PHONE NEVER SAW SETTLED, asked of the ledger.
 *
 * /send and /group hold a second send back while one is undecided, and /sent shows how it stands. All
 * three ask here, so they cannot disagree:
 *
 *   landed    it went through
 *   gone      it did not, and no ledger can take it any more
 *   wait      it is not there yet and can still get there
 *   unknown   nobody could say
 *
 * "gone" is the ledger's own word, never this phone's clock. The screens used to give a link up when the
 * escrow read empty at the second its deposit ran out by the phone's time. A phone three minutes fast,
 * or a server two ledgers behind, then read "that one didn't go through" for money that had arrived: the
 * record was dropped, the same amount was sent again, and nothing ever offered the first one back.
 */
import { activeNetwork } from "./network";
import { loadLinkStatus, loadSubmitOutcome, v2DepositLanded } from "./on-demand";
import type { SubmitOutcome } from "./horizon";
import type { SentRecord, ShownStatus } from "./sent-links";
import type { SignedFacts } from "./unconfirmed";

export type SendVerdict = "landed" | "gone" | "wait" | "unknown";

const VERDICT: Record<SubmitOutcome, SendVerdict> = { landed: "landed", failed: "gone", pending: "wait", unknown: "unknown" };

/** How long past its deadline an empty escrow is believed, for a record that does not say what was signed. */
const OLD_RECORD_MARGIN_MS = 5 * 60_000;

/** The minute past a deadline after which the ledger reader rules on what is not there (lib/horizon.ts loadSubmitOutcome). */
const RULING_MARGIN_MS = 60_000;

/** When the ledger will have ruled, by this phone's clock: a hint for whoever waits, never the verdict. */
export function ruledBy(send: { signed?: SignedFacts; safeAt: number }): number {
  if (!send.signed) return send.safeAt + OLD_RECORD_MARGIN_MS;
  return send.signed.maxTime > 0 ? send.signed.maxTime * 1000 + RULING_MARGIN_MS : Number.POSITIVE_INFINITY;
}

/** The reads, behind one seam for the self-test. */
export interface OpenSendReaders {
  outcome: typeof loadSubmitOutcome;
  escrow: typeof v2DepositLanded;
  balance: typeof loadLinkStatus;
  now: () => number;
}
const live: OpenSendReaders = { outcome: loadSubmitOutcome, escrow: v2DepositLanded, balance: loadLinkStatus, now: () => Date.now() };

/** By what was signed. `hashes` when the sponsor's answer named its own transaction too. */
export async function askAboutPayment(signed: SignedFacts, hashes: string[] = [signed.innerHash], read: Partial<OpenSendReaders> = {}): Promise<SendVerdict> {
  const { outcome } = { ...live, ...read };
  const { source, sequence, maxTime } = signed;
  return VERDICT[await outcome({ hashes, source, sequence, maxTime }, activeNetwork()).catch(() => "unknown" as const)];
}

/** A link or a pot: the escrow, which shows it the moment it is there, then the deposit that was signed for it. */
export async function askAboutLink(
  link: { linkHex: string; payer: string; group: boolean; signed?: SignedFacts; safeAt: number },
  read: Partial<OpenSendReaders> = {},
): Promise<SendVerdict> {
  const { escrow, now } = { ...live, ...read };
  const held = await escrow(link.linkHex, link.payer, { group: link.group }).catch(() => "unknown" as const);
  if (held === true) return "landed";
  if (link.signed) return askAboutPayment(link.signed, undefined, read);
  // A record from before the deposit was kept with it: the escrow alone, once the deposit is long dead.
  if (held === "unknown") return "unknown";
  return now() >= ruledBy(link) ? "gone" : "wait";
}

/**
 * What /sent shows for a payment to a person that this phone has not seen settled. Its balance alone
 * would not do: two payments signed with one number make the same balance, and the one that is there may
 * be the other one's.
 */
export async function payStatus(rec: Pick<SentRecord, "balanceId"> & { signed: SignedFacts }, read: Partial<OpenSendReaders> = {}): Promise<{ status: ShownStatus; landed: boolean }> {
  const verdict = await askAboutPayment(rec.signed, undefined, read);
  if (verdict !== "landed") return { status: verdict === "unknown" ? "unknown" : "unconfirmed", landed: false };
  const { balance } = { ...live, ...read };
  return { status: await balance(rec.balanceId).catch(() => "unknown" as const), landed: true };
}
