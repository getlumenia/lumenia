"use client";

/**
 * useCopy: puts one exact string on the clipboard and answers for a moment, on the button and out loud.
 *
 * Out loud needs a line of its own: Safari reads a button as its name and leaves out what changes inside
 * it. <Spoken /> is that line, once on the page, and every button that copies answers there.
 */
import { useEffect, useRef, useState } from "react";

const LINE = "br-spoken";

export function Spoken() {
  return <p id={LINE} className="br-vh" role="status" />;
}

function speak(words: string) {
  const line = document.getElementById(LINE);
  if (!line) return;
  line.textContent = ""; // the same word twice is said twice only if the line was empty in between
  window.setTimeout(() => {
    line.textContent = words;
  }, 100);
}

/** What the button says right now (null when it has nothing to say), and the press. */
export function useCopy(): [said: string | null, copy: (text: string) => Promise<void>] {
  const [said, setSaid] = useState<string | null>(null);
  const timer = useRef(0);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  async function copy(text: string) {
    let answer = "Copied";
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      answer = "Not copied"; // the browser refused; the text is on the page to select by hand
    }
    setSaid(answer);
    speak(answer);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setSaid(null), 1600);
  }
  return [said, copy];
}
