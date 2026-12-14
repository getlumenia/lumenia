/**
 * HowItWorks — section 4, a pinned scroll story. Three brand illustrations (soft-3D, il-*) crossfade
 * on the right while a progress rail + step copy advance on the left. No "01/02" numeral rails
 * (brand.md §8) — just titles and the filling rail. Scroll ranges stay in [0,1].
 */
"use client";

import { useEffect, useRef } from "react";
import { IntentLink } from "../IntentLink";
import { onScrollFrame } from "../scroll-frame";
import { clamp } from "./utils";

const HIW = [
  { img: "/brand-kit-assets/il-abstract.webp", t: "You send a link.", b: "Choose an amount and share it in a chat, like anything else. That’s the whole transfer." },
  { img: "/brand-kit-assets/il-phone.webp", t: "They tap it.", b: "Your recipient sees the money the moment they tap, before they've made anything." },
  { img: "/brand-kit-assets/il-celebrate.webp", t: "It’s theirs.", b: "They claim it with their face or a password. Receiving is free. Done." },
];

const N = HIW.length;
const HALF = 0.5 / N;
const middle = (i: number) => (i + 0.5) / N;
/** 0 before `from`, 1 after `to`, straight in between. */
const ramp = (p: number, from: number, to: number) => clamp((p - from) / (to - from));

/** Each picture's share of the crossfade. The first is there from the start (no empty frame) and
 *  the last stays to the end. */
function pictureOpacity(i: number, p: number) {
  const fadeIn = i === 0 ? 1 : ramp(p, middle(i) - HALF - 0.02, middle(i) - HALF + 0.03);
  const fadeOut = i === N - 1 ? 0 : ramp(p, middle(i) + HALF - 0.03, middle(i) + HALF + 0.02);
  return Math.min(fadeIn, 1 - fadeOut);
}

/** Which step is being told. The first is lit before the story starts and the last stays lit after. */
const isLive = (i: number, p: number) =>
  Math.abs(p - middle(i)) < 0.16 || (i === 0 && p < middle(0)) || (i === N - 1 && p > middle(N - 1));

export function HowItWorks() {
  const sectionRef = useRef<HTMLElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const pictureRefs = useRef<(HTMLImageElement | null)[]>([]);
  const stepRefs = useRef<(HTMLDivElement | null)[]>([]);

  useEffect(() => {
    const section = sectionRef.current!;
    let shown = -1;
    return onScrollFrame((_, vh) => {
      const rect = section.getBoundingClientRect();
      const p = clamp(-rect.top / (rect.height - vh));
      if (p === shown) return;
      shown = p;
      return () => {
        if (railRef.current) railRef.current.style.transform = `scaleY(${ramp(p, 0.06, 0.94).toFixed(4)})`;
        pictureRefs.current.forEach((picture, i) => {
          if (!picture) return;
          const opacity = pictureOpacity(i, p);
          picture.style.opacity = opacity.toFixed(3);
          // Out of the layer tree while it is not part of the picture.
          picture.style.visibility = opacity === 0 ? "hidden" : "visible";
          // The zoom stays above 1, so the illustration always covers its frame.
          picture.style.transform = `scale(${(1.06 - 0.06 * ramp(p, middle(i) - HALF - 0.05, middle(i) + HALF + 0.05)).toFixed(4)})`;
        });
        /* The inactive steps are quietened with COLOUR, not opacity (landing.css). Fading them to
           .3 blended the text into the paper: 2.45:1 on the title and 1.72:1 on the body, far under
           WCAG AA. Swapping the colour keeps every state at the token's own contrast. */
        stepRefs.current.forEach((step, i) => {
          if (step) step.dataset.active = String(isLive(i, p));
        });
      };
    });
  }, []);

  return (
    <section className="hiw" ref={sectionRef}>
      <div className="hiw-sticky">
        <div className="hiw-copy">
          <p className="hiw-eyebrow"><span className="hiw-dot" />How it works</p>
          <h2 className="hiw-title">A transfer, start to finish.</h2>
          <div className="hiw-list">
            <div className="hiw-rail"><div ref={railRef} className="hiw-rail-fill" /></div>
            <div className="hiw-rows">
              {HIW.map((s, i) => (
                <div
                  key={s.t}
                  ref={(el) => {
                    stepRefs.current[i] = el;
                  }}
                  className="hiw-strow"
                  data-active={i === 0}
                >
                  <h3 className="hiw-stt">{s.t}</h3>
                  <p className="hiw-stb">{s.b}</p>
                </div>
              ))}
            </div>
          </div>
          <IntentLink href="/how-it-works" className="hiw-more">See a real transfer, verified →</IntentLink>
        </div>
        <div className="hiw-frames">
          <div className="hiw-frwrap">
            {HIW.map((s, i) => (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                key={s.t}
                ref={(el) => {
                  pictureRefs.current[i] = el;
                }}
                className="hiw-fr"
                style={{ opacity: i === 0 ? 1 : 0 }}
                src={s.img}
                width={1200}
                height={896}
                loading="lazy"
                decoding="async"
                alt=""
                aria-hidden="true"
              />
            ))}
            <div className="hiw-frglow" />
          </div>
        </div>
      </div>
    </section>
  );
}
