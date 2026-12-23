"use client";

/**
 * DisconnectButton — remove this device's keys, so someone can hand the phone on, use a different
 * account, or stop practising and start fresh.
 *
 * The reason this is not a plain "sign out": everywhere else that phrase is reversible, because
 * the account lives on a server and a password brings it back. Here the keys ARE the account. With a
 * backup the server confirmed is tied to the account, the promise holds: email and password, or
 * Face ID, restore it. Without one this device may hold the only copy, and pressing this ends access
 * to that money permanently. Same button, two completely different consequences, so it types
 * differently: one confirmation when every account here is confirmed backed up, a typed word
 * otherwise.
 *
 * IT REMOVES EVERY ACCOUNT. clearKeystore wipes the whole keystore, and the confirmation used to look
 * at the active account alone: a second account that was never backed up, or money from a claimed
 * link still on its way into the active account, went with it after one tap. The rule is now one
 * pure function over all of them (lib/leave-device.ts disconnectTier), and the active account's
 * backup is re-checked against the server when it can sign without asking (a "not mine" answer
 * forces the typed tier). What "all of them" is comes from the keystore, and is read again at the last
 * press: this screen may have been open since before another tab claimed a link.
 *
 * A BACKUP IS NOT THE WHOLE STORY. It brings the account back, not the list of money links sent from
 * this browser: that list lives only here (localStorage `lumenia.sent`, per network), and it is the
 * only way the website finds a link to take back. Removing the account leaves the list where it is,
 * so the way back to an unclaimed link is this account, on this browser. When there are links, the
 * sheet says so before anything is removed. An escrow that sends unclaimed links home (LumenDrop
 * 0.4.0) needs neither: the money comes back to the account, wherever it is open. The sheet says that
 * only when the escrow of every network this browser sent links on has said it does.
 *
 * THE LINKS THEMSELVES GO (lib/sent-links.ts forgetAllLinks). A link is cash to whoever opens it, and
 * leaving used to hand every unclaimed one to the next person who opened /sent here (review P1-5).
 * The list that stays holds no key. The sheet says this too, for the link nobody has been sent yet.
 *
 * WHAT ELSE GOES: the claim screen's attempted latches (lib/claim-latch.ts forgetAttemptedClaims). A
 * latch names the account a claim was asked into; with the keystore gone that account's key is gone
 * too, and the one thing a stale attempted latch could still do is resume a claim into it (review
 * P0-8). The latches that record money LANDING stay, so a reopened link says where it went rather
 * than paying a second share.
 */
import { useState } from "react";
import { clearKeystore, listAccounts } from "../../lib/keystore";
import { claimsUnderWay, forgetAttemptedClaims } from "../../lib/claim-latch";
import { forgetAllLinks } from "../../lib/sent-links";
import { useWallet } from "../../lib/wallet";
import { backupRecords, forgetAllBackupRecords, markBackedUp } from "../../lib/backup-record";
import { checkMine } from "../../lib/recovery-client";
import { stillAgreed, whatLeavingTakes, type Leaving } from "../../lib/leave-device";
import { shortAddress } from "../../lib/account-label";
import { mainnetConfig, testnetConfig, type NetworkId } from "../../lib/network";
import { escrowSendsLinksHome, holdDollarsAnywhere } from "../../lib/on-demand";
import type { ReturnSupport } from "../../lib/lumendrop";

const CONFIRM_WORD = "REMOVE";

/** The networks this browser holds money links of, sent from it. Blocked storage reads as none. */
function networksWithLinks(): NetworkId[] {
  return (["testnet", "public"] as const).filter((net) => {
    try {
      const all = JSON.parse(localStorage.getItem(`lumenia.sent.${net}`) ?? "{}") as Record<string, { balanceId?: unknown }>;
      return Object.values(all).some((r) => typeof r?.balanceId === "string" && /^[0-9a-f]{64}$/i.test(r.balanceId));
    } catch {
      return false; // unreadable: nothing to warn about from here
    }
  });
}

/**
 * Does the escrow of EVERY one of these networks send what nobody claims home by itself? One "no" makes it a
 * no; an escrow that could not be asked makes it "unknown", which says neither.
 */
async function allSendLinksHome(nets: NetworkId[]): Promise<ReturnSupport> {
  const answers = await Promise.all(
    nets.map((id) => {
      const net = id === "public" ? mainnetConfig() : testnetConfig();
      return net ? escrowSendsLinksHome(net).catch(() => "unknown" as const) : ("unknown" as const);
    }),
  );
  return answers.includes("no") ? "no" : answers.includes("unknown") ? "unknown" : "yes";
}

export function DisconnectButton() {
  const { account, accounts, getSigner } = useWallet();
  const [arming, setArming] = useState(false);
  const [checking, setChecking] = useState(false);
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [hasLinks, setHasLinks] = useState(false);
  /** Whether what nobody claims comes back to this account by itself, on every network this browser sent links on. */
  const [linksComeHome, setLinksComeHome] = useState<ReturnSupport>("unknown");
  /** What the sheet is asking about; null until it has been read. */
  const [leaving, setLeaving] = useState<Leaving | null>(null);
  /** The active account, when the server has just said that its backup is not this account's. */
  const [notMine, setNotMine] = useState<string[]>([]);
  /** The last press found something else here than the sheet had asked about: nothing was removed. */
  const [changed, setChanged] = useState(false);

  const many = (leaving?.userAccounts ?? accounts.filter((a) => a.kind === "user")).length > 1;
  const tier = leaving?.tier ?? "typed";
  const canGo = tier === "one-tap" || typed.trim().toUpperCase() === CONFIRM_WORD;

  const look = (untied: string[]): Promise<Leaving> =>
    whatLeavingTakes({ accounts: listAccounts, holdDollars: holdDollarsAnywhere, underWay: claimsUnderWay, records: backupRecords, notMine: untied });

  /** Re-check the active account's backup, then decide the tier from what is in the keystore now. */
  async function arm(): Promise<void> {
    const nets = networksWithLinks();
    setHasLinks(nets.length > 0);
    if (nets.length > 0) void allSendLinksHome(nets).then(setLinksComeHome);
    setArming(true);
    setChecking(true);
    setChanged(false);
    try {
      const untied: string[] = [];
      const record = account ? backupRecords()[account.address] : undefined;
      if (account && record?.email) {
        // Only when it can sign without asking: a locked account keeps what is recorded.
        const signer = await getSigner({ movesMoney: false }).catch(() => null);
        if (signer) {
          const answer = await checkMine(record.email, signer);
          if (answer === "not-mine") {
            untied.push(account.address);
            markBackedUp(account.address, record.email, false);
          } else if (answer === "mine") {
            markBackedUp(account.address, record.email, true);
          }
        }
      }
      setNotMine(untied);
      setLeaving(await look(untied));
    } finally {
      setChecking(false);
    }
  }

  async function run(): Promise<void> {
    if (!leaving) return;
    setBusy(true);
    const now = await look(notMine);
    if (!stillAgreed(leaving, now)) {
      setLeaving(now);
      setTyped("");
      setChanged(true);
      setBusy(false);
      return;
    }
    try {
      await clearKeystore();
      // The keys are gone, so a claim this browser asked for and never saw answered must not be
      // resumed into the account it named (see the header).
      forgetAttemptedClaims();
      // Every link sent from here, key included: cash to the next person who opens this browser.
      await forgetAllLinks();
      // The email each account was backed up with goes with the accounts (see /privacy).
      forgetAllBackupRecords();
    } finally {
      // Full reload rather than a client navigation: every module holding an unlocked seed or a
      // cached account in memory has to be torn down, and a soft route change would leave them.
      window.location.href = "/";
    }
  }

  const label = many ? "Remove every account from this browser" : "Remove this account from this browser";

  if (!arming) {
    return (
      <button
        type="button"
        onClick={() => void arm()}
        className="mt-3 rounded-[14px] border border-line px-3 py-2 text-sm font-medium text-ink transition-colors hover:bg-muted"
      >
        {label}
      </button>
    );
  }

  if (checking) {
    return <p className="mt-3 text-sm text-ink-soft">Checking your backups...</p>;
  }

  return (
    <div className="mt-3 flex flex-col gap-2">
      {changed && (
        <p className="text-sm font-medium text-ink" role="status">
          Something changed here while this was open, so nothing has been removed yet. Please read it again.
        </p>
      )}
      {hasLinks && (
        <p className="text-sm text-ink-soft">
          {linksComeHome === "yes"
            ? "The list of links you sent stays on this browser. What nobody claims in time comes back to this account by itself, on whichever phone you open it."
            : linksComeHome === "no"
              ? "Links you sent from this browser can only be taken back from this browser. If any are still unclaimed, bring this account back here, not on another phone, to take them back."
              : "What nobody claims may come back to this account by itself. What does not can only be taken back from this browser, so if any of your links are still unclaimed, bring this account back here, not on another phone."}{" "}
          This browser will not show the links themselves again, so first copy any you still have to share.
        </p>
      )}
      {tier === "one-tap" ? (
        <p className="text-sm text-ink-soft">
          {many
            ? "Every account here is backed up, so each comes back with its own email and password. Remove them all from this browser?"
            : "You have a backup, so your account comes back with your email and password. Remove it here?"}
        </p>
      ) : (
        <>
          <p className="text-sm text-danger">
            {many
              ? "This removes every account on this browser. Any without a confirmed backup is gone for good, and nobody, including us, can undo it."
              : "This account has no confirmed backup. Removing it here ends your access to its money for good, and nobody, including us, can undo it."}
          </p>
          {leaving !== null && leaving.unconfirmed.length > 0 && (
            <ul className="text-sm text-ink-soft">
              {leaving.unconfirmed.map((a) => (
                <li key={a} className="font-mono text-xs">
                  {shortAddress(a)}: no confirmed backup
                </li>
              ))}
            </ul>
          )}
          {leaving?.claimMoney && (
            <p className="text-sm text-ink-soft">Money from a link you claimed is still on its way into your account here.</p>
          )}
          <label className="text-sm text-ink-soft">
            Type {CONFIRM_WORD} to confirm
            <input
              value={typed}
              onChange={(e) => setTyped(e.target.value)}
              autoCapitalize="characters"
              autoCorrect="off"
              spellCheck={false}
              className="mt-1 w-full rounded-[14px] border border-line bg-surface px-3 py-3 text-ink outline-none"
            />
          </label>
        </>
      )}
      <div className="flex gap-2">
        <button
          type="button"
          disabled={!canGo || busy}
          onClick={run}
          className="rounded-[14px] border border-danger px-3 py-2 text-sm font-medium text-danger transition-opacity disabled:opacity-40"
        >
          {busy ? "Removing..." : many ? "Remove them all" : "Remove it"}
        </button>
        <button
          type="button"
          onClick={() => {
            setArming(false);
            setTyped("");
          }}
          className="rounded-[14px] px-3 py-2 text-sm text-ink-soft"
        >
          Keep it
        </button>
      </div>
    </div>
  );
}
