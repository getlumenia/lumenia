"use client";

/**
 * ClaimedMoney: what /home shows while this device holds claimed money and has no account of its own
 * to hold it in (lib/claimed-money.ts says how that comes about).
 *
 * It names the amount the ledger gave, opens the missing account without being asked, and when that
 * is refused says why and offers the next try. Once the account is open the wallet is read again and
 * /home becomes the ordinary screen, whose own gathering moves the money in. With nothing waiting it
 * renders its children: the ordinary empty screen.
 */
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { useWallet } from "../../lib/wallet";
import { copy } from "../../lib/copy";
import { AmountDisplay } from "./AmountDisplay";
import { RetryButton, UnreadableBalance } from "./BalanceHeader";

type View =
  | { kind: "reading" }
  | { kind: "nothing" }
  | { kind: "unreadable" }
  | { kind: "opening"; usd: string }
  /** `text`: why there is no account yet. `retry`: whether trying again now can change it. */
  | { kind: "refused"; usd: string; text: string; retry: boolean };

export function ClaimedMoney({ addresses, children }: { addresses: string[]; children: ReactNode }) {
  const { refresh } = useWallet();
  const [view, setView] = useState<View>({ kind: "reading" });
  const held = addresses.join(",");

  const finish = useCallback(async () => {
    // A second try answers the tap at once, before the ledger is read again.
    setView((v) => (v.kind === "refused" ? { kind: "opening", usd: v.usd } : v.kind === "unreadable" ? { kind: "reading" } : v));
    let step: typeof import("../../lib/claimed-money");
    let usd: string | null;
    try {
      step = await import("../../lib/claimed-money");
      usd = await step.readClaimedMoney(held.split(","));
    } catch {
      setView({ kind: "unreadable" });
      return;
    }
    if (usd === null) {
      setView({ kind: "nothing" });
      return;
    }
    setView({ kind: "opening", usd });
    const home = await step.openHomeForClaimedMoney();
    if (home.opened) {
      await refresh();
      return;
    }
    const why = home.why.kind;
    setView({
      kind: "refused",
      usd,
      text:
        why === "day-limit"
          ? copy.claimedMoney.dayLimit
          : why === "connection-limit"
            ? copy.claimedMoney.connectionLimit
            : copy.claimedMoney.refused,
      retry: why !== "day-limit", // nothing changes before tomorrow; another connection works now
    });
  }, [held, refresh]);

  useEffect(() => {
    void finish();
  }, [finish]);

  if (view.kind === "reading") return <p className="py-10 text-center text-ink-soft">Loading…</p>;
  if (view.kind === "nothing") return <>{children}</>;
  return (
    <section className="flex flex-col items-center gap-1 py-6 text-center">
      <p className="text-sm text-ink-soft">Your money</p>
      {view.kind === "unreadable" ? (
        <UnreadableBalance onRetry={() => void finish()} />
      ) : (
        <>
          <AmountDisplay value={view.usd} size="xl" tone="ink" />
          <p className="mt-2 max-w-xs text-balance text-sm text-ink-soft" role="status">
            {view.kind === "opening" ? copy.claimedMoney.opening : view.text}
          </p>
          {view.kind === "refused" && view.retry && (
            <div className="mt-2">
              <RetryButton onClick={() => void finish()} />
            </div>
          )}
        </>
      )}
    </section>
  );
}
