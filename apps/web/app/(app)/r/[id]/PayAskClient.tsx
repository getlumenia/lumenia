"use client";

/**
 * The payer's decision surface. Honest states:
 *  - payer has an account → the ask + "Pay <name>" (hands off to /send, prefilled);
 *  - the ask is the payer's OWN (to === their address) → "this is your own
 *    request" — paying yourself is a guaranteed on-chain rejection (duplicate
 *    claimant destinations), so it never gets a Pay button;
 *  - payer has no account → the ask + the truth (money here arrives as a link) +
 *    a real way in (/demo) + the webview escape hint — the WhatsApp webview has
 *    its own storage, so "no account HERE" must not read as "no account";
 *  - malformed link → "ask them to send it again", never a broken form.
 * The pay state is the SSR default (the page's identity; also keeps LCP at first
 * paint) and holds the button in a loading state until the wallet has answered.
 * request_opened fires once per real view — the nonce is the funnel's join key.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useWallet } from "../../../../lib/wallet";
import { sendEvent } from "../../../../lib/events";
import { formatUsd } from "../../../../lib/money";
import { copy } from "../../../../lib/copy";
import { knownAddresses } from "../../../../lib/contacts";
import { agesNeeded, mergeAges, NO_AGES, payByLinkHref, payGate, readAges, type Ages } from "../../../../lib/lookalike";
import { keepUndecided, readOpening } from "../../../../lib/lookalike-memory";
import { NameIn, PersonChip } from "../../../../components/brand/PersonChip";
import { LookalikeStop } from "../../../../components/brand/LookalikeStop";
import { PrimaryButton } from "../../../../components/brand/PrimaryButton";
import type { Ask } from "../../../../lib/request";

/** First name, capped — button labels are nowrap and must survive 40-char names. */
function shortName(name: string): string {
  return (name.trim().split(/\s+/)[0] ?? name).slice(0, 12);
}

export function PayAskClient({ ask }: { ask: Ask | null }) {
  const { status, account, accounts } = useWallet();
  const router = useRouter();
  const opened = useRef(false);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (ask && !opened.current) {
      opened.current = true;
      void sendEvent("request_opened", ask.nonce);
    }
  }, [ask]);

  /* WHAT THIS PHONE KNOWS (lib/contacts.ts), read once the wallet has answered, and only when the
     account in the link resembles one of those, when each was opened, from the ledger and this
     phone's memory of it (lib/lookalike-memory.ts). Never from the link itself. A pair the ledger
     cannot order is kept, and neither of the two is paid directly from then on. Above the early
     returns, like every hook. */
  const known = useMemo(() => (status === "ready" && account ? knownAddresses(accounts) : null), [status, account, accounts]);
  const [ages, setAges] = useState<Ages>(NO_AGES);
  const [agesAsked, setAgesAsked] = useState(0);
  /** "Check again" was pressed: the refusal stays, busy, until the new answer replaces the old one. */
  const [retrying, setRetrying] = useState(false);
  const to = ask?.to;
  useEffect(() => {
    if (!to || !known) return;
    const needed = agesNeeded(to, known);
    if (needed.length === 0) return;
    let alive = true;
    void readAges(needed, readOpening).then((read) => {
      if (!alive) return;
      keepUndecided([to], known, read);
      setAges((had) => mergeAges(had, read));
      setRetrying(false);
    });
    return () => {
      alive = false;
    };
  }, [to, known, agesAsked]);

  if (!ask) {
    return (
      <div className="py-16 text-center">
        <h1 className="text-xl font-bold text-ink">{copy.errors.notFound}</h1>
        <p className="mt-2 text-ink-soft">{copy.pay.invalid}</p>
        {/* A malformed link may be a brand-new visitor's first contact — never a wall. */}
        <div className="mt-4 flex flex-col items-center gap-2">
          <Link href="/try" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
            {copy.pay.tryDemo}
          </Link>
          <Link href="/" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
            See what Lumenia is
          </Link>
        </div>
      </div>
    );
  }

  const ownRequest = !!account && !!ask.to && ask.to === account.address;
  /* A copy of an account this phone knows, one that resembles it when the ledger cannot say which
     was opened first, and an account on record this phone once could not order against a lookalike,
     are refused here, before the pay button, and again on /send, which also pays no account that is
     not open (lib/lookalike.ts payGate, directGate). The way forward is the amount paid with a money
     link, which needs no account address, and which answers no request: the refused request is most
     often a forged one, and its writer must not be the one the link goes "back" to
     (lib/lookalike.ts payByLinkHref). */
  const gate = ask.to && !ownRequest ? payGate(ask.to, known, ages) : null;
  const byLink = payByLinkHref(ask.amount);
  if (account && gate?.kind === "stop") {
    return (
      <LookalikeStop
        standing={gate.standing}
        firstName={shortName}
        pay={{ name: shortName(ask.name), href: byLink }}
        retrying={retrying}
        onRetry={() => {
          setRetrying(true);
          setAgesAsked((n) => n + 1);
        }}
      />
    );
  }

  function pay() {
    const q = new URLSearchParams({ a: ask!.amount, req: ask!.nonce, reqName: ask!.name });
    if (ask!.to) q.set("to", ask!.to);
    router.push(`/send?${q.toString()}`);
  }

  async function copyPageLink() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard blocked */
    }
  }

  return (
    <div className="flex flex-col items-center gap-4 py-8 text-center">
      <PersonChip name={ask.name} />
      <div>
        <p className="text-sm text-ink-soft">
          <NameIn words={copy.pay.asksFor} name={ask.name} />
        </p>
        <p className="mt-1 text-5xl font-bold tabular-nums text-ink">{formatUsd(ask.amount)}</p>
      </div>

      {ownRequest ? (
        <>
          <p className="font-semibold text-ink">{copy.pay.ownRequestTitle}</p>
          <p className="max-w-xs text-sm text-ink-soft">{copy.pay.ownRequestBody}</p>
          <Link href="/home" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
            Back to my money →
          </Link>
        </>
      ) : status === "loading" || account ? (
        <>
          <p className="max-w-xs text-sm text-ink-soft">{copy.pay.sub}</p>
          <div className="w-full max-w-xs">
            {/* Held while the wallet answers, and while what this phone knows of the account in the
                link is read (gate "wait"): a tap in that window must not reach /send unchecked. */}
            <PrimaryButton
              loading={status === "loading" || gate?.kind === "wait"}
              loadingLabel="One moment…"
              onClick={() => account && pay()}
            >
              {/* One span, one item of the button's flex row: the name's <bdi> keeps normal word spacing. */}
              <span>
                <NameIn words={copy.pay.payCta} name={shortName(ask.name)} /> {formatUsd(ask.amount)}
              </span>
            </PrimaryButton>
          </div>
          <p className="max-w-xs text-xs text-ink-soft">{copy.pay.checkFirstNote(shortName(ask.name))}</p>
        </>
      ) : (
        <>
          <p className="font-semibold text-ink">{copy.pay.noMoneyTitle}</p>
          <p className="max-w-xs text-sm text-ink-soft">{copy.pay.noMoneyBody}</p>
          <p className="max-w-xs text-sm text-ink-soft">{copy.pay.browserHint}</p>
          <button
            onClick={copyPageLink}
            className="h-10 rounded-full border border-line px-4 text-sm font-medium text-ink"
          >
            {copied ? "Copied" : copy.pay.copyPageLink}
          </button>
          <Link
            href="/try"
            className="text-sm font-semibold text-money underline-offset-2 hover:underline"
          >
            {copy.pay.tryDemo} →
          </Link>
        </>
      )}
    </div>
  );
}
