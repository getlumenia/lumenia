"use client";

/**
 * /send — the loop's engine (FRONTEND_PLAN §1/§3). A recipient who claimed sends
 * money onward: amount → your name → a link to share. Value-first for senders too
 * (no credential until needed). The sender holds 0 XLM, so the sponsor sponsors the
 * new Claimable Balance's reserve + fee-bumps (Spike #5).
 *
 * Owner caveat C4 — the first-sender onboarding chain (key → create-account →
 * faucet → CB) is honoured: a just-claimed account already has an account +
 * trustline + USDC, so it sends straight away; a zero-balance account sees
 * "Get test money" (the faucet) first.
 *
 * Request money (REQUEST_MONEY.md §10): /r hands off here with ?a=<amount>&req=
 * <nonce>&reqName=<asker>[&to=<address>]. With `to` (a returning asker) the money
 * goes straight to her address via payToAddress — no bearer link at all; without
 * it the normal bearer link is created and the payer sends it back in the same
 * chat. Both fire request_paid with the nonce (the funnel's join key). A `to` the
 * ledger says is not open is never paid directly: the screen turns into a money
 * link that answers no request (lib/lookalike.ts directGate). The query
 * is read once from window.location on mount — the /unlock idiom — so the page
 * stays out of the useSearchParams/Suspense machinery.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useWallet } from "../../../lib/wallet";
import { isNeedsBackup, isNeedsPassword, isWrongWalletAccount } from "../../../lib/signer-error";
import {
  createV2Link,
  loadBalance,
  loadTotalUsd,
  payToAddress,
  warmLedger,
} from "../../../lib/on-demand";
import { connectExternalWallet, disconnectExternalWallet, externalWalletSigner, walletsKitEnabled } from "../../../lib/wallets-kit";
import type { Signer } from "../../../lib/signer";
import { SendUnconfirmedError, submitHashes, type SignedFacts } from "../../../lib/unconfirmed";
import { claimPasswordProblem, DepositUncertainError, errorName, linkOrigin } from "../../../lib/link-facts";
import { SENDER_NAME_MAX } from "../../../lib/link-fragment";
import { depositRefusalWords } from "../../../lib/deposit-refusal";
import { pilotRefusal, practiceMoneyWords, sendRefusalWords } from "../../../lib/send-refusal";
import { openAccountFailure } from "../../../lib/open-account-failure";
import { getTestMoney } from "../../../lib/receive";
import { clampAskName, isValidAddress } from "../../../lib/request";
import { sendEvent } from "../../../lib/events";
import { formatUsd, sanitizeAmountInput } from "../../../lib/money";
import { activeNetwork } from "../../../lib/network";
import { accountsForTotal } from "../../../lib/accounts-total";
import { shortAddress } from "../../../lib/account-label";
import { knownAddresses } from "../../../lib/contacts";
import { directAgesNeeded, directGate, directPayLines, mergeAges, NO_AGES, withoutRequest, type Ages, type KnownAddress } from "../../../lib/lookalike";
import { readAndKeep } from "../../../lib/lookalike-memory";
import { standingCopy } from "../../../lib/pilot-access";
import { copy } from "../../../lib/copy";
import {
  askFrom,
  depositFacts,
  forgetSent,
  openPay,
  openSend,
  payIdOf,
  pendingPayRecord,
  pendingSentRecord,
  readSentRecords,
  recallLink,
  rememberLink,
  saveSent,
  sentIdOf,
  type SentRecord,
} from "../../../lib/sent-links";
import { MoneyCard } from "../../../components/brand/MoneyCard";
import { AmountDisplay } from "../../../components/brand/AmountDisplay";
import { PrimaryButton } from "../../../components/brand/PrimaryButton";
import { LinkReadyCard } from "../../../components/brand/LinkReadyCard";
import { LookalikeStop } from "../../../components/brand/LookalikeStop";
import { NameIn } from "../../../components/brand/PersonChip";
import { useLinksComeHome } from "../../../lib/use-links-come-home";
import { clearToPost, confirmSend, isEarlierSend, setAside } from "../../../lib/refused-sends";
import { askAboutLink, askAboutPayment, ruledBy } from "../../../lib/open-send";
import { useLandedAfterAll } from "../../../lib/use-landed-after-all";

/**
 * The sponsor for the network this device is ACTUALLY on.
 *
 * This page used to hold a single module-level SPONSOR_URL pointing at the testnet Worker, no
 * matter which network the user had switched to. On real money that meant every send was signed
 * for mainnet and then posted to the testnet sponsor, which cannot serve it — sending was broken
 * on mainnet outright, and the failure surfaced as an unexplained error at the last step, after
 * the person had already chosen an amount. /send-out already resolved this per call; /send did not.
 *
 * Read at call time, never at module scope: switching networks reloads, but a module constant
 * captured at import is exactly how this drifted in the first place.
 */
/** Must match MAX_DROP_USDC on the mainnet Worker; same env var the /pilot page promises. */
const PILOT_TX_CAP_USD = process.env.NEXT_PUBLIC_PILOT_TX_CAP_USD ?? "5";

/**
 * When an empty escrow becomes EVIDENCE that nothing was submitted.
 *
 * A signed deposit stays includable until its transaction's own time bound expires, so until then
 * "this link holds nothing" is "not yet", not "never" — and telling somebody inside that window
 * that nothing left their account invites the retry that mints a second drop and pays twice. The
 * bound belongs to the transaction, so it travels on the failure. The stand-in is for a deposit
 * path that named none, and is longer than the window such a transaction is built with; it is
 * measured from the moment the send gave up, which is already past the build.
 */
const RETRY_SAFE_AFTER_MS = 150_000;

function retrySafeAt(e: DepositUncertainError): number {
  const carried = (e as { retrySafeAfter?: unknown }).retrySafeAfter;
  return typeof carried === "number" && !Number.isNaN(carried)
    ? carried
    : Date.now() + RETRY_SAFE_AFTER_MS;
}

/** The wait is the only answer a re-check inside the window has. A transaction built with no
 *  upper bound carries an infinite one, so this must survive a wait it cannot name. */
function waitHint(until: number): string {
  const left = until - Date.now();
  if (!Number.isFinite(left) || left <= 0) return "Check again in a moment.";
  const mins = Math.ceil(left / 60_000);
  return `We'll know for sure in about ${mins === 1 ? "a minute" : `${mins} minutes`}.`;
}

function sponsorUrl(): string {
  return activeNetwork().sponsorUrl;
}

/**
 * A direct payment the sponsor accepted and never saw decided (its 202, or a reply that never came).
 * Everything the re-check needs travels here; the payment itself is already signed and may land. Its
 * record is on disk as "submitted" (lib/sent-links.ts), written before the POST; `id` is that record's.
 */
interface PayUncertain {
  id: string;
  amount: string;
  toName: string;
  hashes: string[];
  signed: SignedFacts;
  /** the request it answers, "" when it answers none */
  nonce: string;
  /** see `answersThisScreen` */
  own: boolean;
}

/**
 * Is this earlier send the answer to what the screen was opened for? With no request in the address every
 * send is the screen's own. With one, only a send made for that very request: what became of another
 * one is told on its own page, with its amount and its person. A $50 link whose answer had been lost
 * came back under a $3 request as "Done. Now send this link back to Can". Read off the address, because
 * the request reaches this screen's state in an effect of its own.
 */
function answersThisScreen(rec: Pick<SentRecord, "nonce">): boolean {
  const q = new URLSearchParams(window.location.search);
  const nonce = q.get("req") ?? "";
  if (!q.get("reqName")?.trim() || !(nonce || q.get("to"))) return true;
  return nonce !== "" && rec.nonce === nonce;
}

/** A direct payment's undecided screen, from its record; `hashes` when the answer named more than our own. */
function undecidedPay(id: string, rec: SentRecord & { signed: SignedFacts }, own: boolean, hashes = [rec.signed.innerHash]): PayUncertain {
  return { id, amount: rec.amount, toName: rec.toName ?? "", hashes, signed: rec.signed, nonce: rec.nonce ?? "", own };
}

/* The metadata half of a send, never the link itself, is lib/sent-links.ts SentRecord: a link's
   record is written there before its deposit is posted, and confirmed after. */

interface RequestCtx {
  nonce: string;
  name: string;
  to?: string;
  /** the amount the asker named, for the header ("<name> asked for $X"). */
  amount?: string;
}

type Ready =
  /** `onlyHere`: this browser could not keep the link, so this screen is the only place it shows. */
  | { kind: "link"; link: string; balanceId: string; locked: boolean; seeded: boolean; expiry?: number; onlyHere?: boolean }
  /** `id`: its record, which /sent shows. */
  | { kind: "direct"; id: string; toName: string };

/** First name, capped — the submit button is nowrap and must survive 40-char names. */
function shortName(name: string): string {
  return (name.trim().split(/\s+/)[0] ?? name).slice(0, 12);
}

/**
 * The address bar without the request (lib/lookalike.ts withoutRequest): its account, its id and its
 * name. For a money link that answers no request, so a reload does not bring the request back.
 */
function dropRequestFromAddress(): void {
  const rest = withoutRequest(window.location.search);
  window.history.replaceState({}, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`);
}

/* This screen opens by reading the ledger, so the code that reads it is fetched as this file runs
   (lib/on-demand.ts), not when the first effect asks. */
warmLedger();

export default function SendPage() {
  const { status, account, accounts, getSigner, createAccount, pilotStanding, pilotUsed, pilotLimit, recheckPilot, network, onItsMoney } =
    useWallet();
  const router = useRouter();
  const [balance, setBalance] = useState<string | null>(null);
  const [amount, setAmount] = useState("");
  const [from, setFrom] = useState("");
  const [request, setRequest] = useState<RequestCtx | null>(null);
  // Optional claim password (lib/claim-password.ts). Off on practice money: the hero flow is a
  // link you tap, and adding a step to every send would cost more than it buys. ON on real money,
  // set after mount (see the effect below): there a link without one is cash in a chat.
  const [wantPassword, setWantPassword] = useState(false);
  const [password, setPassword] = useState("");
  /* Whether chat previews may show the amount and the sender's name. Off by default: a chat app
     fetches a pasted link to draw its card, and a private link gives that fetch "Lumenia" and
     nothing else (lib/lumendrop.ts v2LinkUrl). On is the sender's explicit choice, never ours. */
  const [richPreview, setRichPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  /* Whether a send is already running, readable the instant the second tap arrives. `busy` cannot
     answer that: it applies on the next render, and the reads a send does first are awaited. */
  const sending = useRef(false);
  const [faucetBusy, setFaucetBusy] = useState(false);
  const [error, setError] = useState("");
  /** The pilot gate refused the send: every send used ("no-sends"), or this account is not admitted. */
  const [refusedByPilot, setRefusedByPilot] = useState<"no-sends" | "not-approved" | null>(null);
  /** The account has no password yet — a different errand from a locked one, and /unlock can't do it. */
  const [needsPassword, setNeedsPassword] = useState(false);
  /** Real money with the pilot retired, and no backup yet: /pilot's one secure step (lib/wallet.tsx getSigner). */
  const [needsBackup, setNeedsBackup] = useState(false);
  /* A direct payment we submitted but could not confirm. Its own state for the same reason as
     `uncertain` below: an error screen invites a retry, and a retry here is a second payment. */
  const [payUncertain, setPayUncertain] = useState<PayUncertain | null>(null);
  /* A deposit we submitted but could not confirm. Distinct from `error` on purpose: an error screen
     invites a retry, and retrying this is the failure mode. Its record is on disk as "submitted"
     (lib/sent-links.ts), written before the POST, so it comes back on the next mount of this screen
     too; `id` is that record's. */
  const [uncertain, setUncertain] = useState<{
    id: string;
    linkHex: string;
    /** null for a record whose link this device could not recall; it is re-checked all the same. */
    link: string | null;
    /** a pot /group made: asked of get_pool, and handed to /sent/[id] rather than drawn here. */
    group: boolean;
    /** the account that paid: the escrow is asked from it (lib/sent-links.ts askFrom). */
    payer: string;
    amount: string;
    /** what was signed for it, which the ledger is asked by; absent on a record older than that. */
    signed?: SignedFacts;
    /** before this, an empty escrow is not yet evidence; see RETRY_SAFE_AFTER_MS. */
    safeAt: number;
    /** carried so a drop that turns up later is still described as the one that was made. */
    locked: boolean;
    /** This browser could not keep the link (see `Ready`). */
    onlyHere?: boolean;
    /** see `answersThisScreen` */
    own: boolean;
    /** the request it answers, when its record names one. */
    nonce?: string;
  } | null>(null);
  const [rechecking, setRechecking] = useState(false);
  // Whether this network's escrow sends unclaimed links home (LumenDrop 0.4.0): it decides which
  // sentence the password note says, before any link exists.
  const comesHome = useLinksComeHome({ network });
  /* What a re-check found when it could not conclude. The window is minutes long, so most taps
     land there — and with nothing to show for one, the screen is identical before and after. */
  const [notYet, setNotYet] = useState("");
  const [ready, setReady] = useState<Ready | null>(null);
  /**
   * The team's event tool: `/send?seeded=1` marks the link it makes as team-funded ("try it with
   * $2 from us"). The marker is public in the link's query, the claim beacons carry it, and the
   * sponsor counts that cohort apart so it never reads as sender adoption. No other behaviour
   * changes; anyone can set the flag, and all it does is count them as seeded rather than organic.
   */
  const [seeded, setSeeded] = useState(false);
  /**
   * An external Stellar wallet (Freighter, xBull, LOBSTR, Hot Wallet) chosen to FUND this link
   * instead of the Lumenia account: the second partner on the money-in path (Stellar Wallets Kit,
   * decision D7; lib/wallets-kit.ts). It signs the same sender-sourced deposit and the sponsor
   * still fee-bumps it; only who pays for the link changes. Links only: a direct pay to an asker's
   * account stays on the Lumenia key.
   */
  const [external, setExternal] = useState<{ address: string; usd: string | null } | null>(null);
  const [connecting, setConnecting] = useState(false);

  /** What the last try was told belongs to it: it goes with the next try, and when another account pays. */
  function clearAnswer() {
    setError("");
    setRefusedByPilot(null);
    setNeedsPassword(false);
    setNeedsBackup(false);
  }

  async function connectWallet() {
    clearAnswer();
    setConnecting(true);
    try {
      const { address } = await connectExternalWallet(activeNetwork());
      // Its balance is shown as a courtesy and used for the "more than you have" guard; a failed
      // read leaves it unknown rather than blocking, since the ledger decides anyway.
      const bal = await loadBalance(address).catch(() => null);
      setExternal({ address, usd: bal?.usd ?? null });
    } catch (e) {
      const msg = e instanceof Error ? e.message : "";
      setError(msg && !/^\/|xdr|undefined/i.test(msg) ? `Couldn't connect that wallet: ${msg}` : "Couldn't connect that wallet.");
    } finally {
      setConnecting(false);
    }
  }

  async function switchToLumeniaAccount() {
    clearAnswer();
    setExternal(null);
    await disconnectExternalWallet();
  }

  /* The account in use plus the claim accounts on their way into it, the way /home and /account
     add up (lib/accounts-total.ts). Reading only the home account meant a claim that had just landed
     in a fresh sponsored account (which is how every v2 claim arrives) was invisible here: /home
     said "$20.00" and this screen said "You don't have any money to send yet" and offered practice
     money. And reading EVERY account counted another deliberate account's dollars as spendable from
     this one, which it cannot sign for. Also survives a failed read instead of reporting zero. */
  const totalKey = account ? accountsForTotal(account.address, accounts).join(",") : "";
  const [landedLate, setLandedLate] = useState(0);
  // A try this screen called refused is on the ledger after all: its words go, and the total is old.
  useLandedAfterAll(() => {
    clearAnswer();
    setLandedLate((n) => n + 1);
  });
  useEffect(() => {
    if (!totalKey) return;
    let alive = true;
    void loadTotalUsd(totalKey.split(","))
      .then((t) => alive && setBalance(t.usd))
      .catch(() => {
        /* leave it null: unknown is not zero, and the guards below already no-op on null */
      });
    return () => {
      alive = false;
    };
  }, [totalKey, landedLate]);

  // Prefill from a request hand-off (/r → /send). Read once on mount.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const a = q.get("a");
    const askedAmount = a && /^\d+(\.\d{1,2})?$/.test(a) ? Number.parseFloat(a).toFixed(2) : undefined;
    if (askedAmount) setAmount(askedAmount);
    setSeeded(q.get("seeded") === "1");
    const nonce = q.get("req");
    // Cleaned as /r cleans a request's name (lib/request.ts): nothing invisible, nothing that turns the text around.
    const name = clampAskName(q.get("reqName") ?? "");
    const rawTo = q.get("to");
    const to = rawTo && isValidAddress(rawTo) ? rawTo : undefined;
    if (nonce && name) {
      // A request hand-off (/r → /send). A bad `to` must not silently downgrade to a bearer link
      // the asker never gets — fall back to the plain ask instead (the payer still shares back).
      setRequest({ nonce, name, to, amount: askedAmount });
    } else if (to && name) {
      // Paying a contact directly (/contacts "pay again" → /send?to=…&reqName=…). No request nonce,
      // so no request_paid event fires — it's just a direct pay to a known account.
      setRequest({ nonce: "", name, to, amount: askedAmount });
    }
  }, []);

  /* WHAT THIS PHONE KNOWS ABOUT THE ACCOUNT A DIRECT PAY NAMES (lib/lookalike.ts): its own accounts,
     the ones it paid before and the address it sent money out to, read from its own storage and
     never from the link. And from the ledger, through this phone's memory of it
     (lib/lookalike-memory.ts readAndKeep): whether the account is open, and, when it resembles one of
     those, when each was opened: the one opened later is the copy. A pair the ledger cannot order is
     kept, and neither of the two is paid directly from then on; so is a copy on record, which is not
     paid again. The pay button waits (directGate). */
  const [known, setKnown] = useState<KnownAddress[] | null>(null);
  const [ages, setAges] = useState<Ages>(NO_AGES);
  const [agesAsked, setAgesAsked] = useState(0);
  /** "Check again" was pressed: the refusal stays, busy, until the new answer replaces the old one. */
  const [retrying, setRetrying] = useState(false);
  /** The account to pay is not open, so it is paid with a money link: the name the line says why to, and whether a request named it. */
  const [notOpen, setNotOpen] = useState<{ name: string; asked: boolean } | null>(null);
  useEffect(() => {
    if (status !== "ready") return;
    setKnown(knownAddresses(accounts));
  }, [status, accounts]);
  useEffect(() => {
    const to = request?.to;
    if (!to || !known) return;
    let alive = true;
    // Always the account itself (is it open?), and those on record it resembles.
    void readAndKeep([to], directAgesNeeded(to, known), known).then((read) => {
      if (!alive) return;
      setAges((had) => mergeAges(had, read));
      setRetrying(false);
    });
    return () => {
      alive = false;
    };
  }, [request?.to, known, agesAsked]);
  /* A REQUEST THAT NAMES AN ACCOUNT THAT IS NOT OPEN is not paid to it (lib/lookalike.ts directGate): a
     request comes from someone who has an account. It is paid with a money link that answers no
     request, as for somebody asking for the first time, and one line says why. */
  useEffect(() => {
    if (!request?.to || directGate(request.to, known, ages).kind !== "link") return;
    dropRequestFromAddress();
    setNotOpen({ name: request.name, asked: request.nonce !== "" });
    setRequest(null);
  }, [request, known, ages]);

  /* REAL MONEY STARTS LOCKED. A bearer link is cash: anyone who reads it in the chat, a forward or
     a shoulder can take the money, and on mainnet that money is not coming back from a faucet. So
     the password is nudged on there, one tap to turn off. Practice money keeps the fast default.
     Decided here, after mount, rather than in useState: the network is a localStorage flag the
     server render cannot see, so a default read during render would differ between the two. The
     form waits for the wallet, so this lands before it is on screen and never overrides a choice. */
  useEffect(() => {
    setWantPassword(activeNetwork().isMainnet);
  }, []);

  /**
   * PRACTICE MONEY: a sender with $0 on the test network cannot send, so the screen offered a
   * button to go and get some. That is a step, a decision and an explanation in front of money
   * that is not real. It now tops itself up on arrival — once, guarded by a ref, and only on
   * practice money with a zero balance. Real money is untouched: nothing can conjure that.
   *
   * WHO IT IS FROM is NOT filled in for the sender any more (D3, 2026-10-09). It used to be the
   * account's @name, read from the public registry, which put a real name inside every link by
   * default: after the '#', so no server or preview saw it, but in the chat message for anyone who
   * could read it. A link now carries a name only when the sender types one; the claim page says
   * "Someone" otherwise.
   *
   * THE HOOK SITS ABOVE THE EARLY RETURNS, and must stay there. Written below them it ran only
   * once the wallet had loaded, so a cold /send rendered twelve hooks and then sixteen — React #310,
   * a white screen for anyone whose keys had not hydrated by first paint. The body already guards
   * on `account`, so the position costs nothing and buys the crash back.
   */
  const toppedUp = useRef(false);
  const topUp = useRef<Promise<string | null> | null>(null);
  useEffect(() => {
    if (!account || balance === null || faucetBusy || toppedUp.current) return;
    if (activeNetwork().isMainnet) return;
    if (Number.parseFloat(balance) > 0) return;
    toppedUp.current = true;
    // Kept, not discarded: a send pressed before this lands must wait for it, not fail.
    topUp.current = refill();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, balance, faucetBusy]);

  /**
   * "GET STARTED" LANDS HERE, AND OPENS THE ACCOUNT ON ARRIVAL.
   *
   * It used to land on /welcome, which opened the account and then asked for a name — so the
   * shortest path from wanting to send money to having a link ran through two screens that were
   * not about sending money. /welcome is still there and still worth taking; it is reached from
   * settings and from the nudge on /home, rather than standing in front of the money.
   *
   * WHY AN INTENT PARAM AND NOT "no account → just create one". This screen is a URL, and URLs are
   * opened by crawlers, link previews and bookmarks. Creating an account on arrival would hand the
   * sponsor a reserve to park for every one of those, and on real money that reserve never comes
   * back. The click is the gesture; carrying it across the navigation is what makes a second
   * confirmation unnecessary without making the page itself a trigger.
   *
   * THE DECISION IS MADE IN AN EFFECT, AND THE RENDER PATH NO LONGER REDIRECTS. Written the other
   * way — reading window.location during render, next to the `!account` guard — it did not work at
   * all: a <Link> transition renders the destination BEFORE window.location reports the new URL, so
   * the intent read as absent and the screen bounced to /home before the effect ever ran. Measured
   * on the deployed build, which is the only place that ordering shows itself.
   *
   * REAL MONEY IS SENT TO /welcome INSTEAD, deliberately. Every new mainnet account parks a reserve
   * the sponsor never gets back, so creation there is gated on a pilot approval that arrives
   * asynchronously — "not approved yet" and "not loaded yet" look identical for a moment, and that
   * is not a moment to be opening accounts in. /welcome already owns that conversation. Practice
   * money is what a first-timer pressing the button is on anyway.
   */
  const [starting, setStarting] = useState(false);
  const decided = useRef(false);
  useEffect(() => {
    if (status !== "ready" || account || decided.current) return;
    decided.current = true;
    if (new URLSearchParams(window.location.search).get("start") !== "1") {
      router.replace("/home");
      return;
    }
    // activeNetwork() rather than the wallet's `network` state: this reads storage synchronously,
    // and a child effect can run before the provider effect that populates that state.
    if (activeNetwork().isMainnet) {
      router.replace("/welcome?start=1");
      return;
    }
    setStarting(true);
    // The param has done its job; leaving it would re-arm this on a reload after a failure.
    window.history.replaceState({}, "", "/send");
    void createAccount()
      .catch((e) => setError(openAccountFailure(e)))
      .finally(() => setStarting(false));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [status, account]);

  /**
   * AN UNCONFIRMED SEND OUTLIVES THIS SCREEN. The "don't send it again yet" screen used to live in
   * React state only, so "See my activity", the Send pill in the action bar and a reload all came
   * back to a blank form with a second deposit of the same money one tap away. The record the
   * deposit writes before its POST (`phase: "submitted"`, lib/sent-links.ts) is read back here on
   * mount and again before every send (sendOnce), and the screen stays on that send until the
   * escrow has answered or the person chooses to start a new one anyway: the extension's rule
   * (apps/extension/src/background/send.ts). Above the early returns, like every hook here.
   */
  const anyway = useRef(false);
  const restored = useRef(false);
  useEffect(() => {
    if (!account || restored.current) return;
    restored.current = true;
    void restoreOpenSend();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  if (status === "loading") return <p className="py-10 text-center text-ink-soft">Loading…</p>;
  if (!account) {
    // No redirect here — see above. Either an account is being opened, or the effect is about to
    // send this person somewhere better than a blank screen.
    return (
      <p className="py-10 text-center text-ink-soft">
        {error ? (
          <>
            {error} <Link href="/home" className="underline">Go to your money</Link>
          </>
        ) : starting ? (
          "Opening your account…"
        ) : (
          "One moment…"
        )}
      </p>
    );
  }

  /** Practice money for a sender with none. The balance it leaves, or null when it did not come. */
  async function refill(): Promise<string | null> {
    setFaucetBusy(true);
    setError("");
    try {
      await getTestMoney(sponsorUrl(), account!.address);
      const t = await loadTotalUsd(accountsForTotal(account!.address, accounts));
      setBalance(t.usd);
      return t.usd;
    } catch (e) {
      setError(practiceMoneyWords(e));
      return null;
    } finally {
      setFaucetBusy(false);
    }
  }

  /* The button stays live through the reads below — a top-up in flight, a balance that has not
     arrived — because nothing has re-rendered yet. Two taps in that window each ran a whole send:
     two signed deposits, two funded links, and only the second one on screen. */
  async function send() {
    if (sending.current) return;
    sending.current = true;
    try {
      await sendOnce();
    } finally {
      sending.current = false;
    }
  }

  async function sendOnce() {
    if (!onItsMoney()) return; // another tab switched networks: this page is being drawn again
    clearAnswer();
    // Validate the ROUNDED amount — "0.001" parses > 0 but formats to "0.00",
    // which the ledger (and /r's parser) rejects. The guard must see what ships.
    const amt = Math.round(Number.parseFloat(amount) * 100) / 100;
    if (!Number.isFinite(amt) || amt < 0.01 || amt >= 1_000_000_000) {
      return setError("Enter an amount to send.");
    }
    /* MAKE SURE THERE IS MONEY TO SEND, rather than trusting that the arrival top-up already ran.
       This screen is usable the instant the account exists, which is BEFORE its balance has been
       read and therefore before the top-up can even start. Somebody who types an amount and
       presses in that window got "We couldn't finish" — on a screen where nothing was wrong, with
       the money landing a second later and the error left sitting there.

       My first attempt at this only awaited a top-up that had ALREADY STARTED, which is precisely
       the case that never happens here: the top-up effect is gated on a balance that has not
       arrived yet. So this reads the balance itself instead of trusting an effect to have run.
       Three situations, in order, and none of them is a step the person can see:
         - a top-up is in flight  → wait for it,
         - the balance is unknown → read it now,
         - practice money is short → get some, once.
       Real money is untouched: nothing can conjure that, and short means short. */
    if (external) {
      /* FUNDING FROM AN EXTERNAL WALLET: the Lumenia balance and the practice top-up are beside
         the point, the money leaves the wallet the person connected. Only a link can be paid for
         that way; a direct pay to an asker's account stays on the Lumenia key. */
      if (request?.to) return setError("Paying a request straight to an account uses your Lumenia account. Switch back to it for this one.");
      if (external.usd !== null && amt > Number.parseFloat(external.usd)) return setError("That wallet holds less than that.");
    } else {
      let known = balance;
      if (topUp.current) {
        known = (await topUp.current) ?? known;
        topUp.current = null;
      } else if (known === null) {
        known = await loadTotalUsd(accountsForTotal(account!.address, accounts))
          .then((t) => t.usd)
          .catch(() => null);
      }
      if (
        !activeNetwork().isMainnet &&
        !toppedUp.current &&
        known !== null &&
        amt > Number.parseFloat(known)
      ) {
        toppedUp.current = true;
        known = await refill();
      }
      if (known !== null && amt > Number.parseFloat(known)) return setError("That's more than you have.");
    }
    // The pilot cap is enforced by the sponsor, but only AFTER the transaction is signed — and on
    // mainnet the reason is masked, so an over-cap send asked for the password, then failed with a
    // generic "try again" that no amount of retrying could fix. Check it here, before we ask the
    // user for anything, and say the number out loud.
    if (activeNetwork().isMainnet && amt > Number.parseFloat(PILOT_TX_CAP_USD)) {
      return setError(`During the pilot you can send up to $${PILOT_TX_CAP_USD} at a time.`);
    }
    const directTo = request?.to; // paying a returning asker straight to her account
    /* ASKED AGAIN AT THE MOMENT OF PAYING, from storage and the ledger and not from what the screen
       drew: a payment another tab recorded since then counts (lib/lookalike.ts), and what a check found
       meanwhile. A refusal goes into the screen's own state, so the refusal is drawn in
       place of the form, with its reason and its way forward; a line under the old note and a live
       button would contradict itself. An account that is not open turns this into a money link. */
    if (directTo) {
      const fresh = knownAddresses(accounts);
      const freshAges = mergeAges(ages, await readAndKeep([directTo], directAgesNeeded(directTo, fresh), fresh));
      const now = directGate(directTo, fresh, freshAges);
      if (now.kind === "link") {
        dropRequestFromAddress();
        setNotOpen({ name: request!.name, asked: request!.nonce !== "" });
        setRequest(null);
        return;
      }
      if (now.kind !== "go") {
        setKnown(fresh);
        setAges(freshAges);
        return;
      }
    }
    /* No name, no problem. This used to refuse the send — which was fine while the form ASKED for
       a name, and became a dead end the moment it stopped: the field is collapsed now, so the
       person would have been blocked by something they could not see. An unnamed sender is a
       legitimate thing to be, and the claim page has always had a word for it ("Someone").
       Passed EMPTY rather than as that word (D3): an empty name writes no `s=` into the link at
       all, so a link made with the defaults carries no name anywhere. */
    const senderName = from.trim();
    const lockWith = !directTo && wantPassword ? password : "";
    if (!directTo && wantPassword) {
      const problem = claimPasswordProblem(password);
      if (problem) return setError(problem);
    }
    /* The second send is refused while the first is undecided (lib/sent-links.ts openSend): the
       screen goes back to that send instead, and only the person's own "start a new one anyway"
       lifts it, for this visit. Read from storage, so a send another tab posted counts too. */
    if (!anyway.current && (await restoreOpenSend())) return;

    setBusy(true);
    /* What the deposit wrote before its POST, for the catch below: a failure after this ran is
       judged differently from one before it. An object rather than a let, because the hook assigns
       it inside a closure and narrowing would otherwise read it as never set. */
    const kept: { id: string; record: SentRecord | null; signed: SignedFacts | null; stored: boolean } = { id: "", record: null, signed: null, stored: true };
    try {
      let signer: Signer;
      if (external) {
        // The connected wallet signs; nothing on this device holds its key.
        signer = externalWalletSigner(external.address, activeNetwork());
      } else try {
        signer = await getSigner();
      } catch (e) {
        /* Two different errands arrive as the same refusal, and only one of them is "locked".
           /unlock opens a Phase-2 blob and turns everything else straight back to /home, so an
           account that simply has no password yet was bounced through two screens and left where it
           started, with nothing naming the thing it has to do. Same distinction the account menu
           draws, and the same screen it sends people to.

           Offered, not jumped to: a sentence set on the way out of a page is a sentence nobody
           reads, and being moved off the amount you just typed reads as the send having failed. */
        /* Checked first: the wallet raises it for a Phase-1 account too, and /pilot's secure step
           sets the password AND writes the backup, which "Set a password" alone would not. */
        if (isNeedsBackup(e)) {
          setError("Lock this account and back it up to finish. Real money needs both, and nothing has been sent.");
          setNeedsBackup(true);
          return;
        }
        if (isNeedsPassword(e) || account!.phase === 1) {
          setError("Set a password to finish — until then, this money can't be sent.");
          setNeedsPassword(true);
          return;
        }
        // Phase-2 account is locked → unlock, then come back and finish. Carry
        // the CURRENT amount in the return URL — the mount effect re-prefills
        // from the query, and reverting a payer's edited amount to the full
        // asked amount would make them send more than they chose.
        const q = new URLSearchParams(window.location.search);
        q.set("a", amt.toFixed(2));
        const back = `${window.location.pathname}?${q.toString()}`;
        router.push(`/unlock?next=${encodeURIComponent(back)}`);
        return;
      }
      // The funnel's sender id: the wallet that actually pays for the link.
      const senderAid = external?.address ?? account!.address;
      void sendEvent("send_started", senderAid, senderAid);

      if (directTo) {
        await payToAddress({
          sponsorUrl: sponsorUrl(),
          signer,
          amount: amt.toFixed(2),
          to: directTo,
          /* BEFORE THE POST, as for a link: the record as "submitted", with what was signed. The
             undecided screen lived in React alone, and a reload brought back the form with the same
             amount and nothing to say that it may have been paid already. */
          onPrepared: async (p) => {
            kept.signed = p.signed;
            await clearToPost(kept.signed); // a refused try that went through after all stops this one here
            kept.id = payIdOf(p.signed);
            kept.record = pendingPayRecord(p, { amount: amt.toFixed(2), toName: request!.name, toAddress: directTo, nonce: request!.nonce, now: Date.now() });
            saveSent(kept.id, kept.record);
          },
        });
        if (kept.record) confirmSend(kept.id, kept.record);
        if (request!.nonce) void sendEvent("request_paid", request!.nonce); // no nonce = paying a contact, not a request
        setReady({ kind: "direct", id: kept.id, toName: request!.name });
        return;
      }

      // v2: the money is locked in the Soroban escrow behind a fresh link key; the payout is
      // chosen at claim time (no reserve, no fragmentation, no sweep). The sender pays no gas —
      // the sponsor fee-bumps the deposit (/v2-deposit). The claim opens at /v2/c/<linkHex>.
      const result = await createV2Link({
        sponsorUrl: sponsorUrl(),
        signer,
        amount: amt.toFixed(2),
        from: senderName,
        webOrigin: linkOrigin(process.env.NEXT_PUBLIC_SITE_URL, window.location.origin),
        password: lockWith || undefined,
        seeded,
        preview: richPreview ? "rich" : "private",
        /* BEFORE THE POST: the link, encrypted, and its record as "submitted" (lib/sent-links.ts).
           The POST is the point of no return: the sponsor can submit the deposit and the reply be
           lost with the tab, and until this ran the only copy of the claim URL was in this closure. */
        onPrepared: async (p) => {
          kept.signed = depositFacts(p);
          await clearToPost(kept.signed); // a refused try that went through after all stops this one here
          kept.id = sentIdOf(p.linkHex);
          kept.stored = await rememberLink(kept.id, p.link);
          kept.record = pendingSentRecord(p, { from: senderName, locked: Boolean(lockWith), now: Date.now(), stored: kept.stored, nonce: request?.nonce });
          saveSent(kept.id, kept.record);
        },
      });
      // The sponsor's 200, or the escrow holding it: the record is confirmed; the link is already kept.
      if (kept.record) confirmSend(kept.id, kept.record);
      // The sponsor has always allowed this one; nothing ever fired it. Paired with send_started it
      // is the only way to see the send flow's own drop-off — how many people who begin a send end
      // up with a link they can share.
      void sendEvent("send_link_created", senderAid, senderAid);
      // A link paid for by an external wallet: the partner leg, counted on its own.
      if (external) void sendEvent("wallet_funded", result.linkHex, external.address);
      if (request?.nonce) void sendEvent("request_paid", request.nonce);
      setPassword(""); // it lives in the link's derivation now; keep it out of memory
      setReady({
        kind: "link",
        link: result.link,
        balanceId: result.linkHex,
        locked: Boolean(lockWith),
        seeded,
        expiry: kept.record?.expiry,
        onlyHere: !kept.stored,
      });
    } catch (e) {
      // Technical reasons (status codes, ledger result codes) must never reach a money surface
      // (vocabulary law); a rejected inner tx means nothing moved.
      //
      // The pilot gate's 403s are the exception (lib/send-refusal.ts pilotRefusal): an account with no
      // sends left, or one that was never let in, told only to "try again", goes on doing exactly
      // what can never work. A wall the user could act on read as a glitch.
      /* Only the failure's class and the record id reach the console (lib/lumendrop.ts errorName):
         the uncertain error carries the whole claim URL, bearer key included. */
      console.warn("[send] failed:", errorName(e), kept.id || "-");

      /* The one error we must never guess at. Everywhere else "your money hasn't moved, try again"
       * is true and kind; here it can be a lie that costs real money, because the deposit may be
       * sitting in the ledger's queue and a retry mints a SECOND drop under a fresh link key.
       *
       * So an unresolved deposit gets its own state: the truth, the link id to check with, and NO
       * retry button. The user can re-check, and the money surfaces on its own once the ledger
       * catches up. */
      if (e instanceof DepositUncertainError) {
        // Its link and its record were written before the POST (onPrepared), so a reload, the Send
        // pill and "See my activity" all come back to this screen until the escrow has answered.
        setNotYet(""); // a verdict on the previous attempt, not this one
        setUncertain({
          id: kept.id || sentIdOf(e.linkHex),
          linkHex: e.linkHex,
          link: e.link,
          group: false,
          payer: askFrom(kept.record, external?.address ?? account!.address),
          amount: amt.toFixed(2),
          signed: kept.signed ?? undefined,
          safeAt: retrySafeAt(e),
          locked: Boolean(lockWith),
          onlyHere: !kept.stored,
          own: true,
        });
        return; // deliberately skips setError: this is not an error screen
      }
      /* The direct payment's own undecided outcome (lib/send.ts). It used to crash on the 202's
         missing balance id and fall into "Your money hasn't moved. Try again.", and paying again
         could make both payments land. Same treatment as a deposit: the truth, a re-check against
         the ledger, and no second payment until the ledger has answered or the person insists. */
      if (e instanceof SendUnconfirmedError && kept.record?.signed) {
        setNotYet("");
        setPayUncertain(undecidedPay(kept.id, { ...kept.record, signed: kept.record.signed }, true, submitHashes(e)));
        return;
      }
      // An earlier try we called refused went through after all, or could not be checked: nothing was posted.
      if (isEarlierSend(e)) {
        setError(e.message);
        return;
      }
      /* Anything else after the record was written is a refusal before submission (a status and
         the sponsor's words) or an escrow read empty past the deadline: as far as anybody can tell
         nothing moved, so the record leaves the list, or /sent would show a link that holds
         nothing. It is set aside and asked about again (lib/refused-sends.ts), not forgotten. */
      if (kept.record && kept.signed) setAside({ id: kept.id, amount: kept.record.amount, signed: kept.signed, record: kept.record });

      // An outside wallet signed as somebody else: only its message says what to change.
      if (isWrongWalletAccount(e)) {
        setError(e.message);
        return;
      }

      /* The escrow's own answer to this amount, read before anything was signed: the most one link
         may hold, the most all of them may hold together, or its pause (LumenDrop 0.4.0). "Try
         again" would be false for the first, so each says what can be done about it. Then the
         service's: a day's limit, a busy network, a pause (lib/send-refusal.ts). */
      const refused = depositRefusalWords(e) ?? sendRefusalWords(e);
      if (refused) {
        setError(refused);
        return;
      }

      /* A refusal from the pilot gate is the one error with an answer, so it carries the answer:
         without it, this was a closed door with no handle on the screen where somebody was trying
         to send real money. The offers lead to /pilot, which is about the Lumenia account, so they
         come only when that account was to pay; an outside wallet has "Use my Lumenia account
         instead" above. What the screens show of the standing may be stale by now: ask again. */
      const pilot = pilotRefusal(e, external?.address ?? account!.address, external ? null : pilotLimit);
      setError(pilot?.words ?? copy.errors.moneySafe);
      if (pilot && !external) {
        setRefusedByPilot(pilot.offer);
        recheckPilot();
      }
    } finally {
      setBusy(false);
    }
  }

  /**
   * The open send's screen, from its record (lib/sent-links.ts openSend): the link is recalled from
   * the encrypted store and the escrow is asked once straight away. True when there is one. A
   * record another screen wrote (a pot from /group), or a link this device could not recall, is
   * re-checked here all the same and handed to /sent/[id] once it lands. An undecided payment
   * straight to somebody's account comes first: paying that again is what this screen offers.
   */
  async function restoreOpenSend(): Promise<boolean> {
    const pay = openPay(readSentRecords(), Date.now());
    if (pay) {
      const p = undecidedPay(pay.id, pay.rec, answersThisScreen(pay.rec));
      setNotYet("");
      setPayUncertain(p);
      void recheckPay(p);
      return true;
    }
    const open = openSend(readSentRecords(), Date.now());
    if (!open) return false;
    const link = open.rec.hasLink ? await recallLink(open.id) : null;
    const u = {
      id: open.id,
      linkHex: open.rec.balanceId,
      link,
      group: typeof open.rec.slots === "number",
      payer: askFrom(open.rec, account!.address),
      amount: open.rec.amount,
      signed: open.rec.signed,
      safeAt: open.rec.retrySafeAfter ?? Number.POSITIVE_INFINITY,
      locked: Boolean(open.rec.locked),
      own: answersThisScreen(open.rec),
      nonce: open.rec.nonce,
    };
    setNotYet("");
    setUncertain(u);
    void recheck(u);
    return true;
  }

  /* The ledger's answer for an unconfirmed deposit (lib/open-send.ts): landed, and this becomes the
     ordinary link screen with the record confirmed; can no longer land, and it says so, drops the
     record and lets them send again; anything else, and it stays exactly here. */
  async function recheck(u: NonNullable<typeof uncertain>) {
    setRechecking(true);
    setNotYet("");
    try {
      const verdict = await askAboutLink(u);
      if (verdict === "landed") {
        confirmSend(u.id);
        if (u.nonce) void sendEvent("request_paid", u.nonce);
        if (!u.group && u.link && u.own) {
          setReady({ kind: "link", link: u.link, balanceId: u.linkHex, locked: u.locked, seeded, onlyHere: u.onlyHere });
          setUncertain(null);
        } else {
          // A pot, a link this device could not recall, or one that answers another request: /sent/[id] draws them from the record.
          router.push(`/sent/${u.id}`);
        }
      } else if (verdict === "gone") {
        // Nothing there, and nothing can reach it any more: sending again is safe, so let them.
        forgetSent(u.id);
        setUncertain(null);
        setError("That one didn't go through. Nothing left your account, so you can try again.");
      } else {
        /* Nobody could say, or the money can still land: stay exactly here. Claiming either verdict
           would be inventing an answer; saying nothing at all left the tap indistinguishable from a
           screen that had stopped working, which is why the wait gets named instead. */
        setNotYet(
          verdict === "unknown"
            ? "We couldn't check just now. Nothing has changed, try again in a moment."
            : `It hasn't arrived yet, and it can still get there. ${waitHint(ruledBy(u))}`,
        );
      }
    } finally {
      setRechecking(false);
    }
  }

  /* The same for an undecided payment to a person: landed, and this becomes the ordinary "paid"
     screen with the record confirmed; can no longer land, and it says so, drops the record and lets
     them pay again; anything else, and it stays here. */
  async function recheckPay(p: PayUncertain) {
    setRechecking(true);
    setNotYet("");
    try {
      const verdict = await askAboutPayment(p.signed, p.hashes);
      if (verdict === "landed") {
        confirmSend(p.id);
        if (p.nonce) void sendEvent("request_paid", p.nonce);
        if (!p.own) return router.push(`/sent/${p.id}`);
        setReady({ kind: "direct", id: p.id, toName: p.toName });
        setPayUncertain(null);
      } else if (verdict === "gone") {
        // Applied and refused, or past the point any ledger could include it: nothing moved.
        forgetSent(p.id);
        setPayUncertain(null);
        setError("That one didn't go through. Nothing left your account, so you can pay again.");
      } else {
        setNotYet(
          verdict === "unknown"
            ? "We couldn't check just now. Nothing has changed. Try again in a moment."
            : `It hasn't arrived yet, and it can still get there. ${waitHint(ruledBy({ signed: p.signed, safeAt: 0 }))}`,
        );
      }
    } finally {
      setRechecking(false);
    }
  }

  /**
   * The way forward from a refused account: the amount, paid with a money link instead of to an
   * account. A link needs no account address, so the copy in the request has nothing to take. It
   * answers no request (lib/lookalike.ts withoutRequest): a refused request is most often a forged
   * one, so the link's card must not say "send this link back to" its name, and the refusal said to
   * send the link in a chat the person already has. The address bar loses the request too, or a
   * reload would bring the refusal back.
   */
  function payByLinkInstead() {
    dropRequestFromAddress();
    setRequest(null);
  }

  /** The person's explicit choice to start a new send while the open one is undecided; lifted for this visit only. */
  function startAnyway() {
    anyway.current = true;
    setNotYet("");
    setUncertain(null);
    setPayUncertain(null);
  }

  /* Submitted, unconfirmed. The screen's whole job is to stop a second send: it states what is
     actually known, offers a re-check against the escrow, and the only way past it that can spend
     money again is the person's own "start a new one anyway". If the drop turns up, this becomes
     the ordinary link screen. */
  if (uncertain) {
    return (
      <div className="flex flex-col gap-4 py-4">
        <h1 className="text-xl font-bold text-ink">We couldn&apos;t confirm this one</h1>
        <MoneyCard className="p-5">
          <p className="text-sm text-ink">
            Your {formatUsd(uncertain.amount)} was handed to the network, but we didn&apos;t get
            confirmation back in time. It may well have gone through.
          </p>
          <p className="mt-2 text-sm font-semibold text-ink">
            Don&apos;t send it again yet. You could send twice.
          </p>
          <p className="mt-2 text-sm text-ink-soft">
            Check again in a moment. If it went through, your link appears here. If it didn&apos;t,
            we&apos;ll say so and nothing will have left your account.
          </p>
          {notYet && <p className="mt-3 text-sm font-medium text-ink">{notYet}</p>}
          <div className="mt-4">
            <PrimaryButton loading={rechecking} loadingLabel="Checking..." onClick={() => void recheck(uncertain)}>
              Check again
            </PrimaryButton>
          </div>
          <button
            type="button"
            onClick={startAnyway}
            className="mt-4 text-sm text-ink-soft underline-offset-2 hover:underline"
          >
            Start a new one anyway
          </button>
          <p className="mt-1 text-xs text-ink-soft">
            Only if you&apos;re sure. If this one did go through, a new one sends the money twice. If
            it lands later, it still shows in your activity and you can take it back.
          </p>
        </MoneyCard>
        <Link href="/activity" className="text-sm text-ink-soft underline-offset-2 hover:underline">
          See my activity
        </Link>
      </div>
    );
  }

  /* A direct payment submitted and not confirmed: the same screen, settled by its transaction
     (recheckPay), and the same one way past it. */
  if (payUncertain) {
    return (
      <div className="flex flex-col gap-4 py-4">
        <h1 className="text-xl font-bold text-ink">We couldn&apos;t confirm this one</h1>
        <MoneyCard className="p-5">
          <p className="text-sm text-ink">
            Your {formatUsd(payUncertain.amount)} to {payUncertain.toName} was handed to the network, but we
            didn&apos;t get confirmation back in time. It may well have gone through.
          </p>
          <p className="mt-2 text-sm font-semibold text-ink">Don&apos;t pay it again yet. You could pay twice.</p>
          <p className="mt-2 text-sm text-ink-soft">
            Check again in a moment. If it went through, this turns into the receipt. If it didn&apos;t,
            we&apos;ll say so, and nothing will have left your account.
          </p>
          {notYet && <p className="mt-3 text-sm font-medium text-ink">{notYet}</p>}
          <div className="mt-4">
            <PrimaryButton loading={rechecking} loadingLabel="Checking..." onClick={() => void recheckPay(payUncertain)}>
              Check again
            </PrimaryButton>
          </div>
          <button
            type="button"
            onClick={startAnyway}
            className="mt-4 text-sm text-ink-soft underline-offset-2 hover:underline"
          >
            Start a new one anyway
          </button>
          <p className="mt-1 text-xs text-ink-soft">
            Only if you&apos;re sure. If this one did go through, paying again sends the money twice.
          </p>
        </MoneyCard>
        <Link href="/activity" className="text-sm text-ink-soft underline-offset-2 hover:underline">
          See my activity
        </Link>
      </div>
    );
  }

  if (ready?.kind === "direct") {
    return (
      <div className="flex flex-col gap-4 py-4">
        <h1 className="text-xl font-bold text-ink">{copy.pay.paidDirectTitle}</h1>
        <p className="text-ink-soft">{copy.pay.paidDirectBody(ready.toName)}</p>
        <Link
          href={`/sent/${ready.id}`}
          className="text-sm font-semibold text-money underline-offset-2 hover:underline"
        >
          Track it →
        </Link>
      </div>
    );
  }

  if (ready?.kind === "link") {
    return (
      <div className="flex flex-col gap-4 py-4">
        <h1 className="text-xl font-bold text-ink">Done. Share the link</h1>
        <LinkReadyCard
          link={ready.link}
          balanceId={ready.balanceId}
          requestName={request?.name}
          locked={ready.locked}
          account={account?.address}
          seeded={ready.seeded}
          expiry={ready.expiry}
          onlyHere={ready.onlyHere}
        />
      </div>
    );
  }

  // With an external wallet funding the link, the Lumenia balance is beside the point.
  const zeroBalance = external === null && balance !== null && Number.parseFloat(balance) <= 0;
  const paying = request !== null;
  // This account's real-money standing, in the words every surface uses (contract 5.1).
  const practiceWords = standingCopy(pilotStanding, {
    short: shortAddress(account.address),
    left: pilotLimit !== null && pilotUsed !== null ? Math.max(0, pilotLimit - pilotUsed) : null,
    limit: pilotLimit,
  });

  // Paying your own request is a guaranteed on-chain rejection (a Claimable
  // Balance may not name the same destination twice) — show the truth instead.
  if (request?.to && request.to === account.address) {
    return (
      <div className="flex flex-col gap-3 py-8 text-center">
        <h1 className="text-xl font-bold text-ink">{copy.pay.ownRequestTitle}</h1>
        <p className="text-ink-soft">{copy.pay.ownRequestBody}</p>
        <Link href="/home" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          Back to my money →
        </Link>
      </div>
    );
  }

  /* WHERE A DIRECT PAY GOES, by what this phone knows of that account and what the ledger says of
     it, never by what the link says (lib/lookalike.ts directGate). A copy, an account that resembles
     one on record when the ledger could not order the two, or one the ledger could not be asked
     about, is refused before the form is drawn. One that is not open becomes a money link (above). */
  const gate = request?.to ? directGate(request.to, known, ages) : null;
  if (request && gate?.kind === "stop") {
    return (
      <LookalikeStop
        standing={gate.standing}
        firstName={shortName}
        pay={{ name: shortName(request.name), onClick: payByLinkInstead }}
        retrying={retrying}
        onRetry={() => {
          setRetrying(true);
          setAgesAsked((n) => n + 1);
        }}
      />
    );
  }
  const lines = request?.to && gate?.kind === "go" ? directPayLines(gate.standing, { name: request.name, to: request.to }, known ?? [], shortName, shortAddress) : [];

  return (
    <div className="flex flex-col gap-5 py-4">
      <header>
        <h1 className="text-xl font-bold text-ink">
          {paying ? <NameIn words={copy.pay.payCta} name={request.name} /> : "Send money"}
        </h1>
        {paying && request.amount && (
          <p className="mt-1 text-sm text-ink-soft">
            <bdi>{request.name}</bdi> asked for {formatUsd(request.amount)}.
          </p>
        )}
        {/* The one attacker-independent signal on a direct pay: whether this phone has paid that
            very account before, and under which name. Its last four characters, which this line
            used to show, are free to imitate. */}
        {lines.map((line) => (
          <p key={line.id} className={`mt-1 text-sm ${line.tone === "danger" ? "text-danger" : "text-ink-soft"}`} data-testid={line.id}>
            {line.text}
          </p>
        ))}
        {/* While the ledger is asked about the account, say so: the pay button waits, and a form with
            no word about the account would read as if it had passed. */}
        {request?.to && gate?.kind === "wait" && (
          <p className="mt-1 text-sm text-ink-soft" data-testid="direct-checking">
            {copy.lookalike.checkingAccount}
          </p>
        )}
        {/* The account to pay is not open: this is a money link now, and it answers no request. */}
        {!request && notOpen && (
          <p className="mt-1 text-sm text-ink-soft" data-testid="direct-not-open">
            {(notOpen.asked ? copy.pay.notOpen : copy.pay.notOpenAgain)(shortName(notOpen.name))}
          </p>
        )}
        {balance !== null && (
          <p className="mt-1 text-sm text-ink-soft">
            You have <AmountDisplay value={balance} size="md" tone="ink" className="!text-base" /> to send.
          </p>
        )}
        {/* THE ONE PLACE REAL MONEY IS MENTIONED ON THIS SCREEN, and only on practice money.
            "Get started" now opens an account and lands here, which is three taps instead of five
            but skips the screen that used to say real money exists at all. Somebody could send
            practice links for a week without learning there was anything else. One line, no
            interruption, in the words every surface uses for this account's standing (contract
            5.1), with the account's short address in it. Only a never-asked account is offered the
            ask; a waiting, declined or taken-off one is told where it stands, never "still on the
            list", and an approved one is told it may switch. */}
        {!activeNetwork().isMainnet &&
          (pilotStanding === "open" ? (
            /* The pilot is retired: "invite-only" would be false, and /pilot is the switch now. */
            <p className="mt-2 text-sm text-ink-soft">
              This is practice money. Real money is open to everyone:{" "}
              <Link href="/pilot" className="underline underline-offset-2 hover:text-ink">
                switch to real money
              </Link>
              .
            </p>
          ) : pilotStanding === "checking" ? (
            <p className="mt-2 text-sm text-ink-soft">This is practice money.</p>
          ) : (
            <p className="mt-2 text-sm text-ink-soft">
              This is practice money. {practiceWords.title} {practiceWords.line}
              {(pilotStanding === "none" || pilotStanding === "no-sends" || pilotStanding === "approved") && practiceWords.action && (
                <>
                  {" "}
                  <Link href="/pilot" className="underline underline-offset-2 hover:text-ink">
                    {practiceWords.action}
                  </Link>
                </>
              )}
            </p>
          ))}
      </header>

      {zeroBalance ? (
        /* The faucet is a TESTNET thing. On real money it 503s ("faucet not configured"), and the
           raw error landed on a money screen — under a button offering free money and a line saying
           the money isn't real, to someone who had just been approved to move real dollars. */
        <div className="flex flex-col gap-3">
          {activeNetwork().isMainnet && (
            <p className="text-ink-soft">You don&apos;t have any money to send yet.</p>
          )}
          {activeNetwork().isMainnet ? (
            <>
              <Link href="/add-money" className="block">
                <PrimaryButton>Add dollars</PrimaryButton>
              </Link>
              <p className="text-xs text-ink-soft">
                Send USDC to your address from an exchange or another wallet.
              </p>
            </>
          ) : (
            /* PRACTICE MONEY TOPS ITSELF UP. This used to be a button and a sentence explaining
               the test network — a whole step, and a decision, in front of money that is not real
               and costs nobody anything. Asking permission to hand somebody play money is pure
               ceremony, so it just happens; all that is left is a line saying it is happening.
               (Real money keeps its step: nothing can conjure that, and the person has to go and
               get it.) */
            <p className="text-ink-soft">Getting you some practice money…</p>
          )}
        </div>
      ) : (
        <>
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
            </div>
          </label>
          {/* The same escrow in its other shape: one link holding a pot of equal shares (/group).
              A line, not a mode, paying a room and paying a person are different errands, and this
              screen is the one that carries the live money loop. */}
          {!paying && (
            <Link href="/group" className="text-sm text-ink-soft underline-offset-2 hover:text-ink hover:underline">
              Paying for a group? One link, many people.
            </Link>
          )}
          {/* The practice-money sender (/try/send), one line and out of the way: a shared practice
              balance anyone may send from, no account needed. prefetch={false}: a prefetched route
              hoists its own images into this document (docs/SITE_REDESIGN.md section 5). */}
          {!paying && (
            <Link href="/try/send" prefetch={false} className="text-sm text-ink-soft underline-offset-2 hover:text-ink hover:underline">
              Want to try with practice money? Send a link from the practice balance.
            </Link>
          )}
          {/* THE SECOND WAY IN (Stellar Wallets Kit, D7): a link paid for by a wallet the person
              already has. Behind NEXT_PUBLIC_WALLETS_KIT so a deployment advertises it only once
              it has been walked through a real wallet on a real device. Links only. */}
          {!request?.to && walletsKitEnabled() && (
            <div className="flex flex-col gap-2 rounded-[14px] border border-line bg-surface p-4 text-sm">
              {external ? (
                <>
                  <p className="text-ink">
                    Funding from your wallet{" "}
                    <span className="font-mono text-xs">
                      {external.address.slice(0, 4)}…{external.address.slice(-4)}
                    </span>
                    {external.usd !== null ? ` (${formatUsd(external.usd)} available)` : ""}.
                  </p>
                  <p className="text-xs text-ink-soft">
                    Your wallet signs the deposit; the recipient still needs no wallet and pays no gas.
                    {activeNetwork().isMainnet ? " On real money the wallet must be on the pilot allowlist." : ""}
                  </p>
                  <button
                    type="button"
                    onClick={() => void switchToLumeniaAccount()}
                    className="self-start text-sm font-semibold text-money underline-offset-2 hover:underline"
                  >
                    Use my Lumenia account instead
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={() => void connectWallet()}
                    disabled={connecting || busy}
                    className="flex h-11 w-full items-center justify-center rounded-full border border-line font-medium text-ink disabled:opacity-50"
                  >
                    {connecting ? "Opening your wallet…" : "Fund from another Stellar wallet"}
                  </button>
                  <p className="text-xs text-ink-soft">
                    Freighter, xBull, LOBSTR or Hot Wallet, on{" "}
                    {activeNetwork().isMainnet ? "the public network" : "the test network"}. The link works the
                    same; only who pays for it changes.
                  </p>
                </>
              )}
            </div>
          )}
          {/* Paying straight to a returning asker's account needs no sender name —
              nothing ever displays it. The bearer-link path still does (the claim
              page says "<from> sent you money"). */}
          {/* WHO IT IS FROM starts EMPTY (D3): the claim page says "Someone sent you money", which
              is true and puts no name in the link. A name is the sender's own choice, one tap away
              and out of the main line of the form, and the moment one is typed the line under the
              field says where it goes: inside the link, after the #, readable by anyone who can
              read the chat. */}
          {!request?.to && (
            <details className="text-sm text-ink-soft">
              <summary className="cursor-pointer list-none underline-offset-2 hover:underline [&::-webkit-details-marker]:hidden">
                Sent as {from.trim() || "Someone"}, change
              </summary>
              <input
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                maxLength={SENDER_NAME_MAX}
                placeholder="e.g. Alex"
                aria-label="Your name"
                className="mt-2 w-full rounded-[14px] border border-line bg-surface px-3 py-3 text-ink"
              />
              {from.trim() && <p className="mt-2 text-xs text-ink-soft">{copy.link.nameNote}</p>}
            </details>
          )}
          {/* Optional lock. Only for a bearer LINK — a direct pay already lands in one
              named account, so a password there would protect nothing. Off by default on
              practice money, on by default on real money (and the reason said next to it);
              the copy names the failure mode (same chat = no protection) rather than
              implying the password is strong on its own. */}
          {!request?.to && (
            <div className="flex flex-col gap-2 rounded-[14px] border border-line bg-surface p-4">
              {activeNetwork().isMainnet && (
                <p className="text-sm font-medium text-ink">
                  Real money: a password means only the person you tell can open it. A link without one is like cash.
                </p>
              )}
              <label className="flex items-start gap-3 text-sm">
                <input
                  type="checkbox"
                  checked={wantPassword}
                  onChange={(e) => setWantPassword(e.target.checked)}
                  className="mt-1 size-4"
                />
                {/* Named for WHOSE password it is. "Lock it with a password" is the same phrase the
                    app uses for locking your own account (/home, /pilot), and a user who had just
                    wrestled with that one read this as "my account is already protected, why is it
                    asking again". Two unrelated secrets, one word, one screen apart. */}
                <span>
                  <span className="font-medium text-ink">Make them enter a password</span>
                  <span className="block text-ink-soft">
                    You pick it and tell them yourself. Without it, the link won&apos;t open —
                    even for you.
                  </span>
                </span>
              </label>
              {wantPassword && (
                <>
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    autoComplete="new-password"
                    placeholder="Something they'll know"
                    aria-label="Claim password"
                    className="w-full rounded-[14px] border border-line bg-paper px-3 py-3 text-ink"
                  />
                  <p className="text-xs text-ink-soft">
                    Tell them the password some other way: a call, or a different app. Put it in
                    the same chat as the link and it protects nothing. Pick something a stranger
                    wouldn&apos;t guess: whoever gets hold of the link can keep trying.
                  </p>
                  <p className="text-xs text-ink-soft">
                    Forget it and the money isn&apos;t stuck.{" "}
                    {comesHome ? copy.link.comesBackInAWeek : copy.link.takeBack}
                  </p>
                </>
              )}
            </div>
          )}
          {/* What the chat's preview card may say about this link. Only for a bearer LINK, the
              only thing here that gets pasted into a chat. Off by default; the line under it
              names what each state shows, because "preview" alone means nothing to most people. */}
          {!request?.to && (
            <label className="flex items-start gap-3 rounded-[14px] border border-line bg-surface p-4 text-sm">
              <input
                type="checkbox"
                checked={richPreview}
                onChange={(e) => setRichPreview(e.target.checked)}
                className="mt-1 size-4"
              />
              <span>
                <span className="font-medium text-ink">Show the amount and my name in chat previews</span>
                <span className="block text-ink-soft">
                  Off: the chat preview shows only Lumenia. On: anyone who sees the chat sees the
                  amount and your name.
                </span>
              </span>
            </label>
          )}
          {error && <p className="text-sm text-danger">{error}</p>}
          {/* The errand's one name, pointing at its one destination — the same words and the same
              place /send-out, /notifications and the account menu use for it. */}
          {needsPassword && (
            <Link href="/account" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
              Set a password
            </Link>
          )}
          {/* /pilot's secure step locks AND backs up in one go (lib/wallet.tsx getSigner). */}
          {needsBackup && (
            <Link href="/pilot" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
              Lock it and back it up
            </Link>
          )}
          {/* Ask to join only for a never-asked account; more sends for one that used them all; for
              any other standing, where it stands (contract 5.1). */}
          {refusedByPilot === "no-sends" && (
            <Link href="/pilot" className="text-sm underline underline-offset-2 text-ink-soft hover:text-ink">
              Ask for more sends
            </Link>
          )}
          {refusedByPilot === "not-approved" &&
            (pilotStanding === "none" ? (
              <Link href="/pilot" className="text-sm underline underline-offset-2 text-ink-soft hover:text-ink">
                Ask to join
              </Link>
            ) : pilotStanding === "pending" || pilotStanding === "declined" || pilotStanding === "revoked" ? (
              <p className="text-sm text-ink-soft">{practiceWords.line}</p>
            ) : null)}
          {/* Held until the balance is known when paying an ask: the amount
              arrives prefilled, so an instant tap could otherwise submit a
              guaranteed-underfunded pay before the "more than you have" guard
              has anything to compare against. */}
          <PrimaryButton
            loading={busy || (paying && (balance === null || gate?.kind === "wait" || gate?.kind === "link"))}
            loadingLabel={paying ? (busy ? "Paying…" : "One moment…") : "Making your link…"}
            onClick={send}
          >
            {paying ? (
              // One span, one item of the button's flex row: the name's <bdi> keeps normal word spacing.
              <span>
                <NameIn words={copy.pay.payCta} name={shortName(request.name)} />
                {amount ? ` ${formatUsd(amount)}` : ""}
              </span>
            ) : (
              "Create a money link"
            )}
          </PrimaryButton>
        </>
      )}
      {error && zeroBalance && <p className="text-sm text-danger">{error}</p>}
    </div>
  );
}
