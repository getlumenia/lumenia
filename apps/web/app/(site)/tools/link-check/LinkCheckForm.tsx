"use client";

/**
 * Paste a money link → is it still waiting, claimed, or returned? CLIENT-SIDE ONLY, and it NEVER
 * transmits the link's #fragment (the bearer key = cash): it reads only the public balance id from
 * the query and checks the ledger. The disclosure below says so explicitly.
 *
 * The code that reads the ledger is fetched when somebody reaches for the box, not with the page
 * (lib/on-demand.ts): most visitors read this page and leave.
 */
import { useState } from "react";
import { loadLinkStatus, warmLedger } from "../../../../lib/on-demand";

export function LinkCheckForm() {
  const [link, setLink] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "pending" | "settled" | "error" | "unknown">("idle");

  async function check(e: React.FormEvent) {
    e.preventDefault();
    let balanceId = "";
    try {
      const u = new URL(link.trim());
      balanceId = u.searchParams.get("b") ?? ""; // ONLY the public id — never the #fragment
    } catch {
      /* not a URL */
    }
    if (!/^[a-f0-9]{72}$/i.test(balanceId)) {
      setState("error");
      return;
    }
    setState("loading");
    try {
      setState(await loadLinkStatus(balanceId));
    } catch {
      setState("unknown"); // the link is well formed; it is the check that did not happen
    }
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
          onChange={(e) => setLink(e.target.value)}
          onFocus={warmLedger}
          placeholder="Paste a money link"
          aria-label="Money link"
          className="tool-input"
        />
        <button className="pg-btn pg-btn-primary tool-submit">Check</button>
      </form>

      {state === "loading" && <p className="tool-status">Checking…</p>}
      {state === "error" && <p className="tool-error">That doesn&apos;t look like a valid money link.</p>}
      {state === "unknown" && (
        <p className="tool-error">We couldn&apos;t check this link just now. Try again in a moment.</p>
      )}
      {state === "pending" && (
        <div className="tool-card">
          <p className="tool-note">
            ⏳ Still waiting to be claimed. If nobody claims it in 7 days, the sender can take it back. It does not happen by itself: until they do, whoever holds the link can still claim it.
          </p>
        </div>
      )}
      {state === "settled" && (
        <div className="tool-card">
          <p className="tool-note">
            ✓ This link is done. The money has been claimed, or the sender took it back.
          </p>
        </div>
      )}
    </>
  );
}
