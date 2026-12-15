"use client";

/**
 * Switch: a few choices, one at a time, and what is under it changes with them. It writes the choice on
 * the element around its children (`data-pick`), so the drawings stay plain markup and the styles do the
 * rest.
 */
import { useId, useState, type ReactNode } from "react";

export function Switch({
  label,
  options,
  first,
  title,
  note,
  className,
  children,
}: {
  /** What is being chosen, for a screen reader. */
  label: string;
  options: ReadonlyArray<readonly [value: string, name: string]>;
  first?: string;
  title: string;
  note?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  const [pick, setPick] = useState(first ?? options[0][0]);
  const name = useId();
  return (
    <div className={className} data-pick={pick}>
      <div className="br-part">
        <div>
          <h3 className="br-h3">{title}</h3>
          {note && <p className="br-p">{note}</p>}
        </div>
        <fieldset className="br-switch">
          <legend className="br-vh">{label}</legend>
          {options.map(([value, text]) => (
            <label key={value}>
              <input type="radio" name={name} value={value} checked={pick === value} onChange={() => setPick(value)} />
              <span>{text}</span>
            </label>
          ))}
        </fieldset>
      </div>
      {children}
    </div>
  );
}
