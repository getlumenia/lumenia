"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

/**
 * Takes somebody to the home screen, from a screen that has nothing for them.
 *
 * Such a screen returns this instead of calling `router.replace` itself. A navigation that starts
 * while React is still drawing is a state change in the middle of a render: React warns about it,
 * and it may draw the same screen twice. This one starts when the drawing is done.
 */
export function GoHome() {
  const router = useRouter();
  useEffect(() => {
    router.replace("/home");
  }, [router]);
  return null;
}
