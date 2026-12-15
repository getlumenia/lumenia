"use client";

/** TypeTester: write something and see it in either face, at the size it will have. */
import { useEffect, useId, useState } from "react";

const FACES = [
  ["sentient", "Sentient"],
  ["switzer", "Switzer"],
] as const;
const WEIGHTS: Record<string, Array<[number, string]>> = {
  sentient: [[500, "Medium"]],
  switzer: [[400, "Regular"], [500, "Medium"], [600, "Semibold"]],
};

export function TypeTester() {
  const [text, setText] = useState("Money home, in a link.");
  const [face, setFace] = useState<string>("sentient");
  const [weight, setWeight] = useState(500);
  const [wanted, setSize] = useState(72);
  // A short word at 140 px does not fit a phone, so the largest size follows the screen.
  const [largest, setLargest] = useState(140);
  useEffect(() => {
    const fit = () => setLargest(Math.min(140, Math.floor(window.innerWidth * 0.17)));
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, []);
  const size = Math.min(wanted, largest);
  const id = useId();
  const heavy = WEIGHTS[face].some(([w]) => w === weight) ? weight : WEIGHTS[face][0][0];
  return (
    <div className="br-tester">
      <div className="br-tester-bar">
        <fieldset className="br-switch">
          <legend className="br-vh">Typeface</legend>
          {FACES.map(([value, name]) => (
            <label key={value}>
              <input type="radio" name={`${id}-face`} checked={face === value} onChange={() => setFace(value)} />
              <span>{name}</span>
            </label>
          ))}
        </fieldset>
        {WEIGHTS[face].length > 1 && (
          <fieldset className="br-switch">
            <legend className="br-vh">Weight</legend>
            {WEIGHTS[face].map(([value, name]) => (
              <label key={value}>
                <input type="radio" name={`${id}-weight`} checked={heavy === value} onChange={() => setWeight(value)} />
                <span>{name}</span>
              </label>
            ))}
          </fieldset>
        )}
        <label className="br-range">
          <span>{size} px</span>
          <input type="range" min={14} max={largest} value={size} onChange={(e) => setSize(Number(e.target.value))} aria-label="Size" />
        </label>
      </div>
      <textarea
        value={text}
        onChange={(e) => setText(e.target.value)}
        aria-label="Your own words"
        spellCheck={false}
        rows={2}
        data-face={face}
        style={{ fontSize: size, fontWeight: heavy }}
      />
    </div>
  );
}
