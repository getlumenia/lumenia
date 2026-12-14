/**
 * AvatarReveal: a mascot that arrives once, when its spot scrolls into view. The entrance rides on
 * the WRAPPER (Reveal, a CSS transition) while the mascot image keeps its own CSS float on top, so
 * the two transforms never fight. The variants give each mascot its own arrival.
 */
import { Reveal } from "../Reveal";

type Variant = "rise" | "pop";

const ENTRANCE: Record<Variant, { y: number; scale: number; rotate: number }> = {
  rise: { y: 70, scale: 0.7, rotate: 0 },
  pop: { y: 0, scale: 0.01, rotate: -18 },
};

export function AvatarReveal({
  src,
  width,
  height,
  variant = "rise",
  className,
  wrapClassName,
  glowClassName,
}: {
  src: string;
  /** The image's own size, so the page keeps its place for it. */
  width: number;
  height: number;
  variant?: Variant;
  className?: string;
  wrapClassName?: string;
  glowClassName?: string;
}) {
  return (
    <Reveal className={wrapClassName} amount={0.5} spring {...ENTRANCE[variant]}>
      {glowClassName && <span className={glowClassName} aria-hidden="true" />}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={src} width={width} height={height} loading="lazy" decoding="async" className={className} alt="" aria-hidden="true" />
    </Reveal>
  );
}
