"use client";

/**
 * Palette: the colours as buttons. One choice says how a colour is written (the way a designer, a
 * developer or a printer asks for it), and pressing a colour copies exactly that.
 */
import { useId, useState, type CSSProperties } from "react";
import { CopyButton } from "./CopyButton";

export interface Swatch {
  name: string;
  role: string;
  /** Each way to write it, by the key of the choice. */
  written: Record<Way, string>;
  hex: string;
  /** The colour of the words on it. */
  on: string;
}
type Way = "hex" | "rgb" | "hsl" | "css";
const WAYS: Array<[Way, string]> = [["hex", "HEX"], ["rgb", "RGB"], ["hsl", "HSL"], ["css", "CSS"]];

export function Palette({ sets }: { sets: Array<{ title: string; swatches: Swatch[] }> }) {
  const [way, setWay] = useState<Way>("hex");
  const name = useId();
  return (
    <div className="br-palette">
      <div className="br-part">
        <div>
          <h3 className="br-h3">Press a colour to copy it</h3>
          <p className="br-p">The first three carry a page. The rest support them.</p>
        </div>
        <fieldset className="br-switch">
          <legend className="br-vh">How a colour is written</legend>
          {WAYS.map(([value, text]) => (
            <label key={value}>
              <input type="radio" name={name} value={value} checked={way === value} onChange={() => setWay(value)} />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
      </div>
      {sets.map((set) => (
        <div key={set.title} role="group" aria-label={set.title}>
          <h4 className="br-set">{set.title}</h4>
          <div className="br-wall-ink">
            {set.swatches.map((s) => (
              <CopyButton
                key={s.name}
                value={s.written[way]}
                name={`Copy ${s.name}, ${s.written[way]}`}
                className="br-ink"
                style={{ background: s.hex, color: s.on } as CSSProperties}
              >
                <b>{s.name}</b>
                <i>{s.role}</i>
                <code>{s.written[way]}</code>
              </CopyButton>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
