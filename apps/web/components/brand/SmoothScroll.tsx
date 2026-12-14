/**
 * SmoothScroll: wheel scrolling with inertia (Lenis) for the landing and /how-it-works.
 *
 * Lenis only does something for a mouse wheel or a trackpad; touch keeps the phone's own scrolling.
 * So it is fetched only where there is a fine pointer, at that pointer's first movement. Its loop
 * runs while the page is moving and stops once it has come to rest: it used to run on every frame
 * for as long as the page was open. Honours prefers-reduced-motion (no smoothing).
 */
"use client";

import { useEffect } from "react";
import type Lenis from "lenis";

export default function SmoothScroll({ children }: { children: React.ReactNode }) {
  useEffect(() => {
    if (!window.matchMedia("(hover: hover) and (pointer: fine) and (prefers-reduced-motion: no-preference)").matches) return;
    let lenis: Lenis | null = null;
    let gone = false;
    let asked = false;
    let frame = 0;
    let quiet = 0;

    const loop = (now: number) => {
      if (!lenis) return;
      lenis.raf(now);
      // A short tail after it comes to rest, then nothing until the next turn of the wheel.
      quiet = lenis.isScrolling ? 0 : quiet + 1;
      frame = quiet < 30 ? requestAnimationFrame(loop) : 0;
    };
    const load = () => {
      if (asked) return;
      asked = true;
      void import("lenis").then(({ default: LenisClass }) => {
        if (!gone) lenis = new LenisClass({ duration: 1.1, smoothWheel: true, wheelMultiplier: 1 });
      });
    };
    const wake = () => {
      load();
      quiet = 0;
      if (!lenis || frame !== 0) return;
      // Lenis measures the time since its last frame. After a rest that is the whole rest, which
      // would finish the next movement in one jump, so its clock is started again.
      lenis.time = 0;
      frame = requestAnimationFrame(loop);
    };

    // The pointer moves before the wheel turns, so the five kilobytes are there by then.
    window.addEventListener("pointermove", load, { passive: true, once: true });
    window.addEventListener("wheel", wake, { passive: true });
    return () => {
      gone = true;
      window.removeEventListener("pointermove", load);
      window.removeEventListener("wheel", wake);
      cancelAnimationFrame(frame);
      lenis?.destroy();
    };
  }, []);

  return <>{children}</>;
}
