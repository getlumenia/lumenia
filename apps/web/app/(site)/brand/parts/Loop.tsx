"use client";

/**
 * Loop: a short film that repeats. It is fetched when it comes into view, plays only while it is there, and
 * stays a still picture when a device asks for less motion or less data.
 */
import { useEffect, useRef } from "react";

export function Loop({ src, poster, label }: { src: string; poster: string; label: string }) {
  const film = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = film.current;
    const saving = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (!video || saving || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const watch = new IntersectionObserver(
      ([entry]) => {
        if (!entry.isIntersecting) return video.pause();
        if (!video.src) video.src = src;
        video.play().catch(() => undefined); // a browser that saves power may say no: the still stays
      },
      { threshold: 0.3 },
    );
    watch.observe(video);
    return () => watch.disconnect();
  }, [src]);
  return <video ref={film} muted loop playsInline preload="none" poster={poster} width={1280} height={720} aria-label={label} />;
}
