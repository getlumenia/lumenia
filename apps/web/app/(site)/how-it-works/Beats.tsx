/**
 * Beats — the four technical beats of /how-it-works, as an audit trail that draws itself.
 *
 * Each beat carries a soft-3D icon from the brand-kit set, and the connector between one mark and
 * the next DRAWS DOWN as that beat arrives — the trail being written as you read it. The numerals
 * are the page's own register: brand.md §8 bans mono rails and "01/02/03" numerals on CONSUMER
 * sections (which is why the landing's own how-it-works section has none), and this is the one page
 * whose job is to look like an audit.
 *
 * The icon semantics follow the ones the landing already established in Fears:
 *   check → it's real / publicly checkable · key → who can open it · hand → receiving, free
 *   shield → safe, we never hold it
 *
 * MOTION RULE, learned twice in this codebase and not to be relearned: only aria-hidden decoration
 * animates on opacity. Fading text to make it appear costs contrast at every frame it is faded —
 * the landing's HowItWorks quietens its steps with COLOUR for exactly this reason, and a dissolve
 * wrapped around this page's CTA already failed Lighthouse once (a11y 96). Every heading, paragraph
 * and chip below paints at full strength immediately; the icons and the rail are the only things
 * that move, and they owe no contrast because they carry no information.
 */
"use client";

import { useEffect, useRef } from "react";
import { IntentLink as Link } from "../../../components/site/IntentLink";
import { observeArrival } from "../../../components/site/Reveal";

const BEATS = [
  {
    icon: "/brand-kit-assets/icon-check.webp",
    h: "The money sits on a public ledger, not with us.",
    body: (
      <>
        Lumenia runs on fast, low-cost public ledgers, <strong>Stellar</strong> and, since November 2026,{" "}
        <strong>NEAR</strong>, and the money is{" "}
        <strong>USDC</strong>, a dollar-denominated asset. Lumenia never takes custody. There is no
        Lumenia account holding your money on your behalf. Once it is claimed it sits in the
        recipient&apos;s own account, where no key of ours is a signer; until then it waits as the next
        step says.
      </>
    ),
    chips: [
      ["network", "Stellar or NEAR"],
      ["asset", "USDC"],
    ],
  },
  {
    icon: "/brand-kit-assets/icon-key.webp",
    h: "It waits in an escrow contract.",
    body: (
      <>
        A link&apos;s money is locked into <strong>LumenDrop</strong>, our escrow contract, behind a key
        made for that one link. The contract pays two people: whoever holds the link, whose signature
        also fixes the address the money goes to, and, once its 7 days are over, you. What nobody claimed by
        then goes back to you by itself, without your signature. None of
        its functions moves held money anywhere else, the ones its owner may call included. The owner
        can install new code, though, so who holds that key matters: the{" "}
        <Link href="/safety">safety page</Link> reads it from the ledger, along with the notice a change
        needs. Money sent straight to somebody&apos;s address waits in a Stellar{" "}
        <strong>Claimable Balance</strong> instead, with the same two people on its list. That one does not come
        back by itself: after 7 days you take it back in the app.
      </>
    ),
    chips: [
      ["it can go to", "2"],
      ["recipient", "within 7 days"],
      ["sender", "after 7 days"],
    ],
  },
  {
    icon: "/brand-kit-assets/icon-hand.webp",
    h: "Your recipient pays no gas.",
    body: (
      <>
        A new Stellar account normally needs a reserve of the network&apos;s native asset (XLM)
        before it can hold anything, plus a fee for every transaction. Lumenia&apos;s sponsor
        service covers both: <strong>sponsored reserves</strong> for the account and its trustline,
        and a <strong>fee-bump</strong> wrapped around the claim. The recipient ends up holding 0 XLM
        and pays nothing to receive.
      </>
    ),
    chips: [
      ["sponsored", "reserves"],
      ["fee", "bumped by sponsor"],
      ["recipient XLM", "0"],
    ],
  },
  {
    icon: "/brand-kit-assets/icon-shield.webp",
    h: "The sponsor cannot reach your money.",
    body: (
      <>
        {/* The space after </strong> is explicit because JSX dropped it here — measured: the
            source had a plain space and the rendered HTML came out "refuses</strong>to sign". */}
        The sponsor signs, so the question worth asking is what it <strong>refuses</strong>{" "}
        to sign. An allowlist validator checks every transaction against the source and the parameters of each
        operation, not just its type: the sponsor may only source the sponsorship and
        account-creation operations, a created account must start at zero, and anything that would
        move value is rejected outright. A constraint it cannot verify is a rejection, not an
        exception. The sponsor is never a signer on a user&apos;s account. What it can{" "}
        <strong>see</strong> is the other question, and the{" "}
        <Link href="/privacy#sponsor">privacy page</Link> answers it plainly.
      </>
    ),
    chips: [
      ["policy", "strict by default"],
      ["payment", "rejected"],
      ["user account signer", "never"],
    ],
  },
];

function Beat({ beat, i }: { beat: (typeof BEATS)[number]; i: number }) {
  const ref = useRef<HTMLElement>(null);
  // Once, so the trail stays drawn behind you: a connector that un-draws on the way back up reads
  // as a glitch, not a transition.
  useEffect(() => (ref.current ? observeArrival(ref.current, 0.4) : undefined), []);
  return (
    <article className="hw-beat" ref={ref}>
      <span className="hw-beat-mark" aria-hidden="true">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className="hw-beat-icon" src={beat.icon} width={164} height={164} alt="" loading="lazy" decoding="async" />
      </span>
      <h3 className="hw-beat-h">
        <span className="hw-beat-n" aria-hidden="true">
          {String(i + 1).padStart(2, "0")}
        </span>
        {beat.h}
      </h3>
      <div className="hw-beat-body">
        <p className="hw-beat-p">{beat.body}</p>
        <ul className="hw-chips">
          {beat.chips.map(([k, v]) => (
            <li className="hw-chip" key={k}>
              {k} <b>{v}</b>
            </li>
          ))}
        </ul>
      </div>
    </article>
  );
}

export function Beats() {
  return (
    <section className="hw-beats" aria-labelledby="hw-mechanism">
      <div className="hw-beats-inner">
        <h2 id="hw-mechanism" className="sr-only">
          The mechanism
        </h2>
        {BEATS.map((b, i) => (
          <Beat beat={b} i={i} key={b.h} />
        ))}
      </div>
    </section>
  );
}
