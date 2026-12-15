"use client";

/**
 * CopyButton: copies one exact string and says so. The brand page uses it on every colour (the whole swatch
 * is the button) and under the ready-made descriptions.
 */
import type { CSSProperties, ReactNode } from "react";
import { useCopy } from "./useCopy";

export function CopyButton({
  value,
  className,
  style,
  children,
  idle = "Copy",
  name,
}: {
  /** What lands on the clipboard. */
  value: string;
  className?: string;
  style?: CSSProperties;
  /** What the button shows besides its own small label. */
  children?: ReactNode;
  /** The small label before it is pressed. */
  idle?: string;
  /** What a screen reader calls this, for a button that shows "Copy" and nothing else. Where the button shows
   *  what it copies, those words are its name. */
  name?: string;
}) {
  const [said, copy] = useCopy();
  return (
    <button type="button" className={className} style={style} onClick={() => copy(value)} aria-label={name} data-said={said ? "" : undefined}>
      {children}
      <span className="br-copied">{said ?? idle}</span>
    </button>
  );
}
