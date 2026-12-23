"use client";

/**
 * /sent/[id] — the sender's confirmation + link status (FRONTEND_PLAN §1). Status
 * comes straight from the ledger (Horizon read on the claimable-balance id) — there
 * is no DB. "Copy link again" is served ONLY from the sender's own localStorage: the
 * server never saw the #fragment and must not pretend it can resend the link.
 */
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { loadLinkStatus, loadPool, loadV2LinkState } from "../../../../lib/on-demand";
import { askFrom, recallLink, shownStatus, type SentPhase } from "../../../../lib/sent-links";
import { payStatus } from "../../../../lib/open-send";
import { confirmSend } from "../../../../lib/refused-sends";
import type { SignedFacts } from "../../../../lib/unconfirmed";
import { formatUsd } from "../../../../lib/money";
import { copy as uiCopy } from "../../../../lib/copy";
import { cameBackWords, settledWords } from "../../../../lib/taken-back";
import { netKey } from "../../../../lib/scoped-store";
import type { PoolState } from "../../../../lib/lumendrop";
import { explorerTx } from "../../../../lib/network";
import { useLinkWayHome } from "../../../../lib/use-link-way-home";
import { useWallet } from "../../../../lib/wallet";
import { StatusPill } from "../../../../components/brand/StatusPill";
import { MoneyCard } from "../../../../components/brand/MoneyCard";

interface SentRecord {
  balanceId: string;
  /** false for a pay-to-address send — there is no bearer link to re-copy. */
  hasLink?: boolean;
  amount: string;
  from: string;
  /** the account that paid: the escrow is asked from it (lib/sent-links.ts askFrom). */
  fromAddress?: string;
  at: string;
  /** who was paid, when this send answered a request straight to their account. */
  toName?: string;
  /**
   * How many equal shares this link holds, present only on a GROUP link (/group), where `amount`
   * is the whole pot. It is what makes every later read ask `get_pool`: a pool has no `get_drop`
   * record at all, so without it the link reads as settled the instant it is created.
   */
  slots?: number;
  /**
   * Set by /notifications when the sender took the money back on THIS device (lib/taken-back.ts):
   * a group link's leftover, or the whole of a one-to-one send. The ledger alone cannot tell a
   * take-back from a claim, so this mark is what licenses "You took back" below.
   */
  tookBackUsd?: string;
  /** "submitted": handed to the sponsor and not yet seen in the escrow; "confirmed" or absent: it is there (lib/sent-links.ts). */
  phase?: SentPhase;
  /** Submitted only: what this device signed. */
  signed?: SignedFacts;
  /** Unix seconds the link stops paying out (lib/sent-links.ts); the date "comes back by itself" names. */
  expiry?: number;
}

/**
 * A group link's closing time in this phone's own words. Deliberately a local copy of the one on
 * /group rather than a shared export: it only ever runs client-side, after the record has loaded,
 * and the two screens are free to word their deadline differently without dragging a lib file
 * (and its self-test) into a screen change.
 */
function closingLabel(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * The transaction that sent a link home (LumenDrop 0.4.0), shown the way /add-money/convert shows
 * its conversion: what it is, then the hash, opening the network's explorer.
 */
function ReturnTransaction({ hash }: { hash: string }) {
  return (
    <div className="mt-3">
      <p className="text-sm text-ink">The return, on the ledger</p>
      <a href={explorerTx(hash)} target="_blank" rel="noreferrer" className="mt-1 block break-all font-mono text-xs text-money">
        {hash}
      </a>
    </div>
  );
}

function loadSent(id: string): SentRecord | null {
  try {
    const all = JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as Record<string, SentRecord>;
    return all[id] ?? null;
  } catch {
    return null;
  }
}

export default function SentPage() {
  const { status, account } = useWallet();
  const params = useParams<{ id: string }>();
  const id = params.id;
  const [rec, setRec] = useState<SentRecord | null | undefined>(undefined);
  // "unknown" is a read that FAILED; "no-account" is a read that was never possible on this
  // device. Same non-claim about the money, different truth to tell — and neither may ever fall
  // through to the settled branch below.
  const [linkStatus, setLinkStatus] = useState<"pending" | "settled" | "loading" | "unknown" | "no-account" | "unconfirmed">("loading");
  const [copied, setCopied] = useState(false);
  // The link is decrypted on demand from the device-key store, not read out of localStorage.
  const [link, setLink] = useState<string | null>(null);
  /** A group link's pot, as the escrow has it. Null until a read lands, and never guessed at. */
  const [pool, setPool] = useState<PoolState | null>(null);
  /** The escrow a one-to-one link was found in (undefined once none holds it). */
  const [holder, setHolder] = useState<string | undefined>(undefined);

  /* What this screen may say about the link's way home (LumenDrop 0.4.0): a receipt, a date, or on
     its way. Called before any early return, like every hook; it promises nothing until a read has
     landed and the escrow holding the link has said it sends links home (lib/use-link-way-home.ts). */
  const isPot = typeof rec?.slots === "number";
  const home = useLinkWayHome({
    linkHex: rec?.balanceId ?? "",
    group: isPot,
    expiry: isPot ? (pool?.expiry ?? rec?.expiry) : rec?.expiry,
    held: isPot
      ? pool === null
        ? null
        : pool.status === "open" || pool.status === "expired"
      : linkStatus === "pending"
        ? true
        : linkStatus === "settled"
          ? false
          : null,
    holder: isPot ? pool?.contract : holder,
  });

  useEffect(() => {
    const r = loadSent(id);
    setRec(r);
    if (!r) return;
    if (status !== "ready") return; // the wallet is still resolving; nothing is settled yet
    // The stored link is device-local — recallable whether or not this device still carries an
    // account, which is why it no longer sits behind one.
    if (r.hasLink) void recallLink(id).then(setLink);
    // Which reader depends on which KIND of link this is, and the id shape is the tell: a classic
    // Claimable Balance id is 72 hex and lives on Horizon; a v2 escrow drop id is the 64-hex link
    // pubkey and lives in the Soroban contract. Asking Horizon about a 64-hex id 400s rather than
    // 404s, so this used to throw on EVERY v2 send and the catch below reported "pending" — every
    // link a sender made read "Still waiting to be claimed" forever, including after it was paid.
    const isV2 = /^[0-9a-f]{64}$/i.test(r.balanceId);
    // Only the contract read needs an account to simulate from; Horizon answers on its own. The
    // whole read used to sit behind `account`, so a device carrying none sat on "Checking…" with
    // nothing on the way that could ever finish it.
    if (isV2 && !account) {
      setLinkStatus("no-account");
      return;
    }
    /* A GROUP link is a Pool, and a Pool has no `get_drop` record at all, so the flag is what
       stops the reader asking the wrong view, finding nothing, and reporting money that is still
       on the link as received. The local record is the only place the share count lives. */
    const group = typeof r.slots === "number";
    const ask = async () => {
      // A payment to a person not seen settled: asked about by what was signed (lib/open-send.ts says why).
      if (!isV2 && r.phase === "submitted" && r.signed) return payStatus({ balanceId: r.balanceId, signed: r.signed });
      if (!isV2 || !account) return shownStatus(r, await loadLinkStatus(r.balanceId));
      const state = await loadV2LinkState(r.balanceId, askFrom(r, account.address), { group });
      setHolder(state.contract);
      // A record the sponsor never confirmed reads an empty escrow as "not confirmed yet", never as
      // settled; a drop that is there proves the deposit landed, so the record is confirmed here too.
      return shownStatus(r, state.status);
    };
    void ask()
      .then((shown) => {
        if (shown.landed) confirmSend(id);
        setLinkStatus(shown.status);
      })
      .catch(() => setLinkStatus("unknown"));
    // The counts come from the escrow itself, never from the local record: how many shares went is
    // the one thing this device cannot know on its own.
    if (isV2 && account && group) {
      void loadPool(r.balanceId, { sourceAccount: askFrom(r, account.address) })
        .then(setPool)
        .catch(() => {
          /* a read we could not finish shows no count at all, rather than a stale one */
        });
    }
  }, [id, account, status]);

  if (rec === undefined) return <p className="py-10 text-center text-ink-soft">Loading…</p>;

  if (!rec) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-xl font-bold text-ink">Link not found on this device</h1>
        <p className="mt-2 text-ink-soft">
          We only keep your links on the phone you sent them from. They are never stored on a server.
        </p>
        <div className="mt-4 flex flex-col items-center gap-2">
          <Link href="/home" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
            Back to my money
          </Link>
          <Link href="/send" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
            Send a new link
          </Link>
        </div>
      </div>
    );
  }

  async function copyAgain() {
    if (!link) return;
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  }

  /* A GROUP LINK IS ITS OWN SCREEN. The same record means different things: `amount` is the pot
     rather than one payment, "claimed" is a count rather than a flag, and the closing time is the
     only moment the leftover can come back. Every figure below comes from `get_pool`; none of them
     is derived from the pot minus what is left, because the deployed Pool struct carries no pot to
     derive from and `reclaim_pool` marks every slot claimed as it closes. */
  if (typeof rec.slots === "number") {
    const unread = linkStatus === "unknown" || linkStatus === "no-account";
    // Said only with this device's receipt of the return: the ledger reads a returned pot and a
    // taken-back one the same way.
    const potCameBack = home.kind === "came-back" ? cameBackWords(closingLabel(home.receipt.at), true) : null;
    return (
      <div className="flex flex-col gap-4 py-4">
        <header className="text-center">
          <p className="text-sm text-ink-soft">You put in</p>
          <p className="text-4xl font-bold tabular-nums text-ink">{formatUsd(rec.amount)}</p>
          {pool && (
            <p className="mt-1 text-sm text-ink-soft">
              {pool.slots} shares of {formatUsd(pool.perShare)}
            </p>
          )}
        </header>

        <div className="flex justify-center">
          {potCameBack ? (
            <StatusPill status={potCameBack.pill.status} label={potCameBack.pill.label} />
          ) : pool === null ? (
            <StatusPill
              status="waiting"
              label={
                linkStatus === "loading"
                  ? "Checking…"
                  : linkStatus === "no-account"
                    ? "Can't check on this device"
                    : "Couldn't check just now"
              }
            />
          ) : pool.status === "open" ? (
            <StatusPill status="waiting" label="Open for shares" />
          ) : pool.status === "full" ? (
            <StatusPill status="received" label="Every share taken" />
          ) : pool.status === "expired" ? (
            <StatusPill
              status="waiting"
              label={home.kind === "on-its-way" ? "Closed, on its way back" : "Closed, money to take back"}
            />
          ) : (
            <StatusPill status="returned" label="Closed" />
          )}
        </div>

        <MoneyCard className="p-5">
          {potCameBack && home.kind === "came-back" ? (
            <>
              <p className="text-sm text-ink">{potCameBack.body}</p>
              <ReturnTransaction hash={home.receipt.hash} />
            </>
          ) : pool === null ? (
            <p className="text-sm text-ink-soft">
              {linkStatus === "no-account"
                ? "We can't check this one on this device: that check runs from your account, and there isn't one on this phone right now. It doesn't change the money. Whatever nobody takes is still yours to take back once the link closes."
                : unread
                  ? "We couldn't read this link just now. That's about the connection, not your money, and nothing about it has changed. Open this again in a moment."
                  : "Checking the link…"}
            </p>
          ) : pool.status === "open" ? (
            <p className="text-sm text-ink">
              {pool.taken} of {pool.slots} taken. {formatUsd(pool.remaining)} still on the link. It
              closes at {closingLabel(pool.expiry)}.{" "}
              {home.kind === "comes-back"
                ? uiCopy.link.groupComesBack
                : "Whatever nobody takes is yours to take back then, from this browser, if it has not come back by itself."}
            </p>
          ) : pool.status === "full" ? (
            <p className="text-sm text-ink">
              All {pool.slots} shares have been taken. Nothing is left on this link.
            </p>
          ) : pool.status === "expired" ? (
            <p className="text-sm text-ink">
              {pool.taken} of {pool.slots} taken. It closed at {closingLabel(pool.expiry)} and{" "}
              {formatUsd(pool.remaining)} is still on it.{" "}
              {home.kind === "on-its-way" ? uiCopy.link.groupOnItsWayBack : "That part is yours to take back."}
            </p>
          ) : rec.tookBackUsd ? (
            /* Said only on the phone that did it. A closed pool reads with every slot claimed
               whether the shares went to people or the leftover went home, so the ledger alone
               cannot tell these apart, this device can, because it made the take-back. */
            <p className="text-sm text-ink">
              You took back {formatUsd(rec.tookBackUsd)}. The link is closed.
            </p>
          ) : (
            <p className="text-sm text-ink">
              This link is closed. Nothing more can be taken from it, and nothing more can come back.
            </p>
          )}

          {/* Sharing again only while there is still a share to take. */}
          {link && pool?.status === "open" && (
            <button
              onClick={copyAgain}
              className="mt-3 h-11 w-full rounded-full border border-line text-sm font-medium text-ink"
            >
              {copied ? "Copied" : "Copy the link again"}
            </button>
          )}
          {pool?.status === "expired" && !potCameBack && (
            <Link
              href="/notifications"
              className="mt-3 block text-sm font-semibold text-money underline-offset-2 hover:underline"
            >
              Take back what&apos;s left →
            </Link>
          )}
        </MoneyCard>

        <p className="text-xs text-ink-soft">
          What the ledger holds this link to: at most {rec.slots} shares, exactly the same amount
          each, only to an address the link signs for, and nothing after it closes. It counts
          addresses, not people.
        </p>
      </div>
    );
  }

  /* The words for a send whose money is no longer held, chosen from the local record alone. */
  const settled = settledWords(rec);
  // A return this device holds the transaction of outranks every other word (lib/taken-back.ts).
  const cameBack = home.kind === "came-back" ? cameBackWords(closingLabel(home.receipt.at)) : null;

  return (
    <div className="flex flex-col gap-4 py-4">
      <header className="text-center">
        <p className="text-sm text-ink-soft">{rec.toName ? `You paid ${rec.toName}` : "You sent"}</p>
        <p className="text-4xl font-bold tabular-nums text-ink">{formatUsd(rec.amount)}</p>
      </header>

      <div className="flex justify-center">
        {cameBack ? (
          <StatusPill status={cameBack.pill.status} label={cameBack.pill.label} />
        ) : linkStatus === "loading" ? (
          <StatusPill status="waiting" label="Checking…" />
        ) : linkStatus === "pending" ? (
          <StatusPill status="waiting" label={home.kind === "on-its-way" ? "On its way back" : undefined} />
        ) : linkStatus === "unconfirmed" ? (
          <StatusPill status="waiting" label="Not confirmed yet" />
        ) : linkStatus === "unknown" || linkStatus === "no-account" ? (
          // A read that did not complete is not evidence of anything. Both readers return
          // "unknown" so an outage can never be mistaken for settlement; this branch is what
          // keeps that promise, and its absence told senders their unclaimed link was paid.
          <StatusPill
            status="waiting"
            label={linkStatus === "no-account" ? "Can't check on this device" : "Couldn't check just now"}
          />
        ) : (
          // The ledger read only says the held money is GONE: "claimed by them" or "taken back by
          // you", for a link and for a direct pay alike (the escrow keeps one claimed flag for
          // both), and it cannot tell which. So the pill never claims "Received"; only this
          // device's own take-back mark licenses a definite word (lib/taken-back.ts).
          <StatusPill status={settled.pill.status} label={settled.pill.label} />
        )}
      </div>

      {/* Neither unreadable state loses the copy button: a link we could not read may well still be
          live, and the sender is the only person who can share it again. */}
      {!cameBack && (linkStatus === "pending" || linkStatus === "unknown" || linkStatus === "no-account" || linkStatus === "unconfirmed") && (
        <MoneyCard className="p-5">
          {/* What happens to unclaimed money, in the words its escrow licenses: "comes back by itself"
              only where the escrow holding the link sends links home (`home`); everywhere else a link
              stays claimable until the sender takes it back, and a payment to an account until its
              owner collects it or the sender takes it back (lib/copy.ts `link`). */}
          <p className="text-sm text-ink-soft">
            {linkStatus === "unconfirmed"
              ? "We handed this to the network, but we haven't seen it in the escrow yet. Open Send: it checks again and says whether to send it again. Until then, don't send this money twice."
              : linkStatus === "no-account"
              ? `We can't check this one on this device: that check runs from your account, and there isn't one on this phone right now. It doesn't change the money. ${rec.toName ? uiCopy.link.directTakeBack : uiCopy.link.takeBack} Bring your account back onto this phone and this page can tell you where it stands.`
              : linkStatus === "unknown"
                ? `We couldn't check on this one just now. That's about the connection, not your money, and nothing about it has changed. ${rec.toName ? uiCopy.link.directTakeBack : uiCopy.link.takeBack} Open this again in a moment.`
                : rec.toName
                  ? `Waiting for ${rec.toName} to add it to their money. ${uiCopy.link.directTakeBack}`
                  : home.kind === "comes-back"
                    ? `Still waiting to be claimed. ${uiCopy.link.comesBack(closingLabel(home.expiry))}`
                    : home.kind === "on-its-way"
                      ? uiCopy.link.onItsWayBack
                      : `Still waiting to be claimed. ${uiCopy.link.takeBack}`}
          </p>
          {/* a pay-to-address send has no bearer link, so there is nothing to re-copy; nor does a link the escrow
              no longer pays out (past its expiry, on its way back) */}
          {link && home.kind !== "on-its-way" && (
            <button
              onClick={copyAgain}
              className="mt-3 h-11 w-full rounded-full border border-line text-sm font-medium text-ink"
            >
              {copied ? "Copied" : "Copy the link again"}
            </button>
          )}
        </MoneyCard>
      )}

      {cameBack && home.kind === "came-back" ? (
        <MoneyCard className="p-5">
          <p className="text-sm text-ink">{cameBack.body}</p>
          <ReturnTransaction hash={home.receipt.hash} />
        </MoneyCard>
      ) : (
        linkStatus === "settled" && <p className="text-center text-ink-soft">{settled.body}</p>
      )}
    </div>
  );
}
