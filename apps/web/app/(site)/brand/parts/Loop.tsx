"use client";

/**
 * Loop: a short film that repeats. It is fetched when it comes into view, goes round twice, which is enough
 * to see that it has no seam, and rests: nothing here keeps moving beside the words. It plays again when it
 * comes back into view or a pointer comes over it, and stays a still picture when a device asks for less
 * motion or less data.
 */
import { useEffect, useRef } from "react";

export function Loop({ src, poster, label }: { src: string; poster: string; label: string }) {
  const film = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = film.current;
    const saving = (navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData === true;
    if (!video || saving || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let before = 0;
    const play = () => {
      video.loop = true;
      before = 0;
      video.play().catch(() => undefined); // a browser that saves power may say no: the still stays
    };
    // Back at the start: this time round is the last one.
    const turned = () => {
      if (video.currentTime < before) video.loop = false;
      before = video.currentTime;
    };
    const watch = new IntersectionObserver((seen) => (seen.at(-1)?.isIntersecting ? play() : video.pause()), { threshold: 0.3 });
    const tile = video.parentElement; // the download link lies over the film and takes the pointer
    video.addEventListener("timeupdate", turned);
    tile?.addEventListener("pointerenter", play);
    watch.observe(video);
    return () => {
      watch.disconnect();
      video.removeEventListener("timeupdate", turned);
      tile?.removeEventListener("pointerenter", play);
    };
  }, []);
  return <video ref={film} src={src} muted playsInline preload="none" poster={poster} width={1280} height={720} aria-label={label} />;
}
