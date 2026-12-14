"use client";
/**
 * What a sent link's screen may say about its way home (LumenDrop 0.4.0, SOW 3 D2), for one link.
 *
 *   - the receipt this device keeps, when a return already happened (lib/link-return.ts);
 *   - whether the escrow HOLDING the link sends links home, asked of that escrow once the screen's
 *     own read has said which one it is: a superseded escrow keeps its old code;
 *   - one ask to the sponsor once the link is past its expiry (`shouldAskOnSent`), so a link the
 *     sweep has not reached yet goes home while its sender is looking at it.
 *
 * Every promise is decided by `homeView`, which is pure and self-tested. Until the screen's read
 * lands (`held: null`) the answer is "take-back", the sentence that is true on every escrow.
 */
import { useEffect, useState } from "react";
import { activeNetwork } from "./network";
import { escrowSendsLinksHome } from "./on-demand";
import type { ReturnSupport } from "./lumendrop";
import {
  askOnceAboutSent,
  homeView,
  returnReceiptOf,
  shouldAskOnSent,
  type HomeFacts,
  type HomeView,
  type LinkReturnReceipt,
} from "./link-return";

const V2_LINK = /^[0-9a-f]{64}$/i;

export function useLinkWayHome(link: {
  /** The escrow's id for the link (64 hex); anything else (a classic balance id) promises nothing. */
  linkHex: string;
  group: boolean;
  /** Unix seconds it stops paying out, from this device's record or the escrow's own read. */
  expiry?: number;
  /** Money still on it: true; none: false; the screen's read has not landed: null. */
  held: boolean | null;
  /** The escrow the read found it in; undefined when none holds it any more. */
  holder?: string;
}): HomeView {
  const { group, expiry, held, holder } = link;
  const v2 = V2_LINK.test(link.linkHex);
  const key = link.linkHex.toLowerCase();
  // Each answer carries what it was asked about, so a screen that moves to another link never
  // shows the last link's receipt or the last escrow's answer.
  const [receipt, setReceipt] = useState<{ key: string; r: LinkReturnReceipt } | null>(null);
  const [support, setSupport] = useState<{ key: string; holder?: string; answer: ReturnSupport } | null>(null);
  const [nowSec, setNowSec] = useState<number | null>(null);

  useEffect(() => {
    if (!v2) return;
    setNowSec(Math.floor(Date.now() / 1000));
    const kept = returnReceiptOf(key);
    if (kept) setReceipt({ key, r: kept });
  }, [v2, key]);

  useEffect(() => {
    if (!v2 || held === null) return;
    const net = activeNetwork();
    escrowSendsLinksHome(net, holder ?? net.contract).then(
      (answer) => setSupport({ key, holder, answer }),
      () => {
        /* the code that asks could not be fetched: the answer stays "unknown", which promises nothing */
      },
    );
  }, [v2, key, held, holder]);

  const facts: HomeFacts | null =
    v2 && nowSec !== null
      ? {
          held,
          expiry,
          nowSec,
          support: support && support.key === key && support.holder === holder ? support.answer : "unknown",
          receipt: receipt && receipt.key === key ? receipt.r : null,
        }
      : null;
  const ask = facts !== null && shouldAskOnSent(facts);

  useEffect(() => {
    if (!ask) return;
    void askOnceAboutSent(key, { group }).then((got) => {
      if (got) setReceipt({ key, r: got });
    });
  }, [ask, key, group]);

  return facts ? homeView(facts) : { kind: "take-back" };
}
