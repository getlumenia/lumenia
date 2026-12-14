/**
 * Greeting: the sticky mascot greeting the scroll film comes up over (the "overlay reveal").
 * A message bubble + the periwinkle "messenger" mascot + drifting lumen dust with mouse-parallax
 * depth. It sits at z0 (position:sticky) while everything after rides in .op-over at z1. Per the
 * owner logo rule, no text "Lumenia": the wordmark SVG + the link mark are used.
 *
 * Nothing here draws on a timer. The dust is a few small elements moved by CSS, which the browser
 * runs off the main thread (it used to be a full-screen canvas repainted 60 times a second for as
 * long as the page was open); the parallax runs while the pointer moves and stops once it has
 * settled; the recede follows the scroll. Once the film has covered the greeting, everything in it
 * is paused (`data-offstage`, landing.css).
 */
"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { onScrollFrame, watchStage } from "../scroll-frame";
import { clamp } from "./utils";

interface Mote {
  style: CSSProperties;
  star: boolean;
}

/** One speck of dust: where it rises, how fast, how bright. The same ranges the canvas drew. */
function makeMote(i: number, viewportHeight: number): Mote {
  const between = (a: number, b: number) => a + Math.random() * (b - a);
  const radius = between(0.8, 2.8);
  const rise = (viewportHeight + 100) / between(4, 15);
  const star = i % 6 === 0;
  return {
    star,
    style: {
      "--x": `${(Math.random() * 100).toFixed(2)}%`,
      "--d": `${(radius * (star ? 9.2 : 8)).toFixed(1)}px`,
      "--a": between(0.05, 0.4).toFixed(3),
      "--sw": `${between(4, 15).toFixed(1)}px`,
      "--rise": `${rise.toFixed(1)}s`,
      "--rise-at": `${(-Math.random() * rise).toFixed(1)}s`,
      "--sway-at": `${(-Math.random() * 8.8).toFixed(1)}s`,
      "--twinkle": `${between(2.4, 7.8).toFixed(1)}s`,
      "--twinkle-at": `${(-Math.random() * 7.8).toFixed(1)}s`,
    } as CSSProperties,
  };
}

export function Greeting() {
  const sectionRef = useRef<HTMLElement>(null);
  const dustRef = useRef<HTMLDivElement>(null);
  const bgRef = useRef<HTMLDivElement>(null);
  const recedeRef = useRef<HTMLDivElement>(null);
  const bubbleRef = useRef<HTMLDivElement>(null);
  const mascotRef = useRef<HTMLDivElement>(null);
  const [dust, setDust] = useState<Mote[]>([]);

  // Scattered in the browser, not on the server: the positions are random, and decoration has no
  // business in the first HTML. Phones get half as many.
  useEffect(() => {
    const count = window.matchMedia("(max-width: 640px)").matches ? 22 : 46;
    setDust(Array.from({ length: count }, (_, i) => makeMote(i, window.innerHeight)));
  }, []);

  useEffect(() => {
    const section = sectionRef.current!;
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let live = true;

    const stopStage = watchStage(section, (now) => {
      live = now;
      section.toggleAttribute("data-offstage", !now);
    });
    if (still) return stopStage;

    // Recede: as the film scrolls up over the pinned greeting, the
    // greeting scales back, dims and blurs into depth instead of being flatly covered. The blur is
    // left off on touch screens: it is the one part a phone's graphics chip has to work for.
    const pointer = window.matchMedia("(hover: hover) and (pointer: fine)").matches;
    let receded = 0;
    const stopFrames = onScrollFrame((y) => {
      const to = clamp(y, 0, 760);
      const el = recedeRef.current;
      if (to === receded || !el) return;
      receded = to;
      return () => {
        const t = to / 760;
        el.style.transform = t === 0 ? "" : `scale(${(1 - 0.1 * t).toFixed(4)})`;
        el.style.opacity = (to < 560 ? 1 - (0.3 * to) / 560 : 0.7 - (0.4 * (to - 560)) / 200).toFixed(3);
        if (pointer) el.style.filter = t === 0 ? "" : `blur(${(5 * t).toFixed(2)}px)`;
      };
    });

    // Parallax depth, for a mouse. Each layer drifts towards the pointer and the loop ends when it
    // gets there, so a page nobody is touching does nothing.
    let frame = 0;
    let last = 0;
    let tx = 0, ty = 0, cx = 0, cy = 0;
    const layers = [
      [dustRef, -8],
      [bgRef, -16],
      [bubbleRef, 7],
      [mascotRef, 16],
    ] as const;
    const drift = (now: number) => {
      const dt = last === 0 ? 16.7 : Math.min(now - last, 50);
      last = now;
      const k = 1 - Math.pow(0.93, dt / 16.7);
      cx += (tx - cx) * k;
      cy += (ty - cy) * k;
      const settled = Math.abs(tx - cx) + Math.abs(ty - cy) < 0.002;
      if (settled) {
        cx = tx;
        cy = ty;
      }
      for (const [ref, depth] of layers) {
        if (ref.current) ref.current.style.transform = `translate(${(cx * depth).toFixed(2)}px, ${(cy * depth).toFixed(2)}px)`;
      }
      frame = settled ? 0 : requestAnimationFrame(drift);
      if (settled) last = 0;
    };
    const aim = (x: number, y: number) => {
      tx = x;
      ty = y;
      if (frame === 0 && live) frame = requestAnimationFrame(drift);
    };
    const onMove = (e: PointerEvent) => aim((e.clientX / window.innerWidth - 0.5) * 2, (e.clientY / window.innerHeight - 0.5) * 2);
    const onLeave = () => aim(0, 0);
    if (pointer) {
      window.addEventListener("pointermove", onMove, { passive: true });
      document.documentElement.addEventListener("pointerleave", onLeave);
    }
    return () => {
      stopStage();
      stopFrames();
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", onMove);
      document.documentElement.removeEventListener("pointerleave", onLeave);
    };
  }, []);

  return (
    <section ref={sectionRef} className="op-greet">
      <div ref={dustRef} className="op-dust" aria-hidden="true">
        {dust.map((mote, i) => (
          <i key={i} className={mote.star ? "op-mote op-mote--star" : "op-mote"} style={mote.style} />
        ))}
      </div>
      <div ref={bgRef} className="op-bg-layer" aria-hidden="true">
        <span className="op-bigspark" />
        <div className="op-glow-back" />
      </div>
      {/* Wordmark swaps per theme: the periwinkle-on-paper mark's letter counters are paper-filled,
          so it only reads on light. The dark variant recolors counters + glyphs for dark surfaces. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="op-brandlogo op-brandlogo--light" src="/brand-kit-assets/logo-wordmark-t.svg" width={96} height={30} alt="Lumenia" />
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img className="op-brandlogo op-brandlogo--dark" src="/brand-kit-assets/logo-wordmark-dark.svg" width={96} height={30} alt="" aria-hidden="true" />
      <div ref={recedeRef} className="op-greet-recede">
        <div className="op-greet-stage">
          <div ref={bubbleRef} className="op-px-bubble">
            <div className="op-bubble">
              <div className="op-bubble-top">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img className="op-bubble-mark" src="/brand-kit-assets/mark-link-128.webp" width={30} height={30} alt="Lumenia" />
                <span className="op-bubble-time">now</span>
              </div>
              <p className="op-bubble-text">Hey, I&rsquo;ve got a message for you.</p>
              <span className="op-bubble-tail" />
            </div>
          </div>
          <div ref={mascotRef} className="op-px-mascot">
            <div className="op-mascot-wrap">
              <span className="op-mascot-halo" aria-hidden="true" />
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img className="op-mascot" src="/brand-kit-assets/mascot-messenger-cut.webp" width={1024} height={1024} alt="The Lumenia messenger, holding an envelope" />
              <span className="op-envglow" aria-hidden="true" />
              <span className="op-groundpool" aria-hidden="true" />
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
