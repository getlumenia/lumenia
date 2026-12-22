"use client";

/**
 * Rail: the page's own menu. On a wide screen it stands beside the chapters; on a narrow one it is a row
 * that stays under the site's menu. The chapter being read is the last one whose top has passed the
 * upper third of the screen, read again on every scroll: a jump back up passes chapters without a word.
 */
import { useEffect, useRef, useState } from "react";

export function Rail({ chapters, kit }: { chapters: ReadonlyArray<readonly [string, string]>; kit: { href: string; weight: string } }) {
  const [here, setHere] = useState("");
  const row = useRef<HTMLOListElement>(null);

  useEffect(() => {
    let frame = 0;
    const read = () => {
      frame = 0;
      const line = window.innerHeight / 3;
      const passed = chapters.filter(([id]) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < line);
      setHere(passed.at(-1)?.[0] ?? "");
    };
    const ask = () => {
      frame ||= requestAnimationFrame(read);
    };
    read();
    window.addEventListener("scroll", ask, { passive: true });
    window.addEventListener("resize", ask);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", ask);
      window.removeEventListener("resize", ask);
    };
  }, [chapters]);

  // The row on a narrow screen follows along, without moving the page itself. It is moved frame by frame
  // here: while Chrome glides a row on its own, it drops the jump of somebody who presses the next chapter.
  useEffect(() => {
    const list = row.current;
    const now = list?.querySelector<HTMLElement>("[aria-current]");
    const room = list ? list.scrollWidth - list.clientWidth : 0;
    if (!list || !now || room <= 0) return;
    const from = list.scrollLeft;
    const to = Math.max(0, Math.min(room, now.offsetLeft - list.clientWidth / 2 + now.offsetWidth / 2));
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const start = performance.now();
    let frame = 0;
    const step = (at: number) => {
      const t = still ? 1 : Math.max(0, Math.min(1, (at - start) / 360));
      list.scrollLeft = from + (to - from) * (1 - (1 - t) ** 3);
      if (t < 1) frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
    return () => cancelAnimationFrame(frame);
  }, [here]);

  return (
    <nav className="br-rail" aria-label="On this page">
      <ol ref={row}>
        {chapters.map(([id, name]) => (
          <li key={id}>
            <a href={`#${id}`} aria-current={here === id ? "true" : undefined}>
              {name}
            </a>
          </li>
        ))}
      </ol>
      <a className="br-rail-kit" href={kit.href} download>
        Everything, {kit.weight}
      </a>
    </nav>
  );
}
