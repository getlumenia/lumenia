"use client";

/**
 * /group - one link that holds a POT of equal shares, instead of one payment to one person.
 *
 * Same escrow, same relayer, same fee-bump as an ordinary money link: the sender signs one
 * `create_drop` invoke and the sponsor pays for it, so the sender needs no XLM and neither does
 * anybody who takes a share. What changes is the shape of the record - a Pool of N equal shares
 * instead of a single Drop - and therefore what this screen has to be careful about.
 *
 * THE FORM ENFORCES WHAT THE SPONSOR ENFORCES, on purpose. Both bounds below (the share count and
 * the size of the pot) are refused again by the relay after the sender has already signed. A
 * refusal at that point is a person watching a wallet prompt succeed and the product fail, with
 * their money untouched but no way to tell from the screen - so the same limits are checked here,
 * before anything is asked of them, and named in the sentence.
 *
 * WHAT THIS SCREEN MAY NOT SAY. The contract keys a share to the PAYOUT ADDRESS, and Lumenia mints
 * a fresh address for every walletless claim, so no ledger rule anywhere makes this one share per
 * person. What the ledger does guarantee is worth saying plainly, and is: at most N shares, exactly
 * the same amount each, only to an address the link signed for, and nothing after the deadline.
 * The shared word keeps the link inside the group; it is not a headcount either.
 *
 * REAL MONEY TOO, BOUNDED (owner decision, 2026-09-20). Every sender reaches this screen from /send,
 * on either network. On real money the pot is capped at the pilot's per-transfer figure (the cap
 * binds the POT, not the share) and holds at most MAINNET_MAX_POOL_SLOTS shares, because each share
 * claimed opens a fresh sponsored account (about 1.5 XLM of reserve that nothing returns).
 * `createV2GroupLink` and the sponsor relay enforce the same bounds again; this is the half a person
 * sees.
 *
 * NOT TEAM-FUNDED BY DEFAULT. A link is marked `seeded=1` (the public "the team funded this" marker,
 * counted apart and never as adoption) only when it really is the team's: the event build
 * (NEXT_PUBLIC_EVENT_MODE) or the team's own `/group?seeded=1`, the same flag /send reads. It used
 * to mark every pot, so a real sender's real money was filed as the team's.
 */
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useWallet } from "../../../lib/wallet";
import { isNeedsBackup, isNeedsPassword } from "../../../lib/signer-error";
import { createV2GroupLink, loadTotalUsd, warmLedger } from "../../../lib/on-demand";
import { accountsForTotal } from "../../../lib/accounts-total";
import { getTestMoney } from "../../../lib/receive";
import {
  claimPasswordProblem,
  errorName,
  groupTotal,
  linkOrigin,
  DepositUncertainError,
  maxPoolSlots,
  MAINNET_MAX_POOL_SLOTS,
} from "../../../lib/link-facts";
import { MIN_POOL_SLOTS, SENDER_NAME_MAX } from "../../../lib/link-fragment";
import { DepositRefusedError, depositRefusalWords } from "../../../lib/deposit-refusal";
import { pilotRefusal, sendRefusalWords } from "../../../lib/send-refusal";
import { sendEvent } from "../../../lib/events";
import { formatUsd, sanitizeAmountInput } from "../../../lib/money";
import { activeNetwork } from "../../../lib/network";
import { eventMode } from "../../../lib/event-mode";
import { copy } from "../../../lib/copy";
import {
  askFrom,
  depositFacts,
  forgetSent,
  openSend,
  pendingSentRecord,
  readSentRecords,
  recallLink,
  rememberLink,
  saveSent,
  sentIdOf,
  type SentRecord,
} from "../../../lib/sent-links";
import { MoneyCard } from "../../../components/brand/MoneyCard";
import { PrimaryButton } from "../../../components/brand/PrimaryButton";
import { LinkReadyCard } from "../../../components/brand/LinkReadyCard";
import { useLinksComeHome } from "../../../lib/use-links-come-home";
import { clearToPost, confirmSend, isEarlierSend, setAside } from "../../../lib/refused-sends";
import { askAboutLink } from "../../../lib/open-send";
import { useLandedAfterAll } from "../../../lib/use-landed-after-all";
import type { SignedFacts } from "../../../lib/unconfirmed";

/** The sponsor for the network this device is ACTUALLY on, read at call time, never at import. */
function sponsorUrl(): string {
  return activeNetwork().sponsorUrl;
}

/**
 * The whole pot's ceiling, mirroring MAX_DROP_USDC on the Worker this device talks to (default
 * [vars] in apps/sponsor/wrangler.toml). The cap binds the POT rather than the share, which is the
 * right thing to bind, and the relay applies it whatever this form says, so the number lives in
 * one env var and the form only stops a person reaching a refusal the hard way.
 */
const POT_CAP_TESTNET_USD = process.env.NEXT_PUBLIC_MAX_DROP_USDC ?? "100";
/* REAL MONEY: the mainnet Worker runs the pilot's per-transfer cap, and it binds the POT, so a
   pool is capped at the same figure a single send is. Same env var the /pilot screen shows. */
const POT_CAP_MAINNET_USD = process.env.NEXT_PUBLIC_PILOT_TX_CAP_USD ?? "5";

/** The relay refuses a pot whose SHARE falls below this, and it is applied per share, not per pot. */
const MIN_SHARE_USD = 0.01;

/** How long a signed deposit stays includable, when the failure did not name its own bound. */
const RETRY_SAFE_AFTER_MS = 150_000;

type Closing = "practice" | "tonight" | "day" | "week";

/**
 * When the link closes, as a unix second.
 *
 * "Tonight" is 23:00 on this phone's own clock, and never less than an hour away: a link made at
 * 23:30 with a deadline of 23:00 would be closed before anybody could open it, and a deadline in
 * the past is the one thing a claimant cannot work around. Nothing above a week is offered even
 * though the contract allows thirty days.
 */
function closingAt(choice: Closing, nowMs: number): number {
  const sec = Math.floor(nowMs / 1000);
  if (choice === "practice") return sec + 20 * 60;
  if (choice === "week") return sec + 7 * 24 * 3600;
  if (choice === "tonight") {
    const at = new Date(nowMs);
    at.setHours(23, 0, 0, 0);
    return Math.floor(Math.max(at.getTime(), nowMs + 3600_000) / 1000);
  }
  return sec + 24 * 3600;
}

/**
 * The deadline in this phone's own words. Rendered ONLY after mount (see `now` below): a
 * locale- and timezone-dependent string built during the server render is a different string on
 * the phone, which is a hydration mismatch on the screen that is about to move money.
 */
function closingLabel(unixSec: number): string {
  return new Date(unixSec * 1000).toLocaleString(undefined, {
    weekday: "short",
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/* The metadata half of a pot, exactly as /send stores a link's, plus `slots`, is lib/sent-links.ts
   SentRecord. `slots` is what makes the record a POOL to everything that reads it later:
   `loadReclaimableV2` and `/sent/[id]` probe `get_pool` on the strength of it, and without it a pool
   is asked about with `get_drop`, answers "nothing here", and reads as settled while the money is
   still on the link. The record is written before the deposit is posted, and confirmed after. */

/* This screen opens by reading the ledger, so the code that reads it is fetched as this file runs
   (lib/on-demand.ts), not when the first effect asks. */
warmLedger();

export default function GroupPage() {
  const { status, account, accounts, getSigner, recheckPilot } = useWallet();
  const router = useRouter();
  const [perShare, setPerShare] = useState("");
  const [slots, setSlots] = useState(6);
  const [closing, setClosing] = useState<Closing>("day");
  // Whether this network's escrow sends what nobody takes home by itself (LumenDrop 0.4.0).
  const comesHome = useLinksComeHome();
  const [from, setFrom] = useState("");
  /** Off on practice money, ON on real money: set after mount, with `now`, see the effect below. */
  const [wantWord, setWantWord] = useState(false);
  const [word, setWord] = useState("");
  /** Chat previews may show the share and the sender's name. Off unless the sender turns it on. */
  const [richPreview, setRichPreview] = useState(false);
  /**
   * The team funded this pot ("try it with $2 from us"): the event build, or the team's own
   * `/group?seeded=1`. Read after mount from the address, like /send reads it. Nothing else marks a
   * link team-funded, so a pot a person pays for themselves counts as theirs.
   */
  const [seeded, setSeeded] = useState(false);
  const [balance, setBalance] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  /** The account has no password yet, a different errand from a locked one, and /unlock can't do it. */
  const [needsPassword, setNeedsPassword] = useState(false);
  /** Real money with the pilot retired and no backup yet: /pilot's secure step (lib/wallet.tsx getSigner). */
  const [needsBackup, setNeedsBackup] = useState(false);
  /** The service refused this account for real money: never let in, or out of the sends it was given.
      Both are answered on /pilot, so the screen offers it. */
  const [refusedByPilot, setRefusedByPilot] = useState<"no-sends" | "not-approved" | null>(null);
  const [ready, setReady] = useState<{
    link: string;
    linkHex: string;
    perShare: string;
    slots: number;
    total: string;
    expiry: number;
    locked: boolean;
    /** This browser could not keep the link, so this screen is the only place it shows. */
    onlyHere?: boolean;
  } | null>(null);
  /* A deposit that was submitted and could not be confirmed. Its own state, never `error`: an error
     screen invites the retry, and on a pot the retry escrows the WHOLE amount a second time. It
     carries everything the ready card needs, because the pot may yet land. Its record is on disk as
     "submitted" (lib/sent-links.ts), written before the POST, so it comes back on the next mount of
     this screen too; `id` is that record's. */
  const [uncertain, setUncertain] = useState<{
    id: string;
    linkHex: string;
    /** null for a record whose link this device could not recall; it is re-checked all the same. */
    link: string | null;
    /** false for a one-to-one link /send made: asked of get_drop, and handed to /sent/[id] once it lands. */
    group: boolean;
    /** the account that paid: the escrow is asked from it (lib/sent-links.ts askFrom). */
    payer: string;
    perShare: string;
    slots: number;
    total: string;
    expiry: number;
    locked: boolean;
    /** what was signed for it, which the ledger is asked by; absent on a record older than that. */
    signed?: SignedFacts;
    /** before this, an empty escrow is not evidence: the signed deposit is still includable */
    safeAt: number;
    /** This browser could not keep the link (see `ready`). */
    onlyHere?: boolean;
  } | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [notYet, setNotYet] = useState("");
  /* Whether a create is already running, readable the instant a second tap arrives. `busy` applies
     on the next render, and everything this screen does first is awaited. */
  const making = useRef(false);
  const toppedUp = useRef(false);
  /** Set after mount, so no deadline is ever computed or formatted during the server render. */
  const [now, setNow] = useState(0);

  useEffect(() => {
    /* REAL MONEY STARTS LOCKED, as on /send: without the word, anyone the link reaches can take a
       share of money that is not coming back. One tap to turn off. Here, after mount, for the
       same reason `now` is: the network is this device's localStorage flag, invisible to the
       server render, and the form is not on screen yet, so this never overrides a choice. */
    setWantWord(activeNetwork().isMainnet);
    setSeeded(eventMode() || new URLSearchParams(window.location.search).get("seeded") === "1");
    setNow(Date.now());
    // "Tonight" moves as the evening does, and a deadline printed an hour ago is not the one that
    // would be signed now.
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => clearInterval(tick);
  }, []);

  /* The account in use plus the claim accounts on their way into it (lib/accounts-total.ts): another
     deliberate account's dollars are not this account's to put in. */
  const totalKey = account ? accountsForTotal(account.address, accounts).join(",") : "";
  const [landedLate, setLandedLate] = useState(0);
  // A try this screen called refused is on the ledger after all: its words go, and the total is old.
  useLandedAfterAll(() => {
    setError("");
    setRefusedByPilot(null);
    setLandedLate((n) => n + 1);
  });
  useEffect(() => {
    if (!totalKey) return;
    let alive = true;
    void loadTotalUsd(totalKey.split(","))
      .then((t) => alive && setBalance(t.usd))
      .catch(() => {
        /* leave it null: unknown is not zero, and the guard below no-ops on null */
      });
    return () => {
      alive = false;
    };
  }, [totalKey, landedLate]);

  /* AN UNCONFIRMED POT OUTLIVES THIS SCREEN, exactly as on /send: the record written before the
     POST (`phase: "submitted"`, lib/sent-links.ts) is read back on mount and before every make, and
     the screen stays on that pot until the escrow has answered or the person chooses to start a
     new one anyway. Above the early returns, like every hook here. */
  const anyway = useRef(false);
  const restored = useRef(false);
  useEffect(() => {
    if (!account || restored.current) return;
    restored.current = true;
    void restoreOpenSend();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account]);

  /* No name is filled in for the sender (D3, as on /send): a pot carries a name only when the
     sender types one, and the claim page says "Someone" otherwise. */

  if (status === "loading") return <p className="py-10 text-center text-ink-soft">Loading…</p>;

  if (!account) {
    return (
      <div className="flex flex-col items-center gap-3 py-16 text-center">
        <h1 className="text-xl font-bold text-ink">One link, many people</h1>
        <p className="max-w-xs text-ink-soft">
          The money for a group link comes out of your own account, so you need one open before you
          can make one.
        </p>
        <Link href="/send?start=1" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          Open my account →
        </Link>
      </div>
    );
  }

  const mainnet = activeNetwork().isMainnet;
  /* Both ceilings are the network's, not the form's: the relay applies them again whatever this
     screen says, so the only job here is to stop a sender meeting a refusal after they have
     already signed. */
  const POT_CAP_USD = mainnet ? POT_CAP_MAINNET_USD : POT_CAP_TESTNET_USD;
  const seatCeiling = maxPoolSlots(mainnet);
  const share = Math.round(Number.parseFloat(perShare) * 100) / 100;
  const shareOk = Number.isFinite(share) && share >= MIN_SHARE_USD;
  // Multiplied where the contract multiplies it, in stroops, so the pot is an exact multiple of
  // the share and the floor division inside `create_drop` strands nothing.
  const total = shareOk ? groupTotal(share.toFixed(2), slots) : "";
  const overCap = total !== "" && Number.parseFloat(total) > Number.parseFloat(POT_CAP_USD);
  const expiry = now ? closingAt(closing, now) : 0;

  async function make() {
    if (making.current) return;
    making.current = true;
    try {
      await makeOnce();
    } finally {
      making.current = false;
    }
  }

  async function makeOnce() {
    setError("");
    setNeedsPassword(false);
    setNeedsBackup(false);
    setRefusedByPilot(null);
    if (!shareOk) return setError("Enter what each person gets.");
    if (overCap) return setError(`A group link holds up to ${formatUsd(POT_CAP_USD)} in total.`);
    if (wantWord) {
      const problem = claimPasswordProblem(word);
      if (problem) return setError(problem);
    }

    /* MAKE SURE THERE IS MONEY TO PUT IN, the way /send does it: a balance that has not arrived is
       not a balance of zero, and practice money tops itself up once rather than sending somebody
       off to another screen. Real money is untouched, nothing can conjure that. */
    let known = balance;
    if (known === null) {
      known = await loadTotalUsd(accountsForTotal(account!.address, accounts))
        .then((t) => t.usd)
        .catch(() => null);
      setBalance(known);
    }
    if (!mainnet && !toppedUp.current && known !== null && Number.parseFloat(total) > Number.parseFloat(known)) {
      toppedUp.current = true;
      try {
        await getTestMoney(sponsorUrl(), account!.address);
        const t = await loadTotalUsd(accountsForTotal(account!.address, accounts));
        known = t.usd;
        setBalance(known);
      } catch {
        /* the faucet said no; the balance check below still has the last word */
      }
    }
    if (known !== null && Number.parseFloat(total) > Number.parseFloat(known)) {
      return setError("That's more than you have.");
    }

    /* Resolved ONCE, before anything is signed, and reused for the transaction, the ready screen
       and the uncertain screen. Read twice, the deadline the sender was shown and the deadline the
       escrow holds would be minutes apart. */
    const at = closingAt(closing, Date.now());

    /* A second pot is refused while the first is undecided (lib/sent-links.ts openSend): the screen
       goes back to that one instead, and only "start a new one anyway" lifts it, for this visit. */
    if (!anyway.current && (await restoreOpenSend())) return;

    setBusy(true);
    /* What the deposit wrote before its POST, for the catch below. An object rather than a let: the
       hook assigns it inside a closure, and narrowing would otherwise read it as never set. */
    const kept: { id: string; record: SentRecord | null; signed: SignedFacts | null; stored: boolean } = { id: "", record: null, signed: null, stored: true };
    try {
      let signer;
      try {
        signer = await getSigner();
      } catch (e) {
        /* An account with no password has nothing to unlock, and /unlock turns straight back here.
           Offered rather than jumped to, the same way /send and /notifications offer it. */
        // First: raised for a Phase-1 account too, and /pilot's step sets the password as well.
        if (isNeedsBackup(e)) {
          setError("Lock this account and back it up to finish. Real money needs both, and nothing has been sent.");
          setNeedsBackup(true);
          return;
        }
        if (isNeedsPassword(e) || account!.phase === 1) {
          setError("Set a password to finish, until then, this money can't be sent.");
          setNeedsPassword(true);
          return;
        }
        router.push("/unlock?next=/group");
        return;
      }
      // Empty when nothing was typed: the link then carries no name at all (D3).
      const senderName = from.trim();
      void sendEvent("send_started", account!.address, account!.address);

      const result = await createV2GroupLink({
        sponsorUrl: sponsorUrl(),
        signer,
        perShare: share.toFixed(2),
        slots,
        from: senderName,
        webOrigin: linkOrigin(process.env.NEXT_PUBLIC_SITE_URL, window.location.origin),
        expiry: at,
        password: wantWord ? word : undefined,
        /* The public `seeded=1` marker only on a pot the team really funded (see `seeded` above).
           A pot the team funded must never read as somebody adopting the product, and a pot a
           person funded must never read as the team's: the sponsor counts the two apart. */
        seeded,
        preview: richPreview ? "rich" : "private",
        /* BEFORE THE POST: the link, encrypted, and its record as "submitted" (lib/sent-links.ts),
           `slots` included, which is what makes every later read ask get_pool. The POST is the
           point of no return, and until this ran the only copy of the claim URL was in this closure. */
        onPrepared: async (p) => {
          kept.signed = depositFacts(p);
          await clearToPost(kept.signed); // a refused try that went through after all stops this one here
          kept.id = sentIdOf(p.linkHex);
          kept.stored = await rememberLink(kept.id, p.link);
          kept.record = pendingSentRecord(p, { from: senderName, locked: wantWord, now: Date.now(), stored: kept.stored });
          saveSent(kept.id, kept.record);
        },
      });

      // The sponsor's 200, or the escrow holding the pot: the record is confirmed; the link is already kept.
      if (kept.record) confirmSend(kept.id, kept.record);
      void sendEvent("send_link_created", account!.address, account!.address);
      setWord(""); // it lives in the link's derivation now; keep it out of memory
      setReady({
        link: result.link,
        linkHex: result.linkHex,
        perShare: result.perShare,
        slots: result.slots,
        total: result.total,
        expiry: at,
        locked: wantWord,
        onlyHere: !kept.stored,
      });
    } catch (e) {
      /* Only the failure's class and the record id reach the console (lib/lumendrop.ts errorName):
         the uncertain error carries the whole claim URL, bearer key included. */
      console.warn("[group] failed:", errorName(e), kept.id || "-");
      /* The one failure this screen must not guess at. A pot that is sitting in the ledger's queue
         and a pot that never left look identical from here, and a retry escrows the WHOLE amount a
         second time under a fresh link key. So it gets its own screen, with no button that spends.
         Its link and its record were written before the POST (onPrepared), so a reload and the Send
         pill come back to that screen until the escrow has answered. */
      if (e instanceof DepositUncertainError) {
        setNotYet("");
        setUncertain({
          id: kept.id || sentIdOf(e.linkHex),
          linkHex: e.linkHex,
          link: e.link,
          group: true,
          payer: account!.address,
          perShare: share.toFixed(2),
          slots,
          total,
          expiry: at,
          locked: wantWord,
          signed: kept.signed ?? undefined,
          safeAt: Number.isFinite(e.retrySafeAfter) ? e.retrySafeAfter : Date.now() + RETRY_SAFE_AFTER_MS,
          onlyHere: !kept.stored,
        });
        return;
      }
      // An earlier try we called refused went through after all, or could not be checked: nothing was posted.
      if (isEarlierSend(e)) {
        setError(e.message);
        return;
      }
      /* Anything else after the record was written is a refusal before submission (a status and
         the sponsor's words) or an escrow read empty past the deadline: as far as anybody can tell
         nothing moved, so the record leaves the list, or /sent would show a pot that holds nothing.
         It is set aside and asked about again (lib/refused-sends.ts), not forgotten. */
      if (kept.record && kept.signed) setAside({ id: kept.id, amount: kept.record.amount, signed: kept.signed, record: kept.record });
      /* The escrow refused the pot in its simulation: its limits and its pause have their own words,
         and anything else it can say is a contract error, which is machinery too. */
      if (e instanceof DepositRefusedError) {
        setError(depositRefusalWords(e) ?? copy.errors.linkNotMade);
        return;
      }
      /* The service's refusals have their own words (lib/send-refusal.ts). What is left is either one
         this app's own code wrote for the person who hit it (the share count, the network), said as it
         is, or an answer of the service, which is machinery: that never reaches a money screen. */
      const msg = e instanceof Error ? e.message : "";
      const pilot = pilotRefusal(e, account!.address);
      if (pilot) {
        setError(pilot.words);
        setRefusedByPilot(pilot.offer);
        recheckPilot(); // what the app knows of this account's sends is older than this answer, and /pilot reads it
        return;
      }
      const ours = msg && !/^\/|xdr|\d{3}:/i.test(msg) ? msg : null;
      setError(sendRefusalWords(e) ?? ours ?? copy.errors.linkNotMade);
    } finally {
      setBusy(false);
    }
  }

  /**
   * The open send's screen, from its record (lib/sent-links.ts openSend): the link recalled from
   * the encrypted store, the escrow asked once straight away. True when there is one. A one-to-one
   * link /send made, or a pot whose link this device could not recall, is re-checked here all the
   * same and handed to /sent/[id] once it lands.
   */
  async function restoreOpenSend(): Promise<boolean> {
    const open = openSend(readSentRecords(), Date.now());
    if (!open) return false;
    const link = open.rec.hasLink ? await recallLink(open.id) : null;
    const u = {
      id: open.id,
      linkHex: open.rec.balanceId,
      link,
      group: typeof open.rec.slots === "number",
      payer: askFrom(open.rec, account!.address),
      perShare: open.rec.perShare ?? open.rec.amount,
      slots: open.rec.slots ?? 1,
      total: open.rec.amount,
      expiry: open.rec.expiry ?? 0,
      locked: Boolean(open.rec.locked),
      signed: open.rec.signed,
      safeAt: open.rec.retrySafeAfter ?? Number.POSITIVE_INFINITY,
    };
    setNotYet("");
    setUncertain(u);
    void recheck(u);
    return true;
  }

  /* The ledger's answer for an unconfirmed pot (lib/open-send.ts): it is there, and the record is
     confirmed and the link is real; it can no longer land, and that is said, the record dropped and a
     new one allowed; anything else, and the screen stays exactly here. */
  async function recheck(u: NonNullable<typeof uncertain>) {
    setRechecking(true);
    setNotYet("");
    try {
      const verdict = await askAboutLink(u);
      if (verdict === "landed") {
        confirmSend(u.id);
        if (u.group && u.link) {
          setReady({
            link: u.link,
            linkHex: u.linkHex,
            perShare: u.perShare,
            slots: u.slots,
            total: u.total,
            expiry: u.expiry,
            locked: u.locked,
            onlyHere: u.onlyHere,
          });
          setUncertain(null);
        } else {
          // A one-to-one link, or a pot this device could not recall: /sent/[id] draws both from the record.
          router.push(`/sent/${u.id}`);
        }
      } else if (verdict === "gone") {
        forgetSent(u.id);
        setUncertain(null);
        setError("That one didn't go through. Nothing left your account, you can try again.");
      } else {
        setNotYet(
          verdict === "unknown"
            ? "We couldn't check just now. Nothing has changed, try again in a moment."
            : "It hasn't arrived yet, and it can still get there. Check again in a few minutes.",
        );
      }
    } finally {
      setRechecking(false);
    }
  }

  /** The person's explicit choice to make a new pot while the open one is undecided; lifted for this visit only. */
  function startAnyway() {
    anyway.current = true;
    setNotYet("");
    setUncertain(null);
  }

  /* Submitted, unconfirmed. This screen's whole job is to stop a second pot being escrowed: it says
     what is actually known, offers a read of the escrow, and the only way past it that can spend
     again is the person's own "start a new one anyway". */
  if (uncertain) {
    return (
      <div className="flex flex-col gap-4 py-4">
        <h1 className="text-xl font-bold text-ink">We couldn&apos;t confirm this one</h1>
        <MoneyCard className="p-5">
          <p className="text-sm text-ink">
            Your {formatUsd(uncertain.total)} was handed to the network, but we didn&apos;t get
            confirmation back in time. It may well have gone through.
          </p>
          <p className="mt-2 text-sm font-semibold text-ink">
            Don&apos;t make it again yet, you could put the money in twice.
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
            Only if you&apos;re sure. If this one did go through, a new one puts the money in twice.
            If it lands later, it still shows in your activity and you can take the leftover back.
          </p>
        </MoneyCard>
        <Link href="/activity" className="text-sm text-ink-soft underline-offset-2 hover:underline">
          See my activity
        </Link>
      </div>
    );
  }

  if (ready) {
    return (
      <div className="flex flex-col gap-4 py-4">
        <header>
          <h1 className="text-xl font-bold text-ink">
            Done. One link, {ready.slots} shares of {formatUsd(ready.perShare)}
          </h1>
          {/* What happens to the leftover is said once, on the card below. */}
          <p className="mt-1 text-sm text-ink-soft">The link closes at {closingLabel(ready.expiry)}.</p>
        </header>
        <LinkReadyCard
          link={ready.link}
          balanceId={ready.linkHex}
          locked={ready.locked}
          account={account.address}
          seeded={seeded}
          group
          onlyHere={ready.onlyHere}
        />
        <p className="text-xs text-ink-soft">
          What the ledger holds you to: at most {ready.slots} shares, exactly {formatUsd(ready.perShare)}{" "}
          each, only to an address this link signs for, and nothing after it closes. It counts
          addresses, not people.
        </p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5 py-4">
      <header>
        <h1 className="text-xl font-bold text-ink">One link, many people</h1>
        <p className="mt-1 text-sm text-ink-soft">
          Put the money in once. Everyone who opens the link takes the same share, until it runs out.
        </p>
        {mainnet && (
          <p className="mt-2 text-sm text-ink-soft">
            This is real money, on the open network. A real-money pot holds up to{" "}
            {formatUsd(POT_CAP_MAINNET_USD)} across at most {MAINNET_MAX_POOL_SLOTS} shares while we
            are still running the pilot.
          </p>
        )}
      </header>

      <label className="text-sm text-ink-soft">
        Each person gets
        <div className="mt-1 flex items-center rounded-[14px] border border-line bg-surface px-3">
          <span className="text-lg text-ink-soft">$</span>
          <input
            inputMode="decimal"
            value={perShare}
            onChange={(e) => setPerShare(sanitizeAmountInput(e.target.value))}
            placeholder="0.00"
            className="w-full bg-transparent px-2 py-3 text-lg text-ink outline-none"
          />
        </div>
      </label>

      <div className="text-sm text-ink-soft">
        Number of people
        <div className="mt-1 flex items-center gap-3">
          <button
            type="button"
            onClick={() => setSlots((n) => Math.max(MIN_POOL_SLOTS, n - 1))}
            className="grid size-10 place-items-center rounded-full border border-line text-lg text-ink"
            aria-label="fewer people"
          >
            −
          </button>
          <span className="min-w-[3ch] text-center text-lg font-semibold tabular-nums text-ink">{slots}</span>
          <button
            type="button"
            onClick={() => setSlots((n) => Math.min(seatCeiling, n + 1))}
            className="grid size-10 place-items-center rounded-full border border-line text-lg text-ink"
            aria-label="more people"
          >
            +
          </button>
        </div>
      </div>

      {/* The pot, and who gets what, in one line, computed in stroops so it is the figure the
          contract will hold, not a figure a float arrived at. */}
      {total !== "" && (
        <p className="text-sm text-ink">
          You put in <span className="font-semibold tabular-nums">{formatUsd(total)}</span>. The
          first {slots} to take a share get {formatUsd(share.toFixed(2))} each.
        </p>
      )}

      {/* WHO IT IS FROM starts EMPTY (D3), as on /send: the claim page says "Someone", which is
          true and puts no name in the link. A name is one tap away, out of the main line of the
          form, and once one is typed the line under the field says where it goes. */}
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

      <fieldset className="flex flex-col gap-2 rounded-[14px] border border-line bg-surface p-4">
        <legend className="px-1 text-sm text-ink-soft">When it closes</legend>
        {(
          [
            ...(mainnet ? [] : ([["practice", "In 20 minutes (practice)"]] as [Closing, string][])),
            ["tonight", "Tonight"],
            ["day", "In 24 hours"],
            ["week", "In 7 days"],
          ] as [Closing, string][]
        ).map(([value, label]) => (
          <label key={value} className="flex items-center gap-3 text-sm text-ink">
            <input
              type="radio"
              name="closing"
              value={value}
              checked={closing === value}
              onChange={() => setClosing(value)}
              className="size-4"
            />
            {label}
          </label>
        ))}
        {/* The resolved time, not the label: "tonight" on a phone at 23:30 is tomorrow morning, and
            the person deciding is the one who needs to see which. */}
        {expiry > 0 && (
          <p className="mt-1 text-xs text-ink-soft">
            The link closes at {closingLabel(expiry)}.{" "}
            {comesHome ? copy.link.groupComesBack : copy.link.groupTakeBack}
          </p>
        )}
      </fieldset>

      {/* The shared word is OPT-IN on practice money. It keeps the link inside the group; it is not
          a headcount, and the label must never suggest it is. Off by default there because the hero
          flow is a link you tap, and the word is a second thing to say out loud to everyone. On real
          money it starts ticked, with the reason next to it, and stays one tap to turn off. */}
      <div className="flex flex-col gap-2 rounded-[14px] border border-line bg-surface p-4">
        {mainnet && (
          <p className="text-sm font-medium text-ink">
            Real money: a password means only the person you tell can open it. A link without one is like cash.
          </p>
        )}
        <label className="flex items-start gap-3 text-sm">
          <input
            type="checkbox"
            checked={wantWord}
            onChange={(e) => setWantWord(e.target.checked)}
            className="mt-1 size-4"
          />
          <span>
            <span className="font-medium text-ink">Ask for a word before anyone can take a share</span>
            <span className="block text-ink-soft">
              So only people on the trip can open it. Say it out loud once, without it, anyone the
              link is forwarded to can take a share.
            </span>
          </span>
        </label>
        {wantWord && (
          <>
            <input
              type="password"
              value={word}
              onChange={(e) => setWord(e.target.value)}
              autoComplete="new-password"
              placeholder="One word everyone knows"
              aria-label="Shared word"
              className="w-full rounded-[14px] border border-line bg-paper px-3 py-3 text-ink"
            />
            <p className="text-xs text-ink-soft">
              Tell them the word some other way: out loud, or a call. In the same chat as the link it
              protects nothing. Forget it and the money isn&apos;t stuck.{" "}
              {comesHome ? copy.link.groupComesBack : copy.link.groupTakeBack}
            </p>
          </>
        )}
      </div>

      {/* What the chat's preview card may say about this link, the same switch /send has. Off by
          default; the line under it names what each state shows. On, the card names you and ONE
          share, read from the ledger, never the pot. */}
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
            Off: the chat preview shows only Lumenia. On: anyone who sees the chat sees the amount
            and your name.
          </span>
        </span>
      </label>

      {overCap && (
        <p className="text-sm text-ink-soft">
          A group link holds up to {formatUsd(POT_CAP_USD)} in total. That&apos;s our limit, not the
          contract&apos;s.
        </p>
      )}
      {error && <p className="text-sm text-danger">{error}</p>}
      {needsPassword && (
        <Link href="/account" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          Set a password
        </Link>
      )}
      {needsBackup && (
        <Link href="/pilot" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          Lock it and back it up
        </Link>
      )}
      {refusedByPilot && (
        <Link href="/pilot" className="text-sm font-semibold text-money underline-offset-2 hover:underline">
          {refusedByPilot === "no-sends" ? "Ask for more sends" : "See where this account stands"}
        </Link>
      )}

      <PrimaryButton
        loading={busy}
        /* Naming the slow step rather than hiding it: the word is turned into the link key by 48
           MiB of Argon2id on THIS phone before anything is sent, and it takes a couple of seconds. */
        loadingLabel={wantWord ? "Checking the word on this phone…" : "Making your link…"}
        disabled={!shareOk || overCap || slots > seatCeiling}
        onClick={make}
      >
        Make the link
      </PrimaryButton>

      <p className="text-xs text-ink-soft">
        What the ledger holds you to: at most {slots} shares, exactly the same amount each, only to
        an address the link signs for, and nothing after it closes. It counts addresses, not people -
        so the word is what keeps a link inside your group, and we say which is which.
      </p>
    </div>
  );
}
