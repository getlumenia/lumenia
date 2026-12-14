"use client";

/**
 * A QR code, drawn by code that is fetched when a person first asks to see one.
 *
 * Three screens can show one and almost no visit does, yet its drawing code was part of every first
 * load of all three. The square is held at its final size from the start, so nothing moves when the
 * pattern arrives. Always black on white, in both themes: a dark-on-dark code does not scan.
 */
import dynamic from "next/dynamic";

/** Never an empty white square with no explanation, and never the whole screen's error page. */
function NotDrawn() {
  return (
    <span className="flex h-full items-center justify-center text-center text-xs text-[#67626E]">
      The code didn&apos;t load. Copy the link or the address instead.
    </span>
  );
}

const Code = dynamic(() => import("react-qr-code").catch(() => ({ default: NotDrawn })), { ssr: false });

export function Qr({ value, size = 176 }: { value: string; size?: number }) {
  return (
    <div style={{ width: size, height: size }}>
      <Code value={value} size={size} bgColor="#FFFFFF" fgColor="#000000" level="M" />
    </div>
  );
}
