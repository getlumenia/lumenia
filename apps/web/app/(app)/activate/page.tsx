"use client";

/**
 * /activate: the guided path to becoming a SENDER on real money.
 *
 * It lived at /start until /start became the first-run entry (hello, one question, an account),
 * which sends anyone who already has an account straight home. The nav's "Activate" pill, the only
 * way in, points here now; nothing else about the checklist moved.
 *
 * Lumenia's whole promise is that a RECIPIENT does nothing: tap a link, confirm with your face,
 * the money is yours. That stays. But a sender is a different person with genuinely different
 * needs — an account, a password, pilot approval, dollars, and only then a link to send — and the
 * product had every one of those pieces built while telling nobody what order they go in. Someone
 * who wanted to actually USE Lumenia landed on /account and read "when someone sends you money
 * with a link, your account is created here", which is a dead end if nobody has sent you anything.
 *
 * So this page invents no new machinery. It reads the real state of the five things that already
 * exist and shows which one is next. One step is live at a time; finished steps collapse to a
 * line; later steps stay visible but quiet, so the whole path is legible from the first screen
 * rather than revealed one surprise at a time.
 *
 * Every status here is READ, never assumed: the account comes from the keystore, the lock from its
 * phase, approval from the sponsor's allowlist, and the balance from the ledger. A checklist that
 * lies about where you are is worse than no checklist.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { useWallet } from "../../../lib/wallet";
import { Mascot } from "../../../components/brand/Mascot";
import { MoneyCard } from "../../../components/brand/MoneyCard";
import { PrimaryButton } from "../../../components/brand/PrimaryButton";
import { loadBalance } from "../../../lib/on-demand";
import { MAINNET_CONFIGURED } from "../../../lib/network";
import { backupBlocksRealMoney, standingAllowsRealMoney, standingCopy } from "../../../lib/pilot-access";
import { hasBackup } from "../../../lib/backup-record";
import { shortAddress } from "../../../lib/account-label";

type StepState = "done" | "current" | "later";

interface Step {
  id: string;
  title: string;
  /** Shown while this step is the current one — what to do and why it matters. */
  body: string;
  /** Shown once finished, in place of the body. */
  doneNote: string;
  href: string;
  cta: string;
  state: StepState;
}

export default function ActivatePage() {
  const { status, account, network, pilotState, pilotKnown, pilotStanding, pilotUsed, pilotLimit, recheckPilot, mainnetApproved, switchNetwork } =
    useWallet();
  const [usdc, setUsdc] = useState<string | null>(null);
  const [checking, setChecking] = useState(false);

  // The dollar balance is the only step we cannot answer from local state, so it is the only one
  // that touches the network. Re-read whenever the account or network changes; a stale balance
  // would park someone on "add money" after they already had.
  useEffect(() => {
    let alive = true;
    if (!account) {
      setUsdc(null);
      return;
    }
    setChecking(true);
    loadBalance(account.address)
      .then((b) => {
        if (alive) setUsdc(b?.usd ?? "0");
      })
      .catch(() => {
        if (alive) setUsdc(null);
      })
      .finally(() => {
        if (alive) setChecking(false);
      });
    return () => {
      alive = false;
    };
  }, [account, network]);

  if (status === "loading") {
    return <p className="py-8 text-ink-soft">One moment…</p>;
  }

  const hasAccount = Boolean(account);
  const onMainnet = network === "public";
  /* With the pilot retired the lock step is the lock AND the backup: the wallet refuses to move real
     money from an account with no backup (lib/wallet.tsx getSigner), so a step that counted the
     password alone as done told people "You're ready to send" when they were not. /pilot holds the
     one step that does both. In pilot mode the backup was part of the ask, and nothing changes. */
  const needsBackupToo = backupBlocksRealMoney({
    onMainnet,
    pilotState,
    pilotKnown,
    backedUp: account ? hasBackup(account.address) : false,
  });
  const isLocked = account?.phase === 2 && !needsBackupToo;
  /* The pilot step is done when THIS account may use real money: approved (with sends left or
     not: an account with every send used can still receive, cash out and take links back), or the
     pilot retired ("open"). Waiting, declined and taken-off accounts are not done, and are never
     invited to ask again (lib/pilot-access.ts pilotStanding, the same table as the extension). */
  const isApproved = standingAllowsRealMoney(pilotStanding);
  const short = account ? shortAddress(account.address) : "";
  const pilotLeft = pilotLimit !== null && pilotUsed !== null ? Math.max(0, pilotLimit - pilotUsed) : null;
  const standingWords = standingCopy(pilotStanding, { short, left: pilotLeft, limit: pilotLimit });
  const hasMoney = usdc !== null && parseFloat(usdc) > 0;

  /* The order is not cosmetic — each step is genuinely blocked by the one above it, and getting it
     wrong strands people. Approval must come BEFORE the network switch: switchNetwork() refuses
     outright while `mainnetApproved` is false, and it refuses SILENTLY, so a checklist that offered
     "switch to real money" first would hand every user a button that does nothing and no reason why.
     You cannot lock an account you do not have; mainnet will not sign without the password; the
     sponsor will not let an unapproved wallet deposit; a link cannot carry dollars you do not hold. */
  const done = [hasAccount, isLocked, isApproved, onMainnet, hasMoney];
  const firstUnfinished = done.findIndex((d) => !d);
  const stateFor = (i: number): StepState =>
    done[i] ? "done" : i === firstUnfinished ? "current" : "later";

  const steps: Step[] = [
    {
      id: "account",
      title: "Get an account",
      // /start is the way in now: it opens an account on this phone in a few seconds.
      body: "It takes a few seconds on this phone. Nothing to install, and no form to fill in.",
      doneNote: "You have an account.",
      href: "/start",
      cta: "Open my account",
      state: stateFor(0),
    },
    needsBackupToo
      ? {
          id: "lock",
          title: "Lock it and back it up",
          body:
            "Real money never sits on an unlocked phone, or on one phone only. Pick a password; the same step backs it up, so a new phone can bring it back with your email.",
          doneNote: "Locked to you and backed up.",
          href: "/pilot",
          cta: "Lock and back up",
          state: stateFor(1),
        }
      : {
          id: "lock",
          title: "Lock it with a password",
          body:
            "Real money never sits on an unlocked phone here. Pick a password and only you can spend this money.",
          doneNote: "Locked to you.",
          href: "/home",
          cta: "Lock my money",
          state: stateFor(1),
        },
    {
      id: "pilot",
      title: "Ask to join real money",
      // "none" is the only standing that is asked to ask; every other one says where it stands.
      body:
        pilotStanding === "none"
          ? "Real sending is invite-only for now, so we can help every early user personally. Ask here and we approve by hand, usually quickly."
          : [standingWords.title, standingWords.line].filter(Boolean).join(" "),
      doneNote:
        pilotStanding === "open"
          ? "Real money is open to everyone; nothing to ask for."
          : [standingWords.title, standingWords.line].filter(Boolean).join(" "),
      href: "/pilot",
      cta: "Ask to join",
      state: stateFor(2),
    },
    {
      id: "mainnet",
      title: "Switch to real money",
      body:
        "Everything so far was practice money. Switching opens your account on the real network, so real dollars can reach you.",
      doneNote: "You are on real money.",
      href: "/account",
      cta: "Switch to real money",
      state: stateFor(3),
    },
    {
      id: "money",
      title: "Add dollars",
      // Product copy names money and people only (lib/copy.ts). The network the dollars must travel
      // on is named once, on /add-money, where it is needed to avoid losing them.
      body:
        "Have dollars sent to your address from an exchange. The next screen shows the address and the network to pick. No memo needed: this account is yours alone.",
      doneNote: usdc ? `You hold $${usdc}.` : "You have dollars.",
      href: "/add-money",
      cta: "Show me my address",
      state: stateFor(4),
    },
  ];

  const allDone = done.every(Boolean);

  return (
    <div className="flex flex-col gap-5 py-4">
      {/* The one beat on this page worth the messenger: every step done. */}
      {allDone && <Mascot pose="thumbsup" size="sm" enter="pop" />}
      <header>
        <h1 className="text-xl font-bold text-ink">
          {allDone ? "You're ready to send" : "Get set up to send"}
        </h1>
        <p className="mt-1 text-sm text-ink-soft">
          {allDone
            ? "Everything is in place. Send someone a link and they'll have the money in about thirty seconds, with nothing to install."
            : "Receiving money here takes no setup at all. Sending it takes five short steps, and this page keeps your place in them."}
        </p>
      </header>

      {allDone ? (
        <MoneyCard className="p-5">
          <p className="font-semibold text-ink">Send your first one</p>
          <p className="mb-4 mt-1 text-sm text-ink-soft">
            Pick an amount, get a link, send it however you already talk to them.
          </p>
          <Link href="/send" className="block">
            <PrimaryButton>Send money</PrimaryButton>
          </Link>
        </MoneyCard>
      ) : null}

      <ol className="flex list-none flex-col gap-3 p-0">
        {steps.map((s, i) => (
          <li key={s.id}>
            <MoneyCard
              className={`p-4 ${s.state === "later" ? "opacity-55" : ""}`}
              aria-current={s.state === "current" ? "step" : undefined}
            >
              <div className="flex items-start gap-3">
                {/* A number until it is done, a tick after — the cheapest possible "where am I". */}
                <span
                  aria-hidden
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                    s.state === "done"
                      ? "bg-money text-surface"
                      : s.state === "current"
                        ? "bg-ink text-surface"
                        : "border border-line text-ink-soft"
                  }`}
                >
                  {s.state === "done" ? "✓" : i + 1}
                </span>
                <div className="min-w-0 flex-1">
                  <p className="font-semibold text-ink">{s.title}</p>
                  <p className="mt-1 text-sm text-ink-soft">
                    {s.state === "done" ? s.doneNote : s.body}
                  </p>

                  {/* Only the current step gets a button. Two live buttons would ask the reader to
                      decide what to do next, which is the one thing this page exists to answer. */}
                  {s.state === "current" ? (
                    <div className="mt-3">
                      {s.id === "mainnet" && MAINNET_CONFIGURED && mainnetApproved ? (
                        <PrimaryButton onClick={() => switchNetwork("public")}>
                          {s.cta}
                        </PrimaryButton>
                      ) : s.id === "pilot" && pilotStanding !== "none" ? (
                        /* Only a never-asked account gets "Ask to join". A waiting one, or a check
                           that failed, may ask the server again; declined and taken-off accounts
                           have nothing to press. */
                        pilotStanding === "pending" || pilotStanding === "unknown" ? (
                          <button
                            type="button"
                            onClick={recheckPilot}
                            className="inline-flex h-10 items-center rounded-full border border-line px-4 text-sm font-medium text-ink-soft"
                          >
                            {standingWords.action}
                          </button>
                        ) : null
                      ) : (
                        <Link href={s.href} className="block">
                          <PrimaryButton>{s.cta}</PrimaryButton>
                        </Link>
                      )}
                      {s.id === "money" && checking ? (
                        <p className="mt-2 text-sm text-ink-soft">Checking your balance…</p>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              </div>
            </MoneyCard>
          </li>
        ))}
      </ol>

      {/* Someone who already has money on another phone does not belong in this list at all, and
          sending them through five setup steps to reach a restore button would be absurd. */}
      <MoneyCard className="p-4">
        <p className="font-semibold text-ink">Already used Lumenia on another phone?</p>
        <p className="mt-1 text-sm text-ink-soft">
          {account
            ? "Don't start over: bring that account here with its email and password. The one on this phone stays."
            : "Don't start over: bring your money here with Face ID, or your email and password."}
        </p>
        {/* /start?step=restore brings an account here BESIDE the one in use when there is one
            (RecoveryFlow mode "add"), and restores it when there is none. */}
        <Link
          href="/start?step=restore"
          className="mt-2 inline-block text-sm font-medium text-money underline-offset-2 hover:underline"
        >
          Bring my money back
        </Link>
      </MoneyCard>
    </div>
  );
}
