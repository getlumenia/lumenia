"use client";

/**
 * /notifications — every item DERIVED from the public ledger (lib/notifications), not a server feed:
 * money waiting to be collected + money that already arrived. Opening the page marks them seen (local
 * only), which clears the nav bell's unread dot. Collecting a waiting item goes through the SAME
 * unchanged /feebump claim policy /home uses.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useWallet } from "../../../lib/wallet";
import { activeNetwork } from "../../../lib/network";
import { loadNotices, markAllSeen, type Notice } from "../../../lib/notifications";
import { collectIncoming, loadLinkStatus, reclaimV2, warmLedger } from "../../../lib/on-demand";
import { isNeedsBackup, isNeedsPassword } from "../../../lib/signer-error";
import { isUnconfirmedSubmit } from "../../../lib/unconfirmed";
import { formatUsd } from "../../../lib/money";
import { netKey } from "../../../lib/scoped-store";
import { sentIdOf } from "../../../lib/sent-links";
import { markTakenBack } from "../../../lib/taken-back";
import { useReturnsLearned } from "../../../lib/use-returns-learned";
import { copy } from "../../../lib/copy";
import { MoneyCard } from "../../../components/brand/MoneyCard";
import { PrimaryButton } from "../../../components/brand/PrimaryButton";
import { FeedbackDialog } from "../../../components/FeedbackDialog";

/**
 * The sponsor for the network this device is ACTUALLY on. A module-level constant here pointed at
 * the testnet Worker regardless of the switch, so on real money these calls went to a service that
 * cannot serve them. Read at call time — switching networks reloads, but a constant captured at
 * import is how this drifted.
 */
function sponsorUrl(): string {
  return activeNetwork().sponsorUrl;
}

/**
 * Which of this device's own links are POOLS, by drop id.
 *
 * A notice is derived from the ledger and carries no such flag, and the escrow answers "a pool" or
 * "a drop" only when it is asked the right question. The share count exists in exactly one place
 * that is free to read: the record the sender wrote when they made the link. It is used for WORDS
 * and to save the take-back one simulation, `reclaimV2` still asks the escrow when it is not told,
 * and the contract refuses a take-back on a link it holds nothing for, so a wrong guess here can
 * never move money the wrong way.
 */
function poolLinks(): Set<string> {
  try {
    const all = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as Record<
      string,
      { balanceId?: string; slots?: number }
    >;
    return new Set(
      Object.values(all)
        .filter((r) => typeof r.slots === "number" && typeof r.balanceId === "string")
        .map((r) => r.balanceId as string),
    );
  } catch {
    return new Set();
  }
}

function whenText(iso: string): string {
  if (!iso) return "";
  const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  return `${Math.round(h / 24)}d ago`;
}

/* This screen opens by reading the ledger, so the code that reads it is fetched as this file runs
   (lib/on-demand.ts), not when the first effect asks. */
warmLedger();

export default function NotificationsPage() {
  const { status, account, getSigner } = useWallet();
  const router = useRouter();
  const [notices, setNotices] = useState<Notice[]>([]);
  const [loading, setLoading] = useState(false);
  const [collectingId, setCollectingId] = useState<string | null>(null);
  const [error, setError] = useState("");
  /** The account has no password yet — a different errand from a locked one, and /unlock can't do it. */
  const [needsPassword, setNeedsPassword] = useState(false);
  /** Real money with the pilot retired and no backup yet: /pilot's secure step (lib/wallet.tsx getSigner). */
  const [needsBackup, setNeedsBackup] = useState(false);
  /** This device's own group links, so a pool's row can say what a pool's row should say. */
  const [pools, setPools] = useState<Set<string>>(new Set());
  /** What just came back from a group link, kept after the row itself has gone. */
  const [tookBack, setTookBack] = useState("");

  const reload = useCallback(async () => {
    if (!account) return;
    const list = await loadNotices(account.address);
    setNotices(list);
    setPools(poolLinks());
    markAllSeen(list.map((n) => n.id)); // opening the page clears the unread dot
  }, [account]);

  useEffect(() => {
    if (!account) return;
    setLoading(true);
    let live = true;
    void reload().finally(() => {
      if (live) setLoading(false);
    });
    return () => {
      live = false;
    };
  }, [account, reload]);
  useReturnsLearned(reload);

  if (status === "loading") return <p className="py-10 text-center text-ink-soft">Loading…</p>;

  if (!account) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <h1 className="text-xl font-bold text-ink">Nothing here yet</h1>
        <p className="max-w-xs text-ink-soft">
          When money arrives or is waiting for you, you&apos;ll see it here, straight from the public
          record.
        </p>
        <Link href="/home" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          Back home
        </Link>
      </div>
    );
  }

  async function recover(n: Notice) {
    if (!n.balanceId) return;
    setError("");
    setNeedsPassword(false);
    setNeedsBackup(false);
    setCollectingId(n.id);
    try {
      let signer;
      try {
        signer = await getSigner();
      } catch (e) {
        // First: raised for a Phase-1 account too, and /pilot's step sets the password as well.
        if (isNeedsBackup(e)) {
          setError("Lock this account and back it up first. Real money needs both. Nothing has moved.");
          setNeedsBackup(true);
          return;
        }
        /* An account with no password has nothing to unlock, and /unlock turns it straight back
           here. Setting one lives on /account — the same name and the same place the account menu
           and the money screens send this errand to. It is offered rather than jumped to: a tap
           about money coming back must not end on a screen the person never asked for, with no
           sentence anywhere saying why they are there. */
        if (isNeedsPassword(e)) {
          setError("Set a password to finish. Until then, you can't take this money back.");
          setNeedsPassword(true);
          return;
        }
        router.push("/unlock?next=/notifications");
        return;
      }
      // A v2 drop comes back via the contract reclaim (/v2-reclaim); a classic CB (waiting or
      // a classic reclaimable send) via the /feebump claim — collectIncoming handles both.
      if (n.kind === "reclaimable" && n.via === "v2") {
        /* A pool's take-back is `reclaim_pool`, not `reclaim`. Told when this device knows, asked
           of the escrow when it does not, never guessed, because the wrong entrypoint reverts
           with nothing moved and no sentence this screen could offer to explain it. */
        const pool = pools.has(n.balanceId);
        const back = await reclaimV2({ signer, linkHex: n.balanceId, sponsorUrl: sponsorUrl(), group: pool || undefined });
        if (back.confirmed === false) {
          /* Accepted, not yet seen landing (the sponsor's 202). Nothing is marked as back; the
             reload below shows the truth once the ledger has it, and asking again is safe. */
          setError(copy.errors.takeBackUnconfirmed);
        } else {
          /* Marked for a one-to-one link as well as a pool (lib/taken-back.ts): the escrow keeps
             one `claimed` flag for claimed and taken back alike, so without this mark /sent read a
             take-back as "Received". The banner below stays a pool's: a one-to-one take-back is
             its own row gone and its own balance up. */
          markTakenBack(n.balanceId, n.usd);
          if (pool) setTookBack(n.usd);
        }
      } else {
        await collectIncoming({ sponsorUrl: sponsorUrl(), signer, balanceId: n.balanceId });
        // A classic take-back (a payment to an address, reclaimed after 7 days) leaves the same
        // mark; its record on /sent is otherwise just as blind to who ended up with the money.
        if (n.kind === "reclaimable") markTakenBack(n.balanceId, n.usd);
      }
      await reload();
    } catch (e) {
      // The UI stays calm and codeless, but a swallowed error is undiagnosable: without this the
      // only signal a failed take-back leaves anywhere is "Please try again".
      console.error("[recover]", n.kind, n.via ?? "classic", n.balanceId, e);
      /* The sponsor's 202 for the claim (lib/claim.ts): asked, not yet confirmed. Not a failure and
         not money back: say so and re-read the list, which drops the row once the ledger has it.
         Asking again is safe, a balance is claimed once. */
      if (isUnconfirmedSubmit(e)) {
        setError(copy.errors.collectUnconfirmed);
        await reload();
        return;
      }
      // Terminal (already collected / reclaimed) vs. transient — never leak a result code.
      // For a classic CB, re-read existence for calm "it's gone" copy; a v2 drop just refreshes.
      if (n.via === "v2") {
        setError(copy.errors.generic);
        await reload();
      } else {
        try {
          if ((await loadLinkStatus(n.balanceId)) === "settled") {
            setError(copy.errors.collectGone);
            await reload();
          } else {
            setError(copy.errors.generic);
          }
        } catch {
          setError(copy.errors.generic);
        }
      }
    } finally {
      setCollectingId(null);
    }
  }

  return (
    <div className="flex flex-col gap-4 py-4">
      <header>
        <h1 className="text-xl font-bold text-ink">Notifications</h1>
        <p className="mt-1 text-sm text-ink-soft">Money in, money waiting, and money you can take back, all from the public record.</p>
      </header>

      {/* Said once, after the take-back landed, and with no count beside it: a closed pool reads
          with every slot claimed, so "6 of 6 taken" next to this would be the ledger's numbers
          telling a story that never happened. */}
      {tookBack && (
        <p className="text-sm font-medium text-ink">
          You took back {formatUsd(tookBack)}. The link is closed.
        </p>
      )}

      {loading && notices.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-soft">Loading…</p>
      ) : notices.length === 0 ? (
        <p className="py-10 text-center text-sm text-ink-soft">
          Nothing yet. When money arrives, you&apos;ll see it here.
        </p>
      ) : (
        <div className="flex flex-col gap-3">
          {notices.map((n) => {
            /* A group link is not "money nobody claimed": people may well have taken their shares,
               and what is left over is a different sentence. Only this device's own record knows
               which links are pools, and it only changes the WORDS. */
            const pool =
              n.kind === "returned"
                ? !!n.link && pools.has(n.link)
                : n.kind === "reclaimable" && n.via === "v2" && !!n.balanceId && pools.has(n.balanceId);
            return (
            <MoneyCard key={n.id} className="flex items-center gap-3 p-4">
              <div className="flex-1">
                <p className="font-semibold text-ink">
                  {n.kind === "waiting"
                    ? copy.waiting.row(formatUsd(n.usd))
                    : n.kind === "reclaimable"
                      ? pool
                        ? copy.recover.groupRow(formatUsd(n.usd))
                        : copy.recover.row(formatUsd(n.usd))
                      : n.kind === "returned"
                        ? copy.recover.returnedRow(formatUsd(n.usd))
                        : `You received ${formatUsd(n.usd)}`}
                </p>
                {n.kind === "reclaimable" ? (
                  /* Where the escrow sends links home, the link has stopped paying out and the money
                     is already on its way: "until you do, it can still be claimed" is false there. */
                  <p className="text-xs text-ink-soft">
                    {n.comesBack
                      ? pool
                        ? copy.recover.groupComesBackHint
                        : copy.recover.comesBackHint
                      : pool
                        ? copy.recover.groupHint
                        : n.via === "v2"
                          ? copy.recover.linkHint
                          : copy.recover.hint}
                  </p>
                ) : n.kind === "returned" && n.link ? (
                  <>
                    <p className="text-xs text-ink-soft">
                      {pool ? copy.recover.groupReturnedHint : copy.recover.returnedHint}
                      {n.at ? <span className="ml-2">{whenText(n.at)}</span> : null}
                    </p>
                    <Link
                      href={`/sent/${sentIdOf(n.link)}`}
                      className="mt-1 inline-block text-xs font-semibold text-money underline-offset-2 hover:underline"
                    >
                      {copy.recover.seeReturn}
                    </Link>
                  </>
                ) : n.at ? (
                  <p className="text-xs text-ink-soft">{whenText(n.at)}</p>
                ) : null}
              </div>
              {(n.kind === "waiting" || n.kind === "reclaimable") && n.balanceId && (
                <div className="shrink-0">
                  <PrimaryButton
                    loading={collectingId === n.id}
                    disabled={collectingId !== null && collectingId !== n.id}
                    loadingLabel={n.kind === "reclaimable" ? copy.recover.taking : copy.waiting.collecting}
                    onClick={() => recover(n)}
                  >
                    {n.kind === "reclaimable" ? copy.recover.take : copy.waiting.collect}
                  </PrimaryButton>
                </div>
              )}
            </MoneyCard>
            );
          })}
        </div>
      )}
      {error && (
        <p className="text-sm text-danger">
          {error}{" "}
          {/* An errand the person can finish is not a fault report: offer the way to do it, in the
              same words and to the same place every other money screen names. */}
          {needsPassword ? (
            <Link href="/account" className="font-semibold text-money underline-offset-2 hover:underline">
              Set a password
            </Link>
          ) : needsBackup ? (
            <Link href="/pilot" className="font-semibold text-money underline-offset-2 hover:underline">
              Lock it and back it up
            </Link>
          ) : (
            <FeedbackDialog trigger={copy.feedback.somethingWrong} triggerClassName="fb-trigger-inline" defaultCategory="money" />
          )}
        </p>
      )}
    </div>
  );
}
