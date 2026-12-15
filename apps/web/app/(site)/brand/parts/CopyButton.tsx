"use client";

/**
 * CopyButton: puts one exact string on the clipboard and says so. The brand page uses it on
 * every colour (the whole swatch is the button) and under the ready-made descriptions.
 */
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";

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
  const [said, setSaid] = useState<string | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy() {
    let answer = "Copied";
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      answer = "Not copied"; // the browser refused; the text is on the page to select by hand
    }
    setSaid(answer);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSaid(null), 1600);
  }

  return (
    <button type="button" className={className} style={style} onClick={copy} aria-label={name}>
      {children}
      <span className="br-copied" data-said={said ? "" : undefined} aria-live="polite">
        {said ?? idle}
      </span>
    </button>
  );
}
