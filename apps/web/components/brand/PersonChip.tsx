/**
 * PersonChip — an initials avatar + first name (FRONTEND_PLAN component inventory).
 * The sender is the brand at the moment of claim; this is how a person is shown.
 * Server-safe (no client JS). The apricot ring is opt-in celebration only.
 *
 * A NAME IS SHOWN ISOLATED (<bdi>). A name in a request link is whatever its writer typed, and a name
 * in a right-to-left script would otherwise reorder the words and the amount around it. The controls
 * that force that are already taken out of every name on the way in (lib/request.ts clampAskName);
 * the isolation keeps an honest Arabic or Hebrew name from doing the same by accident.
 */
import { Fragment } from "react";
import { cn } from "@/lib/utils";

/**
 * A sentence of lib/copy.ts with a person's name in it, the name isolated in a <bdi>. `words` is
 * the copy function that takes the name; whatever surrounds the name is drawn as it is.
 */
export function NameIn({ words, name }: { words: (name: string) => string; name: string }) {
  const MARK = "\u0000";
  const parts = words(MARK).split(MARK);
  return (
    <>
      {parts.map((part, i) => (
        <Fragment key={i}>
          {i > 0 && <bdi>{name}</bdi>}
          {part}
        </Fragment>
      ))}
    </>
  );
}

function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "?";
  if (parts.length === 1) return parts[0]!.charAt(0).toUpperCase();
  return (parts[0]!.charAt(0) + parts[parts.length - 1]!.charAt(0)).toUpperCase();
}

const SIZE = {
  sm: { box: "size-8 text-xs", gap: "gap-2 text-sm" },
  md: { box: "size-10 text-sm", gap: "gap-2.5 text-base" },
  lg: { box: "size-14 text-lg", gap: "gap-3 text-lg" },
} as const;

export function PersonChip({
  name,
  size = "md",
  joyRing = false,
  nameless = false,
  className,
}: {
  name: string;
  size?: keyof typeof SIZE;
  /** apricot celebration ring — reserved for the moment money arrives. */
  joyRing?: boolean;
  /** show only the avatar (no name label). */
  nameless?: boolean;
  className?: string;
}) {
  const s = SIZE[size];
  const first = name.trim().split(/\s+/)[0] ?? name;
  return (
    <span className={cn("inline-flex items-center", s.gap, className)}>
      <span
        aria-hidden
        className={cn(
          "grid place-items-center rounded-full bg-secondary font-semibold text-ink",
          s.box,
          joyRing && "ring-2 ring-joy ring-offset-2 ring-offset-background",
        )}
      >
        {initials(name)}
      </span>
      {!nameless && <bdi className="font-medium text-ink">{first}</bdi>}
    </span>
  );
}
