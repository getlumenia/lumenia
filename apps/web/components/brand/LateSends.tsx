"use client";

/**
 * LateSends: the line that corrects us. A send the service refused is set aside and asked about again
 * (lib/refused-sends.ts); when the ledger has it after all, the person who read "your money hasn't
 * moved" has to be told, on whatever screen they are by then, before they pay it a second time.
 *
 * It asks when the app opens or comes back into view, and while it stays open 20 seconds after a
 * refusal and once more when the payment can no longer land. With nothing set aside, which is nearly
 * always, it asks nothing and draws nothing. The line stays until it is closed, over a reload too.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { X } from "lucide-react";
import { copy } from "../../lib/copy";
import { formatUsd } from "../../lib/money";
import { explorerTx } from "../../lib/network";
import { LANDED_EVENT, REFUSED_EVENT, acknowledge, landedAfterAll, lookAgain, nextLookAt, type RefusedSend } from "../../lib/refused-sends";

export function LateSends() {
  const [landed, setLanded] = useState<RefusedSend[]>([]);

  useEffect(() => {
    let open = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = () => {
      if (!open) return;
      setLanded(landedAfterAll());
      clearTimeout(timer);
      const at = nextLookAt(Date.now());
      if (at !== null) timer = setTimeout(look, Math.max(0, at - Date.now()));
    };
    const look = () => void lookAgain().then(show);
    const opened = () => {
      if (document.visibilityState === "visible") look();
    };
    look();
    document.addEventListener("visibilitychange", opened);
    window.addEventListener(REFUSED_EVENT, show);
    window.addEventListener(LANDED_EVENT, show);
    return () => {
      open = false;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", opened);
      window.removeEventListener(REFUSED_EVENT, show);
      window.removeEventListener(LANDED_EVENT, show);
    };
  }, []);

  if (landed.length === 0) return null;
  const w = copy.lateSends;
  const pill = "shrink-0 rounded-full border border-line px-3 py-1.5 text-sm font-medium text-ink";
  return (
    <div className="mx-auto flex max-w-md flex-col gap-2 px-5 pt-3" role="status">
      {landed.map((e) => (
        <div key={e.signed.innerHash} className="flex items-center gap-3 rounded-[16px] border border-line bg-surface px-4 py-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium text-ink">
              {e.record?.toName ? w.toPerson(formatUsd(e.amount), e.record.toName) : w.title(formatUsd(e.amount))}
            </p>
            <p className="text-xs text-ink-soft">{w.line}</p>
          </div>
          {/* A cash-out has no record of its own: the public one is what the exchange can be shown. */}
          {e.record ? (
            <Link href={`/sent/${e.id}`} className={pill}>
              {w.see}
            </Link>
          ) : (
            <a href={explorerTx(e.signed.innerHash)} target="_blank" rel="noreferrer" className={pill}>
              {w.see}
            </a>
          )}
          <button type="button" aria-label={w.ok} onClick={() => acknowledge(e.signed.innerHash)} className="shrink-0 text-ink-soft">
            <X className="size-4" />
          </button>
        </div>
      ))}
    </div>
  );
}
