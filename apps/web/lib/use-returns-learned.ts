"use client";
/**
 * Read the screen's money again when this device learns that a link came back (lib/link-return.ts
 * `RETURNS_EVENT`), or that a send we called refused went through after all (lib/refused-sends.ts
 * `LANDED_EVENT`). The ask that learns it runs after the app opens and can take a few seconds, so
 * without this a screen opened first kept showing the balance from before the money moved.
 *
 * Twice: at once, and once more a little later, because the sponsor answers from the ledger's own
 * node and the history server these screens read from can be a ledger behind it.
 */
import { useEffect, useRef } from "react";
import { RETURNS_EVENT } from "./link-return";
import { LANDED_EVENT } from "./refused-sends";

const ONCE_MORE_MS = 6_000;

export function useReturnsLearned(readAgain: () => unknown): void {
  const latest = useRef(readAgain);
  useEffect(() => {
    latest.current = readAgain;
  }, [readAgain]);
  useEffect(() => {
    let later: ReturnType<typeof setTimeout> | undefined;
    // A read that fails keeps what the screen already shows; its own first load says so when it matters.
    const read = () => void Promise.resolve(latest.current()).catch(() => undefined);
    const learned = () => {
      read();
      clearTimeout(later);
      later = setTimeout(read, ONCE_MORE_MS);
    };
    window.addEventListener(RETURNS_EVENT, learned);
    window.addEventListener(LANDED_EVENT, learned);
    return () => {
      window.removeEventListener(RETURNS_EVENT, learned);
      window.removeEventListener(LANDED_EVENT, learned);
      clearTimeout(later);
    };
  }, []);
}
