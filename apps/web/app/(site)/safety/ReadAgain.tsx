"use client";

/**
 * The sentence after "Read <time>.": when the page reads again. A visitor who was handed an old copy (see
 * lib/safety/copy-age.ts) is told so in its place while the page asks for a newer one, which then takes
 * over without a reload. The data and the feed beside the page are asked for once in the same go, so a
 * reader who opens them next does not get an old copy of those.
 */
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { ASK_AFTER_MS, DATA_PATH, FEED_PATH, afterAsking, copyIsOld, readAtOf, type CopyAnswer } from "../../../lib/safety/copy-age";

type Phase = "kept" | "asking" | "no-answer";

const WORDS: Record<Phase, string> = {
  kept: "The page reads again when someone opens it, at most once a minute.",
  asking: "That is an old copy: the page is reading again now and changes by itself in a few seconds.",
  "no-answer": "That is an old copy, and no newer one has come back: reload the page to try again.",
};

/** The copy the server has now. The request also makes it read again, as any visit does. Null: no answer in time. */
async function serversCopy(withinMs: number): Promise<CopyAnswer | null> {
  try {
    const answer = await fetch(window.location.pathname, { cache: "no-store", signal: AbortSignal.timeout(withinMs) });
    if (!answer.ok) return null;
    return { serverMs: Date.parse(answer.headers.get("date") ?? ""), readAt: readAtOf(await answer.text()) };
  } catch {
    return null;
  }
}

export function ReadAgain({ readAt }: { readAt: string }) {
  const router = useRouter();
  const [phase, setPhase] = useState<Phase>("kept");

  useEffect(() => {
    let timer = 0;
    let done = false;
    const askUntilNewer = async () => {
      let said = false;
      for (const wait of ASK_AFTER_MS) {
        await new Promise<void>((next) => (timer = window.setTimeout(next, wait)));
        // The first request has two seconds, so a slow answer does not keep the page from saying that it is old.
        const step = afterAsking(readAt, await serversCopy(wait === 0 ? 2_000 : 15_000));
        if (done) return;
        if (step === "not-old") return setPhase("kept");
        // Only now, with a newer copy seen: when the request of a refresh is lost, the router loads the page
        // anew, and without a line that is the browser's own error page in place of this one.
        if (step === "take") router.refresh();
        if (said) continue;
        said = true;
        setPhase("asking");
        for (const path of [DATA_PATH, FEED_PATH]) void fetch(path).catch(() => undefined);
      }
      setPhase("no-answer");
    };
    if (copyIsOld(readAt, Date.now())) void askUntilNewer();
    else setPhase("kept");
    return () => {
      done = true;
      window.clearTimeout(timer);
    };
  }, [readAt, router]);

  return (
    <>
      <span aria-live="polite" className={phase === "kept" ? undefined : "sf-old-copy"} data-read-at={readAt}>
        {WORDS[phase]}
      </span>
      <noscript> Without JavaScript, reload it once to see the newest reading.</noscript>
    </>
  );
}
