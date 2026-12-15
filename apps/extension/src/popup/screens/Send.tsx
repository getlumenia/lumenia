/**
 * The home screen: how much, optionally from whom, optionally behind a password, then "Make the link".
 *
 * Everything it shows next to the form is read, not assumed: the balance comes from the worker, the
 * pilot standing is the worker's cached answer (refreshed at most once a minute), said in the words
 * every surface uses (lib/standing.ts). The caps are named here so they are read BEFORE the person
 * signs; the sponsor, and the worker in front of it, are what actually enforce them. The account in
 * use is named under the header: its short address and the email it is backed up with.
 *
 * The name is the sender's to add, never ours: the From field starts empty for every new link (it is
 * not filled from an earlier send or a saved default), so a link carries no name unless one is typed,
 * and the claim screen then says "Someone". A typed name gets a note saying where it goes.
 */
import { useEffect, useRef, useState } from "preact/hooks";
import { MIN_USD } from "../../config";
import { SENDER_NAME_MAX, claimPasswordProblem, formatUsd, sanitizeAmountInput } from "../../core";
import { CAPS_SHORT, NAME_NOTE } from "../../lib/copy";
import { sendsLeft, standingCopy } from "../../lib/standing";
import type { NetId } from "../../lib/types";
import { ask } from "../api";
import { useApp } from "../context";
import { type BalanceView, type StandingView, useBalance, useStanding } from "../data";
import { draftName, linkPasswordOn, openRecord, type Draft, type FormError } from "../flow";
import { centsOf, plainSentence, shortAddress } from "../format";
import { useAlive } from "../hooks";
import { Bubble, Button, Mascot, Switch, TextField } from "../ui";
import { AccountLineView } from "./AccountLine";

export interface SendInput {
  amount: string;
  from: string;
  password?: string;
  /** the person saw that an earlier send is unconfirmed and chose to make a new link anyway */
  anyway?: boolean;
}

interface Props {
  draft: Draft;
  patch: (p: Partial<Draft>) => void;
  formError: FormError | null;
  setFormError: (e: FormError | null) => void;
  onSend: (input: SendInput) => void;
  onCancelInsert: () => void;
}

export function SendForm({ draft, patch, formError, setFormError, onSend, onCancelInsert }: Props) {
  const { ws, net, records, go } = useApp();
  const alive = useAlive();
  const real = net === "public";
  const standing = useStanding(ws);
  const balance = useBalance(net);

  const lock = linkPasswordOn(draft, net);
  const from = draftName(draft);
  const named = from.trim() !== "";
  const amountRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [getting, setGetting] = useState(false);
  const [practiceNote, setPracticeNote] = useState("");
  const [opening, setOpening] = useState(false);
  const [askAnyway, setAskAnyway] = useState(false);
  // The name and the link password sit behind one button; real money opens it (its password is on).
  const [more, setMore] = useState(() => lock || Boolean(draft.from));
  useEffect(() => {
    amountRef.current?.focus();
  }, []);

  const unconfirmed = openRecord(records, Date.now(), net);
  const amountError = formError?.field === "amount" ? formError.text : "";
  const passwordError = formError?.field === "password" ? formError.text : "";

  /** The form as a send request, or null after pointing at the field that needs fixing. */
  function validated(): SendInput | null {
    const cents = centsOf(draft.amount.replace(/\.$/, ""));
    if (cents === null || cents <= 0) {
      setFormError({ field: "amount", text: "Enter an amount, like 5 or 2.50." });
      amountRef.current?.focus();
      return null;
    }
    if (cents < (centsOf(MIN_USD) ?? 1)) {
      setFormError({ field: "amount", text: `The smallest link is ${formatUsd(MIN_USD)}.` });
      amountRef.current?.focus();
      return null;
    }
    if (lock) {
      const problem = claimPasswordProblem(draft.password);
      if (problem) {
        setFormError({ field: "password", text: problem });
        passwordRef.current?.focus();
        return null;
      }
    }
    setFormError(null);
    return {
      amount: draft.amount.replace(/\.$/, ""),
      from: from.trim(),
      ...(lock ? { password: draft.password } : {}),
    };
  }

  function submit(e: Event) {
    e.preventDefault();
    const input = validated();
    if (!input) return;
    // An earlier send may still land: a new link then puts the money in twice. Ask first.
    if (unconfirmed) {
      setAskAnyway(true);
      return;
    }
    onSend(input);
  }

  function sendAnyway() {
    const input = validated();
    if (input) onSend({ ...input, anyway: true });
  }

  async function getPractice() {
    setGetting(true);
    setPracticeNote("");
    const r = await ask("testmoney");
    if (!alive.current) return;
    setGetting(false);
    if (r.ok) balance.set(r.data);
    else setPracticeNote(plainSentence(r.message) ?? "We couldn't get practice dollars just now. Try again in a moment.");
  }

  /** Open this account on real money (an approved account that never received real money). */
  async function openReal() {
    setOpening(true);
    setPracticeNote("");
    const r = await ask("account.openReal");
    if (!alive.current) return;
    setOpening(false);
    if (r.ok) balance.set(r.data);
    else setPracticeNote(plainSentence(r.message) ?? "We couldn't open your account on real money just now. Try again in a moment.");
  }

  return (
    <main class="screen screen--send">
      <h1 class="sr-only">Send dollars by link</h1>
      <AccountLineView onAction={(kind) => go(kind === "add-email" ? "add-email" : "change-email")} />
      {ws.pendingInsert ? (
        <div class="banner" role="status">
          <p class="banner__text">
            Your link will be pasted into the box you picked on <strong class="break">{ws.pendingInsert.host || "the page"}</strong>.
          </p>
          <Button variant="quiet" small onClick={onCancelInsert}>
            Cancel
          </Button>
        </div>
      ) : null}

      {unconfirmed && askAnyway ? (
        <div class="banner banner--warn banner--ask" role="alert">
          <p class="banner__text">
            A link you made earlier isn't confirmed yet. If it went through, a new one puts the money in twice.
          </p>
          <div class="row">
            <Button variant="secondary" small onClick={sendAnyway}>
              Send a new one anyway
            </Button>
            <Button variant="quiet" small onClick={() => go("links")}>
              See links
            </Button>
          </div>
        </div>
      ) : unconfirmed ? (
        <div class="banner banner--warn" role="status">
          <p class="banner__text">
            A link you made earlier isn't confirmed yet. Please don't send it again.
          </p>
          <Button variant="quiet" small onClick={() => go("links")}>
            See links
          </Button>
        </div>
      ) : null}

      {ws.backup.needed && !ws.pendingInsert && !unconfirmed ? (
        <div class="banner" role="status">
          <p class="banner__text">Your account lives only in this browser.</p>
          <Button variant="quiet" small onClick={() => go("backup")}>
            Back it up
          </Button>
        </div>
      ) : null}

      <div class="send__beat">
        <Mascot pose="messenger" size="xs" />
        <Bubble tail="left" class="send__bubble">
          How much are you sending?
        </Bubble>
      </div>

      <form class="send" onSubmit={submit} noValidate>
        <div class="field">
          <label class="field__label sr-only" for="amount">
            Amount
          </label>
          <div class={amountError ? "amount is-invalid" : "amount"}>
            <span class="amount__prefix" aria-hidden="true">
              $
            </span>
            <input
              ref={amountRef}
              id="amount"
              class="amount__input"
              type="text"
              inputMode="decimal"
              autoComplete="off"
              spellcheck={false}
              placeholder="0.00"
              maxLength={12}
              value={draft.amount}
              aria-invalid={amountError ? true : undefined}
              aria-describedby={amountError ? "amount-error balance-line" : "balance-line"}
              onInput={(e) => {
                const el = e.currentTarget;
                const clean = sanitizeAmountInput(el.value);
                if (el.value !== clean) el.value = clean; // the box must show what will be sent
                patch({ amount: clean });
                if (formError?.field === "amount") setFormError(null);
              }}
            />
          </div>
          {amountError ? (
            <p class="field__error" id="amount-error" role="alert">
              {amountError}
            </p>
          ) : null}
        </div>

        <BalanceLine
          view={balance.view}
          net={net}
          amount={draft.amount}
          getting={getting}
          opening={opening}
          note={practiceNote}
          onGetPractice={getPractice}
          onOpenReal={openReal}
          onRetry={balance.reload}
        />

        {more ? (
        <>
        <TextField
          id="from"
          label="From (optional)"
          placeholder="Your name"
          autoComplete="off"
          maxLength={SENDER_NAME_MAX}
          value={from}
          describedBy={named ? "from-note" : undefined}
          onValue={(v) => patch({ from: v })}
        />
        {named ? (
          <p class="fine" id="from-note">
            {NAME_NOTE}
          </p>
        ) : null}

        <div class="lockbox">
          <Switch id="lock" checked={lock} onChange={(v) => patch({ lock: { ...draft.lock, [net]: v } })}>
            Make them enter a password
          </Switch>
          {lock ? (
            <>
              <TextField
                id="link-password"
                label="Password for the link"
                type={showPassword ? "text" : "password"}
                autoComplete="new-password"
                maxLength={256}
                value={draft.password}
                inputRef={passwordRef}
                invalid={Boolean(passwordError)}
                describedBy={passwordError ? "password-error password-hint" : "password-hint"}
                onValue={(v) => {
                  patch({ password: v });
                  if (formError?.field === "password") setFormError(null);
                }}
                trailing={
                  <button type="button" class="field__toggle" aria-pressed={showPassword} onClick={() => setShowPassword((s) => !s)}>
                    {showPassword ? "Hide" : "Show"}
                  </button>
                }
              />
              {passwordError ? (
                <p class="field__error" id="password-error" role="alert">
                  {passwordError}
                </p>
              ) : null}
              <p class="fine" id="password-hint">
                Tell them the password another way, like a call.
              </p>
            </>
          ) : null}
        </div>
        </>
        ) : (
          <button type="button" class="more" aria-expanded={false} onClick={() => setMore(true)}>
            {named ? `From ${from.trim()}. ` : ""}Add your name or a password
          </button>
        )}

        <div class="send__foot">
          {real ? (
            <CapsLine st={standing} short={shortAddress(ws.account?.pubkey ?? "")} onAsk={() => go("ask")} />
          ) : (
            <p class="caps">Practice money: play dollars, nothing here is real.</p>
          )}
          <Button type="submit">Make the link</Button>
        </div>
      </form>
    </main>
  );
}

/**
 * "You have $24.50", or why we cannot say, and the way out: practice dollars on practice money, and
 * on real money, for an account that is not open there yet (or cannot hold dollars yet), opening it.
 */
function BalanceLine({
  view,
  net,
  amount,
  getting,
  opening,
  note,
  onGetPractice,
  onOpenReal,
  onRetry,
}: {
  view: BalanceView;
  net: NetId;
  amount: string;
  getting: boolean;
  opening: boolean;
  note: string;
  onGetPractice: () => void;
  onOpenReal: () => void;
  onRetry: () => void;
}) {
  const practice = net === "testnet";
  let text = "";
  let action: "practice" | "open-real" | "retry" | null = null;

  if (view.state === "loading") {
    text = "Checking your balance";
  } else if (view.state === "unreadable") {
    text = "We couldn't check your balance just now.";
    action = "retry";
  } else if (view.info.missing || (!practice && view.info.line === false)) {
    text = practice ? "Your account isn't open on practice money yet." : "Your account isn't open on real money yet.";
    action = practice ? "practice" : "open-real";
  } else {
    const have = centsOf(view.info.usd);
    text = have === null ? "You have a balance we can't show right now." : `You have ${formatUsd(view.info.usd ?? "0")}`;
    const want = centsOf(amount.replace(/\.$/, "")) ?? 0;
    if (practice && have !== null && (have === 0 || have < want)) action = "practice";
  }

  return (
    <div class="balance" id="balance-line" aria-live="polite">
      <span class={view.state === "loading" ? "balance__text is-loading" : "balance__text"}>{text}</span>
      {action === "practice" ? (
        <Button variant="secondary" small onClick={onGetPractice} busy={getting} busyLabel="Getting practice dollars">
          Get practice dollars
        </Button>
      ) : null}
      {action === "open-real" ? (
        <Button variant="secondary" small onClick={onOpenReal} busy={opening} busyLabel="Opening">
          Open it on real money
        </Button>
      ) : null}
      {action === "retry" ? (
        <Button variant="quiet" small onClick={onRetry}>
          Try again
        </Button>
      ) : null}
      {note ? <span class="balance__note">{note}</span> : null}
    </div>
  );
}

/**
 * "Real money: $5 a link, $25 a day. 3 of 5 sends left." While the account may send real money; any
 * other standing (it can change while real money is in use) is said in its own words, with the one
 * thing to do about it: Ask to join or Ask for more sends here in the extension, or Check again.
 */
function CapsLine({ st, short, onAsk }: { st: StandingView; short: string; onAsk: () => void }) {
  const info = st.info;
  if (!info || st.standing === "approved" || st.standing === "open") {
    const left = info && info.pilot && info.limit > 0 ? ` ${sendsLeft(info)} of ${info.limit} sends left.` : "";
    return (
      <p class="caps">
        Real money: {CAPS_SHORT}.{left}
      </p>
    );
  }
  const c = standingCopy(st.standing, { short, left: sendsLeft(info), limit: info.limit });
  const ask = st.standing === "none" || st.standing === "no-sends";
  const recheck = st.standing === "pending" || st.standing === "unknown";
  return (
    <p class="caps" role="status">
      {c.title}{" "}
      {ask ? (
        <button type="button" class="link link--button" onClick={onAsk}>
          {c.action}
        </button>
      ) : recheck ? (
        <button type="button" class="link link--button" onClick={st.check} disabled={st.checking}>
          {st.checking ? "Checking" : c.action}
        </button>
      ) : (
        c.line
      )}
    </p>
  );
}
