/**
 * ScrubHero: the landing's scroll film (section 1 of the brand.md section 12 narrative). A short
 * film is drawn to a <canvas> as you scroll while the subtraction beats ("No wallet." / "No seed
 * phrase." / "No app." / "Just a link.") fade over it.
 *
 * The words are driven by the scroll alone and never wait for a picture. The pictures arrive coarse
 * to fine (film-frames.ts), so there is no loading bar: the film is watchable after the first few
 * requests and sharpens while you read. Nothing is fetched until the visitor shows they are here
 * (first pointer move, wheel, touch, key or scroll), and only the rough cut until they scroll.
 *
 * Reduced motion gets a still instead. Which of the two shows is decided in CSS (landing.css), so
 * there is no switch after the page has painted and no picture of the film is ever fetched for it.
 */
"use client";

import { useEffect, useRef } from "react";
import { onScrollFrame, requestScrollFrame } from "../scroll-frame";
import { FilmFrames, PHONE_CUT, WIDE_CUT } from "./film-frames";
import { clamp } from "./utils";

export const SCRUB_VH = 560; // pinned section height; scrollable = SCRUB_VH - 100

// Headline beats, the "subtraction". {a,b,c,d} = progress ramp: 0→1 over [a,b], hold [b,c], 1→0 over [c,d].
const BEATS = [
  { text: "No wallet.", a: 0.05, b: 0.11, c: 0.18, d: 0.24 },
  { text: "No seed phrase.", a: 0.25, b: 0.31, c: 0.38, d: 0.44 },
  { text: "No app.", a: 0.45, b: 0.51, c: 0.57, d: 0.63 },
  { text: "Just a link.", a: 0.66, b: 0.73, c: 0.80, d: 0.86 },
];

function beatOpacity(p: number, b: (typeof BEATS)[number]) {
  if (p < b.a || p > b.d) return 0;
  if (p < b.b) return (p - b.a) / (b.b - b.a);
  if (p > b.c) return 1 - (p - b.c) / (b.d - b.c);
  return 1;
}

/** The film's shape. */
const RATIO = 16 / 9;
/**
 * How far past the screen's width a picture may spill before we stop covering.
 *
 * Filling the canvas (cover) is right on a laptop, where the shapes barely differ. On a portrait
 * phone it is not: at 393x852 covering means a picture 1516px wide, so 74% of the scene is cropped
 * away and what is left reads as an anonymous blob rather than the shot. So past this point the
 * crop is capped and the rest is letterboxed against the section's own dark: a cinematic band that
 * still shows the composition. The threshold is the aspect mismatch, not a device guess.
 */
const MAX_CROP = 1.6;

const INTENT = ["pointermove", "wheel", "touchstart", "keydown", "scroll"] as const;

interface NetworkHints {
  saveData?: boolean;
}

export function ScrubHero() {
  const sectionRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const scrimRef = useRef<HTMLDivElement>(null);
  const cueRef = useRef<HTMLDivElement>(null);
  const beatRefs = useRef<(HTMLHeadingElement | null)[]>([]);

  useEffect(() => {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const section = sectionRef.current!;
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) return;

    const small = window.matchMedia("(max-width: 820px)").matches;
    const saveData = (navigator as Navigator & { connection?: NetworkHints }).connection?.saveData === true;
    const cut = small || saveData ? PHONE_CUT : WIDE_CUT;

    let cssW = 0;
    let cssH = 0;
    let progress = -1;
    /** Anything that changes the picture without the scroll moving: a new size, a better picture. */
    let stale = true;

    const film = new FilmFrames(cut, () => {
      stale = true;
      requestScrollFrame();
    });

    /** The canvas holds as many pixels as the picture has, not as many as the screen: the browser
     *  scales it up for nothing, and a full-resolution canvas cost four times the work. */
    const size = () => {
      cssW = canvas.clientWidth;
      cssH = canvas.clientHeight;
      stale = true;
    };
    const draw = () => {
      const picture = film.picture();
      if (!picture || cssW === 0) return;
      const { lower, upper, mix } = picture;
      const dw = Math.min(Math.max(cssH * RATIO, cssW), cssW * MAX_CROP);
      const dh = dw / RATIO;
      const scale = Math.min(Math.max(lower.width / dw, 0.5), window.devicePixelRatio || 1);
      const w = Math.round(cssW * scale);
      const h = Math.round(cssH * scale);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const x = ((cssW - dw) / 2) * scale;
      const y = ((cssH - dh) / 2) * scale;
      // The letterbox has to be the section's dark, not the canvas's default black: alpha:false
      // starts pure #000, and unpainted bars read as a hard frame against the warm #15121C.
      if (y > 0) {
        ctx.fillStyle = "#15121C";
        ctx.fillRect(0, 0, w, h);
      }
      ctx.globalAlpha = 1;
      ctx.drawImage(lower, x, y, dw * scale, dh * scale);
      if (upper && mix > 0.02) {
        ctx.globalAlpha = mix;
        ctx.drawImage(upper, x, y, dw * scale, dh * scale);
        ctx.globalAlpha = 1;
      }
      stale = false;
    };

    let started = false;
    const paintWords = (p: number) => {
      let strongest = 0;
      BEATS.forEach((beat, k) => {
        const o = beatOpacity(p, beat);
        const el = beatRefs.current[k];
        if (el) {
          el.style.opacity = String(o);
          el.style.transform = `translateY(${(1 - o) * 14}px)`;
        }
        if (o > strongest) strongest = o;
      });
      if (scrimRef.current) scrimRef.current.style.opacity = String(strongest * 0.42);
      const cue = cueRef.current;
      if (cue) {
        const o = clamp(1 - p / 0.04);
        cue.style.opacity = String(o);
        cue.style.visibility = o === 0 ? "hidden" : "visible"; // its arrow stops bobbing unseen
      }
    };

    const stopFrames = onScrollFrame((_, vh) => {
      const rect = section.getBoundingClientRect();
      const total = rect.height - vh;
      const p = clamp(total > 0 ? -rect.top / total : 0);
      const near = rect.top < vh * 1.5 && rect.bottom > 0;
      film.setRunning(near);
      // The rough cut came with the first sign of life; the rest only once the film is on its way up.
      if (started && rect.top < vh * 0.98) film.allow(saveData ? 2 : FilmFrames.finest);
      const moved = p !== progress;
      if (!moved && !stale) return;
      progress = p;
      return () => {
        if (moved) {
          film.moveTo(p);
          paintWords(p);
        }
        if (near) draw();
      };
    });

    const start = () => {
      if (started) return;
      started = true;
      INTENT.forEach((type) => window.removeEventListener(type, start));
      film.allow(0);
      requestScrollFrame();
    };
    INTENT.forEach((type) => window.addEventListener(type, start, { passive: true, once: true }));
    // Anyone who acted before React got here would be missed by listening to future events only:
    // land, scroll straight down, and the scroll fires with nothing attached to hear it. A page that
    // is not at the top has been scrolled, whether we heard it or not.
    if (window.scrollY > 0) start();

    size();
    const sized = new ResizeObserver(() => {
      size();
      requestScrollFrame();
    });
    sized.observe(canvas);

    return () => {
      INTENT.forEach((type) => window.removeEventListener(type, start));
      stopFrames();
      sized.disconnect();
      film.destroy();
    };
  }, []);

  return (
    <>
      <section ref={sectionRef} className="op-scrub" style={{ height: `${SCRUB_VH}vh` }}>
        <div className="op-sticky">
          <canvas ref={canvasRef} className="op-canvas" aria-hidden="true" />
          <div className="op-overlays" aria-hidden="true">
            <div ref={scrimRef} className="op-scrim" style={{ opacity: 0 }} />
            {BEATS.map((b, i) => (
              <h2
                key={b.text}
                ref={(el) => {
                  beatRefs.current[i] = el;
                }}
                className="op-beat"
                style={{ opacity: 0 }}
              >
                {b.text}
              </h2>
            ))}
          </div>
          <div ref={cueRef} className="op-cue">
            Scroll <span className="op-cue-arrow">↓</span>
          </div>
        </div>
      </section>
      {/* The still for reduced motion and for a browser with no script. landing.css shows one of the
          two, never both. Its line is a paragraph: the page's one h1 is in the next section. */}
      <section className="op-reduce">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          className="op-reduce-v"
          src="/brand-kit-assets/opening-frames/f_401.webp"
          width={1280}
          height={720}
          loading="lazy"
          decoding="async"
          alt=""
        />
        <div className="op-reduce-copy">
          <p className="op-reduce-h">No wallet. No seed phrase. No app.</p>
          <p className="op-reduce-p">Just a link.</p>
        </div>
      </section>
    </>
  );
}
