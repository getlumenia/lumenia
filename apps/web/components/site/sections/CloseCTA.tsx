/**
 * CloseCTA — section 7, the close CTA band over the bg-cta living video. Dual CTA (live demo +
 * waitlist) over a periwinkle scrim. Followed by the Footer below it in the page composition.
 *
 * The second CTA follows the waitlist's retirement switch (lib/real-money.ts): the waitlist while
 * real money is a hand-approved pilot, /start once it is open to everyone.
 */
import { AvatarReveal } from "./AvatarReveal";
import { AmbientVideo } from "../AmbientVideo";
import { IntentLink } from "../IntentLink";
import { Reveal } from "../Reveal";
import { realMoneyOpen, waitlistCta } from "../../../lib/real-money";

export function CloseCTA() {
  const second = waitlistCta();
  return (
    <section className="close">
      <AmbientVideo className="close-bg" poster="/brand-kit-assets/bg-cta.webp"
        sources={["/brand-kit-assets/video/bg-cta.webm", "/brand-kit-assets/video/bg-cta.mp4"]} />
      <div className="close-scrim" aria-hidden="true" />
      {/* Brand-kit messenger (var-celebrate, bg-removed) pops in cheering from the corner — a joyful
          nudge to try the demo. Bottom-fade grounds it; hidden on small screens. */}
      <AvatarReveal
        src="/brand-kit-assets/mascot-celebrate-cut-480.webp"
        width={480}
        height={480}
        variant="pop"
        wrapClassName="close-mascot-wrap"
        className="close-mascot"
      />
      <Reveal className="close-copy">
        <h2 className="close-h">See it for yourself.</h2>
        <p className="close-p">
          Send yourself a real money link. No wallet, no signup, and we cover the network cost for
          you.{" "}
          {realMoneyOpen()
            ? "Or get started now: real money is open to everyone."
            : "Or join the waitlist and we'll tell you the moment it's live for real."}
        </p>
        <div className="close-cta">
          <IntentLink href="/try" className="op-btn op-btn-primary">See it work</IntentLink>
          <IntentLink href={second.href} className="op-btn op-btn-ghost">{second.label}</IntentLink>
        </div>
      </Reveal>
    </section>
  );
}
