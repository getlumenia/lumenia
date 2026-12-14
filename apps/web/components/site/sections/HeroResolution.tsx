/**
 * HeroResolution: the hero's payoff, where the subtraction settles into the promise + the real demo.
 * Rendered right after the scroll film, still inside .op-over (z1) so it scrolls up over the pinned
 * greeting (the overlay-reveal transition). A living bg-hero-bloom backdrop sits behind; the copy
 * staggers in on view. Copy is the comms-approved section 6 headline. Under the two buttons, one
 * quiet pill points at the browser extension's install page: a way in for someone at a computer,
 * kept smaller than the buttons so "See it work" stays the first thing to do.
 */
import { ArrowRight } from "lucide-react";
import { AmbientVideo } from "../AmbientVideo";
import { IntentLink } from "../IntentLink";
import { Reveal } from "../Reveal";

const rise = (delay: number) => ({ y: 22, amount: 0.6, delay });

export function HeroResolution() {
  return (
    <section className="op-after">
      {/* Living hero backdrop (brand-kit bg-hero-bloom): a soft periwinkle bloom behind the promise.
          Muted by a paper scrim so the headline stays crisp; reduced-motion falls back to the still. */}
      <AmbientVideo className="op-after-bg" poster="/brand-kit-assets/bg-hero.webp"
        sources={["/brand-kit-assets/video/bg-hero-bloom.webm", "/brand-kit-assets/video/bg-hero-bloom.mp4"]} />
      <div className="op-after-scrim" aria-hidden="true" />
      <Reveal as="p" className="op-after-eyebrow" {...rise(0)}>Nothing to set up.</Reveal>
      <Reveal as="h1" className="op-after-h" {...rise(0.08)}>Money home, in a link.</Reveal>
      <Reveal as="p" className="op-after-p" {...rise(0.16)}>
        Paste a link into a chat. They tap it, and the money is theirs. No wallet to make,
        nothing to download. It waits in dollars until they need it.
      </Reveal>
      <Reveal className="op-after-cta" {...rise(0.24)}>
        <IntentLink href="/try" className="op-btn op-btn-primary">See it work</IntentLink>
        <IntentLink href="/how-it-works" className="op-btn op-btn-ghost">See how it works →</IntentLink>
      </Reveal>
      <Reveal as="p" className="op-after-ext" {...rise(0.32)}>
        <IntentLink href="/extension">
          <span className="op-after-ext-new">New</span>
          The Lumenia browser extension
          <ArrowRight aria-hidden="true" />
        </IntentLink>
      </Reveal>
    </section>
  );
}
