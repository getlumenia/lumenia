"use client";

/**
 * /send-out — sending your dollars to an exchange so you can turn them into local money.
 *
 * Deliberately NOT the same screen as /send. Sending to a person is a link; sending to
 * an exchange is a payment to a shared deposit account that only credits you if the
 * reference tag is right. Get the tag wrong and the money lands in the exchange's
 * common pot with nothing to say it was yours. That is the single biggest way someone
 * loses money here, so this screen is built around avoiding it:
 *
 *   - it prefers an address that carries its own tag (muxed M…), where the mistake
 *     cannot be made,
 *   - it reads a deposit link/QR (SEP-7) so the address and tag arrive already paired,
 *   - and when it's a plain address it demands the tag and looks the destination up
 *     first (does it exist, can it hold these dollars, does it declare memo-required).
 *
 * Then it makes you read a review screen before anything is signed. No technical error
 * codes reach this surface; the honest statement is that nothing moved.
 *
 * Vocabulary: the money surfaces stay in money-and-people language ("the exchange",
 * "reference tag"). One deliberate exception: the network is named outright, because
 * the user has to pick it from a dropdown on the exchange's own screen and picking the
 * wrong one destroys the money. Not naming it there would be a vocabulary rule enforced
 * at the user's expense.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowLeft } from "lucide-react";
import { useWallet } from "../../../lib/wallet";
import { loadBalance } from "../../../lib/on-demand";
import {
  checkDestination,
  guessOtherNetwork,
  memoTextBytes,
  parseDestination,
  parsePaymentUri,
  sendOut,
  MEMO_TEXT_MAX_BYTES,
  PayoutUncertainError,
  type DestinationCheck,
  type MemoKind, payoutVerdict } from "../../../lib/payout";
import { isNeedsBackup, isNeedsPassword } from "../../../lib/signer-error";
import { pinnedUsdcIssuer } from "../../../lib/tx-guard";
import { formatUsd, sanitizeAmountInput } from "../../../lib/money";
import { sendEvent } from "../../../lib/events";
import { copy } from "../../../lib/copy";
import { firstUseOf, knownAddresses, readSavedDestination, SAVED_DESTINATION_KEY, savedHeldBack } from "../../../lib/contacts";
import { destinationCheck, directAgesNeeded, standingOf } from "../../../lib/lookalike";
import { forgetInPairs, keepOpeningsOf, readAndKeep } from "../../../lib/lookalike-memory";
import { shortAddress } from "../../../lib/account-label";
import { clearToPost, isEarlierSend, numberIsUsed, setAside } from "../../../lib/refused-sends";
import { useLandedAfterAll } from "../../../lib/use-landed-after-all";
import { GoHome } from "../../../components/brand/GoHome";
import { MoneyCard } from "../../../components/brand/MoneyCard";
import { PrimaryButton } from "../../../components/brand/PrimaryButton";
import { activeNetwork, explorerTx } from "../../../lib/network";

import { netKey } from "../../../lib/scoped-store";
const explorer = explorerTx;
/** Draft of the form, kept only for this tab so an unlock detour doesn't wipe it. */
const DRAFT_KEY = () => netKey("lumenia.sendout.draft");
/**
 * The last destination that actually WORKED, kept on this device. Reusing it is both
 * the fastest path and the safest one: the second cash-out repeats an address the
 * ledger already accepted, instead of another paste that could carry a typo or a
 * hijacked clipboard. Local only; never sent anywhere. lib/contacts.ts reads it too:
 * it is one of the accounts this phone knows (lib/lookalike.ts).
 */
const SAVED_KEY = SAVED_DESTINATION_KEY;
/**
 * A payment that was handed over and never ruled on. Kept on the device because the screen that
 * says "don't send it again yet" is worthless if the back button, a tab reopened later or a plain
 * reload turns it back into a form. Cleared only when the person says they have checked.
 */
const PENDING_KEY = () => netKey("lumenia.sendout.pending");

interface SavedDestination {
  address: string;
  memo: string;
  memoKind: MemoKind;
  /** The last cash-out that went there. */
  at: string;
  /**
   * The first one to the same account (lib/contacts.ts firstUseOf): kept when the same account is
   * saved again, another reference tag on it included, and started again only when the account
   * changes. Absent on a record written before 2026-12-20.
   */
  firstAt?: string;
}

interface PendingPayout {
  amount: string;
  at: string;
  /**
   * The payment's own transaction hash, known BEFORE it was handed to the sponsor and written
   * here first. It is what lets a reload ask the ledger what happened instead of assuming
   * nothing did. Absent only on a record written by a build older than this field.
   */
  hash?: string;
  /** Unix ms of the payment's own time bound: the last moment a ledger may include it. */
  retrySafeAfter?: number;
  /**
   * The paying account and the payment's sequence number. With them lib/payout.ts payoutVerdict
   * can rule that the payment never happened, on the ledger's time and not this device's. Absent
   * on a record written before 2026-12-12: that one is cleared by hand.
   */
  source?: string;
  sequence?: string;
}

/** What the ledger said about a held payment, for the screen that asked. */
type PendingCheck = "not-yet" | "unreachable";

/**
 * The kind a TYPED tag is sent as. "none" is what a saved muxed destination and an older draft
 * carry, and it is not a choice a person can make here: a tag typed under it was shown on the
 * review screen and then left out of the payment (lib/payout.ts now refuses that instead of
 * dropping it). Restoring either record therefore lands on the picker's default, letters and
 * numbers, unless the record says numbers only.
 */
type TypedMemoKind = Exclude<MemoKind, "none">;
function typedKind(kind: MemoKind | undefined): TypedMemoKind {
  return kind === "id" ? "id" : "text";
}

type Step = "form" | "review" | "done";

/** The undecided payment this device keeps, whichever tab handed it over; null when there is none, or storage is blocked. */
function heldPayment(): PendingPayout | null {
  try {
    return JSON.parse(localStorage.getItem(PENDING_KEY()) ?? "null") as PendingPayout | null;
  } catch {
    return null;
  }
}

/** Let go of the one that was settled, and never of another tab's: that record is all there is to ask the ledger by. */
function letGo(hash: string | undefined): void {
  if (!hash || heldPayment()?.hash !== hash) return;
  try {
    localStorage.removeItem(PENDING_KEY());
  } catch {
    /* storage blocked: nothing was written to remove */
  }
}

export default function SendOutPage() {
  const { status, account, accounts, getSigner, unlocked } = useWallet();
  const router = useRouter();

  const [balance, setBalance] = useState<string | null>(null);
  /** Old-issuer practice dollars this account still holds; shown as such, never as spendable. */
  const [legacy, setLegacy] = useState<string | null>(null);
  const [raw, setRaw] = useState("");
  const [memo, setMemo] = useState("");
  const [memoKind, setMemoKind] = useState<TypedMemoKind>("text");
  /** The saved destination the form was filled from, so its tag kind is let go of when the address changes. */
  const filledFrom = useRef<string | null>(null);
  const [amount, setAmount] = useState("");
  const [step, setStep] = useState<Step>("form");
  const [checking, setChecking] = useState(false);
  const [check, setCheck] = useState<DestinationCheck | null>(null);
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  /** One payment at a time, whatever React has rendered: two taps in one frame both see `busy` false. */
  const sending = useRef(false);
  const [error, setError] = useState("");
  /** The error is a refusal whose way forward is to forget the saved address (lib/lookalike.ts destinationCheck). */
  const [forgetOffered, setForgetOffered] = useState(false);
  /** The account has no password yet — a different errand from a locked one, and /unlock can't do it. */
  const [needsPassword, setNeedsPassword] = useState(false);
  /** Real money with the pilot retired and no backup yet: /pilot's secure step (lib/wallet.tsx getSigner). */
  const [needsBackup, setNeedsBackup] = useState(false);
  /** Handed to the network, never confirmed. Its own screen, because it is not an error. */
  const [pending, setPending] = useState<PendingPayout | null>(null);
  const [checkingPending, setCheckingPending] = useState(false);
  const [pendingCheck, setPendingCheck] = useState<PendingCheck | null>(null);
  const [hash, setHash] = useState("");
  const [copiedProof, setCopiedProof] = useState(false);
  const [saved, setSaved] = useState<SavedDestination | null>(null);
  /** What the review says about a copy of the address this phone has on record (lib/lookalike.ts destinationCheck). */
  const [copyWarning, setCopyWarning] = useState<string | null>(null);
  const [landedLate, setLandedLate] = useState(0);
  // A payment this screen called refused is on the ledger after all: its words go, and the balance is old.
  useLandedAfterAll(() => {
    setError("");
    setLandedLate((n) => n + 1);
  });

  useEffect(() => {
    if (account)
      void loadBalance(account.address).then((b) => {
        setBalance(b?.usd ?? "0");
        setLegacy(b?.legacyUsd ?? null);
      });
  }, [account, landedLate]);

  // Restore a draft after the unlock detour. Retyping a deposit address is exactly where
  // a typo gets introduced, so losing the form to a password prompt would be its own
  // hazard. Nothing secret is kept here: an address and an amount, for this tab only.
  useEffect(() => {
    // Read first, and on its own: an undecided payment has to reach the screen even if the draft
    // below is unreadable.
    const record = heldPayment();
    if (record) {
      setPending(record);
      // A held payment with a hash can be settled by the ledger. Ask straight away: most
      // reloads land here seconds after the hand-over, when the answer is already on record.
      void settlePending(record);
    }
    try {
      const draft = sessionStorage.getItem(DRAFT_KEY());
      if (draft) {
        const d = JSON.parse(draft) as { raw?: string; memo?: string; memoKind?: MemoKind; amount?: string };
        if (d.raw) setRaw(d.raw);
        if (d.memo) setMemo(d.memo);
        if (d.memoKind) setMemoKind(typedKind(d.memoKind));
        if (d.amount) setAmount(d.amount);
      }
      const last = localStorage.getItem(SAVED_KEY());
      if (last) setSaved(JSON.parse(last) as SavedDestination);
    } catch {
      /* storage blocked — the form just starts empty */
    }
  }, []);

  /* When the saved address was opened, read once and kept (lib/lookalike-memory.ts): an address sent to
     before this phone read what it sends to was never read, and a copy closes its account after use, so
     later the ledger could no longer date it against a real address entered after it. */
  const savedAddress = saved?.address;
  useEffect(() => {
    if (savedAddress) void keepOpeningsOf([savedAddress]);
  }, [savedAddress]);

  /**
   * THE PASTED ADDRESS AGAINST WHAT THIS PHONE KNOWS (lib/lookalike.ts): its own accounts, the people
   * it paid, and the address it sent out to before (lib/contacts.ts knownAddresses). One of its own
   * accounts is a mistake. An address that is none of them but starts and ends like one is asked
   * about on the ledger: newer than it, it was built to be mistaken for it, and it is refused; when
   * the ledger cannot say, nothing is sent, and the pair is kept on this phone so that neither is used
   * again, until the person forgets the saved one (forgetSaved). Older than it, the one on record is the
   * copy, and the review says so; a copy is kept too (lib/lookalike-memory.ts), so a saved one is not
   * offered again, the address just entered counts in its place, and the copy is refused here, on /send
   * and on /r. The address itself is always read, and its opening kept, as /send does with an account it
   * pays, so a saved address is dated while its account is open. Compared by account, so another
   * reference tag on the same exchange account (a muxed M... address) is the same account. Read when
   * asked, so it holds at the review and again at the send. Never throws: a read that fails is an
   * unknown opening, and an address that resembles nothing goes on without it.
   */
  async function againstKnown(address: string): Promise<ReturnType<typeof destinationCheck>> {
    const known = knownAddresses(accounts);
    const ages = await readAndKeep([address], directAgesNeeded(address, known), known);
    return destinationCheck(standingOf(address, known, ages), shortAddress);
  }

  function useSaved() {
    if (!saved || savedHeldBack(saved)) return;
    setRaw(saved.address);
    setMemo(saved.memo);
    // A saved muxed address carries kind "none" and no tag; the picker starts on its default.
    setMemoKind(typedKind(saved.memoKind));
    filledFrom.current = saved.address;
    setError("");
  }

  /**
   * The saved address goes, and what this phone found about it stays (lib/lookalike-memory.ts): a copy is
   * still refused wherever it is asked for, and one of a pair the ledger could not order is held back
   * alone, so the other, entered from the exchange's own page, may be sent to.
   */
  function forgetSaved() {
    if (saved) forgetInPairs(saved.address);
    setSaved(null);
    setForgetOffered(false);
    setError("");
    try {
      localStorage.removeItem(SAVED_KEY());
    } catch {
      /* nothing to clear */
    }
  }

  // A deposit link can name the amount too. Take it while the field is untouched, so a
  // pasted link fills the whole form instead of stalling on "enter an amount".
  useEffect(() => {
    const parsed = parsePaymentUri(raw);
    if (parsed?.amount) setAmount((a) => (a === "" ? parsed.amount! : a));
  }, [raw]);

  // A pasted deposit link carries the address and the tag together; a pasted address
  // is just an address. Both end up as the same three values.
  const uri = parsePaymentUri(raw);
  const destination = parseDestination(uri?.destination ?? raw);
  const tagFromLink = Boolean(uri?.memo);
  const effectiveMemo = tagFromLink ? uri!.memo! : memo.trim();
  const effectiveMemoKind: TypedMemoKind = tagFromLink ? typedKind(uri!.memoKind) : memoKind;

  /**
   * FINISH THE SEND THE PASSWORD WAS FOR.
   *
   * A locked account sends the person to /unlock and back, and they then had to press the button a
   * second time — but typing the password IS the confirmation; the second tap carried no new
   * information and read as if the first one had failed.
   *
   * Auto-continuing a REAL MONEY transfer needs to be narrow, so all five of these must hold, and
   * the flag is consumed before anything is signed:
   *   - the draft was written by this page routing to /unlock (`resumeAt` exists),
   *   - it happened in the last two minutes, so a tab reopened later never fires,
   *   - the account is actually unlocked now, so this cannot run as a bare page visit,
   *   - no payment is already awaiting an answer — the consume below is a storage write and can
   *     fail, and the one-shot ref lasts only as long as this mount, so a remount inside the two
   *     minutes is the one way this could pay an exchange twice with nobody touching anything,
   *   - and it runs at most once, whatever React does with the effect.
   */
  const resumed = useRef(false);
  useEffect(() => {
    if (status !== "ready" || !unlocked || busy || resumed.current || pending) return;
    /* Ask the device as well as React. The mount effect above restores a held payment into state,
       but this effect can run in the same commit and still see `pending` as null; the record on
       the device is the one that is never a render behind. */
    try {
      if (localStorage.getItem(PENDING_KEY())) return;
    } catch {
      /* storage blocked — state is all there is */
    }
    type ResumableDraft = { resumeAt?: number; raw?: string; amount?: string };
    let draft: ResumableDraft | null = null;
    try {
      draft = JSON.parse(sessionStorage.getItem(DRAFT_KEY()) ?? "null") as ResumableDraft | null;
    } catch {
      return;
    }
    if (!draft?.resumeAt || Date.now() - draft.resumeAt > 120_000) return;
    if (!destination || !amount) return; // the restored draft has not landed in state yet
    resumed.current = true;
    // Consumed BEFORE signing: a failure must not leave a live trigger behind.
    try {
      sessionStorage.setItem(DRAFT_KEY(), JSON.stringify({ ...draft, resumeAt: undefined }));
    } catch {
      /* storage blocked — the one-shot ref still holds for this page */
    }
    void confirm();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, unlocked, busy, destination, amount, pending]);

  /* The guards sit BELOW the hook above, not above it — and that is the whole point. Written
     first, they made `useRef`/`useEffect` conditional: a cold /send-out rendered nine hooks and
     then eleven, which is React #310 and a white screen on the cash-out surface. The derived
     values the effect reads come from state alone, so they compute happily before an account
     exists, and the effect's own `status !== "ready"` check does the gating the returns used to. */
  if (status === "loading") return <p className="py-10 text-center text-ink-soft">Loading…</p>;
  if (!account) return <GoHome />;

  const needsTag = Boolean(destination && !destination.muxed);
  // Not a Stellar address? Name the network they actually copied instead of shrugging.
  const otherNetwork = !destination && raw.trim() !== "" ? guessOtherNetwork(uri?.destination ?? raw) : null;
  const memoTooLong = effectiveMemoKind === "text" && memoTextBytes(effectiveMemo) > MEMO_TEXT_MAX_BYTES;
  const memoNotANumber = effectiveMemoKind === "id" && effectiveMemo !== "" && !/^\d+$/.test(effectiveMemo);

  /* One error slot, rendered on both screens that can raise one: `confirm` runs from the review
     screen, and also straight from the form when the unlock detour resumes it. An account with no
     password has to be able to reach the errand from either. */
  const errorBlock = error ? (
    <div className="text-sm text-danger">
      <p>{error}</p>
      {forgetOffered && (
        <button
          type="button"
          onClick={forgetSaved}
          className="mt-1 inline-block font-semibold text-money underline-offset-2 hover:underline"
          data-testid="sendout-forget-saved"
        >
          {copy.lookalike.forgetSavedCta}
        </button>
      )}
      {needsPassword && (
        <Link
          href="/account"
          className="mt-1 inline-block font-semibold text-money underline-offset-2 hover:underline"
        >
          Set a password
        </Link>
      )}
      {needsBackup && (
        <Link href="/pilot" className="mt-1 inline-block font-semibold text-money underline-offset-2 hover:underline">
          Lock it and back it up
        </Link>
      )}
    </div>
  ) : null;

  async function review() {
    setError("");
    setForgetOffered(false);
    setCopyWarning(null);
    if (!destination) return setError("That doesn't look like a deposit address. Copy it again from the exchange.");
    const amt = Math.round(Number.parseFloat(amount) * 100) / 100;
    if (!Number.isFinite(amt) || amt < 0.01) return setError("Enter an amount to send.");
    if (balance !== null && amt > Number.parseFloat(balance)) return setError("That's more than you have.");
    if (needsTag && !effectiveMemo) {
      return setError("Add the reference tag the exchange gave you. Without it your deposit can't be matched to you.");
    }
    if (memoTooLong) return setError(`That tag is too long. ${MEMO_TEXT_MAX_BYTES} characters at most.`);
    if (memoNotANumber) return setError("A number tag can only contain digits.");

    setChecking(true);
    try {
      // What this phone knows comes first: a copy of a known address is refused before the ledger is asked anything else about it.
      const checked = await againstKnown(destination.address);
      if (checked.refusal) {
        setForgetOffered(checked.forget);
        return setError(checked.refusal);
      }
      setCopyWarning(checked.warning);
      /* The asset comes from this build, not from /health. A check that never RAN is not a check
         that passed: the issuer used to be read off the sponsor at mount, and a single failed read
         walked the user to the confirm screen with no existence check, no trustline check and no
         memo-required check — on the screen whose own header calls the missing tag the biggest way
         money is lost here. The pinned constant is also the asset `sendOut` actually sends, so the
         lookup now asks about the dollars that will really leave the account. */
      const result = await checkDestination(destination.address, pinnedUsdcIssuer(activeNetwork().id));
      setCheck(result);
      if (!result.exists) {
        return setError(
          "We can't find that account. Check the address against the exchange character for character, and make sure it's the one it gave you for the Stellar network.",
        );
      }
      if (!result.canHoldDollars) {
        // The most common real failure, and the reason this screen checks first: most
        // Turkish exchanges don't accept these dollars on this network at all. Saying
        // "wrong address" would send people back to re-copy a correct address.
        return setError(
          "That account can't hold these dollars. Most Turkish exchanges can't yet, so this isn't your typo. The guide has the route that does work.",
        );
      }
      setUnderstood(false);
      setStep("review");
    } catch {
      // A failed lookup must not become a green light — we simply can't confirm.
      setError("We couldn't check that address just now. Try again in a moment.");
    } finally {
      setChecking(false);
    }
  }

  /**
   * Ask the public record what became of a held payment, and act on a verdict. Confirmed: it is
   * done, show the record. Rejected, or absent after the last ledger it could have entered: it
   * never moved, say so and free the form. Anything else keeps the warning up, with the reason.
   */
  async function settlePending(held: PendingPayout) {
    if (!held.hash) return; // an older record with no hash can only be cleared by the person
    setCheckingPending(true);
    setPendingCheck(null);
    try {
      const verdict = await payoutVerdict({ hash: held.hash, retrySafeAfter: held.retrySafeAfter, source: held.source, sequence: held.sequence });
      const clear = () => {
        letGo(held.hash);
        setPending(null);
      };
      if (verdict === "confirmed") {
        if (held.source && held.sequence) numberIsUsed({ innerHash: held.hash, source: held.source, sequence: held.sequence });
        clear();
        setAmount(held.amount);
        setHash(held.hash);
        setStep("done");
        return;
      }
      if (verdict === "rejected" || verdict === "never") {
        clear();
        setUnderstood(false);
        setStep("form");
        setError(
          verdict === "rejected"
            ? "The network rejected that payment, so nothing left your account. You can send again."
            : "That payment never reached the public record and can no longer be included, so nothing left your account. You can send again.",
        );
        return;
      }
      setPendingCheck(verdict === "unknown" ? "unreachable" : "not-yet");
    } finally {
      setCheckingPending(false);
    }
  }

  async function confirm() {
    if (!destination || sending.current) return;
    // Handed over and undecided, by this tab or another one: back to that payment, never a second one.
    const held = heldPayment();
    if (held) {
      setPending(held);
      return void settlePending(held);
    }
    // Taken before the ask below waits, so a second tap in the meantime finds this send running.
    sending.current = true;
    setBusy(true);
    // Asked again at the send itself: the review may have been drawn before a payment was recorded.
    const checked = await againstKnown(destination.address);
    if (checked.refusal) {
      sending.current = false;
      setBusy(false);
      setStep("form");
      setForgetOffered(checked.forget);
      return setError(checked.refusal);
    }
    setError("");
    setForgetOffered(false);
    setNeedsPassword(false);
    setNeedsBackup(false);
    /** What was signed and handed over, for a refusal that has to be asked about again. */
    const handed: { payment: PendingPayout | null } = { payment: null };
    try {
      let signer;
      try {
        signer = await getSigner();
      } catch (e) {
        /* An account with NO password is a different errand from a locked one, and /unlock cannot
           run it: with nothing to decrypt it turns straight back to /home, so the send could never
           finish and no screen ever said why. Name the errand instead of restarting the loop. */
        // The backup errand the same way, and first: /pilot's step sets the password as well.
        if (isNeedsBackup(e)) {
          setError("Lock this account and back it up first. Real money needs both, and nothing has been sent.");
          setNeedsBackup(true);
          return;
        }
        if (isNeedsPassword(e)) {
          setError(
            (e as Error).message ||
              "Set a password first: it's what keeps this money yours if this phone is lost.",
          );
          setNeedsPassword(true);
          return;
        }
        // Locked account: keep the draft so nothing has to be retyped on the way back.
        try {
          // `resumeAt` is what lets the send finish itself on the way back — see the effect below.
          sessionStorage.setItem(
            DRAFT_KEY(),
            JSON.stringify({ raw, memo, memoKind, amount, resumeAt: Date.now() }),
          );
        } catch {
          /* storage blocked — the form is lost, but no money moved */
        }
        router.push(`/unlock?next=${encodeURIComponent("/send-out")}`);
        return;
      }
      const result = await sendOut({
        // Real-money users hit the mainnet sponsor; practice users the testnet one.
        sponsorUrl: activeNetwork().sponsorUrl,
        signer,
        amount: (Math.round(Number.parseFloat(amount) * 100) / 100).toFixed(2),
        destination: destination.address,
        memo: destination.muxed ? undefined : effectiveMemo,
        memoKind: destination.muxed ? "none" : effectiveMemoKind,
        /* THE LATCH. Written BEFORE the payment leaves this device, not after an answer comes
           back. A reload or a crash between the hand-over and the answer used to leave nothing
           behind: the page came back as an empty form while the sponsor was still submitting,
           and the same amount could be paid again. Now the record exists first; if the answer
           never arrives, the mount effect asks the ledger about this hash instead of assuming. */
        onHandedOver: async ({ hash: h, retrySafeAfter, source, sequence }) => {
          await clearToPost({ source, sequence }); // a refused try that went through after all stops this one here
          const held: PendingPayout = { amount, at: new Date().toISOString(), hash: h, retrySafeAfter, source, sequence };
          handed.payment = held;
          try {
            localStorage.setItem(PENDING_KEY(), JSON.stringify(held));
          } catch {
            /* storage blocked — the in-memory guard below still holds for this mount */
          }
        },
      });
      const paid = handed.payment;
      if (paid?.hash && paid.source && paid.sequence) numberIsUsed({ innerHash: paid.hash, source: paid.source, sequence: paid.sequence });
      void sendEvent("cashout_sent", account!.address, account!.address);
      letGo(paid?.hash); // the ledger answered: the latch has done its job
      try {
        sessionStorage.removeItem(DRAFT_KEY());
        // Only ever save a destination the ledger just accepted, and keep when it was first used.
        const now = new Date().toISOString();
        localStorage.setItem(
          SAVED_KEY(),
          JSON.stringify({
            address: destination.address,
            memo: destination.muxed ? "" : effectiveMemo,
            memoKind: destination.muxed ? "none" : effectiveMemoKind,
            at: now,
            firstAt: firstUseOf(readSavedDestination(), destination.address, now),
          } satisfies SavedDestination),
        );
      } catch {
        /* storage blocked — one less convenience, nothing broken */
      }
      setHash(result.hash);
      setStep("done");
    } catch (e) {
      console.error("[send-out]", e);
      /* The one sentence this screen must never guess at. "Your money hasn't moved. Try again."
         is true and kind everywhere else; here it can be flatly false, and a retry on a balance
         that still covers the amount makes a SECOND payment to the exchange — no reclaim window,
         no link to un-send. An undecided payment therefore gets its own screen, not an error. */
      if (e instanceof PayoutUncertainError) {
        const held: PendingPayout = {
          amount,
          at: new Date().toISOString(),
          hash: e.hash,
          retrySafeAfter: e.retrySafeAfter,
          source: e.source,
          sequence: e.sequence,
        };
        /* Two stores, two attempts. A localStorage write that refuses — a full quota is the
           realistic one, this device already keeps sent links, contacts and records there — must
           not take the draft removal down with it: the draft left behind is exactly what re-arms
           the same address and amount on the next load, and it would do it with no warning. */
        try {
          // The draft's errand — surviving the unlock detour — ended the moment the payment was
          // handed over.
          sessionStorage.removeItem(DRAFT_KEY());
        } catch {
          /* storage blocked — nothing was ever written there to come back */
        }
        try {
          localStorage.setItem(PENDING_KEY(), JSON.stringify(held));
        } catch {
          /* storage blocked — the warning holds for as long as this screen does */
        }
        setPending(held);
        return; // deliberately skips setError — this is not an error screen
      }
      // An earlier try we called refused went through after all, or could not be checked: nothing was posted.
      if (isEarlierSend(e)) {
        setError(e.message);
        return;
      }
      /* Every other failure is decided as far as anybody can tell: a refusal the sponsor gave before
         submitting, or a verdict the ledger gave afterwards (lib/payout.ts settles the undecided
         answers itself and only throws a plain error once the record has ruled). The latch written at
         hand-over must not outlive it, or the next visit would show a warning about nothing. The
         payment is set aside and asked about again, not forgotten (lib/refused-sends.ts). */
      const p = handed.payment;
      letGo(p?.hash);
      if (p?.hash && p.source && p.sequence) {
        const maxTime = Number.isFinite(p.retrySafeAfter) ? Math.floor(Number(p.retrySafeAfter) / 1000) : 0;
        setAside({ id: p.hash.slice(-8), amount: p.amount, signed: { innerHash: p.hash, source: p.source, sequence: p.sequence, maxTime } });
      }
      setError(copy.errors.moneySafe);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  /* Handed to the network, never confirmed. The whole job of this screen is to stop a second
     payment: it says what is known and what isn't, names the two places that will answer, and
     offers nothing that spends again. There is no "check again" button here — unlike a link send,
     there is no escrow to ask, and the two authorities are the public record and the exchange.

     It is also the one screen here that must outlive its own tab. Checking the two authorities
     means LEAVING — to activity, to the exchange's app — and the ordinary way back is the back
     button. Held in React state alone, the warning died on that gesture and handed back a form
     carrying the same address and amount, two taps from paying the exchange twice. So it is
     restored from the device on mount and stays until the person says they have checked. */
  if (pending) {
    return (
      <div className="flex flex-col gap-4 py-4">
        <h1 className="text-xl font-bold text-ink">We couldn&apos;t confirm this one</h1>
        <MoneyCard className="p-5">
          <p className="text-sm text-ink">
            Your {formatUsd(pending.amount)} was handed to the network, but no confirmation came
            back. It may well have gone through. We don&apos;t know yet, and we won&apos;t guess.
          </p>
          <p className="mt-2 text-sm font-semibold text-ink">
            Don&apos;t send it again yet — you could send it twice, and this one can&apos;t be undone.
          </p>
          <p className="mt-2 text-sm text-ink-soft">
            Two places will tell you. Your activity shows the transfer as soon as it reaches the
            public record. The exchange shows the deposit once it credits you, which usually takes a
            few minutes longer. Check both before you send anything again.
          </p>
          {/* Which send this was. On a screen that can be reopened hours later, "no confirmation
              came back" without a date is a sentence about nothing. */}
          <p className="mt-3 text-xs text-ink-soft">
            Handed over {new Date(pending.at).toLocaleString()}.
            {typeof pending.retrySafeAfter === "number" && Number.isFinite(pending.retrySafeAfter) && (
              <>
                {" "}
                If it is not on the public record by {new Date(pending.retrySafeAfter).toLocaleTimeString()}, it can no
                longer go through, and we will say so here.
              </>
            )}
          </p>
          {pending.hash && (
            <p className="mt-2 break-all font-mono text-xs text-ink-soft">{pending.hash}</p>
          )}
          {pendingCheck === "not-yet" && (
            <p className="mt-2 text-xs text-ink-soft">Not on the public record yet. It can still land.</p>
          )}
          {pendingCheck === "unreachable" && (
            <p className="mt-2 text-xs text-ink-soft">We couldn&apos;t reach the public record just now. Try again in a moment.</p>
          )}
        </MoneyCard>
        {/* The one thing that can lift this warning on its own: the ledger's answer. It settles
            in one direction only — a confirmed payment becomes the receipt, a rejected or expired
            one frees the form — and never offers to send. */}
        {pending.hash && (
          <PrimaryButton onClick={() => void settlePending(pending)} disabled={checkingPending}>
            {checkingPending ? "Checking the public record…" : "Check the public record"}
          </PrimaryButton>
        )}
        <Link href="/activity" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          See my activity
        </Link>
        <Link href="/account" className="text-sm text-ink-soft underline-offset-2 hover:underline">
          Back to my account
        </Link>
        {/* The only way back to the form, and deliberately the dullest thing here: clearing this
            warning is a claim that both places have been checked, so it is a button nobody presses
            by accident, and it lands on the form rather than on the confirm screen the send left. */}
        <button
          type="button"
          onClick={() => {
            setPending(null);
            setUnderstood(false);
            setStep("form");
            try {
              localStorage.removeItem(PENDING_KEY());
            } catch {
              /* nothing to clear */
            }
          }}
          className="flex h-10 items-center self-start rounded-full border border-line px-4 text-sm font-medium text-ink-soft"
        >
          I&apos;ve checked both — let me send again
        </button>
      </div>
    );
  }

  if (step === "done") {
    return (
      <div className="flex flex-col gap-4 py-6">
        <h1 className="text-xl font-bold text-ink">On its way</h1>
        <p className="text-ink-soft">
          {formatUsd(amount)} left your account. Exchanges usually show a deposit within a few
          minutes. If it hasn&apos;t appeared in an hour, give them the record below.
        </p>
        {/* Our leg is done in seconds; the exchange's and the bank's are not, and they are not
            ours to speed up. Saying which part is whose — and that we already did ours as fast as
            it can be done — turns "why is it slow" into "I know where it is". */}
        <MoneyCard className="p-4">
          <p className="text-sm text-ink">Our part is finished.</p>
          <p className="mt-1 text-sm text-ink-soft">
            Anything that happens from here — the exchange crediting you, a first-time review, your
            bank&apos;s own timing — runs on their clock, not ours. We can&apos;t shorten those, but
            we&apos;ve already done our side the fastest way there is: your money moved the moment
            you tapped, and the record below proves it.
          </p>
        </MoneyCard>
        {/* THE RECORD, IN A FORM THAT SURVIVES LEAVING THIS SCREEN.
            A link you can only click is proof only while you are standing here: screenshot it and
            the reader sees underlined words they cannot follow, paste it and you have nothing. The
            transaction id is therefore ON the screen — a screenshot of this carries the evidence —
            and the full URL is one tap from the clipboard, for a message, a support thread, or a
            funding document that has to be checkable by somebody who was not here. */}
        <MoneyCard className="p-4">
          <p className="text-sm text-ink">The public record of this transfer</p>
          <p className="mt-1 break-all font-mono text-xs text-ink-soft">{hash}</p>
          <div className="mt-3 flex flex-wrap items-center gap-3">
            <a
              href={explorer(hash)}
              target="_blank"
              rel="noreferrer"
              className="text-sm font-medium text-money underline-offset-2 hover:underline"
            >
              Open it ↗
            </a>
            <button
              type="button"
              className="text-sm font-medium text-ink-soft underline-offset-2 hover:underline"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(explorer(hash));
                  setCopiedProof(true);
                  setTimeout(() => setCopiedProof(false), 1600);
                } catch {
                  /* clipboard blocked — the id is on screen to read */
                }
              }}
            >
              {copiedProof ? "Copied" : "Copy the link"}
            </button>
          </div>
        </MoneyCard>
        <Link href="/account" className="text-sm text-ink-soft underline-offset-2 hover:underline">
          Back to my account
        </Link>
      </div>
    );
  }

  if (step === "review") {
    return (
      <div className="flex flex-col gap-5 py-4">
        <button
          onClick={() => setStep("form")}
          className="flex items-center gap-1 self-start text-sm text-ink-soft"
        >
          <ArrowLeft className="size-4" /> Change something
        </button>
        <header>
          <h1 className="text-xl font-bold text-ink">Read this before you send</h1>
          <p className="mt-1 text-sm text-ink-soft">This one can&apos;t be undone.</p>
        </header>

        {/* This phone sent money before to an account made to look like this one, and newer than it
            (lib/lookalike.ts destinationCheck): said before anything moves, so the copy is not used again. */}
        {copyWarning && (
          <p className="text-sm text-danger" data-testid="sendout-copy">
            {copyWarning}
          </p>
        )}

        <MoneyCard className="p-5">
          <dl className="flex flex-col divide-y divide-line">
            <div className="flex items-baseline justify-between gap-3 pb-3">
              <dt className="text-sm text-ink-soft">Amount</dt>
              <dd className="text-lg font-bold tabular-nums text-ink">{formatUsd(amount)}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 py-3">
              <dt className="text-sm text-ink-soft">To</dt>
              <dd className="break-all text-right font-mono text-xs text-ink">{destination?.address}</dd>
            </div>
            <div className="flex items-baseline justify-between gap-3 pt-3">
              <dt className="text-sm text-ink-soft">Reference tag</dt>
              <dd className="break-all text-right font-mono text-xs text-ink">
                {destination?.muxed ? "carried in the address" : effectiveMemo}
              </dd>
            </div>
          </dl>
        </MoneyCard>

        <MoneyCard className="border-danger/40 p-5">
          <p className="flex items-center gap-2 font-semibold text-ink">
            <AlertTriangle className="size-4 text-danger" />
            Two things that lose money
          </p>
          <ul className="mt-2 flex list-disc flex-col gap-2 pl-5 text-sm text-ink-soft">
            <li>
              <strong className="text-ink">The wrong network.</strong>{" "}These are Stellar dollars.
              On the exchange, pick Stellar (XLM) as the deposit network, not Ethereum and not Tron.
              Money sent on the wrong network is gone, and nobody can bring it back.
            </li>
            {destination?.muxed ? (
              <li>
                <strong className="text-ink">The tag.</strong>{" "}This address carries its own tag, so
                there&apos;s nothing to type and nothing to get wrong.
              </li>
            ) : (
              <li>
                <strong className="text-ink">The wrong tag.</strong>{" "}The exchange tells your deposit
                apart from everyone else&apos;s by that tag. A wrong or missing one lands your money
                in their shared pot. We can&apos;t recover it, and often neither can they.
                {check?.memoRequired ? " This exchange has said the tag is mandatory." : ""}
              </li>
            )}
          </ul>
          <p className="mt-3 text-sm text-ink-soft">
            Sending for the first time? Send a couple of dollars, wait for it to arrive, then send the rest.
          </p>
          {/* Set the expectation BEFORE they send, not after: a first cash-out can sit for a while
              at the exchange or the bank, and someone who wasn't told reads that silence as "my
              money is gone". Naming whose clock it runs on costs nothing and prevents the panic. */}
          <p className="mt-2 text-sm text-ink-soft">
            Your money leaves here in seconds. After that it&apos;s on the exchange&apos;s and your
            bank&apos;s timing: a first withdrawal in particular can take longer than the rest.
            That part isn&apos;t ours to speed up, but nothing is stuck: it&apos;s yours the whole
            way, and you can follow it on the public record.
          </p>
        </MoneyCard>

        {/* What lands here is the full amount. What they end up with in lira is not, and
            saying so at the confirm step is the difference between an expectation and a
            complaint. We can't quote the exchange's numbers, so we don't invent any. */}
        <p className="text-sm text-ink-soft">
          All {formatUsd(amount)} arrives at the exchange. What you get in lira afterwards is less,
          because the exchange charges its own fees to sell and to pay out. Those are theirs, not
          ours, and we can&apos;t tell you the number in advance.
        </p>

        <label className="flex items-start gap-3 text-sm text-ink">
          <input
            type="checkbox"
            checked={understood}
            onChange={(e) => setUnderstood(e.target.checked)}
            className="mt-1 size-4 accent-[var(--color-money,currentColor)]"
          />
          <span>
            I checked the address and the tag against the exchange, and I picked Stellar as the
            deposit network.
          </span>
        </label>

        {errorBlock}

        <PrimaryButton loading={busy} loadingLabel="Sending…" disabled={!understood} onClick={confirm}>
          Send {amount ? formatUsd(amount) : ""}
        </PrimaryButton>
      </div>
    );
  }

  /* Why the saved address is not offered again, if it is not (lib/contacts.ts savedHeldBack): found to
     be a copy, or one of a pair of lookalikes this phone could not order. Read on every drawing, so a
     pair kept by the check a moment ago counts. */
  const heldBack = savedHeldBack(saved);

  return (
    <div className="flex flex-col gap-5 py-4">
      <header>
        <h1 className="text-xl font-bold text-ink">Send to an exchange</h1>
        <p className="mt-1 text-sm text-ink-soft">
          This is how you turn dollars into local money: move them to your account at a licensed
          exchange, sell them there, and withdraw to your bank.{" "}
          <Link href="/cash-out" className="text-money underline-offset-2 hover:underline">
            Read the guide first
          </Link>
          .
        </p>
        {balance !== null && (
          <p className="mt-2 text-sm text-ink-soft">You have {formatUsd(balance)} to send.</p>
        )}
        {legacy && (
          <p className="mt-2 text-sm text-ink-soft">
            This account also holds {formatUsd(legacy)} of old practice dollars from before 6 September.
            Those can&apos;t be sent any more; get fresh practice dollars from{" "}
            <Link href="/add-money" className="text-money underline-offset-2 hover:underline">
              Add money
            </Link>
            .
          </p>
        )}
      </header>

      {/* Been here before? Repeat the address that already worked. Fewer taps, and one
          fewer chance to paste something wrong. Not one held back (above). */}
      {saved && raw.trim() === "" && (
        <MoneyCard className="p-4">
          <p className="text-sm font-semibold text-ink">{heldBack ? "The address you sent out to before" : "Send to the same place again"}</p>
          <p className="mt-1 break-all font-mono text-xs text-ink-soft">
            {saved.address.slice(0, 8)}…{saved.address.slice(-6)}
            {saved.memo ? ` · tag ${saved.memo}` : ""}
          </p>
          {heldBack && (
            <p className="mt-2 text-sm text-danger" data-testid="sendout-saved-copy">
              {heldBack === "copy" ? copy.lookalike.savedCopy : copy.lookalike.savedDisputed}
            </p>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            {!heldBack && (
              <button
                onClick={useSaved}
                className="flex h-10 items-center rounded-full border border-money px-4 text-sm font-medium text-money"
              >
                Use this again
              </button>
            )}
            <button
              onClick={forgetSaved}
              className="flex h-10 items-center rounded-full border border-line px-4 text-sm font-medium text-ink-soft"
            >
              Forget it
            </button>
          </div>
        </MoneyCard>
      )}

      <div className="rounded-[16px] border border-line bg-paper p-4">
        <p className="flex items-center gap-2 text-sm font-semibold text-ink">
          <AlertTriangle className="size-4 text-danger" />
          Pick Stellar as the deposit network
        </p>
        <p className="mt-1 text-sm text-ink-soft">
          Exchanges list the same dollars on several networks. Yours travel on Stellar. Choose
          Stellar (XLM) on the deposit screen, then copy the address it gives you.
        </p>
        {/* The single most useful thing we can say before they go hunting: Turkish exchanges
            don't offer this network, so the address they're about to fetch has to come from
            the global platform. Stated here, not only in the guide, because this is the
            moment they open the exchange app. */}
        <p className="mt-2 text-sm text-ink-soft">
          Turkish exchanges don&apos;t offer Stellar for these dollars yet, so the deposit address
          has to come from a platform that does.{" "}
          <Link href="/cash-out" className="text-money underline-offset-2 hover:underline">
            The guide names the route
          </Link>
          .
        </p>
        <Link
          href="/cash-out"
          className="mt-3 inline-flex h-9 items-center rounded-full border border-money px-4 text-sm font-medium text-money"
        >
          See the route ↗
        </Link>
      </div>

      <label className="text-sm text-ink-soft">
        Deposit address, or the deposit link
        <textarea
          value={raw}
          onChange={(e) => {
            const next = e.target.value;
            setRaw(next);
            // Another address: the last refusal, and its "forget" button, were about the one before.
            if (next !== raw) {
              setError("");
              setForgetOffered(false);
            }
            /* The tag kind that came with a saved destination belongs to that address. Once the
               address is changed it goes back to the default, instead of riding along onto an
               address it was never chosen for. */
            if (filledFrom.current !== null && next.trim() !== filledFrom.current) {
              filledFrom.current = null;
              setMemoKind("text");
            }
          }}
          rows={3}
          spellCheck={false}
          placeholder="Paste it here"
          className="mt-1 w-full resize-none break-all rounded-[14px] border border-line bg-surface px-3 py-3 font-mono text-xs text-ink outline-none"
        />
      </label>
      {raw.trim() !== "" && !destination && (
        <p className="-mt-3 text-sm text-danger">
          {otherNetwork
            ? `That's an address for ${otherNetwork}. Your dollars travel on Stellar, so go back to the exchange's deposit screen, switch the network to Stellar, and copy the address it shows there instead.`
            : "That isn't a deposit address we recognise. Copy it again from the exchange."}
        </p>
      )}
      {destination?.muxed && (
        <p className="-mt-3 text-sm text-money">
          This address carries its own reference tag. Nothing else to fill in, and nothing to get wrong.
        </p>
      )}
      {/* Said, not silently done: a tag typed before a muxed address was pasted is not sent with it. */}
      {destination?.muxed && memo.trim() !== "" && (
        <p className="-mt-3 text-sm text-ink-soft">
          The tag you typed is not sent with this one. This address already carries its own.
        </p>
      )}
      {tagFromLink && (
        <p className="-mt-3 text-sm text-money">
          The link came with its reference tag: <span className="font-mono">{uri!.memo}</span>
        </p>
      )}

      {needsTag && !tagFromLink && (
        <div className="flex flex-col gap-2">
          <label className="text-sm text-ink-soft">
            Reference tag from the exchange
            <input
              value={memo}
              onChange={(e) => setMemo(e.target.value)}
              spellCheck={false}
              placeholder="e.g. 104882913"
              className="mt-1 w-full rounded-[14px] border border-line bg-surface px-3 py-3 font-mono text-sm text-ink outline-none"
            />
          </label>
          <div className="flex gap-2">
            {(["text", "id"] as const).map((k) => (
              <button
                key={k}
                onClick={() => setMemoKind(k)}
                className={`h-8 rounded-full border px-3 text-xs font-medium ${
                  memoKind === k ? "border-money text-money" : "border-line text-ink-soft"
                }`}
              >
                {k === "text" ? "Letters and numbers" : "Numbers only"}
              </button>
            ))}
          </div>
          <p className="text-xs text-ink-soft">
            Whatever the exchange shows next to the deposit address. It may call it a memo, a tag or
            a note. Copy it exactly. Sending to a person instead?{" "}
            <Link href="/send" className="text-money underline-offset-2 hover:underline">
              Send them a link
            </Link>
            .
          </p>
        </div>
      )}

      <label className="text-sm text-ink-soft">
        Amount
        <div className="mt-1 flex items-center rounded-[14px] border border-line bg-surface px-3">
          <span className="text-lg text-ink-soft">$</span>
          <input
            inputMode="decimal"
            value={amount}
            onChange={(e) => setAmount(sanitizeAmountInput(e.target.value))}
            placeholder="0.00"
            className="w-full bg-transparent px-2 py-3 text-lg text-ink outline-none"
          />
          {/* Cashing out is usually "all of it". Typing the balance by hand is pure
              friction, and rounding it wrong is the "more than you have" dead end. */}
          {balance !== null && Number.parseFloat(balance) > 0 && (
            <button
              type="button"
              onClick={() => setAmount((Math.floor(Number.parseFloat(balance) * 100) / 100).toFixed(2))}
              className="shrink-0 rounded-full border border-line px-3 py-1 text-xs font-medium text-money"
            >
              All of it
            </button>
          )}
        </div>
      </label>

      {errorBlock}

      <PrimaryButton loading={checking} loadingLabel="Checking the address…" onClick={review}>
        Review the transfer
      </PrimaryButton>

      <p className="text-sm text-ink-soft">
        Bringing money in instead?{" "}
        <Link href="/add-money" className="text-money underline-offset-2 hover:underline">
          Here&apos;s what they need
        </Link>
        .
      </p>
    </div>
  );
}
