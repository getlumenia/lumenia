/**
 * SectionReveal: an expanding circle that opens a section as it scrolls in (the brand kit's "iris").
 * It is the dramatic entrance, so it is used once: the strip on /how-it-works where the ledger is
 * named. The circle follows the scroll, from the section peeking in (its top at 92% of the screen)
 * to mostly in view (32%), and nothing runs before or after that. It moves clip-path and opacity
 * only, never transform, so it can wrap a section with sticky content inside.
 */
"use client";

import { useEffect, useRef } from "react";
import { onScrollFrame } from "../scroll-frame";
import { clamp } from "./utils";

export function SectionReveal({ className, children }: { className?: string; children: React.ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let shown = -1;
    const stop = onScrollFrame((_, vh) => {
      const t = clamp((0.92 * vh - el.getBoundingClientRect().top) / (0.6 * vh));
      if (t === shown) return;
      shown = t;
      return () => {
        const open = clamp(t / 0.95);
        el.style.opacity = t >= 0.7 ? "" : (0.65 + (0.35 * t) / 0.7).toFixed(3);
        el.style.clipPath = open === 1 ? "" : `circle(${(32 + 118 * open).toFixed(1)}% at 50% ${(46 + 4 * open).toFixed(1)}%)`;
      };
    });
    return () => {
      stop();
      el.style.opacity = "";
      el.style.clipPath = "";
    };
  }, []);

  return (
    <div ref={ref} className={className}>
      {children}
    </div>
  );
}
