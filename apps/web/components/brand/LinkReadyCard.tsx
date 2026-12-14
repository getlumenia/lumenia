"use client";

/**
 * LinkReadyCard — the money link is ready to share (FRONTEND_PLAN component
 * inventory: LinkReadyCard + ShareToWhatsAppButton + ReclaimNotice). Share the way
 * you share everything else: a link in a chat. The bearer key lives in the link's
 * #fragment — treat it like cash in an envelope (surfaced honestly).
 *
 * Two additions for the event (2026-09-18):
 *   - `link_shared`: the share sheet or the copy button fires a beacon, so "made a link" and
 *     "sent it" are two numbers instead of one. Carries the hashed account, like the send events.
 *   - a QR of the link, so a person standing next to the sender can claim on their own phone
 *     without any chat in between. Opened by default on a team-funded (seeded) link, because that
 *     is the one that gets scanned at a table; a tap away on every other link.
 *
 * The share text names nobody and no amount (D2, 2026-10). It goes into the chat beside the link,
 * where the chat app, a forward and anyone reading over a shoulder all see it, and the claim page
 * already shows the sender's name and the amount read from the ledger to the person who opens it.
 * The message arrives from the sender's own chat account anyway, so "I" is already a name.
 */
import { useState, type ReactNode } from "react";
import Link from "next/link";
import { Copy, Check, QrCode } from "lucide-react";
import QRCode from "react-qr-code";
import { MoneyCard } from "./MoneyCard";
import { copy as uiCopy } from "../../lib/copy";
import { sendEvent } from "../../lib/events";
import { shareMoneyLink } from "../../lib/share";
import { useLinksComeHome } from "../../lib/use-links-come-home";

/**
 * The link's expiry in this phone's own words. The card only ever renders after a send, on the
 * client, so a locale- and timezone-dependent string cannot cause a hydration mismatch here.
 */
function expiryLabel(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function LinkReadyCard({
  link,
  balanceId,
  requestName,
  locked = false,
  account,
  seeded = false,
  group = false,
  title,
  trackHref,
  footnote,
  beacon = true,
  expiry,
  onlyHere = false,
}: {
  link: string;
  balanceId: string;
  /** set when this link answers an ask — the share text sends it BACK to the asker. */
  requestName?: string;
  /** the sender put a claim password on this link (lib/claim-password.ts). */
  locked?: boolean;
  /** the sender's account, hashed on this device for the `link_shared` beacon; omit to send none. */
  account?: string;
  /** the team funded this link for the event; it carries a public `seeded=1` marker. */
  seeded?: boolean;
  /** a group link (a pot of shares): it closes at its own time, not after 7 days. */
  group?: boolean;
  /** The heading. Default "Your money link is ready" (an ask keeps its own). */
  title?: string;
  /** Where "Track this link" goes; null hides it. Default: the Stellar record page /sent/<id>. */
  trackHref?: string | null;
  /** Replaces the take-back sentence under the buttons: a rail whose expiry is not seven days says its own. */
  footnote?: ReactNode;
  /** Whether copy and share beacon `link_shared` to the Stellar sponsor. Off for a rail it does not count. */
  beacon?: boolean;
  /** Unix seconds the link stops paying out. Named only where the escrow sends unclaimed links home. */
  expiry?: number;
  /** This browser could not keep a copy of the link (lib/sent-links.ts rememberLink): say so. */
  onlyHere?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [fellBack, setFellBack] = useState(false);
  const [showQr, setShowQr] = useState(seeded);
  const sentId = balanceId.slice(-8);
  // The link is appended by the share sheet itself (as `url`), so the message must not repeat it.
  const shareText = requestName
    ? uiCopy.pay.sendBackWaText("").trim()
    : "I sent you money \u{1F4B8} Tap to receive it:";

  /* Fired once per gesture, never with the link itself: the beacon carries the hashed link id and
     the hashed account, and nothing that could rebuild the URL (owner caveat C2). */
  const shared = () => {
    if (beacon) void sendEvent("link_shared", balanceId, account);
  };
  const track = trackHref === undefined ? `/sent/${sentId}` : trackHref;
  /* What happens to money nobody claims. "Comes back by itself" only once the escrow has said it sends
     links home (LumenDrop 0.4.0); on any other escrow, and until it answers, the take-back sentence,
     which is true on every escrow. A rail with its own footnote never asks. */
  const comesHome = useLinksComeHome({ enabled: footnote === undefined });
  const backLine = group
    ? comesHome
      ? uiCopy.link.groupComesBack
      : uiCopy.link.groupTakeBack
    : comesHome && expiry
      ? uiCopy.link.comesBack(expiryLabel(expiry))
      : uiCopy.link.takeBack;

  async function copy() {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      shared();
    } catch {
      /* clipboard blocked — the share button still works */
    }
  }

  async function share() {
    const outcome = await shareMoneyLink({ text: shareText, link });
    if (outcome === "shared") return shared();
    // No share sheet (desktop, mostly): the link is on the clipboard and the user pastes it into
    // the chat themselves. It never touches a third-party server either way.
    setFellBack(true);
    if (outcome === "copied") {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
      shared();
    }
  }

  return (
    <MoneyCard className="flex flex-col gap-3 p-5">
      <p className="font-semibold text-ink">
        {requestName ? uiCopy.pay.sendBackTitle(requestName) : (title ?? "Your money link is ready")}
      </p>
      {seeded ? (
        <p className="text-xs text-ink-soft">
          Team-funded link for the event. It carries a public <span className="font-mono">seeded=1</span> marker
          and is counted apart from organic use.
        </p>
      ) : null}
      <p
        data-testid="money-link"
        className="break-all rounded-[14px] border border-line bg-paper px-3 py-2 text-xs text-ink-soft"
      >
        {link}
      </p>
      {onlyHere ? (
        <p className="text-xs text-danger">
          This browser couldn&apos;t keep a copy of this link, so it shows only here. Copy or share it
          before you leave this page.
        </p>
      ) : null}

      {showQr ? (
        <div className="flex flex-col items-center gap-2">
          <div className="rounded-[14px] bg-white p-3">
            <QRCode value={link} size={176} bgColor="#FFFFFF" fgColor="#000000" level="M" />
          </div>
          <p className="text-xs text-ink-soft">Whoever scans this can claim the money, like whoever holds the link.</p>
        </div>
      ) : null}

      <button
        onClick={share}
        className="flex h-12 w-full items-center justify-center rounded-full bg-money text-sm font-semibold text-primary-foreground"
      >
        Share the link
      </button>
      {fellBack ? (
        <p className="text-xs text-ink-soft">
          Sharing isn&apos;t available on this device, so the link is on your clipboard — paste it
          into the chat yourself.
        </p>
      ) : null}
      <div className="flex gap-2">
        <button
          onClick={copy}
          className="flex h-11 flex-1 items-center justify-center gap-2 rounded-full border border-line text-sm font-medium text-ink"
        >
          {copied ? <Check className="size-4 text-money" /> : <Copy className="size-4" />}
          {copied ? "Copied" : "Copy link"}
        </button>
        <button
          type="button"
          onClick={() => setShowQr((v) => !v)}
          aria-pressed={showQr}
          className="flex h-11 flex-1 items-center justify-center gap-2 rounded-full border border-line text-sm font-medium text-ink"
        >
          <QrCode className="size-4" />
          {showQr ? "Hide QR" : "Show QR"}
        </button>
      </div>

      {/* What happens to unclaimed money, in the words its escrow licenses (`backLine` above). */}
      {footnote !== undefined ? (
        <p className="text-xs text-ink-soft">{footnote}</p>
      ) : locked ? (
        <p className="text-xs text-ink-soft">
          Now send them the password a different way: a call, or another app. In the same chat as
          the link, it protects nothing. {backLine}
        </p>
      ) : (
        <p className="text-xs text-ink-soft">
          Share it privately with the person it&apos;s for. Whoever holds the link can claim it, like cash in an
          envelope. {backLine}
        </p>
      )}
      {track ? (
        <Link href={track} className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          Track this link →
        </Link>
      ) : null}
    </MoneyCard>
  );
}
