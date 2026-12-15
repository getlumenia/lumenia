"use client";

/**
 * Paste a money link: is it still waiting, claimed, or back with its sender? CLIENT-SIDE ONLY, and
 * the link's key (everything after the '#', which is cash) is neither read nor sent anywhere. The
 * disclosure below says so. Which link it is: lib/pasted-link.ts. What the answer says:
 * lib/link-check.ts.
 *
 * An answer belongs to the text it was asked about. It goes as soon as the box changes, and one that
 * arrives after that is not shown: "still waiting" must never stand under another link.
 *
 * The code that reads the ledger is fetched when somebody reaches for the box, not with the page
 * (lib/on-demand.ts): most visitors read this page and leave.
 */
import { useRef, useState } from "react";
import { answerWords, checkLink, type LinkAnswer } from "../../../../lib/link-check";
import { mainnetConfig, testnetConfig } from "../../../../lib/network";
import { escrowSendsLinksHome, loadDrop, loadLinkStatus, loadPool, warmLedger } from "../../../../lib/on-demand";
import { notCheckedWords, readPastedLink } from "../../../../lib/pasted-link";

type View =
  | { step: "idle" | "loading" }
  | { step: "refused"; words: string }
  | { step: "answered"; answer: LinkAnswer; mainnet: boolean };

/** A date in this phone's own words. Only ever rendered after a press, so it never reaches the server. */
function whenLabel(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const MARK: Record<LinkAnswer["state"], string> = { waiting: "⏳ ", late: "⏳ ", done: "✓ ", full: "✓ ", nothing: "", unread: "" };

export function LinkCheckForm() {
  const [link, setLink] = useState("");
  const [view, setView] = useState<View>({ step: "idle" });
  const question = useRef(0); // which check the box is at: an answer to an earlier one is too late

  function change(text: string) {
    question.current++;
    setLink(text);
    setView({ step: "idle" });
  }

  async function check(e: React.FormEvent) {
    e.preventDefault();
    const asked = ++question.current;
    const pasted = readPastedLink(link, window.location.host);
    if (pasted.kind !== "practice" && pasted.kind !== "escrow") {
      setView({ step: "refused", words: notCheckedWords(pasted) });
      return;
    }
    setView({ step: "loading" });
    const mainnet = pasted.kind === "escrow" && pasted.mainnet;
    const answer = await checkLink(
      pasted,
      mainnet ? mainnetConfig() : testnetConfig(),
      { balance: loadLinkStatus, drop: loadDrop, pool: loadPool, sendsHome: escrowSendsLinksHome },
      Math.floor(Date.now() / 1000),
    );
    if (asked === question.current) setView({ step: "answered", answer, mainnet });
  }

  return (
    <>
      <div className="tool-notice">
        This check happens entirely in your browser. We only look at the public part of the link. The
        secret key part is never sent anywhere. Still, treat a money link like cash: keep it private.
      </div>

      <form onSubmit={check} className="tool-form" style={{ marginTop: "18px" }}>
        <input
          value={link}
          onChange={(e) => change(e.target.value)}
          onFocus={warmLedger}
          placeholder="Paste a money link"
          aria-label="Money link"
          className="tool-input"
        />
        <button className="pg-btn pg-btn-primary tool-submit">Check</button>
      </form>

      <div role="status">
        {view.step === "loading" && <p className="tool-status">Checking…</p>}
        {view.step === "refused" && <p className="tool-error">{view.words}</p>}
        {view.step === "answered" &&
          (view.answer.state === "unread" ? (
            <p className="tool-error">{answerWords(view.answer, whenLabel)}</p>
          ) : (
            <div className="tool-card">
              <p className="tool-note">
                {MARK[view.answer.state]}
                {answerWords(view.answer, whenLabel)}
              </p>
              {/* Somebody can hand over a practice link as if it were money. */}
              {!view.mainnet && view.answer.state !== "nothing" && (
                <p className="tool-fine">This is a practice link. Practice money has no value.</p>
              )}
            </div>
          ))}
      </div>
    </>
  );
}
