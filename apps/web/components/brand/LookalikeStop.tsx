/**
 * LookalikeStop: what /send and /r show instead of a pay button when the account they were asked to
 * pay is a copy of one this phone knows (newer than it), resembles one and the ledger cannot say
 * which was opened first, was found before to be a copy or could not be ordered against a lookalike
 * then, or could not be checked at all (lib/lookalike.ts). A refusal with its reason and a way
 * forward, never a warning to tap through, and never a "pay anyway": the words come from
 * refusalWords, and the way forward is a money link, which needs no account address and so cannot be
 * pointed at a copy. The link answers no request (payByLinkHref, withoutRequest), and the words say to
 * send it in a chat the person already uses with that name: a refused request is most often a forged
 * one. "Check again" only where asking again can change the answer (asksAgain).
 * Rendered by client screens only (it takes a click handler).
 */
import Link from "next/link";
import { copy } from "@/lib/copy";
import { asksAgain, refusalWords, type Refusal } from "@/lib/lookalike";

export function LookalikeStop({
  standing,
  firstName,
  pay,
  onRetry,
  retrying = false,
}: {
  standing: Refusal;
  /** How the calling screen shortens a name, so the same person reads the same on it. */
  firstName: (name: string) => string;
  /** The person a money link can still pay, and how the screen starts one: a place to go, or a step on the same screen. */
  pay?: { name: string; href: string } | { name: string; onClick: () => void };
  /** Asks the ledger again, for a check that could not be made. Offered only while asking again can answer it. */
  onRetry?: () => void;
  /** Asking again: the refusal stays, with a busy button, until the answer replaces it. */
  retrying?: boolean;
}) {
  const words = refusalWords(standing, firstName, pay?.name);
  const quiet = "text-sm font-semibold text-money underline-offset-2 hover:underline";
  return (
    <div className="flex flex-col gap-3 py-8 text-center" data-testid="lookalike-stop">
      <h1 className="text-xl font-bold text-ink">{words.title}</h1>
      {words.lines.map((line) => (
        <p key={line} className="text-ink-soft">
          {line}
        </p>
      ))}
      {asksAgain(standing) && onRetry && (
        <button type="button" onClick={onRetry} disabled={retrying} aria-busy={retrying} className={quiet}>
          {retrying ? copy.lookalike.checking : copy.lookalike.checkAgain}
        </button>
      )}
      {pay &&
        ("href" in pay ? (
          <Link href={pay.href} className={quiet}>
            {copy.lookalike.payByLinkCta}
          </Link>
        ) : (
          <button type="button" onClick={pay.onClick} className={quiet}>
            {copy.lookalike.payByLinkCta}
          </button>
        ))}
      <Link href="/home" className="text-sm text-ink-soft underline-offset-2 hover:underline">
        Back to my money
      </Link>
    </div>
  );
}
