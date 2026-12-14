"use client";

/**
 * Paste a transfer code (tx hash) → plain-language rendering of the public record + an explorer deep
 * link. Real Horizon read (lib/horizon::loadTransfer), and the code that does it is fetched when
 * somebody reaches for the box, not with the page (lib/on-demand.ts).
 */
import { useState } from "react";
import { explorerTx } from "../../../../lib/network";
import { loadTransfer, warmLedger } from "../../../../lib/on-demand";

// The lookup itself follows the ACTIVE network (lib/horizon), so the link has to as well —
// hardcoding testnet meant a mainnet build found a real transaction and then sent the user to an
// explorer URL that 404s.
const explorer = (h: string) => explorerTx(h);

export function VerifyForm() {
  const [code, setCode] = useState("");
  const [state, setState] = useState<"idle" | "loading" | "found" | "missing" | "error" | "unread">("idle");
  const [result, setResult] = useState<{ successful: boolean; createdAt: string } | null>(null);

  async function check(e: React.FormEvent) {
    e.preventDefault();
    const hash = code.trim();
    if (!/^[a-f0-9]{64}$/i.test(hash)) {
      setState("error");
      return;
    }
    setState("loading");
    try {
      const r = await loadTransfer(hash);
      if (!r) return setState("missing");
      setResult(r);
      setState("found");
    } catch {
      setState("unread"); // the code is well formed; it is the check that did not happen
    }
  }

  return (
    <>
      <form onSubmit={check} className="tool-form">
        <input
          value={code}
          onChange={(e) => setCode(e.target.value)}
          onFocus={warmLedger}
          placeholder="Transfer code"
          aria-label="Transfer code"
          className="tool-input tool-input-mono"
        />
        <button className="pg-btn pg-btn-primary tool-submit">Check</button>
      </form>

      {state === "loading" && <p className="tool-status">Checking the public record…</p>}
      {state === "error" && <p className="tool-error">That doesn&apos;t look like a valid transfer code.</p>}
      {state === "unread" && (
        <p className="tool-error">We couldn&apos;t read the public record just now. Try again in a moment.</p>
      )}
      {state === "missing" && <p className="tool-status">No transfer found with that code.</p>}
      {state === "found" && result && (
        <div className="tool-card">
          <p className="tool-card-head" data-tone="accent">
            {result.successful ? "✓ Real and confirmed" : "This transfer did not complete"}
          </p>
          <p className="tool-note">
            Recorded on {new Date(result.createdAt).toLocaleString()} on the public ledger.
          </p>
          <a href={explorer(code.trim())} target="_blank" rel="noreferrer" className="tool-link">
            See the full record ↗
          </a>
        </div>
      )}
    </>
  );
}
