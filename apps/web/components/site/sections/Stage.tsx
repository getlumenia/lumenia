/**
 * Stage: a pinned landing section that knows when it is on screen, and can let one of its children
 * drift with the scroll.
 *
 * It marks itself `data-offstage` while nobody can see it (scrolled away, or covered by the section
 * that slid over it), which pauses its animations in landing.css. A child marked `data-drift="70"`
 * rises from 70px below its place towards 70px above it while the section passes, a depth cue, and
 * stands still for as long as the section is pinned.
 */
"use client";

import { useEffect, useRef } from "react";
import { onScrollFrame, watchStage } from "../scroll-frame";
import { clamp } from "./utils";

export function Stage({ className, children }: { className: string; children: React.ReactNode }) {
  const ref = useRef<HTMLElement>(null);

  useEffect(() => {
    const section = ref.current!;
    const stopStage = watchStage(section, (live) => section.toggleAttribute("data-offstage", !live));
    const child = section.querySelector<HTMLElement>("[data-drift]");
    if (!child || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return stopStage;

    const reach = Number(child.dataset.drift);
    let shown = NaN;
    const stopFrames = onScrollFrame((_, vh) => {
      const { top, height } = section.getBoundingClientRect();
      const progress = clamp((vh - top) / (height + vh));
      if (progress === shown) return;
      shown = progress;
      return () => {
        child.style.transform = `translateY(${(reach - 2 * reach * progress).toFixed(1)}px)`;
      };
    });
    return () => {
      stopStage();
      stopFrames();
    };
  }, []);

  return (
    <section ref={ref} className={className}>
      {children}
    </section>
  );
}
