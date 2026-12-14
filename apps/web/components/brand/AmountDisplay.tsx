"use client";

/**
 * AmountDisplay: the money, always tabular-nums and the heaviest weight on screen. Optionally counts
 * up to the amount on arrival. Honours prefers-reduced-motion (snaps to the value, no animation).
 *
 * The claim route has its own CSS-only count-up; this one is for /home and /send.
 */
import { useEffect, useState } from "react";
import { formatUsd } from "../../lib/money";
import { cn } from "@/lib/utils";

type AmountSize = "xl" | "lg" | "md";

const SIZE: Record<AmountSize, string> = {
  xl: "text-[3.5rem] leading-[1.05] tracking-[-0.02em]", // Amount-XL 56/64
  lg: "text-4xl leading-tight tracking-[-0.02em]",
  md: "text-2xl leading-tight tracking-[-0.01em]",
};

const COUNT_UP_MS = 800;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function AmountDisplay({
  value,
  size = "lg",
  countUp = false,
  className,
  tone = "money",
}: {
  value: string | number;
  size?: AmountSize;
  countUp?: boolean;
  className?: string;
  /** money = the accent (money arriving); ink = neutral (a balance at rest). */
  tone?: "money" | "ink";
}) {
  const target = typeof value === "string" ? Number.parseFloat(value) : value;
  const [display, setDisplay] = useState(countUp ? 0 : target);

  useEffect(() => {
    if (!countUp || prefersReducedMotion()) {
      setDisplay(target);
      return;
    }
    let frame = 0;
    let started = 0;
    const tick = (now: number) => {
      started ||= now;
      const left = Math.max(0, 1 - (now - started) / COUNT_UP_MS);
      setDisplay(left === 0 ? target : target * (1 - left * left));
      if (left > 0) frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, countUp]);

  return (
    <span
      className={cn(
        "font-bold tabular-nums",
        tone === "money" ? "text-money" : "text-ink",
        SIZE[size],
        className,
      )}
    >
      {formatUsd(display)}
    </span>
  );
}
