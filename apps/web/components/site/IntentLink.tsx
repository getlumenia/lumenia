/**
 * IntentLink: next/link that fetches the next page when somebody shows they mean to go there.
 *
 * In production a plain <Link> fetches its whole page (code included) as soon as it is on screen. A
 * public page carries about twenty of them between the nav and the footer, and two of those lead
 * into the app, which brings the payment library along: a phone that opened the landing downloaded
 * 170 KB of code for pages nobody had asked for. Here the fetch starts when the pointer reaches the
 * link, which on a phone is the moment the finger lands, or when it takes keyboard focus.
 *
 * `warm` is for the one or two links most people press next. Those are fetched in the background
 * after the visitor's first touch, scroll or key, so the press feels immediate, and a visitor who
 * leaves without doing anything has paid for nothing. Off when the browser asks to save data.
 */
"use client";

import Link from "next/link";
import { useEffect, useState, type ComponentProps } from "react";

const SIGNS = ["pointerdown", "touchstart", "wheel", "scroll", "keydown"] as const;
let firstSign: Promise<void> | undefined;

/** Resolves once the visitor has done anything at all and the browser has a quiet moment. */
function afterFirstSign(): Promise<void> {
  firstSign ??= new Promise((resolve) => {
    const seen = () => {
      SIGNS.forEach((type) => window.removeEventListener(type, seen));
      if ("requestIdleCallback" in window) window.requestIdleCallback(() => resolve(), { timeout: 2000 });
      else setTimeout(resolve, 300);
    };
    SIGNS.forEach((type) => window.addEventListener(type, seen, { passive: true }));
  });
  return firstSign;
}

export interface IntentLinkProps extends Omit<ComponentProps<typeof Link>, "prefetch"> {
  /** Fetch after the visitor's first sign of life instead of waiting for the pointer. */
  warm?: boolean;
}

export function IntentLink({ warm = false, onPointerEnter, onFocus, ...props }: IntentLinkProps) {
  const [meant, setMeant] = useState(false);

  useEffect(() => {
    if (!warm) return;
    if ((navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData) return;
    let here = true;
    void afterFirstSign().then(() => {
      if (here) setMeant(true);
    });
    return () => {
      here = false;
    };
  }, [warm]);

  return (
    <Link
      {...props}
      prefetch={meant ? null : false}
      onPointerEnter={(e) => {
        setMeant(true);
        onPointerEnter?.(e);
      }}
      onFocus={(e) => {
        setMeant(true);
        onFocus?.(e);
      }}
    />
  );
}
