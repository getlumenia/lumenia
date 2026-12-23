"use client";

/**
 * The sentence after "Read <time>.": when the page reads again. A visitor who was handed an old copy (see
 * lib/safety/copy-age.ts) is told so in its place while the page asks for a newer one, which then takes
 * over without a reload. The data and the feed beside the page are asked for once in the same go, so a
 * reader who opens them next does not get an old copy of those.
 */
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ASK_AGAIN_AFTER_MS, DATA_PATH, FEED_PATH, LAST_ANSWER_MS, copyIsOld } from "../../../lib/safety/copy-age";

type Phase = "kept" | "asking" | "no-answer";

const WORDS: Record<Phase, string> = {
  kept: "The page reads again when someone opens it, at most once a minute.",
  asking: "That is an old copy: the page is reading again now and changes by itself in a few seconds.",
  "no-answer": "That is an old copy, and no newer one has come back: reload the page to try again.",
};

export function ReadAgain({ readAt }: { readAt: string }) {
  const router = useRouter();
  const arrivedWith = useRef(readAt);
  const [phase, setPhase] = useState<Phase>("kept");

  useEffect(() => {
    // Any other copy than the first one came because it was asked for. It is the newer one, whatever
    // this computer's clock says about its age, so nothing more is asked.
    if (readAt !== arrivedWith.current) {
      setPhase("kept");
      return;
    }
    if (!copyIsOld(readAt, Date.now())) return;
    setPhase("asking");
    for (const path of [DATA_PATH, FEED_PATH]) void fetch(path).catch(() => undefined);
    let timer = 0;
    let done = false;
    const askAfterWait = (asked: number) => {
      timer = window.setTimeout(async () => {
        if (asked === ASK_AGAIN_AFTER_MS.length) return setPhase("no-answer");
        // When the request of a refresh is lost, the router loads the page anew, and without a line that is
        // the browser's own error page in place of this one. So the line is tried first.
        const answers = await fetch(window.location.pathname, { method: "HEAD", cache: "no-store" }).then((r) => r.ok, () => false);
        if (done) return;
        if (answers) router.refresh();
        askAfterWait(asked + 1);
      }, ASK_AGAIN_AFTER_MS[asked] ?? LAST_ANSWER_MS);
    };
    askAfterWait(0);
    return () => {
      done = true;
      window.clearTimeout(timer);
    };
  }, [readAt, router]);

  return (
    <>
      <span aria-live="polite" className={phase === "kept" ? undefined : "sf-old-copy"}>
        {WORDS[phase]}
      </span>
      <noscript> Without JavaScript, reload it once to see the newest reading.</noscript>
    </>
  );
}
