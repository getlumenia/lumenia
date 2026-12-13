"use client";
/**
 * Whether the screens may say a link "comes back by itself": true only once the escrow has said so
 * (lib/lumendrop.ts `escrowSendsLinksHome`, a read-only simulation of a return). Until it answers,
 * and on any escrow older than LumenDrop 0.4.0, the answer is false, so a screen keeps the take-back
 * sentence, which is true on every escrow.
 */
import { useEffect, useState } from "react";
import { escrowSendsLinksHome } from "./lumendrop";
import { activeNetwork } from "./network";

/**
 * `contract` names the escrow that holds the link when the screen knows it (a superseded escrow keeps
 * its old code); omitted, the escrow taking new links on this device's network is asked. `network` is
 * only a dependency, so a network switch asks again. `enabled: false` asks nothing and answers false,
 * for a screen that is not going to say either sentence (another rail's link, a link already settled).
 */
export function useLinksComeHome(opts: { contract?: string; network?: string; enabled?: boolean } = {}): boolean {
  const [yes, setYes] = useState(false);
  const { contract, network, enabled = true } = opts;
  useEffect(() => {
    let live = true;
    setYes(false);
    if (!enabled) return;
    const net = activeNetwork();
    void escrowSendsLinksHome(net, contract ?? net.contract).then((answer) => {
      if (live) setYes(answer === "yes");
    });
    return () => {
      live = false;
    };
  }, [contract, network, enabled]);
  return yes;
}
