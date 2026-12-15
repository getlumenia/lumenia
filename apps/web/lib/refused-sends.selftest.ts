/**
 * Refused-sends self-test: a send we said had not moved, asked about again (lib/refused-sends.ts).
 *
 *   [a] setting one aside: out of the sent list, its facts kept, never its link
 *   [b] looking again: landed, failed, and the two answers that decide nothing
 *   [c] before the next payment is posted: when the ledger has to be asked, and what each answer does
 *   [d] when to look next
 *   [e] storage that is damaged or blocked, and the other network
 *   [f] the real payment, refused while its first copy was still on its way, and then tried again
 *   [g] two people paid with one number: neither payment takes the other one's record
 *   [h] an undecided send, asked about (lib/open-send.ts): the ledger rules, never this phone's clock
 *   [i] the screens: each one checks before it keeps anything, and sets aside where it used to forget
 *
 * RUN: pnpm --filter @lumenia/web test:refusedsends   (offline, no keys, no network)
 */
import { readFileSync } from "node:fs";
import { Account, Horizon, Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import { loadContacts } from "./contacts";
import { copy } from "./copy";
import type { SubmitOutcome } from "./horizon";
import type { PreparedDeposit } from "./lumendrop";
import { USDC_ISSUER, testnetConfig } from "./network";
import { askAboutLink, askAboutPayment, payStatus, ruledBy } from "./open-send";
import {
  LANDED_EVENT,
  REFUSED_EVENT,
  acknowledge,
  clearToPost,
  confirmSend,
  isEarlierSend,
  landedAfterAll,
  lookAgain,
  mayStillLand,
  nextLookAt,
  numberIsUsed,
  readRefused,
  setAside,
} from "./refused-sends";
import { netKey } from "./scoped-store";
import { payToAddress } from "./send";
import { confirmedSentRecord, depositFacts, openPay, payIdOf, pendingPayRecord, pendingSentRecord, readSentRecords, saveSent, sentIdOf, type SentRecord } from "./sent-links";
import { localSignerFromSeed } from "./signer";
import type { SignedFacts } from "./unconfirmed";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean, detail: unknown = ""): void {
  if (cond) passed++;
  else failed++;
  console.log(`  ${cond ? "✔" : "✗"} ${label}${cond ? "" : `  (${String(detail)})`}`);
}

/* A page: storage, the two events, and the beacon the paid request sends. */
const store = new Map<string, string>();
let blocked = false;
/** No key with this in its name takes another byte. */
let full = "";
const localStorage = {
  getItem: (k: string) => {
    if (blocked) throw new Error("blocked");
    return store.get(k) ?? null;
  },
  setItem: (k: string, v: string) => {
    if (blocked || (full && k.includes(full))) throw new Error("QuotaExceededError");
    store.set(k, String(v));
  },
  removeItem: (k: string) => void store.delete(k),
};
const page = Object.assign(new EventTarget(), { localStorage });
Object.assign(globalThis, { window: page, localStorage });
const beacons: string[] = [];
Object.defineProperty(globalThis, "navigator", {
  configurable: true,
  value: {
    sendBeacon: (_url: string, body: Blob) => {
      void body.text().then((t) => beacons.push(t));
      return true;
    },
  },
});
const told = { landed: 0, changed: 0 };
page.addEventListener(LANDED_EVENT, () => void (told.landed += 1));
page.addEventListener(REFUSED_EVENT, () => void (told.changed += 1));

/** Now, to the second: the module reads the clock itself where a screen calls it without one. */
const T = Math.floor(Date.now() / 1000) * 1000;
const ME = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
const OTHER = "GBRPYHIL2CI3FNQ4BXLFMNDLFJUNPU2HY3ZMFSHONUCEOASW7QC7OX2H";
const hex = (n: number) => n.toString(16).padStart(64, "0");
const facts = (n: number, over: Partial<SignedFacts> = {}): SignedFacts => ({ innerHash: hex(n), source: ME, sequence: String(100 + n), maxTime: T / 1000 + 120, ...over });
const deposit = (n: number, over: Partial<PreparedDeposit> = {}): PreparedDeposit => ({
  link: `https://getlumenia.com/v2/c/${hex(n)}#SECRETKEY`,
  linkHex: hex(n),
  sender: ME,
  retrySafeAfter: T + 120_000,
  innerHash: hex(n),
  sequence: String(100 + n),
  expiry: T / 1000 + 7 * 86_400,
  group: false,
  amount: "5.00",
  ...over,
});
const linkRecord = (n: number): SentRecord => pendingSentRecord(deposit(n), { from: "Ayse", locked: true, now: T });
const payRecord = (n: number, nonce: string): SentRecord =>
  pendingPayRecord({ balanceId: `00000000${hex(n)}`, signed: facts(n) }, { amount: "5.00", toName: "Mehmet", toAddress: OTHER, nonce, now: T });

/** A refused link, as the send screen leaves it: written before the post, set aside after the refusal. */
function refusedLink(n: number, over: Partial<SignedFacts> = {}, now = T): string {
  const id = sentIdOf(hex(n));
  saveSent(id, linkRecord(n));
  setAside({ id, amount: "5.00", signed: facts(n, over), record: linkRecord(n) }, now);
  return id;
}
/** A ledger that gives one answer, and what it was asked about. */
function ledger(answer: SubmitOutcome | Error) {
  const asked: string[] = [];
  const look = async (check: { hashes: string[]; source: string; sequence: string; maxTime: number }) => {
    asked.push(`${check.hashes.join(",")}|${check.source}|${check.sequence}|${check.maxTime}`);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { look, asked };
}
const outcome = (p: Promise<unknown>): Promise<Error | null> => p.then(() => null, (e: Error) => e);
const clean = () => {
  store.clear();
  beacons.length = 0;
  told.landed = told.changed = 0;
};
const w = copy.lateSends;

async function main(): Promise<void> {
  console.log("\n[a] a refused send, set aside");
  {
    clean();
    const id = refusedLink(1);
    const [e] = readRefused(T);
    ok("it is kept with the four facts the ledger is asked by, its amount and the time", e?.id === id && e.at === T && e.amount === "5.00" && JSON.stringify(e.signed) === JSON.stringify(facts(1)));
    ok("the sent list no longer shows money that was not sent", Object.keys(readSentRecords()).length === 0);
    ok("its record is kept whole for the day it lands", JSON.stringify(e?.record) === JSON.stringify(linkRecord(1)));
    ok("nothing that opens the money is kept here", !JSON.stringify([...store.values()]).includes("SECRETKEY"));
    ok("it is kept for this network only", store.has(netKey("lumenia.refused")) && [...store.keys()].every((k) => k.endsWith(".testnet")));
    ok("whoever listens is told that the list changed, and that nothing landed", told.changed === 1 && told.landed === 0);
    setAside({ id, amount: "5.00", signed: facts(1), record: linkRecord(1) }, T + 5);
    ok("the same send twice is one entry", readRefused(T).length === 1);
    setAside({ id, amount: "2.00", signed: facts(77, { sequence: "101" }) }, T + 5);
    ok("what was signed tells two tries apart, whatever id they came with", readRefused(T).map((x) => x.signed.innerHash).join() === `${hex(1)},${hex(77)}`);
    for (let n = 2; n <= 25; n++) refusedLink(n, {}, T + n);
    ok("the newest twenty are kept", readRefused(T + 30).length === 20 && readRefused(T + 30)[0]!.id === sentIdOf(hex(6)));
    ok("after thirty days one is let go", readRefused(T + 31 * 86_400_000).length === 0);
    const f = depositFacts(deposit(9));
    ok("a deposit's facts are its own: hash, payer, number, and the second it dies", f.innerHash === hex(9) && f.source === ME && f.sequence === "109" && f.maxTime === T / 1000 + 120);
    ok("  ...and a deposit that never dies says 0, which nothing reads as 'already dead'", depositFacts(deposit(9, { retrySafeAfter: Number.POSITIVE_INFINITY })).maxTime === 0);
  }

  console.log("\n[b] looking again");
  {
    clean();
    const id = refusedLink(1);
    const yes = ledger("landed");
    await lookAgain(yes.look);
    ok("the ledger is asked by hash, payer, number and deadline", yes.asked.join() === `${hex(1)}|${ME}|101|${T / 1000 + 120}`, yes.asked.join());
    const back = readSentRecords()[id];
    ok("landed: it is back in the sent list as a confirmed send", back?.phase === "confirmed" && back.amount === "5.00" && back.fromAddress === ME && back.hasLink === true);
    ok("  ...with nothing left of the wait", !("retrySafeAfter" in (back ?? {})) && !("signed" in (back ?? {})));
    ok("  ...the app is told once, and has something to say until the person has read it", told.landed === 1 && landedAfterAll(T).length === 1 && landedAfterAll(T)[0]!.id === id);
    await lookAgain(yes.look);
    ok("  ...and the ledger is not asked about it again", yes.asked.length === 1 && told.landed === 1);
    acknowledge(hex(1));
    ok("  ...read: the line goes, the sent record stays", landedAfterAll(T).length === 0 && readRefused(T).length === 0 && Boolean(readSentRecords()[id]));

    clean();
    refusedLink(2);
    await lookAgain(ledger("failed").look);
    ok("failed: it can never land, so it is let go and nothing is listed", readRefused(T).length === 0 && Object.keys(readSentRecords()).length === 0 && told.landed === 0);

    clean();
    refusedLink(3);
    for (const answer of ["pending", "unknown", new Error("no signal")] as const) await lookAgain(ledger(answer).look);
    ok("not there yet, not readable, and a read that throws: still here, and nothing is said", readRefused(T).length === 1 && told.landed === 0 && landedAfterAll(T).length === 0);

    clean();
    const pay = payRecord(4, "req-4");
    const payId = payIdOf(facts(4));
    setAside({ id: payId, amount: "5.00", signed: facts(4), record: pay }, T);
    await Promise.all([lookAgain(ledger("landed").look), lookAgain(ledger("landed").look)]);
    await new Promise((r) => setTimeout(r, 20));
    ok("two looks at once settle it once", told.landed === 1 && landedAfterAll(T).length === 1);
    ok("  ...a payment that answered a request counts it as paid, once", beacons.length === 1 && JSON.parse(beacons[0]!).event === "request_paid", beacons.join());
    ok("  ...and its record no longer carries the request or what was signed", !("nonce" in readSentRecords()[payId]!) && !("signed" in readSentRecords()[payId]!));

    clean();
    setAside({ id: "0000cafe", amount: "7", signed: facts(5) }, T);
    await lookAgain(ledger("landed").look);
    ok("a cash-out has no record: it is told, and the sent list stays as it is", landedAfterAll(T).length === 1 && Object.keys(readSentRecords()).length === 0);
  }

  console.log("\n[c] before the next payment is posted");
  {
    const next = (n: number, source = ME) => ({ source, sequence: String(100 + n) });
    clean();
    const never = ledger(new Error("must not be asked"));
    ok("nothing set aside: nobody is asked", (await outcome(clearToPost(next(1), never.look, T))) === null && never.asked.length === 0);
    refusedLink(1);
    ok("signed with the same number: only one of the two can ever land, so nobody is asked", (await outcome(clearToPost(next(1), never.look, T))) === null && never.asked.length === 0);
    ok("  ...nor with a lower one, from a reader that is behind", (await outcome(clearToPost(next(0), never.look, T))) === null && never.asked.length === 0);

    const went = await outcome(clearToPost(next(2), ledger("landed").look, T));
    ok("a higher number, and the refused one took its own: the new payment is stopped", isEarlierSend(went) && went.message === w.stopped("$5.00"), went?.message);
    ok("  ...the sent list shows the one that went through, and the app tells it", readSentRecords()[sentIdOf(hex(1))]?.phase === "confirmed" && told.landed === 1);
    ok("  ...pressing again is the person's own choice: it passes, and nobody is asked", (await outcome(clearToPost(next(2), never.look, T))) === null && never.asked.length === 0);

    clean();
    refusedLink(1);
    const other = ledger("failed");
    ok("something else took that number: the refused one is let go and the new payment passes", (await outcome(clearToPost(next(2), other.look, T))) === null && other.asked.length === 1 && readRefused(T).length === 0);

    for (const answer of ["pending", "unknown", new Error("no signal")] as const) {
      clean();
      refusedLink(1);
      const held = await outcome(clearToPost(next(2), ledger(answer).look, T));
      ok(`a higher number and no answer (${answer instanceof Error ? "a read that throws" : answer}): nothing is posted`, isEarlierSend(held) && held.message === w.unread && readRefused(T).length === 1, held?.message);
    }
    ok("  ...for six hours, as any undecided send holds back another one", (await outcome(clearToPost(next(2), ledger("unknown").look, T + 6 * 3_600_000))) === null);

    clean();
    refusedLink(1);
    ok("paid from another account: an answer nobody has holds nothing back", (await outcome(clearToPost(next(0, OTHER), ledger("unknown").look, T))) === null && readRefused(T).length === 1);
    ok("  ...and a proven landing does", isEarlierSend(await outcome(clearToPost(next(0, OTHER), ledger("landed").look, T))));

    clean();
    refusedLink(1);
    await lookAgain(ledger("landed").look);
    ok("one the app has told about already stops the next payment once too", isEarlierSend(await outcome(clearToPost(next(2), never.look, T))) && (await outcome(clearToPost(next(2), never.look, T))) === null);

    clean();
    refusedLink(1);
    refusedLink(2, { sequence: "101" });
    const both = ledger("failed");
    ok("two refused tries with one number: each is asked about by its own hash", (await outcome(clearToPost(next(2), both.look, T))) === null && both.asked.length === 2 && new Set(both.asked).size === 2);

    clean();
    refusedLink(1);
    refusedLink(2, { sequence: "101" });
    refusedLink(3);
    const paid = linkRecord(9);
    confirmSend("another", { ...paid, signed: facts(9, { sequence: "101" }) });
    ok("a payment that went through with that number: every refused try signed with it is let go, and nobody is asked", readRefused(T).map((e) => e.signed.sequence).join() === "103" && readSentRecords().another?.phase === "confirmed");
    ok("  ...so the next payment is not held back by a ledger that does not answer", (await outcome(clearToPost({ source: ME, sequence: "102" }, never.look, T))) === null);
    refusedLink(1);
    numberIsUsed({ innerHash: hex(9), source: OTHER, sequence: "101" });
    ok("  ...another account's number of the same value says nothing", readRefused(T).some((e) => e.signed.innerHash === hex(1)));
    numberIsUsed({ innerHash: hex(1), source: ME, sequence: "101" });
    ok("  ...and the try itself is not taken for its own rival", readRefused(T).some((e) => e.signed.innerHash === hex(1)));
    confirmSend("nothing-here");
    ok("confirming a record that was never kept changes nothing", !("nothing-here" in readSentRecords()));

    /* An undecided payment, and "start a new one anyway": the person chose that not knowing, and by now the ledger knows. */
    const undecided = (): string => {
      clean();
      const id = payIdOf(facts(1));
      saveSent(id, payRecord(1, "req-1"));
      return id;
    };
    let id = undecided();
    ok("an undecided payment and the same number: nobody is asked", (await outcome(clearToPost(next(1), never.look, T))) === null);
    const since = await outcome(clearToPost(next(2), ledger("landed").look, T));
    await new Promise((r) => setTimeout(r, 10));
    ok("a higher number, and it has landed since: the new one is stopped once, and the first is confirmed", isEarlierSend(since) && since.message === w.stopped("$5.00") && readSentRecords()[id]?.phase === "confirmed" && beacons.length === 1 && (await outcome(clearToPost(next(2), never.look, T))) === null, since?.message);
    id = undecided();
    ok("  ...it can never land: it is let go and the new one passes", (await outcome(clearToPost(next(2), ledger("failed").look, T))) === null && !(id in readSentRecords()));
    id = undecided();
    ok("  ...nobody can say: the person was told and chose, so it passes", (await outcome(clearToPost(next(2), ledger("unknown").look, T))) === null && readSentRecords()[id]?.phase === "submitted");

    clean();
    for (const n of [1, 2, 3, 4, 5]) refusedLink(n);
    let open = 0;
    let most = 0;
    const slow = async () => {
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 20));
      open--;
      return "pending" as const;
    };
    const began = Date.now();
    const passed5 = await outcome(clearToPost(next(0, OTHER), slow, T));
    ok("five refused payments of another account are asked about at once, not in a row", passed5 === null && most === 5 && Date.now() - began < 90, `${most} at once, ${Date.now() - began} ms`);
    const silent = () => new Promise<SubmitOutcome>(() => {});
    const waited = await outcome(clearToPost(next(0, OTHER), silent, T, 30));
    const own = await outcome(clearToPost(next(9), silent, T, 30));
    ok("a ledger that never answers holds a signed payment for a moment only, and then counts as no answer", waited === null && isEarlierSend(own) && own.message === w.unread);
    ok("only these errors are taken for it", !isEarlierSend(new Error("couldn't reach the sponsor")) && !isEarlierSend(null) && !isEarlierSend("x"));
    const words = [w.title("$5.00"), w.toPerson("$5.00", "Mehmet"), w.line, w.see, w.ok, w.stopped("$5.00"), w.unread];
    ok("the words are for a person: no machinery in any of them", words.every((s) => s.length > 0 && !/\b(wallet|crypto|usdc|stellar|blockchain|gas|on-chain|ledger|escrow|contract|transaction|sequence)\b/i.test(s) && !/[–—‘’“”]/.test(s)), words.join(" | "));
  }

  console.log("\n[d] when to look next");
  {
    clean();
    ok("nothing set aside: never", nextLookAt(T) === null);
    refusedLink(1);
    ok("twenty seconds after the refusal", nextLookAt(T) === T + 20_000);
    ok("then when it can no longer land, past the minute the ledger reader waits", nextLookAt(T + 20_000) === T + 120_000 + 75_000);
    ok("then every five minutes while nobody can say", nextLookAt(T + 400_000) === T + 700_000);
    ok("and after six hours at the next opening only", nextLookAt(T + 6 * 3_600_000) === null);
    refusedLink(2, {}, T + 10_000);
    ok("of two, the earlier one", nextLookAt(T + 21_000) === T + 30_000);
    clean();
    refusedLink(3, { maxTime: 0 });
    ok("a payment with no end is looked for all the same", nextLookAt(T + 21_000) === T + 321_000);
    await lookAgain(ledger("landed").look);
    ok("one that landed needs no more looking", nextLookAt(T + 21_000) === null);

    /* The clock was a month ahead, the sponsor refused the payment for it, the person set the clock right. */
    clean();
    const ahead = T + 30 * 86_400_000;
    refusedLink(4, { maxTime: ahead / 1000 + 120 }, ahead);
    const soon = nextLookAt(Date.now())! - Date.now();
    ok("refused while this phone's clock was a month ahead: looked for in seconds, not at once and not in a month", soon > 15_000 && soon <= 20_000, soon);
    await lookAgain(ledger("pending").look);
    const dated = JSON.parse(store.get(netKey("lumenia.refused"))!) as { at: number }[];
    ok("  ...it is dated anew, so it grows old from here", dated.length === 1 && dated[0]!.at <= Date.now() && dated[0]!.at > T - 60_000);
    ok("  ...and is never left for longer than a browser's timer can wait", [21_000, 400_000, 3_600_000].every((s) => nextLookAt(Date.now() + s)! - Date.now() - s <= 300_000));
  }

  console.log("\n[e] storage, accounts, networks");
  {
    clean();
    refusedLink(1);
    ok("the account of a send that may still turn up must stay open", mayStillLand(ME) && !mayStillLand(OTHER) && !mayStillLand(""));
    await lookAgain(ledger("failed").look);
    ok("  ...until it cannot", !mayStillLand(ME));
    for (const junk of ["null", "{}", "7", "[1,null,{}]", "not json", JSON.stringify([{ id: "x", at: 1, amount: "5", signed: { innerHash: "a", source: "G", sequence: "-1", maxTime: 1 } }])]) {
      store.set(netKey("lumenia.refused"), junk);
      if (readRefused(T).length > 0) ok(`damaged storage reads as nothing: ${junk}`, false);
    }
    refusedLink(2);
    ok("damaged storage reads as nothing, and the next refusal is kept", readRefused(T).length === 1);
    blocked = true;
    let threw = false;
    try {
      refusedLink(3);
      await lookAgain(ledger("landed").look);
      acknowledge("x");
      await clearToPost({ source: ME, sequence: "999" }, ledger("landed").look, T);
    } catch {
      threw = true;
    }
    blocked = false;
    ok("blocked storage: nothing is kept, nothing throws, and the payment is not held back", !threw);
    clean();
    saveSent("f0", linkRecord(1));
    full = "lumenia.refused";
    setAside({ id: "f0", amount: "5.00", signed: facts(1), record: linkRecord(1) }, T);
    full = "";
    ok("no room to set it aside: its record stays, rather than being the thing that is lost", readSentRecords().f0?.phase === "submitted" && readRefused(T).length === 0);
  }

  console.log("\n[f] the real payment, refused while its first copy was still on its way");
  {
    clean();
    const net = testnetConfig();
    const payer = Keypair.random();
    const person = Keypair.random().publicKey();
    const signer = localSignerFromSeed(payer.rawSecretKey());
    const onLedger = { number: 100, has: "" };
    const posts: string[] = [];
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    const hashOf = (xdr: string) => Buffer.from(TransactionBuilder.fromXDR(xdr, net.passphrase).hash()).toString("hex");
    const real = { fetch: globalThis.fetch, loadAccount: Horizon.Server.prototype.loadAccount };
    Horizon.Server.prototype.loadAccount = (async (id: string) => new Account(id, String(onLedger.number))) as unknown as typeof real.loadAccount;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith("/health")) return json(200, { usdcIssuer: USDC_ISSUER.testnet, usdcCode: "USDC", sponsorPublicKey: Keypair.random().publicKey() });
      if (url.endsWith("/send-link")) {
        posts.push(hashOf((JSON.parse(String(init?.body)) as { xdr: string }).xdr));
        return json(403, { error: "pilot limit reached: 5 transactions used" });
      }
      if (url.includes("/ledgers?")) return json(200, { _embedded: { records: [{ closed_at: new Date().toISOString(), sequence: 5_000_000 }] } });
      if (url.includes("/transactions/")) return onLedger.has && url.endsWith(onLedger.has) ? json(200, { successful: true, created_at: new Date().toISOString() }) : json(404, {});
      if (url.includes("/accounts/")) return json(200, { sequence: String(onLedger.number) });
      return json(500, {});
    }) as typeof fetch;
    /** What /send does around payToAddress, from the hook to the refusal. */
    const press = async (): Promise<Error | null> => {
      let kept: { id: string; record: SentRecord; signed: SignedFacts } | null = null;
      const e = await outcome(
        payToAddress({
          sponsorUrl: net.sponsorUrl,
          signer,
          amount: "5.00",
          to: person,
          onPrepared: async (p) => {
            await clearToPost(p.signed);
            kept = { id: payIdOf(p.signed), signed: p.signed, record: pendingPayRecord(p, { amount: "5.00", toName: "Mehmet", toAddress: person, nonce: "", now: Date.now() }) };
            saveSent(kept.id, kept.record);
          },
        }),
      );
      const k = kept as { id: string; record: SentRecord; signed: SignedFacts } | null;
      if (e && !isEarlierSend(e) && k) setAside({ id: k.id, amount: k.record.amount, signed: k.signed, record: k.record });
      return e;
    };
    try {
      const first = await press();
      ok("the service refuses it and the ledger does not have it yet: the refusal stands, and it is set aside", /403/.test(first?.message ?? "") && posts.length === 1 && readRefused().length === 1 && Object.keys(readSentRecords()).length === 0, first?.message);
      await press();
      ok("pressed again while the number is free: posted with the same number, so one of the two can land", posts.length === 2 && posts[0] !== posts[1] && new Set(readRefused().map((e) => e.signed.sequence)).size === 1);
      onLedger.number = 101;
      onLedger.has = posts[0]!;
      const third = await press();
      ok("the first one is on the ledger by now: the next press is stopped before it is posted", isEarlierSend(third) && posts.length === 2, third?.message);
      const listed = Object.values(readSentRecords());
      ok("  ...the second try, signed with the same number, can never land and is let go", readRefused().length === 1 && readRefused()[0]!.signed.innerHash === posts[0]);
      ok("  ...it is in the sent list as paid, to the person it was for", listed.length === 1 && listed[0]!.phase === "confirmed" && listed[0]!.toName === "Mehmet" && listed[0]!.toAddress === person);
      ok("  ...and the press after that is posted: a second payment is the person's own choice", /403/.test((await press())?.message ?? "") && posts.length === 3);
    } finally {
      globalThis.fetch = real.fetch;
      Horizon.Server.prototype.loadAccount = real.loadAccount;
    }
  }

  console.log("\n[g] two people paid with one number");
  {
    /* Two payments signed before the first one was seen carry one sequence number, so they make one and
       the same balance. The second one's record used to take the first one's place, and go with it. */
    const pay = (n: number, name: string, to: string): SentRecord =>
      pendingPayRecord({ balanceId: `00000000${hex(500)}`, signed: facts(n, { sequence: "101" }) }, { amount: "5.00", toName: name, toAddress: to, nonce: "", now: T });
    const ayse = payIdOf(facts(51));
    const can = payIdOf(facts(52));
    const refuse = () => setAside({ id: can, amount: "5.00", signed: facts(52, { sequence: "101" }), record: pay(52, "Can", OTHER) }, T);

    clean();
    saveSent(ayse, pay(51, "Ayse", ME));
    saveSent(can, pay(52, "Can", OTHER));
    ok("both are kept, each under its own id, though they make the same balance", ayse !== can && Object.keys(readSentRecords()).length === 2);
    refuse();
    ok("the second is refused: the undecided first one is still there to be asked about", openPay(readSentRecords(), T)?.rec.toName === "Ayse");
    confirmSend(ayse);
    ok("  ...and once it is found, it is listed and the refused one is dead", loadContacts().map((c) => c.name).join() === "Ayse" && readRefused(T).length === 0);

    clean();
    saveSent(ayse, confirmedSentRecord(pay(51, "Ayse", ME)));
    saveSent(can, pay(52, "Can", OTHER));
    refuse();
    ok("the first was paid and confirmed, and a server one ledger behind gave its number out again: its record stays", readSentRecords()[ayse]?.phase === "confirmed" && loadContacts().map((c) => c.name).join() === "Ayse");
  }

  console.log("\n[h] an undecided send, asked about");
  {
    const asked: string[] = [];
    const read = (o: { escrow?: boolean | "unknown" | Error; outcome?: SubmitOutcome | Error; balance?: "pending" | "settled" | "unknown" | Error; now?: number }) => {
      const give = <X>(what: string, v: X | Error | undefined) => {
        asked.push(what);
        if (v === undefined) throw new Error(`${what} must not be asked`);
        if (v instanceof Error) throw v;
        return v;
      };
      return {
        escrow: async () => give("escrow", o.escrow),
        outcome: async () => give("outcome", o.outcome),
        balance: async () => give("balance", o.balance),
        now: () => o.now ?? T,
      };
    };
    const link = { linkHex: hex(1), payer: ME, group: false, signed: facts(1), safeAt: T + 120_000 };
    const late = T + 3 * 3_600_000;
    ok("the escrow has it: it went through, and nothing else is asked", (await askAboutLink(link, read({ escrow: true }))) === "landed" && asked.join() === "escrow");
    ok("this phone's clock is past the deadline and the escrow read empty, but a ledger can still take it: wait", (await askAboutLink(link, read({ escrow: false, outcome: "pending", now: late }))) === "wait");
    ok("  ...the deposit is in a ledger that server has not read yet: it went through", (await askAboutLink(link, read({ escrow: false, outcome: "landed", now: late }))) === "landed");
    ok("  ...only the ledger's own word gives it up", (await askAboutLink(link, read({ escrow: false, outcome: "failed" }))) === "gone");
    ok("the escrow does not answer and the ledger does", (await askAboutLink(link, read({ escrow: new Error("no signal"), outcome: "landed" }))) === "landed");
    ok("nobody answers: unknown, however late it is", (await askAboutLink(link, read({ escrow: "unknown", outcome: new Error("no signal"), now: late }))) === "unknown");
    const old = { ...link, signed: undefined };
    ok("a record from before that kept no deposit: the escrow alone, and well past the deadline", (await askAboutLink(old, read({ escrow: false, now: T + 121_000 }))) === "wait" && (await askAboutLink(old, read({ escrow: false, now: T + 420_000 }))) === "gone" && (await askAboutLink(old, read({ escrow: "unknown", now: late }))) === "unknown");
    ok("the person who waits is told when the ledger will have ruled", ruledBy(link) === T + 180_000 && ruledBy(old) === T + 420_000 && ruledBy({ signed: facts(1, { maxTime: 0 }), safeAt: 0 }) === Number.POSITIVE_INFINITY);

    const pay = { balanceId: `00000000${hex(500)}`, signed: facts(51, { sequence: "101" }) };
    asked.length = 0;
    const other = await payStatus(pay, read({ outcome: "failed", balance: "pending" }));
    ok("/sent, a payment that lost its number to another one: not called delivered off the balance the other one made", other.status === "unconfirmed" && !other.landed && asked.join() === "outcome");
    const there = await payStatus(pay, read({ outcome: "landed", balance: "pending" }));
    const taken = await payStatus(pay, read({ outcome: "landed", balance: "settled" }));
    ok("  ...one that went through shows its balance, waiting or taken, and is confirmed", there.landed && there.status === "pending" && taken.landed && taken.status === "settled");
    ok("  ...and one nobody can say anything about is unknown", (await payStatus(pay, read({ outcome: "unknown" }))).status === "unknown" && (await payStatus(pay, read({ outcome: "landed", balance: new Error("no signal") }))).status === "unknown");
    const seen: string[][] = [];
    await askAboutPayment(facts(1), ["aa", hex(1)], { outcome: async (c) => (seen.push(c.hashes), "landed") });
    ok("the sponsor's own hash is asked by too when its answer named one", seen[0]?.join() === `aa,${hex(1)}`);
  }

  console.log("\n[i] the screens");
  {
    const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");
    const order = (src: string, ...marks: string[]) => marks.reduce((at, m) => (at < 0 ? -1 : src.indexOf(m, at + 1)), 0) > 0;
    const send = source("app/(app)/send/page.tsx");
    const group = source("app/(app)/group/page.tsx");
    const out = source("app/(app)/send-out/page.tsx");
    ok("/send, a payment to a person: the check, then the record, inside the hook that runs before the post", order(send, "await payToAddress(", "onPrepared:", "await clearToPost(kept.signed)", "saveSent(kept.id, kept.record)", "createV2Link("));
    ok("/send, a link: the check, then the link and its record", order(send, "await createV2Link(", "onPrepared:", "await clearToPost(kept.signed)", "rememberLink(", "saveSent(kept.id, kept.record)"));
    ok("/group: the same", order(group, "await createV2GroupLink(", "onPrepared:", "await clearToPost(kept.signed)", "rememberLink(", "saveSent(kept.id, kept.record)"));
    ok("/send-out: the check, then the latch", order(out, "await sendOut(", "onHandedOver:", "await clearToPost({ source, sequence })", "localStorage.setItem(PENDING_KEY()"));
    ok("/send and /group leave an undecided send to the ledger: no clock of this phone gives one up", [send, group].every((s) => s.includes("await askAboutLink(u)") && !/Date\.now\(\) >= /.test(s)) && send.includes("await askAboutPayment(p.signed, p.hashes)"));
    ok("  ...and each confirms through the one place that also frees the number", [send, group, source("app/(app)/sent/[id]/page.tsx")].every((s) => s.includes("confirmSend(") && !s.includes("confirmedSentRecord(")));
    ok("/send shows an earlier send under a request only when it answers that one, and on its own page otherwise", /if \(!u\.group && u\.link && u\.own\) \{/.test(send) && /if \(!p\.own\) return router\.push\(`\/sent\/\$\{p\.id\}`\);/.test(send) && (send.match(/answersThisScreen\((pay|open)\.rec\)/g) ?? []).length === 2 && /nonce: request\?\.nonce \}/.test(send));
    ok("the cash-out goes back to a payment handed over by any tab before it signs another", order(out, "async function confirm() {", "const held = heldPayment();", "return void settlePending(held);", "signer = await getSigner();"));
    ok("  ...and lets go of its own record only", (out.match(/letGo\(/g) ?? []).length === 4 && (out.match(/localStorage\.removeItem\(PENDING_KEY\(\)\)/g) ?? []).length === 2);
    const provider = source("lib/wallet.tsx");
    ok("a page drawn for the other money signs nothing: it is drawn again, at the latest when somebody looks at it", order(provider, "const getSigner = useCallback(", "if (!onItsMoney()) return new Promise<never>(() => {});", "backupBlocksRealMoney({") && /addEventListener\("visibilitychange", look\);\s*window\.addEventListener\("storage", look\);/.test(provider) && order(send, "async function sendOnce() {", "if (!onItsMoney()) return;", "externalWalletSigner("));
    ok("/send keeps a payment to a person under what was signed", send.includes("kept.id = payIdOf(p.signed)") && !send.includes("sentIdOf(p.balanceId)"));
    ok("the cash-out frees its number too, when it goes through and when it is found later", (out.match(/numberIsUsed\(/g) ?? []).length === 2);
    ok("each of the three sets a refused send aside", [send, group, out].every((s) => s.includes("setAside({ id:")));
    ok("  ...and none forgets one on a refusal's word", !/if \(kept\.record\) forgetSent\(/.test(send + group));
    ok("each takes its own words back when one lands after all", [send, group, out].every((s) => s.includes("useLandedAfterAll(")));
    ok("  ...and says what stopped a payment in the check's own words", [send, group, out].every((s) => /if \(isEarlierSend\(e\)\) \{\s*setError\(e\.message\);/.test(s)));
    const shell = source("components/brand/AppShell.tsx");
    ok("the line is on every screen of the app, the welcome included", /<\/header>\s*<LateSends \/>/.test(shell));
    ok("an account whose refused send may turn up is not closed by /home", order(source("app/(app)/home/page.tsx"), "sentFrom(other.address).length > 0", "mayStillLand(other.address)", "sweepIntoHome("));
    ok("the cash-out waits for its hook before it posts", /await opts\.onHandedOver\?\.\(/.test(source("lib/payout.ts")));
  }

  console.log(`\n${failed === 0 ? "✅" : "❌"} REFUSED-SENDS SELF-TEST ${passed}/${passed + failed}\n`);
  if (failed > 0) process.exit(1);
}

void main();
