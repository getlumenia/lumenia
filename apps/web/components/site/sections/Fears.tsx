/**
 * Fears — section 2, the four fears (brand.md §2), named then killed. Each first-person worry is
 * struck through in periwinkle on scroll (the subtraction motif), then the calm answer resolves.
 * Alternating editorial layout, not a card grid (brand.md §8).
 */
import { AmbientVideo } from "../AmbientVideo";
import { Reveal } from "../Reveal";

// Each fear carries a soft-3D icon from the brand-kit icon set (icons-core, bg-removed) — the wall
// being taken down: receive-without-a-wallet (hand), no-seed-words (key), it's-real (check), safe (shield).
const FEARS = [
  {
    worry: "“I don’t even have a wallet. How would I receive it?”",
    lead: "You don’t need one.",
    rest: "Tap the link and the money is already there. No wallet, not now, not ever.",
    icon: "/brand-kit-assets/icon-hand.webp",
  },
  {
    worry: "“What if I lose the twelve words?”",
    lead: "There are no twelve words.",
    rest: "You claim with your face or a password you choose. Nothing to write down, nothing to lose.",
    icon: "/brand-kit-assets/icon-key.webp",
  },
  {
    worry: "“I tap a link and money appears? That isn’t real.”",
    lead: "It’s real.",
    rest: "The money is set aside the moment the link is made. Tapping it hands it to you.",
    icon: "/brand-kit-assets/icon-check.webp",
  },
  {
    worry: "“What if it gets lost? Is it safe?”",
    lead: "Only you can open it",
    rest: ". If nobody claims it in 7 days, it goes back to the sender by itself. Every transfer is public to check, and your money is never ours.",
    icon: "/brand-kit-assets/icon-shield.webp",
  },
];

function FearBeat({ worry, lead, rest, icon, i }: { worry: string; lead: string; rest: string; icon: string; i: number }) {
  // `data-in` on the beat (set by Reveal) is also what strikes the worry through: see landing.css.
  return (
    <Reveal className="fear" y={22} amount={0.45} duration={0.5} delay={(i % 2) * 0.08}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="fear-icon" src={icon} width={164} height={164} loading="lazy" decoding="async" alt="" aria-hidden="true" />
      <p className="fear-worry">{worry}</p>
      <p className="fear-answer">
        <strong>{lead}</strong> {rest}
      </p>
    </Reveal>
  );
}

export function Fears() {
  return (
    <section className="fears">
      {/* Living lavender field (brand-kit bg-soft) drifting behind the fears — ambient motion for a
          text-heavy section. Paper scrim keeps the editorial crisp; reduced-motion drops it. */}
      <AmbientVideo className="fears-bg" poster="/brand-kit-assets/bg-soft.webp"
        sources={["/brand-kit-assets/video/bg-soft.webm", "/brand-kit-assets/video/bg-soft.mp4"]} />
      <div className="fears-scrim" aria-hidden="true" />
      <div className="fears-inner">
        <div className="fears-head">
          <Reveal as="p" className="fears-eyebrow" y={10} amount={0.8}>
            <span className="fears-dot" />
            The part that scares people
          </Reveal>
          <Reveal as="h2" className="fears-title" y={16} amount={0.6}>
            Four walls. We take them down.
          </Reveal>
        </div>
        <div className="fears-list">
          {FEARS.map((f, i) => (
            <FearBeat key={f.worry} {...f} i={i} />
          ))}
        </div>
      </div>
    </section>
  );
}
