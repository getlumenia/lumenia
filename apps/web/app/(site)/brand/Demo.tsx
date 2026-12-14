"use client";

/**
 * Demo: one of the book's three movements. It plays the first time it is on screen and again when
 * asked. The movement itself is CSS (brand.css, `.bb-m-*`): it is held on its first frame until
 * `data-in` arrives, and a new key makes the elements new, which is what starts it over.
 *
 * With reduced motion there is nothing to play, so the button is hidden along with the movement.
 */
import { useEffect, useRef, useState, type ReactNode } from "react";
import { observeArrival } from "../../../components/site/Reveal";

export function Demo({ title, note, children }: { title: string; note: string; children: ReactNode }) {
  const stage = useRef<HTMLDivElement>(null);
  const [take, setTake] = useState(0);
  useEffect(() => (stage.current ? observeArrival(stage.current, 0.6) : undefined), []);

  return (
    <li className="bb-demo">
      <div ref={stage} className="bb-demo-stage" aria-hidden="true">
        <div key={take} className="bb-demo-take">
          {children}
        </div>
      </div>
      <div className="bb-demo-top">
        <h3 className="bb-h3">{title}</h3>
        <button type="button" className="bb-again" onClick={() => setTake((n) => n + 1)} aria-label={`Play ${title} again`}>
          Play again
        </button>
      </div>
      <p className="bb-p">{note}</p>
    </li>
  );
}
