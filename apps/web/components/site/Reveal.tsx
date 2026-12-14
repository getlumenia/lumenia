/**
 * Reveal: something arrives once, the first time it scrolls into view.
 *
 * The public pages used an animation library for this (about 45 KB compressed on every page, most of
 * it for a fade and a 20px rise). The movement is a CSS transition now, so the browser runs it off
 * the main thread and this file only has to say WHEN: one shared IntersectionObserver per threshold,
 * and a `data-in` attribute on the element, which section styles can key off as well.
 *
 * The hidden starting state is written in reveal.css behind `@media (scripting: enabled)`, so a page
 * whose script never arrives still shows its text. Reduced motion shows everything in place.
 */
"use client";

import { useEffect, useRef, type CSSProperties, type ReactNode } from "react";
import "./reveal.css";

const observers = new Map<number, IntersectionObserver>();

/** Sets `data-in` on the element the first time this much of it (0 to 1) is on screen. */
export function observeArrival(element: Element, amount: number): () => void {
  let observer = observers.get(amount);
  if (!observer) {
    observer = new IntersectionObserver(
      (entries, self) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          self.unobserve(entry.target);
          (entry.target as HTMLElement).dataset.in = "";
        }
      },
      { threshold: amount },
    );
    observers.set(amount, observer);
  }
  const shared = observer;
  shared.observe(element);
  return () => shared.unobserve(element);
}

/** The elements the pages reveal. A closed list keeps the ref and the markup honest. */
type RevealTag = "div" | "p" | "h1" | "h2" | "h3" | "li" | "span" | "figure" | "article" | "section";

export interface RevealProps {
  as?: RevealTag;
  className?: string;
  /** How much of the element has to be on screen before it arrives, 0 to 1. */
  amount?: number;
  /** Seconds to wait after it is seen. */
  delay?: number;
  /** Seconds the arrival takes. */
  duration?: number;
  /** Where it comes from, in px. */
  x?: number;
  y?: number;
  scale?: number;
  /** Degrees. */
  rotate?: number;
  /** A soft overshoot, for the mascots. */
  spring?: boolean;
  id?: string;
  children?: ReactNode;
}

export function Reveal({
  as: Tag = "div",
  className,
  amount = 0.5,
  delay = 0,
  duration = 0.6,
  x = 0,
  y = 20,
  scale = 1,
  rotate = 0,
  spring = false,
  id,
  children,
}: RevealProps) {
  const ref = useRef<HTMLElement | null>(null);

  useEffect(() => (ref.current ? observeArrival(ref.current, amount) : undefined), [amount]);

  const style = {
    "--rv-x": `${x}px`,
    "--rv-y": `${y}px`,
    "--rv-s": scale,
    "--rv-r": `${rotate}deg`,
    "--rv-t": `${duration}s`,
    "--rv-d": `${delay}s`,
  } as CSSProperties;

  return (
    <Tag
      id={id}
      ref={(element: HTMLElement | null) => {
        ref.current = element;
      }}
      className={className ? `rv ${className}` : "rv"}
      data-spring={spring ? "" : undefined}
      style={style}
    >
      {children}
    </Tag>
  );
}
