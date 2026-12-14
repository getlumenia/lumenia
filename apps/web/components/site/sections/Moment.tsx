/**
 * Moment — section 3, "the moment": the human beat (brand.md §12.3). The brand's own soft-3D
 * "passing light" illustration — one pair of hands giving a glowing orb to another — with the copy
 * in a soft glass panel over a periwinkle scrim + slow Ken-Burns. Three "friction removed" chips
 * (soft-3D check icon) stagger in as the human-relief payoff.
 *
 * This used to be a photoreal stock image of hands and a phone. It sat in /brand-kit-assets but was
 * not OF the brand kit: photography against a system built from soft-3D illustration, papercraft
 * and the mascot — and its phone screen carried the garbled pseudo-text that gives generated
 * imagery away. il-hands is the brand's own asset and says the line better: the money is literally
 * being handed over.
 */
import { Reveal } from "../Reveal";
import { Stage } from "./Stage";

const REMOVED = ["No form to fill", "No account to make", "No wait"];

export function Moment() {
  return (
    <Stage className="moment">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        className="moment-img" loading="lazy" decoding="async" width={1200} height={896}
        src="/brand-kit-assets/il-hands.webp"
        alt="One pair of hands passing a softly glowing light into another pair, across a table at home"
      />
      <div className="moment-scrim" aria-hidden="true" />
      {/* The panel drifts up as the section passes (Stage); the fade-in is Reveal's, one element
          further in, so the two never write to the same property. */}
      <div className="moment-drift" data-drift="70">
        <Reveal className="moment-copy" y={0} amount={0.5} duration={0.7}>
          <p className="moment-eyebrow">The moment</p>
          <h2 className="moment-h">It&rsquo;s already theirs.</h2>
          <p className="moment-p">
            Someone you love taps the link, and the money is right there in their hands. What you
            sent is what they get.
          </p>
          <div className="moment-chips">
            {REMOVED.map((r, i) => (
              <Reveal as="span" key={r} className="moment-chip" y={12} scale={0.9} amount={0.6} duration={0.45} delay={0.25 + i * 0.1}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src="/brand-kit-assets/icon-check.webp" width={22} height={22} loading="lazy" decoding="async" alt="" aria-hidden="true" />
                {r}
              </Reveal>
            ))}
          </div>
        </Reveal>
      </div>
    </Stage>
  );
}
