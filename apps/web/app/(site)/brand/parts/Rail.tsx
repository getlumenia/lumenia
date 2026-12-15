"use client";

/**
 * Rail: the page's own menu. On a wide screen it stands beside the chapters; on a narrow one it is a row
 * that stays under the site's menu. The chapter being read is the last one whose top has passed the
 * upper third of the screen.
 */
import { useEffect, useRef, useState } from "react";

export function Rail({ chapters, kit }: { chapters: ReadonlyArray<readonly [string, string]>; kit: { href: string; weight: string } }) {
  const [here, setHere] = useState("");
  const row = useRef<HTMLOListElement>(null);

  useEffect(() => {
    const sections = chapters.map(([id]) => document.getElementById(id)).filter((s): s is HTMLElement => s !== null);
    const passed = new Set<string>();
    const watch = new IntersectionObserver(
      (entries) => {
        for (const e of entries) {
          if (e.boundingClientRect.top < window.innerHeight / 3) passed.add(e.target.id);
          else passed.delete(e.target.id);
        }
        setHere(chapters.filter(([id]) => passed.has(id)).at(-1)?.[0] ?? "");
      },
      { rootMargin: "0px 0px -66% 0px", threshold: [0, 0.01] },
    );
    for (const s of sections) watch.observe(s);
    return () => watch.disconnect();
  }, [chapters]);

  // The row on a narrow screen follows along, without moving the page itself.
  useEffect(() => {
    const list = row.current;
    const now = list?.querySelector<HTMLElement>("[aria-current]");
    if (!list || !now || list.scrollWidth <= list.clientWidth) return;
    list.scrollTo({ left: now.offsetLeft - list.clientWidth / 2 + now.offsetWidth / 2, behavior: "smooth" });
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
