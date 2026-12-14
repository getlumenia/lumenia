/**
 * AmbientVideo: the public pages' decorative background loops (hero bloom, fears, CTA band, footer).
 *
 * Why this exists rather than a `<video>` and a CSS media query. The obvious ways to keep a video
 * from loading do not work: `preload="none"` is ignored when autoplay is set (the spec allows it and
 * Chrome does it), and `display:none` does not stop the fetch either (measured on a 375px viewport).
 * The only thing that reliably stops a video loading is not having the element. So the <video> is
 * mounted from an effect, and only when all of this is true:
 *   - the screen is wide enough for it to read (phones keep the still: five continuous decodes of
 *     battery and heat for an effect under a scrim at opacity .24 to .5);
 *   - the visitor has not asked for less motion or less data;
 *   - it belongs to the theme that is showing;
 *   - its section is about to come into view. Until 2026-12-14 every loop on a page was fetched and
 *     played from the moment the page loaded: 548 KB on the landing before the first scroll.
 * Once its section has left the screen, or been covered by the next one, the loop is paused.
 *
 * The poster is a real <img>, server-rendered, so the background is painted at first paint at every
 * size, with or without a script. It stays until the loop is actually playing, then steps aside:
 * both carry the same class (and its opacity), so showing both would double the layer.
 */
"use client";

import { useEffect, useRef, useState } from "react";
import { watchStage } from "./scroll-frame";

/** Below this, the poster does the job. Tablets and up can afford the decode, and the motion reads. */
const WANTS_VIDEO = "(min-width: 641px) and (prefers-reduced-motion: no-preference)";
/** How far ahead of its section a loop is fetched. */
const AHEAD = "60% 0px";

export interface AmbientVideoProps {
  /** Shared by the poster and the video: the section's own background layer class. */
  className: string;
  /** Painted at first paint, server-rendered, and the whole background on phones. */
  poster: string;
  /** [webm, mp4]: webm first, mp4 for Safari's sake. */
  sources: readonly [string, string];
  /** Only for this theme. The footer carries a pair, and only one of them is ever on screen. */
  theme?: "light" | "dark";
}

function activeTheme(): "light" | "dark" {
  return document.documentElement.dataset.theme === "dark" ? "dark" : "light";
}

export function AmbientVideo({ className, poster, sources, theme }: AmbientVideoProps) {
  const posterRef = useRef<HTMLImageElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const liveRef = useRef(false);
  const [mounted, setMounted] = useState(false);
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    const image = posterRef.current;
    const section = image?.closest<HTMLElement>("section, footer") ?? image?.parentElement;
    if (!section) return;
    const wants = window.matchMedia(WANTS_VIDEO);
    const saveData = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    let close = false;

    const decide = () => {
      const show = close && wants.matches && !saveData && (!theme || theme === activeTheme());
      setMounted(show);
      if (!show) setPlaying(false);
    };
    const ahead = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        close = true;
        ahead.disconnect();
        decide();
      },
      { rootMargin: AHEAD },
    );
    ahead.observe(section);
    wants.addEventListener("change", decide);
    const themed = new MutationObserver(decide);
    if (theme) themed.observe(document.documentElement, { attributes: true, attributeFilter: ["data-theme"] });

    const stopStage = watchStage(section, (live) => {
      liveRef.current = live;
      const video = videoRef.current;
      if (!video) return;
      if (live) void video.play().catch(() => {});
      else video.pause();
    });
    return () => {
      ahead.disconnect();
      themed.disconnect();
      wants.removeEventListener("change", decide);
      stopStage();
    };
  }, [theme]);

  return (
    <>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img
        ref={posterRef}
        className={className}
        src={poster}
        alt=""
        aria-hidden="true"
        loading="lazy"
        decoding="async"
        style={playing ? { visibility: "hidden" } : undefined}
      />
      {mounted && (
        <video
          ref={videoRef}
          className={className}
          loop
          muted
          playsInline
          preload="auto"
          aria-hidden="true"
          style={playing ? undefined : { visibility: "hidden" }}
          onCanPlay={(e) => {
            if (liveRef.current) void e.currentTarget.play().catch(() => {});
          }}
          onPlaying={() => setPlaying(true)}
        >
          <source src={sources[0]} type="video/webm" />
          <source src={sources[1]} type="video/mp4" />
        </video>
      )}
    </>
  );
}
