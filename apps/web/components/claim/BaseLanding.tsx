"use client";

/**
 * "Send it to an address on Base instead": the claim screen's second place to land (SOW 3 D3).
 *
 * Shown under a finished claim, for the account that claim just created on this device. The person
 * pastes an address on Base and sees, BEFORE anything is signed, what leaves this account, Circle's
 * fee at most, what arrives on Base at least, and anything that stays here. Confirming signs two
 * calls with the account's own key (the allowance, then the burn) that the sponsor fee-bumps; the
 * screen then follows the transfer through its three steps (sent, confirmed by Circle, arrived on
 * Base) with both public records. Rules and figures: lib/base-landing.ts; calls: lib/base-landing-net.ts.
 *
 * A transfer is remembered on this device from before it is sent (lib/base-landing.ts LandingRecord),
 * so a reload shows its progress instead of the form, and one whose answer never came is found on the
 * ledger by what was signed. The option is off for real money unless the build turns it on
 * (baseLandingEnabled), and the mainnet sponsor has its own switch on top.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { NetworkConfig } from "../../lib/network";
import {
  BASE_LANDING_PINS,
  baseLandingEnabled,
  canFollow,
  centsDown,
  centsUp,
  keepReading,
  landingKey,
  parseBaseAddress,
  parseLandingRecord,
  planLanding,
  statusPathFor,
  usdToStroops,
  type BaseStatusView,
  type LandingPlan,
  type LandingRecord,
} from "../../lib/base-landing";
import { LandingError, findBurn, readDollars, readLandingStatus, readQuote, sendToBase } from "../../lib/base-landing-net";
import { unlockPhase1 } from "../../lib/keystore";
import { localSignerFromSeed } from "../../lib/signer";

type View =
  | { kind: "closed" }
  | { kind: "loading" }
  | { kind: "form"; plan: LandingPlan; balance: bigint }
  | { kind: "sending"; phase: "approving" | "sending" }
  | { kind: "tracking"; record: LandingRecord }
  | { kind: "error"; message: string };

const POLL_MS = 5000;
const SLOW_POLL_MS = 30_000;
/** After this long the screen still reads the status, just less often. */
const FAST_FOR_MS = 20 * 60_000;
const CENT = 100_000n;

function readRecord(account: string): LandingRecord | null {
  try {
    return parseLandingRecord(window.localStorage.getItem(landingKey(account)), account);
  } catch {
    return null;
  }
}

function writeRecord(r: LandingRecord | null, account: string): void {
  try {
    if (r) window.localStorage.setItem(landingKey(account), JSON.stringify(r));
    else window.localStorage.removeItem(landingKey(account));
  } catch {
    /* storage blocked: the transfer still runs, only a reload will not find it */
  }
}

/** Whether a transfer to Base was started from this account on this phone, so a screen can show how it went. */
export const landingStarted = (account: string): boolean => canFollow(readRecord(account));

function wording(e: unknown): string {
  if (e instanceof LandingError) return e.message;
  return "Something went wrong before anything was sent. Your money stays here; try again.";
}

export default function BaseLanding({ account, net, sponsorUrl }: { account: string | null; net: NetworkConfig; sponsorUrl: string }) {
  const enabled = baseLandingEnabled(net);
  const pins = BASE_LANDING_PINS[net.id];
  const [view, setView] = useState<View>({ kind: "closed" });
  const [address, setAddress] = useState("");
  const [touched, setTouched] = useState(false);
  const [status, setStatus] = useState<BaseStatusView | null>(null);
  /** The burn never happened: the ledger turned it down, or its time ran out without it. */
  const [notSent, setNotSent] = useState(false);
  const started = useRef(0);
  /** When this screen first saw the transfer arrived (0 = not yet). */
  const mintedAt = useRef(0);

  /* A transfer already under way on this device: show it, not the form. */
  useEffect(() => {
    if (!enabled || !account) return;
    const r = readRecord(account);
    if (canFollow(r)) setView({ kind: "tracking", record: r });
  }, [enabled, account]);

  const open = useCallback(async () => {
    if (!account) return;
    setView({ kind: "loading" });
    try {
      const [quote, balance] = await Promise.all([readQuote(sponsorUrl), readDollars(net, account)]);
      setView({ kind: "form", plan: planLanding(balance, quote), balance });
    } catch (e) {
      setView({ kind: "error", message: wording(e) });
    }
  }, [account, net, sponsorUrl]);

  const checked = parseBaseAddress(address, pins);

  const confirm = useCallback(async () => {
    if (!account || view.kind !== "form" || !view.plan.ok || !checked.ok) return;
    const plan = view.plan;
    const transfer = {
      v: 1 as const,
      account,
      network: net.id,
      address: checked.address,
      burnStroops: plan.burnStroops.toString(),
      feeStroops: plan.feeStroops.toString(),
      forwarded: plan.forwarded,
    };
    setView({ kind: "sending", phase: "approving" });
    let seed: Uint8Array | null = null;
    try {
      seed = await unlockPhase1(account);
      const signer = localSignerFromSeed(seed);
      const out = await sendToBase({
        net,
        sponsorUrl,
        signer,
        address: checked.address,
        plan,
        onPhase: (phase) => setView({ kind: "sending", phase }),
        /* Kept BEFORE it leaves: a page that closes now, or an answer that never comes, must not lose
           sight of a transfer that cannot be called back. */
        onSigned: (signed) => writeRecord({ ...transfer, signed, at: Date.now() }, account),
      });
      const record: LandingRecord = {
        ...transfer,
        signed: out.signed,
        ...(out.burnHash && out.statusPath ? { burnHash: out.burnHash, statusPath: out.statusPath } : {}),
        at: Date.now(),
      };
      writeRecord(record, account);
      started.current = Date.now();
      mintedAt.current = 0;
      setView({ kind: "tracking", record });
    } catch (e) {
      // Thrown only when nothing was burned (lib/base-landing-net.ts sendToBase).
      writeRecord(null, account);
      setView({ kind: "error", message: wording(e) });
    } finally {
      seed?.fill(0);
    }
  }, [account, view, checked, net, sponsorUrl]);

  /* Follow a transfer until it lands on Base (or the burn turns out never to have happened). */
  useEffect(() => {
    if (view.kind !== "tracking" || !canFollow(view.record)) return;
    const record = view.record;
    if (!started.current) started.current = Date.now();
    let stop = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const neverSent = () => {
      if (account) writeRecord(null, account);
      setNotSent(true);
    };
    const tick = async () => {
      try {
        /* Asked of the ledger by what this phone signed: while no answer has named the burn, and
           again once its time is up and the sponsor still cannot see it. */
        const look = async () => (record.signed ? await findBurn(net, record.signed) : { state: "open" as const });
        if (!record.burnHash || !record.statusPath) {
          const found = await look();
          if (stop) return;
          if (found.state === "failed") return neverSent();
          if (found.state === "landed") {
            const named = { ...record, burnHash: found.burnHash, statusPath: statusPathFor(found.burnHash) };
            if (account) writeRecord(named, account);
            setView({ kind: "tracking", record: named });
            return;
          }
          timer = setTimeout(tick, Date.now() - started.current < FAST_FOR_MS ? POLL_MS : SLOW_POLL_MS);
          return;
        }
        const s = await readLandingStatus(sponsorUrl, record.statusPath);
        if (stop) return;
        setStatus(s);
        if (s.state === "burn-failed") return neverSent();
        if (s.state === "not-found" && record.signed && Date.now() / 1000 > record.signed.maxTime) {
          const found = await look();
          if (stop) return;
          if (found.state === "failed") return neverSent();
        }
        /* Arrived: the step is done. The link to the transaction on Base can come a little later
           than the mint itself, so the screen asks for it a while longer (lib/base-landing.ts). */
        if (s.state === "minted" && !mintedAt.current) mintedAt.current = Date.now();
        if (!keepReading(s, mintedAt.current ? Date.now() - mintedAt.current : 0)) return;
      } catch {
        /* a missed read is not news: read again on the next tick */
      }
      if (!stop) timer = setTimeout(tick, Date.now() - started.current < FAST_FOR_MS ? POLL_MS : SLOW_POLL_MS);
    };
    void tick();
    return () => {
      stop = true;
      if (timer) clearTimeout(timer);
    };
  }, [view, sponsorUrl, account, net]);

  if (!enabled || !account) return null;

  if (view.kind === "closed") {
    return (
      <button
        type="button"
        onClick={() => void open()}
        className="text-sm font-semibold text-money underline-offset-2 hover:underline"
        data-base-landing="open"
      >
        Send it to an address on {pins.baseName} instead
      </button>
    );
  }

  const frame = (children: React.ReactNode) => (
    <section className="flex w-full flex-col gap-3 rounded-[20px] border border-line bg-surface p-4 text-left" aria-live="polite" data-base-landing={view.kind}>
      <p className="text-sm font-semibold text-ink">Send to an address on {pins.baseName}</p>
      {children}
    </section>
  );

  if (view.kind === "loading") return frame(<p className="text-sm text-ink-soft">Reading Circle&apos;s fee and your balance...</p>);

  if (view.kind === "error") {
    return frame(
      <>
        <p className="text-sm text-ink">{view.message}</p>
        <button type="button" onClick={() => void open()} className="h-11 w-full rounded-full border border-line text-sm font-semibold text-ink">
          Try again
        </button>
      </>,
    );
  }

  if (view.kind === "sending") {
    return frame(
      <p className="text-sm text-ink">
        {view.phase === "approving" ? "Step 1 of 2: letting Circle take this amount..." : "Step 2 of 2: sending it to Circle..."}
      </p>,
    );
  }

  if (view.kind === "tracking") {
    const r = view.record;
    const steps = status?.steps ?? { burned: r.burnHash !== undefined, attested: false, minted: false };
    const stellarLink = status?.stellarLink ?? (r.burnHash ? `${pins.stellarExplorerTx}${r.burnHash}` : null);
    const row = (done: boolean, label: string, link?: { href: string; text: string } | null) => (
      <li className="flex items-start gap-2 text-sm" data-done={done ? "1" : "0"}>
        <span aria-hidden className={done ? "text-money" : "text-ink-soft"}>{done ? "●" : "○"}</span>
        <span className={done ? "text-ink" : "text-ink-soft"}>
          {label}
          {link && (
            <>
              {" "}
              <a href={link.href} target="_blank" rel="noreferrer" className="underline-offset-2 hover:underline">
                {link.text} ↗
              </a>
            </>
          )}
        </span>
      </li>
    );
    if (notSent) {
      return frame(
        <>
          <p className="text-sm text-ink">The send did not go through, so nothing left your account.</p>
          <button
            type="button"
            onClick={() => {
              setStatus(null);
              setNotSent(false);
              void open();
            }}
            className="h-11 w-full rounded-full border border-line text-sm font-semibold text-ink"
          >
            Try again
          </button>
        </>,
      );
    }
    return frame(
      <>
        <p className="text-sm text-ink-soft">
          {centsDown(BigInt(r.burnStroops))} to <span className="break-all font-mono text-xs">{r.address}</span>
        </p>
        <ol className="flex flex-col gap-2">
          {row(steps.burned, "Sent from your Lumenia account.", stellarLink ? { href: stellarLink, text: "Public record" } : null)}
          {row(steps.attested, "Confirmed by Circle.")}
          {row(
            steps.minted,
            steps.minted && status?.received ? `Arrived on ${pins.baseName}: ${centsDown(usdToStroops(status.received))}.` : `Arrived on ${pins.baseName}.`,
            steps.minted && status?.baseLink ? { href: status.baseLink, text: `See it on ${pins.baseName}` } : null,
          )}
        </ol>
        {!steps.minted && (
          <p className="text-xs text-ink-soft">
            {!steps.burned
              ? "It was handed over, and the public record does not show it yet. This page keeps looking. It is sent only once."
              : r.forwarded === false
                ? "Lumenia finishes the last step on Base for you. Keep this page open, or come back to it later."
                : "Circle finishes the last step on its own. You can close this page."}
          </p>
        )}
      </>,
    );
  }

  /* the form */
  const plan = view.plan;
  const showAddressProblem = touched && address.trim().length > 0 && !checked.ok;
  return frame(
    <>
      {!plan.ok ? (
        <p className="text-sm text-ink">{plan.reason}</p>
      ) : (
        <>
          <label htmlFor="base-address" className="text-xs font-medium text-ink-soft">
            Your address on {pins.baseName}
          </label>
          <input
            id="base-address"
            value={address}
            onChange={(e) => setAddress(e.target.value)}
            onBlur={() => setTouched(true)}
            placeholder="0x..."
            autoComplete="off"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            inputMode="text"
            className="w-full rounded-[14px] border border-line bg-surface px-3 py-3 font-mono text-sm text-ink outline-none"
            aria-invalid={showAddressProblem}
            aria-describedby="base-address-help"
          />
          <p id="base-address-help" className={`text-xs ${showAddressProblem ? "text-ink" : "text-ink-soft"}`}>
            {showAddressProblem && !checked.ok
              ? checked.reason
              : "Only paste an address you control. Money sent to a wrong address cannot be brought back."}
          </p>
          <dl className="grid grid-cols-[1fr_auto] gap-x-3 gap-y-1 text-sm">
            <dt className="text-ink-soft">Leaves this account</dt>
            <dd className="text-right text-ink">{centsDown(plan.burnStroops)}</dd>
            <dt className="text-ink-soft">{plan.forwarded ? "Circle's fee, at most" : "Fee"}</dt>
            <dd className="text-right text-ink">{plan.forwarded ? centsUp(plan.feeStroops) : "None"}</dd>
            <dt className="text-ink-soft">{plan.forwarded ? `Arrives on ${pins.baseName}, at least` : `Arrives on ${pins.baseName}`}</dt>
            <dd className="text-right font-semibold text-money">{centsDown(plan.receivedStroops)}</dd>
          </dl>
          {plan.keptStroops > 0n && (
            <p className="text-xs text-ink-soft">
              {plan.keptStroops >= CENT
                ? `${centsDown(plan.keptStroops)} stays in your Lumenia account.`
                : `Less than a cent stays in your Lumenia account (${pins.baseName} counts six decimals).`}
            </p>
          )}
          <button
            type="button"
            onClick={() => void confirm()}
            disabled={!checked.ok}
            className="flex h-12 w-full items-center justify-center rounded-full bg-money text-sm font-semibold text-primary-foreground disabled:opacity-50"
          >
            Send {centsDown(plan.burnStroops)} to {pins.baseName}
          </button>
        </>
      )}
      <button type="button" onClick={() => setView({ kind: "closed" })} className="text-xs text-ink-soft underline-offset-2 hover:underline">
        Keep it here instead
      </button>
    </>,
  );
}
