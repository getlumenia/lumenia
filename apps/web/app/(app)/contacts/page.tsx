"use client";

/**
 * /contacts — the people you've paid, built entirely from YOUR OWN local history (lib/contacts),
 * never a server address book. Each row lets you pay them again (straight to their account) or ask
 * them for money. Honest empty state. No name leaves the browser; an account is only looked up on the
 * public ledger, once, to know when it was opened (lib/lookalike-memory.ts).
 */
import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useWallet } from "../../../lib/wallet";
import { knownAddresses, loadContacts, type Contact } from "../../../lib/contacts";
import { mergeAges, NO_AGES, peopleAgesNeeded, peopleRows, type Ages } from "../../../lib/lookalike";
import { neverRead, readAndKeep } from "../../../lib/lookalike-memory";
import { shortAddress } from "../../../lib/account-label";
import { formatUsd } from "../../../lib/money";
import { copy } from "../../../lib/copy";
import { PersonChip } from "../../../components/brand/PersonChip";
import { MoneyCard } from "../../../components/brand/MoneyCard";

/** A name as PersonChip shows it: its first word. */
function firstWord(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}

export default function ContactsPage() {
  const { status, account, accounts } = useWallet();
  const [contacts, setContacts] = useState<Contact[]>([]);

  useEffect(() => {
    setContacts(loadContacts());
  }, []);

  /* Two things a row of first names hides (lib/lookalike.ts peopleRows). An account built to pass for
     another one this phone knows: it loses its pay button once the ledger says it was opened later, and
     never gets it back (lib/lookalike-memory.ts keeps it), and while the ledger cannot say, both lose it;
     a pair the ledger cannot order is kept too, and both stay without it. And two different accounts
     under one name, told apart by their short address. The ledger is asked about rows that resemble
     another account, and once, a few at a time, about every row it was never asked about: a row paid
     before this check existed was never read, and a copy closes its account after use, so its opening is
     kept while the ledger still shows it. Above the early returns, like every hook. */
  const known = useMemo(() => (status === "ready" ? knownAddresses(accounts) : null), [status, accounts]);
  const [ages, setAges] = useState<Ages>(NO_AGES);
  /* A row whose check could not be made offers "Check again" (lib/lookalike.ts PersonRow.retry), which
     asks the ledger again; the row keeps its words, busy, until the answer replaces them. A row the
     ledger cannot order offers nothing: asking again would give the same answer. */
  const [agesAsked, setAgesAsked] = useState(0);
  const [retrying, setRetrying] = useState(false);
  useEffect(() => {
    if (!known) return;
    const addresses = contacts.map((c) => c.address);
    const toRead = [...new Set([...peopleAgesNeeded(contacts, known), ...neverRead(addresses)])];
    if (toRead.length === 0) return;
    let alive = true;
    void readAndKeep(addresses, toRead, known).then((read) => {
      if (!alive) return;
      setAges((had) => mergeAges(had, read));
      setRetrying(false);
    });
    return () => {
      alive = false;
    };
  }, [contacts, known, agesAsked]);

  if (status === "loading") return <p className="py-10 text-center text-ink-soft">Loading…</p>;

  if (!account || contacts.length === 0) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <h1 className="text-xl font-bold text-ink">No people yet</h1>
        <p className="max-w-xs text-ink-soft">
          When you pay someone&apos;s request, they show up here, so you can pay or ask them again in
          a tap.
        </p>
        <Link href="/home" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          Back home
        </Link>
      </div>
    );
  }

  const rows = peopleRows(contacts, known ?? [], ages, firstWord, shortAddress);

  return (
    <div className="flex flex-col gap-4 py-4">
      <header>
        <h1 className="text-xl font-bold text-ink">People</h1>
        <p className="mt-1 text-sm text-ink-soft">Everyone you&apos;ve paid, kept only on this phone.</p>
      </header>

      <div className="flex flex-col gap-3">
        {contacts.map((c, i) => {
          const row = rows[i]!;
          return (
            <MoneyCard key={c.address} className="flex flex-col gap-3 p-4">
              <div className="flex items-center justify-between gap-3">
                <PersonChip name={c.name} />
                <p className="text-sm text-ink-soft">
                  last {formatUsd(c.lastAmount)}
                  {c.count > 1 ? ` · ${c.count}×` : ""}
                </p>
              </div>
              {row.flag && (
                <p className="text-sm text-danger" data-testid="contact-lookalike">
                  {row.flag}
                </p>
              )}
              {row.retry && (
                <button
                  type="button"
                  onClick={() => {
                    setRetrying(true);
                    setAgesAsked((n) => n + 1);
                  }}
                  disabled={retrying}
                  aria-busy={retrying}
                  className="self-start text-sm font-semibold text-money underline-offset-2 hover:underline"
                  data-testid="contact-check-again"
                >
                  {retrying ? copy.lookalike.checking : copy.lookalike.checkAgain}
                </button>
              )}
              {row.checking && (
                <p className="text-sm text-ink-soft" data-testid="contact-checking">
                  {copy.lookalike.checkingAccount}
                </p>
              )}
              {row.sameName && (
                <p className="text-xs text-ink-soft" data-testid="contact-same-name">
                  {row.sameName}
                </p>
              )}
              <div className="flex gap-2">
                {row.payAgain && (
                  <Link
                    href={`/send?to=${encodeURIComponent(c.address)}&reqName=${encodeURIComponent(c.name)}`}
                    className="flex h-10 flex-1 items-center justify-center rounded-full bg-money text-sm font-semibold text-primary-foreground"
                  >
                    Pay again
                  </Link>
                )}
                {/* An ask link is not addressed to anyone — it goes to whoever you share it
                    with. The label says what it does, not whom it targets ("Ask" next to a
                    person implied a continuity the link doesn't carry). */}
                <Link
                  href="/request"
                  aria-label="Create a link that asks for money, and share it with anyone"
                  className="flex h-10 flex-1 items-center justify-center rounded-full border border-line text-sm font-semibold text-ink"
                >
                  Ask for money
                </Link>
              </div>
            </MoneyCard>
          );
        })}
      </div>
    </div>
  );
}
