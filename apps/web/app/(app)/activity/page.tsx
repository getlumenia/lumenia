"use client";

/**
 * /activity — your full money in/out, straight from the ledger (no DB, no-mock). /home shows the
 * most recent few; this is the whole history, derived from Horizon account effects (lib/horizon
 * ::loadActivity). Honest empty state when there's nothing yet.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useWallet } from "../../../lib/wallet";
import { loadActivityForAccounts, loadTotalUsd, warmLedger } from "../../../lib/on-demand";
import type { ActivityItem } from "../../../lib/horizon";
import { accountsForTotal } from "../../../lib/accounts-total";
import { withReturns } from "../../../lib/link-return";
import { useReturnsLearned } from "../../../lib/use-returns-learned";
import { ActivityRow } from "../../../components/brand/ActivityRow";

/* This screen opens by reading the ledger, so the code that reads it is fetched as this file runs
   (lib/on-demand.ts), not when the first effect asks. */
warmLedger();

export default function ActivityPage() {
  const { status, account, accounts } = useWallet();
  const [items, setItems] = useState<ActivityItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);

  /** Which read is the latest: an older one that answers late never puts its list back. */
  const reading = useRef(0);
  const read = useCallback(() => {
    const mine = ++reading.current;
    if (!account) return;
    const live = () => reading.current === mine;
    setLoading(true);
    /* Read the account in use and the claim accounts on their way into it, not just home. A v2
       claim lands in a fresh sponsored account, so the page billed as the full history was the only
       one that couldn't see it. Another deliberate account has its own history, shown when it is
       the one in use (lib/accounts-total.ts). */
    const addresses = accountsForTotal(account.address, accounts);
    void loadTotalUsd(addresses)
      .then((total) =>
        loadActivityForAccounts(
          total.perAccount.map((p) => ({
            address: p.address,
            issuer: p.issuer,
            isHome: p.address === account.address,
          })),
          100,
        ),
      )
      .then((a) => {
        if (!live()) return;
        // A link of this device's own that came back is told as that (lib/link-return.ts).
        setItems(withReturns(a, addresses));
        setFailed(false);
      })
      .catch(() => {
        /* A failed read is not an empty history. Rendering "Nothing yet" here tells someone their
           money never moved, which is the one thing this page must never get wrong. */
        if (live()) setFailed(true);
      })
      .finally(() => {
        if (live()) setLoading(false);
      });
  }, [account, accounts]);

  useEffect(() => {
    read();
    return () => {
      reading.current += 1;
    };
  }, [read]);
  useReturnsLearned(read);

  if (status === "loading") return <p className="py-10 text-center text-ink-soft">Loading…</p>;

  if (!account) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <h1 className="text-xl font-bold text-ink">No activity yet</h1>
        <p className="max-w-xs text-ink-soft">
          When money comes in or goes out, every movement shows up here, straight from the public
          record.
        </p>
        <Link href="/home" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          Back home
        </Link>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4 py-4">
      <header>
        <h1 className="text-xl font-bold text-ink">Activity</h1>
        <p className="mt-1 text-sm text-ink-soft">Every movement, straight from the public record.</p>
      </header>

      {loading && items.length === 0 ? (
        <p className="py-6 text-center text-sm text-ink-soft">Loading…</p>
      ) : items.length === 0 ? (
        <p className="py-10 text-center text-sm text-ink-soft">
          {failed
            ? "We couldn't reach the public record just now. Your money is safe there. Try again in a moment."
            : "Nothing yet. When money comes in or goes out, you'll see it here."}
        </p>
      ) : (
        <div className="rounded-[20px] border border-line bg-surface px-4">
          {items.map((a) => (
            <ActivityRow key={a.id} direction={a.direction} usd={a.usd} at={a.at} cameBack={a.cameBack} />
          ))}
        </div>
      )}
    </div>
  );
}
