/**
 * LookalikeStop: what a screen shows instead of a pay button when the account it was asked to pay
 * is not one this phone knows but was built to pass for one (lib/lookalike.ts). A refusal with its
 * reason, not a warning to tap through. Server-safe (no client JS).
 */
import Link from "next/link";
import { copy } from "@/lib/copy";
import type { Standing } from "@/lib/lookalike";

/** Of which known account it is a copy, in the words of lib/copy.ts. */
export function lookalikeOf(standing: Extract<Standing, { kind: "lookalike" }>, firstName: (name: string) => string): string {
  const known = standing.known;
  if (known.kind === "own") return copy.lookalike.ofOwn;
  if (known.kind === "saved") return copy.lookalike.ofSaved;
  return copy.lookalike.ofPaid(firstName(known.name ?? ""));
}

export function LookalikeStop({
  standing,
  firstName,
}: {
  standing: Extract<Standing, { kind: "lookalike" }>;
  /** How the calling screen shortens a name, so the same person reads the same on it. */
  firstName: (name: string) => string;
}) {
  const known = standing.known;
  return (
    <div className="flex flex-col gap-3 py-8 text-center" data-testid="lookalike-stop">
      <h1 className="text-xl font-bold text-ink">{copy.lookalike.title}</h1>
      <p className="text-ink-soft">{copy.lookalike.body(lookalikeOf(standing, firstName))}</p>
      {known.kind === "paid" && known.name && (
        <p className="text-ink-soft">{copy.lookalike.askAgain(firstName(known.name))}</p>
      )}
      <Link href="/home" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
        Back to my money
      </Link>
    </div>
  );
}
