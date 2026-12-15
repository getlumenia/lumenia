"use client";
/**
 * Take back what the screen said about a send when the ledger turns out to have it after all
 * (lib/refused-sends.ts `LANDED_EVENT`): "Your money hasn't moved" must not stay on the screen under
 * the line that says it went through.
 */
import { useEffect, useRef } from "react";
import { LANDED_EVENT } from "./refused-sends";

export function useLandedAfterAll(takeBack: () => void): void {
  const latest = useRef(takeBack);
  useEffect(() => {
    latest.current = takeBack;
  }, [takeBack]);
  useEffect(() => {
    const learned = () => latest.current();
    window.addEventListener(LANDED_EVENT, learned);
    return () => window.removeEventListener(LANDED_EVENT, learned);
  }, []);
}
