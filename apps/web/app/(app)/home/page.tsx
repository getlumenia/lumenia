"use client";

/**
 * /home — the logged-in root + north-star surface (FRONTEND_PLAN §1). Real Horizon
 * reads only (no-mock-data): the balance you hold + your money in/out, in human
 * tense. Honest empty states. No seed ever touches this page — it reads only the
 * public address from the WalletProvider (signing for "collect" goes through
 * getSigner, the same seam /send uses).
 *
 * "Money waiting for you" is the returning asker's half of request money
 * (REQUEST_MONEY.md §10): a paid request arrives as a Claimable Balance whose
 * unconditional claimant is THIS address; collecting it is a bare claim through
 * the unchanged /feebump policy (Spike #6). It also catches any future transfer
 * sent straight to the address — the section is about the money, not the feature.
 */
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Split } from "lucide-react";
import { useWallet } from "../../../lib/wallet";
import { activeNetwork } from "../../../lib/network";
import {
  collectIncoming,
  loadActivityForAccounts,
  loadBalance,
  loadIncomingClaims,
  loadLinkStatus,
  loadTotalUsd,
  settlePendingSweep,
  sweepIntoHome,
  warmLedger,
} from "../../../lib/on-demand";
import type { ActivityItem, IncomingClaim } from "../../../lib/horizon";
import { accountsForTotal } from "../../../lib/accounts-total";
import { withReturns } from "../../../lib/link-return";
import { useReturnsLearned } from "../../../lib/use-returns-learned";
import { forgetPendingSweep, pendingSweep } from "../../../lib/pending-sweep";
import { unlockPhase1, removeAccount, isPublished } from "../../../lib/keystore";
import { sentFrom } from "../../../lib/sent-links";
import { claimGatheredInto } from "../../../lib/claim-latch";
import { mayStillLand } from "../../../lib/refused-sends";
import { settleSenders } from "../../../lib/sent-senders";
import { isNeedsBackup, isNeedsPassword } from "../../../lib/signer-error";
import { isUnconfirmedSubmit } from "../../../lib/unconfirmed";
import { backupBlocksRealMoney } from "../../../lib/pilot-access";
import { hasBackup } from "../../../lib/recovery-api";
import { RecoveryFlow } from "../../../components/brand/RecoveryFlow";
import { indicativeRate, getLiveRate } from "../../../lib/rate";
import { formatUsd } from "../../../lib/money";
import { BalanceHeader } from "../../../components/brand/BalanceHeader";
import { ClaimedMoney } from "../../../components/brand/ClaimedMoney";
import { balanceHeadline } from "../../../lib/balance-headline";
import { Mascot } from "../../../components/brand/Mascot";
import { ActivityRow } from "../../../components/brand/ActivityRow";
import { LockMoneyCard } from "../../../components/brand/LockMoneyCard";
import { MoneyCard } from "../../../components/brand/MoneyCard";
import { WelcomeNudge } from "../../../components/brand/WelcomeNudge";
import { eventMode } from "../../../lib/event-mode";
import { PrimaryButton } from "../../../components/brand/PrimaryButton";
import { FeedbackDialog } from "../../../components/FeedbackDialog";
import { copy } from "../../../lib/copy";
import { sendEvent } from "../../../lib/events";

/**
 * The sponsor for the network this device is ACTUALLY on. A module-level constant here pointed at
 * the testnet Worker regardless of the switch, so on real money these calls went to a service that
 * cannot serve them. Read at call time — switching networks reloads, but a constant captured at
 * import is how this drifted.
 */
function sponsorUrl(): string {
  return activeNetwork().sponsorUrl;
}

/** The home dashboard's primary actions — each a soft-3D brand icon, each a real destination.
 *  (Activity + Account live in the top nav; these are the money verbs.) */
const ACTIONS: Array<{ href: string; label: string; icon: string }> = [
  { href: "/send", label: "Send", icon: "/brand-kit-assets/icon-send.webp" },
  { href: "/request", label: "Ask", icon: "/brand-kit-assets/icon-hand.webp" },
  { href: "/contacts", label: "People", icon: "/brand-kit-assets/icon-contacts.webp" },
];

/**
 * EVENT MODE (lib/event-mode.ts): the four money verbs, big, and nothing else competing with them.
 * Cash out goes to the exchange cash-out, the same screen as everywhere else.
 */
const EVENT_ACTIONS: Array<{ href: string; label: string; icon: string }> = [
  { href: "/send", label: "Send", icon: "/brand-kit-assets/icon-send.webp" },
  { href: "/request", label: "Ask", icon: "/brand-kit-assets/icon-hand.webp" },
  { href: "/split", label: "Split", icon: "/brand-kit-assets/icon-split.webp" },
  { href: "/send-out", label: "Cash out", icon: "/brand-kit-assets/icon-check.webp" },
];

/* This screen opens by reading the ledger, so the code that reads it is fetched as this file runs
   (lib/on-demand.ts), not when the first effect asks. */
warmLedger();

export default function HomePage() {
  const event = eventMode();
  const { status, account, accounts, getSigner, refresh: refreshWallet, network, pilotState, pilotKnown } = useWallet();
  const router = useRouter();
  const [usd, setUsd] = useState<string | null>(null);
  const [activity, setActivity] = useState<ActivityItem[]>([]);
  const [waiting, setWaiting] = useState<IncomingClaim[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  /* A read that failed is not a balance of zero (lib/balance-headline.ts): the headline says it
     could not read, and the activity list is told the same rather than render an honest-looking
     "No activity yet". A figure read earlier on this visit stays up as the last one that landed. */
  const [balanceFailed, setBalanceFailed] = useState(false);
  const [activityFailed, setActivityFailed] = useState(false);
  const [consolidating, setConsolidating] = useState(false);
  const [collectingId, setCollectingId] = useState<string | null>(null);
  const [collectError, setCollectError] = useState("");
  // The ₺ line upgrades from the labeled fallback constant to the real ECB
  // reference rate when the fetch lands (lib/rate.ts). Still shown "indicative".
  const [rate, setRate] = useState(indicativeRate());

  useEffect(() => {
    let alive = true;
    void getLiveRate().then((r) => {
      if (alive && r.live) setRate(r.rate);
    });
    return () => {
      alive = false;
    };
  }, []);

  const reload = useCallback(async () => {
    if (!account) return;
    // ONE total = the account in use plus every not-yet-swept throwaway, read from Horizon. The
    // user never sees "account 1 / account 2" for the claim plumbing: even money stuck in a
    // throwaway a sweep couldn't move still shows in the total, so nothing is ever hidden or lost
    // (RECOVERY_ARCHITECTURE section 3.1). ANOTHER deliberate account is not in it: this account cannot
    // sign for its dollars, so they are shown where that account is listed (lib/accounts-total.ts).
    const addresses = accountsForTotal(account.address, accounts);
    // This never throws: every caller (the mount effect, a collect, a sweep) carries on with the
    // page, and what a failed read means is said on the page, by the headline and the list.
    let total: Awaited<ReturnType<typeof loadTotalUsd>>;
    try {
      total = await loadTotalUsd(addresses);
    } catch {
      setBalanceFailed(true);
      setActivityFailed(true); // never re-read below, so it must not pose as an empty list
      return;
    }
    setBalanceFailed(false);
    setUsd(total.usd);
    // Activity follows the SAME account set as the total. Reading only home meant money paid
    // straight to a not-yet-swept per-link account raised the balance and showed no movement at
    // all: the balance said $20 and the list said nothing had happened. Each account's issuer
    // comes from its own trustline, so a look-alike token can never pose as money.
    const readActivity = async () => {
      try {
        const movements = await loadActivityForAccounts(
          total.perAccount.map((p) => ({ address: p.address, issuer: p.issuer, isHome: p.address === account.address })),
        );
        // A link of this device's own that came back is told as that, not as money from someone.
        setActivity(withReturns(movements, addresses));
        setActivityFailed(false);
      } catch {
        setActivityFailed(true);
      }
    };
    // The home trustline's own issuer pins the exact asset: a look-alike token can't pose as
    // money waiting. No trustline yet means nothing to collect into. A read that fails leaves the
    // list as it was; the card renders only for money that was actually read.
    const home = total.perAccount.find((p) => p.address === account.address);
    const readWaiting = async () => {
      try {
        setWaiting(home?.issuer ? await loadIncomingClaims(account.address, home.issuer) : []);
      } catch {
        /* the previous list stands until a read lands */
      }
    };
    // Neither needs the other's answer, so money waiting is not kept waiting for the history.
    await Promise.all([readActivity(), readWaiting()]);
  }, [account, accounts]);

  useEffect(() => {
    if (!account) return;
    setLoadingData(true);
    let live = true;
    void reload().finally(() => {
      if (live) setLoadingData(false);
    });
    return () => {
      live = false;
    };
  }, [account, reload]);
  // The ask that brings an expired link home runs after this screen's first read (AppShell).
  useReturnsLearned(reload);

  // Silent auto-consolidation (RECOVERY_ARCHITECTURE §3.2 / §6.2, proven by Spike #7).
  // Each incoming link claims into its OWN throwaway account; here we sweep every
  // non-home account that has money waiting into the ONE home account and close it.
  // Best-effort: never blocks render, and if a sweep fails the money is STILL safe in
  // the throwaway (it keeps counting in the total above) — we just leave it and retry
  // next load. No seed touches React state: unlock → sweep → wipe, all local.
  useEffect(() => {
    if (!account || accounts.length <= 1) return;
    const home = account.address;
    // ONLY throwaways. A sweep ends in accountMerge, which closes the account on-chain, so an
    // account the person created or restored on purpose must never enter this loop — see
    // docs/IDENTITY_AND_ACCOUNTS.md §4.2. The kind is resolved by the keystore, which reads
    // pre-existing records exactly the way this page used to treat them.
    const others = accounts.filter((a) => a.address !== home && a.kind !== "user");
    if (others.length === 0) return;

    let cancelled = false;
    void (async () => {
      setConsolidating(true);
      let sweptAny = false;
      /* A sweep CLOSES the account it empties, and a send's return pays only the account that
         funded it. A record written before 2026-12-12 does not say which account that was, so the
         ledger is asked once per such record (lib/sent-senders.ts). While any is still unsettled,
         any account here could be one a return has to pay: nothing is closed on this visit, and
         the balances keep counting in the total above. */
      const sendersSettled = (await settleSenders()).unknown === 0;
      for (const other of sendersSettled ? others : []) {
        if (cancelled) break;
        try {
          // NEVER sweep an address the user has handed to somebody else. The sweep ends in
          // accountMerge, which CLOSES the account on-chain; an exchange withdrawal already on
          // its way to it would bounce off an account that no longer exists. Publishing is
          // recorded locally by /add-money (keystore.markPublished).
          if (await isPublished(other.address)) continue;
          // NEVER sweep an account a link was sent FROM: a return, a take-back and a classic
          // reclaim all pay that account and nobody else, so closing it strands the money for good
          // (lib/sent-links.ts sentFrom). Its balance keeps counting in the total above.
          if (sentFrom(other.address).length > 0) continue;
          // Nor one whose refused send may turn up after all: it would be such a link then.
          if (mayStillLand(other.address)) continue;
          /* A sweep of this account the sponsor accepted and never saw decided (its 202, remembered
             by lib/sweep.ts). The key stays until the ledger shows the merge or the sweep's hash
             succeeded, the only evidence the money left; a sweep that can no longer land leaves the
             money here, so it is swept again below; anything else waits for a later visit. */
          const pending = pendingSweep(other.address);
          if (pending) {
            const outcome = await settlePendingSweep(other.address, pending);
            if (outcome === "landed") {
              forgetPendingSweep(other.address);
              claimGatheredInto(other.address, home);
              await removeAccount(other.address);
              sweptAny = true;
              continue;
            }
            if (outcome !== "failed") continue;
            forgetPendingSweep(other.address);
          }
          // Drive off the USDC BALANCE: the frozen /c/[id] route already claimed the
          // incoming CB into the throwaway, so the money sits as plain USDC (no open
          // CB) — the production bug case, and the only shape this sweep completes.
          // Sweep that balance home with the claim-less 3-op path.
          const bal = await loadBalance(other.address);
          const issuer = bal?.issuer;
          const amount = bal?.usd ?? "0";
          if (!issuer || Number.parseFloat(amount) <= 0) continue; // empty husk → leave it
          // An OPEN incoming CB is NOT handled, whatever the 4-op path below looks like. A
          // throwaway holding only the CB never gets here — the balance guard above drops it —
          // and one holding both pays `amount`, which is the balance BEFORE the claim, so the
          // claimed dollars stay behind and changeTrust(0) rejects the residue: the sweep fails
          // on every load. Doing it properly means the amount covering every CB claimed AND the
          // sweep claiming all of them, because accountMerge closes the account that any CB left
          // behind is claimable from. Until then the money is safe and simply unswept — the
          // balance keeps counting in the total above, and the CB waits for the sender's 7-day
          // reclaim. No screen surfaces a CB held against a throwaway.
          const cbs = await loadIncomingClaims(other.address, issuer);
          const balanceId = cbs[0]?.balanceId;
          const seed = await unlockPhase1(other.address);
          try {
            // The sweep wipes its own COPY of the seed on success; ours stays intact
            // and is wiped below.
            await sweepIntoHome({
              sponsorUrl: sponsorUrl(),
              throwawaySeed: seed.slice(),
              homePublicKey: home,
              amount,
              ...(balanceId ? { balanceId } : {}),
            });
            sweptAny = true;
          } finally {
            seed.fill(0);
          }
          // The accountMerge in the sweep closed the throwaway on-chain → drop its
          // record too. removeAccount refuses to touch home, so this is safe. A sweep that came back
          // undecided threw before this line, so its key is kept (see the pending check above).
          claimGatheredInto(other.address, home);
          await removeAccount(other.address);
        } catch (e) {
          if (process.env.NODE_ENV !== "production") {
             
            console.warn("[home] consolidation skipped an account (money is still safe):", (e as Error).message);
          }
        }
      }
      if (!cancelled) {
        if (sweptAny) {
          await refreshWallet(); // drop the removed accounts from the wallet's list
          await reload(); // re-sum the total now that everything is in home
        }
        setConsolidating(false);
      }
    })();

    return () => {
      cancelled = true;
    };
    // reload/refreshWallet are stable-enough deps; keyed on the account set so it
    // re-runs after a sweep removes an account (and settles when none remain).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, accounts]);

  if (status === "loading") {
    return <p className="py-10 text-center text-ink-soft">Loading…</p>;
  }

  // No local account yet: an honest empty with the waving messenger, ONE way in (/start opens an
  // account here or brings one back from another phone), and the one thing a person with no money
  // can also do from here: ask for some. It used to offer four links; a first-timer who deep-linked
  // here needs one path into the product, not a menu.
  if (!account) {
    const empty = (
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <Mascot pose="wave" size="md" />
        <h1 className="text-xl font-bold text-ink">No money here yet</h1>
        <p className="max-w-xs text-ink-soft">
          When someone sends you money with a link, you claim it and it shows up here.
        </p>
        <Link
          href="/start"
          className="mt-2 flex h-12 items-center justify-center rounded-full bg-money px-6 text-sm font-semibold text-primary-foreground"
        >
          Get started
        </Link>
        <Link href="/request" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          {copy.claim.ctaRequest}
        </Link>
      </div>
    );
    /* A practice claim can land while no account could be opened for it: the money is then in an
       account this device keeps for the link, and there is no home to gather it into. Saying "No
       money here yet" to that person is false (lib/claimed-money.ts). */
    const kept = accounts.filter((a) => a.kind !== "user").map((a) => a.address);
    if (kept.length === 0 || activeNetwork().isMainnet) return empty;
    return <ClaimedMoney addresses={kept}>{empty}</ClaimedMoney>;
  }

  async function collect(balanceId: string) {
    setCollectError("");
    setCollectingId(balanceId);
    try {
      let signer;
      try {
        signer = await getSigner();
      } catch (e) {
        /* An account with no password has nothing to unlock, and /unlock turns it straight back to
           here — a loop with no errand named anywhere in it. The errand has one name everywhere,
           "set a password", and one destination, /account — except here, where it is finished
           without leaving the money: LockMoneyCard renders below for exactly this account. A
           different place therefore gets different words, naming that card by its own heading, so
           the sentence can never be read as the trip to /account the other screens offer. */
        /* Real money with the pilot retired and no backup yet (lib/wallet.tsx getSigner). The card
           below carries the same heading and does both steps in one, on this screen. */
        if (isNeedsBackup(e)) {
          setCollectError(
            'Lock this account and back it up, then collect this. The "Lock this money to you" card below does both.',
          );
          return;
        }
        if (isNeedsPassword(e)) {
          setCollectError(
            "Set a password to finish setting up, then collect this. The “Lock this money to you” card below does it.",
          );
          return;
        }
        router.push("/unlock?next=/home");
        return;
      }
      await collectIncoming({ sponsorUrl: sponsorUrl(), signer, balanceId });
      await reload();
    } catch (e) {
      /* The sponsor's 202 (lib/claim.ts): asked, not yet confirmed. Neither "collected" nor a
         failure; the list drops the row once the ledger has it, and asking again is safe. */
      if (isUnconfirmedSubmit(e)) {
        setCollectError(copy.errors.collectUnconfirmed);
        await reload().catch(() => undefined);
        return;
      }
      // Terminal vs. transient, by re-reading whether the balance still exists —
      // never leak a Horizon result code (vocabulary law). Gone = already collected
      // or reclaimed → say so calmly + refresh so the stale item disappears.
      try {
        if ((await loadLinkStatus(balanceId)) === "settled") {
          setCollectError(copy.errors.collectGone);
          await reload();
        } else {
          setCollectError(copy.errors.generic);
        }
      } catch {
        setCollectError(copy.errors.generic);
      }
    } finally {
      setCollectingId(null);
    }
  }

  /** The read, again, at the person's request: from the headline or from the activity list. */
  function retryRead() {
    setLoadingData(true);
    void reload().finally(() => setLoadingData(false));
  }

  return (
    <div className="flex flex-col gap-5">
      <BalanceHeader
        headline={balanceHeadline({ usd, failed: balanceFailed, reading: loadingData })}
        rate={rate}
        phase={account.phase}
        onRetry={retryRead}
      />

      {/* Silent consolidation — an honest one-liner while incoming money from other
          links is being merged into this one balance. Never an error surface; if a
          sweep can't complete, the money simply stays counted in the total above. */}
      {consolidating && (
        <p className="text-center text-sm text-ink-soft">Bringing your money together…</p>
      )}

      {/* Money waiting to be collected — a paid request, or any transfer straight
          to this account. Renders only when real money is actually waiting. */}
      {waiting.length > 0 && (
        <MoneyCard className="p-5">
          <p className="font-semibold text-ink">{copy.waiting.title}</p>
          <div className="mt-2 flex flex-col gap-3">
            {waiting.map((w) => (
              <div key={w.balanceId} className="flex items-center justify-between gap-3">
                <p className="text-sm text-ink-soft">{copy.waiting.row(formatUsd(w.usd))}</p>
                <div className="shrink-0">
                  {/* One collect at a time: two in flight would build on the same
                      account sequence number and the second always fails. */}
                  <PrimaryButton
                    loading={collectingId === w.balanceId}
                    disabled={collectingId !== null && collectingId !== w.balanceId}
                    loadingLabel={copy.waiting.collecting}
                    onClick={() => collect(w.balanceId)}
                  >
                    {copy.waiting.collect}
                  </PrimaryButton>
                </div>
              </div>
            ))}
          </div>
          {collectError && (
            <p className="mt-2 text-sm text-danger">
              {collectError}{" "}
              <FeedbackDialog trigger={copy.feedback.somethingWrong} triggerClassName="fb-trigger-inline" defaultCategory="money" />
            </p>
          )}
        </MoneyCard>
      )}

      {/* Primary actions — a soft-3D icon tile each (the brand icon set, in the screens it was drawn
          for). Every tile goes to a surface that exists; no mock actions. */}
      <nav className="app-actions" style={event ? { gridTemplateColumns: "repeat(4, 1fr)" } : undefined}>
        {(event ? EVENT_ACTIONS : ACTIONS).map((a) => (
          <Link key={a.href} href={a.href} className="app-action">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={a.icon} alt="" width={46} height={46} />
            <span>{a.label}</span>
          </Link>
        ))}
      </nav>

      {/* The one pointer to /welcome, and only for a device that has never seen it and has no name
          yet. It sits BELOW the balance and the money verbs on purpose: nothing about setting up
          may come before the money, which is the entire product. Dismissible, and silent for
          everybody else — see components/brand/WelcomeNudge.tsx. */}
      {!event && <WelcomeNudge />}

      {/* Split: a request-money composition (one link per person). A quiet entry, not a big tile.
          In event mode it is one of the four big verbs above instead. */}
      {!event && (
      <Link
        href="/split"
        className="flex items-center gap-3 rounded-[16px] border border-line bg-surface px-4 py-3 transition-colors hover:border-money/40"
      >
        <span className="grid size-9 place-items-center rounded-full bg-secondary text-money">
          <Split className="size-4" />
        </span>
        <span className="flex-1 text-sm font-semibold text-ink">Split a bill</span>
        <span className="text-ink-soft">→</span>
      </Link>
      )}

      {/* ON REAL MONEY THE LOCK IS THE SECURE STEP. LockMoneyCard sets a password and writes no
          backup, and with the pilot retired that left an account the app called ready while its
          only key lived on this phone. On real money this card does both in one step (the same
          RecoveryFlow /pilot uses), for a Phase-1 account and for a locked one with no backup yet
          (lib/pilot-access.ts backupBlocksRealMoney). Practice money keeps the one-field lock. */}
      {network === "public" &&
      (account.phase === 1 ||
        backupBlocksRealMoney({ onMainnet: true, pilotState, pilotKnown, backedUp: hasBackup(account.address) })) ? (
        <MoneyCard className="p-5">
          <p className="font-semibold text-ink">{copy.lock.title}</p>
          <p className="mt-1 text-sm text-ink-soft">
            Real money needs a password and a backup. This one step does both, so a new phone can bring
            it back with your email and password.
          </p>
          <div className="mt-4">
            <RecoveryFlow mode="secure" />
          </div>
        </MoneyCard>
      ) : (
        account.phase === 1 && <LockMoneyCard />
      )}

      {/* Activity — the most recent few; the full history lives on /activity. */}
      <section>
        <div className="mb-1 flex items-baseline justify-between">
          <h2 className="text-sm font-semibold text-ink-soft">Activity</h2>
          {activity.length > 0 && (
            <Link href="/activity" className="text-xs font-semibold text-money underline-offset-2 hover:underline">
              See all
            </Link>
          )}
        </div>
        {loadingData && activity.length === 0 ? (
          <p className="py-6 text-center text-sm text-ink-soft">Loading…</p>
        ) : activityFailed && activity.length === 0 ? (
          /* A list that could not be read is not an empty list. */
          <p className="py-6 text-center text-sm text-ink-soft">
            We couldn&apos;t read your activity just now.{" "}
            <button type="button" onClick={retryRead} className="font-semibold text-money underline-offset-2 hover:underline">
              Try again
            </button>
          </p>
        ) : activity.length === 0 ? (
          /* An empty state is one of the messenger's beats: the first link is the thing to do. */
          <div className="flex flex-col items-center gap-2 py-4 text-center">
            <Mascot pose="messenger" size="sm" />
            <p className="text-sm text-ink-soft">No activity yet. Send your first link.</p>
          </div>
        ) : (
          <div className="rounded-[20px] border border-line bg-surface px-4">
            {activity.slice(0, 5).map((a) => (
              <ActivityRow key={a.id} direction={a.direction} usd={a.usd} at={a.at} cameBack={a.cameBack} />
            ))}
          </div>
        )}
      </section>

      {/* Cash-out — the first leg is now a real step (/send-out), so this card carries
          actions instead of a "coming soon" note. Lumenia still never converts to lira;
          that stays a licensed exchange's job, which the copy keeps saying. Reachable
          from here as well as /account: someone looking at their balance and wanting
          cash shouldn't have to find a settings screen first. */}
      <MoneyCard className="p-5">
        <p className="font-semibold text-ink">{copy.cashOut.title}</p>
        <p className="mt-1 text-sm text-ink-soft">{copy.cashOut.liveRow}</p>
        <div className="mt-3 flex flex-wrap gap-2">
          {/* Inbound sits beside outbound rather than in the action tiles above: on the test
              network an exchange deposit cannot arrive, and a hero tile would promise more than
              the product can do. It becomes a tile on the mainnet cut. */}
          <Link
            href="/add-money"
            className="inline-flex h-10 items-center rounded-full border border-money px-4 text-sm font-medium text-money"
          >
            {copy.receive.title}
          </Link>
          <Link
            href="/send-out"
            className="inline-flex h-10 items-center rounded-full border border-line px-4 text-sm font-medium text-ink"
          >
            {copy.cashOut.sendOutCta}
          </Link>
          <Link
            href="/cash-out"
            onClick={() => account && void sendEvent("cashout_guide_opened", account.address, account.address)}
            className="inline-flex h-10 items-center rounded-full border border-line px-4 text-sm font-medium text-ink"
          >
            {copy.cashOut.guideCta}
          </Link>
        </div>
      </MoneyCard>
    </div>
  );
}
