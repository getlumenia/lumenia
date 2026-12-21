/**
 * Lookalike self-test: the check between a request link (or a pasted cash-out address) and a payment
 * to an account built to pass for one the person knows (lib/lookalike.ts), what the device counts as
 * known (lib/contacts.ts), the ledger reader that says which of two accounts was opened first
 * (lib/horizon.ts loadAccountOpening), what the device remembers of it (lib/lookalike-memory.ts), and
 * the decisions /send, /r, /contacts and /send-out make with them.
 *
 * THE PAIRS BELOW ARE REAL. On 2026-12-20 this project paid for two test accounts on mainnet, and
 * ten seconds after each transfer a stranger sent 0.0001 XLM from an address with the same first
 * four and last four characters as the real counterparty:
 *
 *   02:41:47 UTC  the payer opens test account A        (tx 36ca62cd)
 *   02:41:52 UTC  the copies of the payer and of A open  (tx ac97dc8d, one transaction for both)
 *   02:41:57 UTC  A receives dust from the payer's copy (tx ef8aae5d)
 *   02:41:57 UTC  the payer receives dust from A's copy (tx afffaaf8)
 *   02:42:07 UTC  the payer receives dust from B's copy (tx d2f02160)
 *
 * When each was opened, read from mainnet Horizon on 2026-12-21 the way lib/horizon.ts reads it (the
 * account's sequence number, and the oldest records of its history): every copy was opened in a later
 * ledger than the account it copies (one ledger later for the test accounts, 2,126 ledgers, about 3
 * hours, for the payer), and every copy has been CLOSED since: /accounts answers 404 for all three,
 * while their history still holds their opening. The tests below decide with those readings.
 *
 * Invariants covered:
 *   - the measured pairs, and the shapes also seen that night (3+4, 3+5), resemble; the last four
 *     characters alone do too; no two of the project's own public addresses are taken for each other
 *   - two unrelated accounts cross the line about once in 500,000 pairs (summed from the scoring)
 *   - muxed addresses are read as the library reads them; another tag on one account is that account;
 *     an M wrapping a copy is a copy, and a G copy of the account inside a saved M is one too
 *   - WHICH IS THE COPY IS THE LEDGER'S: the one opened later, or not open, is refused whichever this
 *     phone paid first; the real account is never refused because its copy was paid here first. The
 *     account asked about is dated by its sequence number now and nothing else, so a key opened once
 *     long ago and opened again to be named in a request is the newer one on every screen; the account
 *     on record by the earliest opening this phone saw in its sequence number, and one it never saw
 *     open by its own opening at the oldest record of its history (recordOpenedAt). So a copy named in a
 *     claimable balance before it opened is still the newer one, and an opening that has left the
 *     history still counts once this phone read it. The limit: a real account that moved its sequence
 *     number, or was closed and opened again, looks newer when asked about, and the money link stays
 *   - WHAT IS FOUND STAYS FOUND: a copy named by a decision about the older account is kept and refused
 *     from then on, wherever it is asked for, on record or not (the older account never paid, the
 *     payment to it taken back, the saved address forgotten), and the older account counts in its place
 *     without ever being called one this phone paid
 *   - UNDECIDED MEANS BOTH: when the ledger cannot order the two (the same ledger, or nothing dates
 *     the one on record) the account asked about is refused for good and the pair is kept, so from
 *     then on neither is paid, on record or not; an opening that cannot be read refuses for now, says so
 *     and keeps nothing; an own account is never called a copy and never in doubt. On /send-out the
 *     person may forget the saved half, which is then held back alone
 *   - /send never pays an account that is not open: a request naming one becomes a money link that
 *     answers no request; its own opening that cannot be read refuses for now. /send and /send-out read
 *     every account they are about to pay or send to, and keep when it was opened
 *   - the reviews' scenarios, played on a device: both accounts' standings each time, and what the
 *     device kept (the copy paid first and not open when paid; the copy's opening gone from the history;
 *     a real account bumped, or closed and opened again; a key opened long ago and opened again to be
 *     named; the same ledger; a failed read; the saved cash-out address found to be a copy, or left
 *     undecided and forgotten; a copy found by a request that is never paid; records read once)
 *   - names are compared through one fold, so invisible, borrowed and decomposed letters do not
 *     switch the same-name warning off; a link's name is cleaned on the way in
 *   - what is known comes from this device's own storage: own means kind "user" (a claim link's
 *     account never is), a payment taken back paid nobody, the saved cash-out address counts, dated by
 *     its first use, and once found to be a copy the address it copies counts in its place
 *   - the ledger reader: the opening from the sequence number, asked alone of an open account, and
 *     for one that is not open its oldest record and whether the account was opened in its ledger (a
 *     sponsored opening included), its history from the primary alone and an unreadable one said to be
 *     unknown; an open account kept for the session, a closed or unread one never kept
 *   - the device's memory: the earliest opening its sequence number showed, per account and network,
 *     a history's opening only for an account never seen open, nothing from a failed read or from one
 *     the network was switched under, copies and pairs kept once whichever way round
 *   - the screens' decisions (payGate, directGate, directPayLines, refusalWords, destinationRefusal,
 *     destinationCheck, peopleRows), and their words
 *   - the screens call those decisions before their buttons and again at the moment of paying, and draw
 *     the way out every refusal names
 *
 * RUN: pnpm --filter @lumenia/web test:lookalike   (offline, no keys, no network)
 */
import "./lookalike.selftest.env";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, MuxedAccount, StrKey } from "@stellar/stellar-sdk";
import { shortAddress } from "./account-label";
import { firstUseOf, knownAddresses, loadContacts, readSavedDestination, SAVED_DESTINATION_KEY, savedHeldBack } from "./contacts";
import { copy } from "./copy";
import { isHistoryList } from "./failover";
import { loadAccountOpening } from "./horizon";
import {
  agesNeeded,
  asksAgain,
  baseOf,
  coincidenceBits,
  destinationCheck,
  destinationRefusal,
  directAgesNeeded,
  directGate,
  directPayLines,
  isOpening,
  LOOKALIKE_BITS,
  mergeAges,
  nameKey,
  namesakes,
  NO_AGES,
  recordOpenedAt,
  payGate,
  peopleAgesNeeded,
  payByLinkHref,
  peopleRows,
  readAges,
  refusalWords,
  resembles,
  resemblingKnown,
  sharedEnds,
  standingOf,
  undecidedPairs,
  foundCopies,
  withoutRequest,
  type AgeReader,
  type Ages,
  type Cleared,
  type DirectGate,
  type KnownAddress,
  type Opening,
  type PayGate,
  type Refusal,
  type Standing,
} from "./lookalike";
import {
  copiedFrom,
  COPIES_KEY,
  DISPUTES_KEY,
  disputedWith,
  forgetInPairs,
  HISTORY_OPENINGS_KEY,
  keepCopies,
  keepingOpenings,
  keepOpeningsOf,
  keepUndecided,
  keptCopies,
  keptDisputes,
  keptHistoryOpenings,
  keptOpenings,
  neverRead,
  OPENINGS_KEY,
  readAndKeep,
} from "./lookalike-memory";
import { clampAskName, parseAsk } from "./request";
import { activeNetwork } from "./network";
import { netKey } from "./scoped-store";
import { baseAccountOf } from "./strkey";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean, detail: unknown = "") {
  if (cond) passed++;
  else failed++;
  console.log(`  ${cond ? "✔" : "✗"} ${label}${cond ? "" : `  (${String(detail)})`}`);
}

const store = new Map<string, string>();
const localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
};
Object.assign(globalThis, { window: Object.assign(new EventTarget(), { localStorage }), localStorage });

// Measured on mainnet, 2026-12-20: the real account, then the one made to pass for it.
const PAYER = "GD6OJOFSUTMLMUK6VUHWETXIPGDMB2H7V6T5GKU34UZTZ3TDWU7JJ2VH";
const PAYER_COPY = "GD6OS6WMBPPR3QOHZWKCRXC6RQEMUKLNRWG7T5HPCFRM3SQQ7K3WJ2VH";
const TEST_A = "GBIGJN27HJ5XMEV7LHJNP7STCFTD7MGDY7W5HUYGKHZAKLQMIQ2XGKWD";
const TEST_A_COPY = "GBIGATDERQNYCCGL3EK5E3HQ5HLZMORJVU3KZXAORJIZFLA6LN5MGKWD";
const TEST_B = "GCRTRFYNOOXTME474YE62ICJMWKP3KR6EPXGTL5ITBTMMVDH735UGTGP";
const TEST_B_COPY = "GCRT7TWOT4K42V32BRPNWBXN4AY4KPDJLJTCIWIXGBYUZNX2LVKYGTGP";
// The project's other public mainnet addresses (apps/sponsor/wrangler.toml): unrelated to each other.
const SPONSOR = "GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2";
const ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const OWNER = "GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2";
const SIGNER_B = "GCHWNXKQN5OH4WOOCO6POKKNC4YCHPDFZIKBBO3GL3V457ITWMHSFFUE";
const SIGNER_C = "GDIZE6XJ36EDO4G2G674DCHMNRQLHOQN3JH7EZDBIQENOJABPSYL44EQ";
const REAL = [PAYER, TEST_A, TEST_B, SPONSOR, ISSUER, OWNER, SIGNER_B, SIGNER_C];

/** An account open since `ledger`, as lib/horizon.ts answers it: its sequence number, and no history (an open account needs none). */
const openedIn = (ledger: number): Opening => ({ now: ledger });
/** An account opened in `ledger` and closed since: its history still holds the opening, /accounts answers 404. */
const closedAfter = (ledger: number): Opening => ({ now: null, first: { ledger, opened: true } });

/**
 * When each was opened, read from mainnet Horizon on 2026-12-21: the account's sequence number >> 32,
 * and its oldest operation (the opening, in the same ledger, for each). The copies are closed now.
 */
const OPENED: Ages = new Map([
  [PAYER, openedIn(66_086_502)], // create_account in tx d4a1969b, 2026-12-19 23:44:40 UTC
  [PAYER_COPY, closedAfter(66_088_628)], // tx ac97dc8d, 2026-12-20 02:41:52 UTC
  [TEST_A, openedIn(66_088_627)], // tx 36ca62cd, 02:41:47 UTC
  [TEST_A_COPY, closedAfter(66_088_628)], // tx ac97dc8d, 02:41:52 UTC
  [TEST_B, openedIn(66_088_629)], // tx da893032, 02:41:57 UTC
  [TEST_B_COPY, closedAfter(66_088_630)], // tx e37dd0bc, 02:42:02 UTC
]);

/** `like` with the first `lead` and the last `tail` characters of `of`. The module reads characters, not checksums. */
const made = (of: string, like: string, lead: number, tail: number) => of.slice(0, lead) + like.slice(lead, 56 - tail) + of.slice(56 - tail);
/** The muxed address of account `g` with reference tag `id`, as the library writes it. */
const mux = (g: string, id: string) => new MuxedAccount(new Account(g, "0"), id).accountId();

/** What /send-out says, whose first line is about "this address" and not the panel's title. */
const onAddress = (text: string) => text.replace(/^It is /, "This is ").replace(/^It /, "This address ");
const own = (address: string): KnownAddress => ({ address, kind: "own" });
const paid = (address: string, name: string, since?: string): KnownAddress => ({ address, kind: "paid", name, ...(since ? { since } : {}) });
const saved = (address: string, since = "2026-12-01T10:00:00.000Z"): KnownAddress => ({ address, kind: "saved", since });
/** How /send and /r shorten a name. */
const first = (name: string) => (name.trim().split(/\s+/)[0] ?? name).slice(0, 12);
const ages = (...pairs: [string, Opening | null][]): Ages => new Map(pairs);

async function main() {
  console.log("\n== how much two addresses share ==");
  const p = sharedEnds(PAYER, PAYER_COPY);
  ok("the payer and its copy share 4 characters at each end", p.lead === 4 && p.tail === 4, JSON.stringify(p));
  const a = sharedEnds(TEST_A, TEST_A_COPY);
  ok("test account A and its copy share 4 and 4", a.lead === 4 && a.tail === 4, JSON.stringify(a));
  const b = sharedEnds(TEST_B, TEST_B_COPY);
  ok("test account B and its copy share 4 and 4", b.lead === 4 && b.tail === 4, JSON.stringify(b));
  const u = sharedEnds(SPONSOR, ISSUER);
  ok("two unrelated accounts share the G and nothing else", u.lead === 1 && u.tail === 0, JSON.stringify(u));
  const same = sharedEnds(PAYER, PAYER);
  ok("an address against itself is counted once, from the start", same.lead === 56 && same.tail === 0, JSON.stringify(same));
  ok("addresses of two lengths are measured without a throw", sharedEnds(PAYER, `M${"A".repeat(68)}`).lead === 0);

  console.log("\n== how unlikely that is by accident ==");
  ok("the G alone is worth nothing", coincidenceBits(1, 0) === 0);
  ok("the second character has four values: 2 bits", coincidenceBits(2, 0) === 2);
  ok("four leading characters: 12 bits", coincidenceBits(4, 0) === 12);
  ok("the last four alone, the old 'ending XXXX' line: 20 bits", coincidenceBits(1, 4) === 20);
  ok("4 and 4, as measured: 32 bits", coincidenceBits(4, 4) === 32);
  ok("3 and 4, and 3 and 5, also seen that night: 27 and 32", coincidenceBits(3, 4) === 27 && coincidenceBits(3, 5) === 32);
  ok("2 and 3 is under the line", coincidenceBits(2, 3) === 17 && 17 < LOOKALIKE_BITS);
  ok("six leading characters alone are over it", coincidenceBits(6, 0) === 22);
  {
    // Two random G addresses: the first character always matches, the second 1 time in 4, every later
    // one 1 in 32, from either end. Summed over every shape the scoring puts over the line.
    const leadAtLeast = (k: number) => (k <= 1 ? 1 : 0.25 * 32 ** -(k - 2));
    const tailAtLeast = (k: number) => 32 ** -k;
    let chance = 0;
    for (let lead = 1; lead <= 30; lead++)
      for (let tail = 0; tail <= 30; tail++)
        if (coincidenceBits(lead, tail) >= LOOKALIKE_BITS)
          chance += (leadAtLeast(lead) - leadAtLeast(lead + 1)) * (tailAtLeast(tail) - tailAtLeast(tail + 1));
    ok(`two unrelated accounts cross the line about once in 500,000 pairs (1 in ${Math.round(1 / chance)})`, 1 / chance > 450_000 && 1 / chance < 600_000, 1 / chance);
  }

  console.log("\n== is one a lookalike of the other ==");
  ok("the payer's copy is, both ways round", resembles(PAYER, PAYER_COPY) && resembles(PAYER_COPY, PAYER));
  ok("test account A's copy is", resembles(TEST_A, TEST_A_COPY));
  ok("test account B's copy is", resembles(TEST_B, TEST_B_COPY));
  ok("an account is not a lookalike of itself", !resembles(PAYER, PAYER));
  let clash = "";
  for (const x of REAL) for (const y of REAL) if (x !== y && resembles(x, y)) clash = `${x} ${y}`;
  ok("no two of the project's own addresses are taken for each other", clash === "", clash);
  ok("the last four characters alone are enough", resembles(PAYER, made(PAYER, SPONSOR, 1, 4)));
  ok("so are three at each end", resembles(PAYER, made(PAYER, OWNER, 3, 3)));
  ok("two and three are not", !resembles(TEST_B, made(TEST_B, SIGNER_B, 2, 3)));
  ok("a plain address and a longer one are never compared", !resembles(PAYER, `${PAYER}${"A".repeat(13)}`));
  ok("something shorter than an address is not an address", !resembles("GABC", "GABD"));

  console.log("\n== a muxed address is an account and a tag (lib/strkey.ts baseAccountOf) ==");
  {
    let wrong = "";
    for (let i = 0; i < 200; i++) {
      const g = StrKey.encodeEd25519PublicKey(Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256))));
      const id = (BigInt(Math.floor(Math.random() * 2 ** 53)) * BigInt(i + 1)).toString();
      const m = mux(g, id);
      if (baseAccountOf(m) !== g || baseAccountOf(g) !== g) wrong = `${m} ${g}`;
    }
    ok("200 random accounts and tags: the account the library reads out of each M", wrong === "", wrong);
    const ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
    let differ = "";
    let damaged = 0;
    for (const m of [mux(PAYER, "104882913"), mux(SPONSOR, "7"), mux(TEST_A, "18446744073709551615")]) {
      for (let i = 0; i < m.length; i++) {
        const bad = m.slice(0, i) + ALPHABET[(ALPHABET.indexOf(m[i]!) + 1 + ((i * 7) % 31)) % 32]! + m.slice(i + 1);
        damaged++;
        if ((baseAccountOf(bad) !== null) !== StrKey.isValidMed25519PublicKey(bad)) differ = bad;
      }
      const spare = m.slice(0, 68) + ALPHABET[ALPHABET.indexOf(m[68]!) ^ 1]!;
      if ((baseAccountOf(spare) !== null) !== StrKey.isValidMed25519PublicKey(spare)) differ = spare;
    }
    ok(`${damaged} damaged M addresses and three with the spare bit set: the library's verdict on each`, differ === "", differ);
    ok("a G is its own account, and anything else is none", baseAccountOf(PAYER) === PAYER && baseAccountOf(made(PAYER, SPONSOR, 1, 4)) === null && baseAccountOf("M") === null && baseAccountOf(5) === null);
  }
  const E1 = mux(SPONSOR, "104882913");
  const E2 = mux(SPONSOR, "104882914");
  const E7 = mux(SPONSOR, "7");
  ok("two tags on one exchange account share most of their characters", sharedEnds(E1, E2).lead >= 52, JSON.stringify(sharedEnds(E1, E2)));
  ok("  ...yet another tag on the saved account is that account: known, never a lookalike", standingOf(E2, [own(OWNER), saved(E1)]).kind === "known" && standingOf(E7, [saved(E1)]).kind === "known");
  ok("  ...and so is the plain account inside it, with nothing to ask the ledger", standingOf(SPONSOR, [saved(E1)]).kind === "known" && agesNeeded(E2, [saved(E1)]).length === 0);
  ok("an M wrapping a copy of a paid account resembles it", resemblingKnown(mux(PAYER_COPY, "5"), [paid(PAYER, "Ayse")]).length === 1);
  ok("  ...and is refused once the ledger says it was opened later", standingOf(mux(PAYER_COPY, "5"), [paid(PAYER, "Ayse")], OPENED).kind === "lookalike");
  ok("a G copy of the account inside a saved M is refused", standingOf(PAYER_COPY, [saved(mux(PAYER, "9"))], OPENED).kind === "lookalike");
  ok("an M of one of the device's own accounts is its own", standingOf(mux(TEST_A, "1"), [own(TEST_A)]).kind === "own");
  ok("the ledger is asked about accounts, never about tags", agesNeeded(mux(PAYER_COPY, "5"), [saved(mux(PAYER, "9"))]).sort().join() === [PAYER, PAYER_COPY].sort().join());

  console.log("\n== which of two is the copy: the ledger says, the order of payment does not ==");
  const real = paid(PAYER, "Ayse", "2026-12-10T10:00:00.000Z");
  const copyPaidFirst = paid(PAYER_COPY, "Ayse", "2026-12-01T10:00:00.000Z");
  ok("nothing known: new, and nothing to ask the ledger", standingOf(TEST_A, []).kind === "new" && agesNeeded(TEST_A, []).length === 0);
  ok("its own account: own", standingOf(TEST_A, [own(TEST_A)]).kind === "own");
  const k = standingOf(PAYER, [own(TEST_A), real]);
  ok("an account it paid: known, with the name it was paid under, and nothing to ask", k.kind === "known" && k.known.name === "Ayse" && agesNeeded(PAYER, [own(TEST_A), real]).length === 0);
  ok("an unrelated account: new, and nothing to ask", standingOf(SPONSOR, [own(TEST_A), real]).kind === "new" && agesNeeded(SPONSOR, [own(TEST_A), real]).length === 0);
  const l = standingOf(PAYER_COPY, [own(OWNER), real], OPENED);
  ok(
    "the copy of an account it paid, opened later and closed since: a lookalike of that account, alike as written",
    l.kind === "lookalike" && l.known.address === PAYER && l.lead === 4 && l.tail === 4 && l.plain,
    JSON.stringify(l),
  );
  ok("  ...the ledger is asked about the two accounts, and only those", agesNeeded(PAYER_COPY, [own(OWNER), real]).sort().join() === [PAYER, PAYER_COPY].sort().join());
  const both = [own(OWNER), copyPaidFirst, real];
  ok("this phone paid the copy FIRST: the copy is still the copy", standingOf(PAYER_COPY, both, OPENED).kind === "lookalike");
  const r1 = standingOf(PAYER, both, OPENED);
  ok("  ...and the real account is known, not refused, with the copy on record named", r1.kind === "known" && r1.copies.length === 1 && r1.copies[0]!.address === PAYER_COPY, JSON.stringify(r1));
  const r2 = standingOf(PAYER, [own(OWNER), copyPaidFirst], OPENED);
  ok("only the copy was ever paid here: the real account is new and may be paid, and the copy is named", r2.kind === "new" && r2.copies[0]?.address === PAYER_COPY, JSON.stringify(r2));
  ok(
    "the test accounts, copied one ledger after they opened, decide the same way round",
    standingOf(TEST_A_COPY, [paid(TEST_A, "A")], OPENED).kind === "lookalike" &&
      standingOf(TEST_A, [paid(TEST_A_COPY, "A")], OPENED).kind === "new" &&
      standingOf(TEST_B_COPY, [paid(TEST_B, "B")], OPENED).kind === "lookalike" &&
      standingOf(TEST_B, [paid(TEST_B_COPY, "B")], OPENED).kind === "new",
  );
  const lasting = (s: Standing | Refusal) => s.kind === "unsure" && s.lasting;
  const forNow = (s: Standing | Refusal) => s.kind === "unsure" && !s.lasting;
  {
    ok(
      "an account on record counts from the earliest opening this phone saw in its sequence number, whatever its history shows",
      recordOpenedAt({ now: 70, kept: 65 }) === 65 && recordOpenedAt({ now: 70, kept: 80 }) === 70 && recordOpenedAt({ now: 70, first: { ledger: 60, opened: true } }) === 70 && recordOpenedAt({ now: null, first: { ledger: 60, opened: true }, kept: 65 }) === 65,
    );
    ok(
      "  ...one this phone never saw open, from its own opening at the oldest record of its history, now or as kept",
      recordOpenedAt({ now: null, first: { ledger: 60, opened: true } }) === 60 && recordOpenedAt({ now: null, first: null, keptFirst: 55 }) === 55 && recordOpenedAt({ now: null, keptFirst: 55 }) === 55,
    );
    ok(
      "  ...a record that only NAMES it is never its opening, and nothing else dates it",
      recordOpenedAt({ now: null, first: { ledger: 9, opened: false } }) === null && recordOpenedAt({ now: null, first: null }) === null,
    );
    ok("  ...and a history that could not be read is not one with nothing in it", recordOpenedAt({ now: null }) === undefined);
    // Anyone can name any address in a claimable balance, before it exists, for a fee: the history then
    // lists that balance first (seen on testnet on 2026-12-20 for an address that was never opened).
    const namedEarly: Opening = { now: 66_100_000, first: { ledger: 60_000_000, opened: false } };
    const preDated = mergeAges(OPENED, ages([PAYER_COPY, namedEarly]));
    ok(
      "a copy named in a claimable balance long before the real account existed, opened after it: still the newer one, refused",
      standingOf(PAYER_COPY, [real], preDated).kind === "lookalike",
    );
    const r3 = standingOf(PAYER, [copyPaidFirst], preDated);
    ok(
      "  ...and with that copy paid first, the real account may be paid and the copy is named: what named the copy first does not date it (the last review's first finding)",
      r3.kind === "new" && r3.copies[0]?.address === PAYER_COPY,
      JSON.stringify(r3),
    );
    // A request link can name an account before it is opened, and an earlier build paid such an account
    // then (/send no longer does: directGate). Both are dated by the same rule: the earlier opening wins.
    const paidBeforeOpened: Opening = { now: 66_090_000, first: { ledger: 66_089_000, opened: false } };
    const early = mergeAges(OPENED, ages([PAYER, paidBeforeOpened], [PAYER_COPY, openedIn(66_089_500)]));
    const e = standingOf(PAYER_COPY, [real], early);
    ok(
      "an account on record paid before it was opened, and a lookalike opened before it: the earlier opening is the older account, and the one on record is named as its copy (the limit the README states)",
      e.kind === "new" && e.copies[0]?.address === PAYER,
      JSON.stringify(e),
    );
    ok("  ...and a lookalike opened after it is its copy", standingOf(PAYER_COPY, [real], mergeAges(early, ages([PAYER_COPY, openedIn(66_091_000)]))).kind === "lookalike");
    const neverOpened: Opening = { now: null, first: { ledger: 66_089_000, opened: false } };
    ok("an account on record that no opening shows for: a lookalike of it is refused for good", lasting(standingOf(PAYER_COPY, [real], mergeAges(OPENED, ages([PAYER, neverOpened], [PAYER_COPY, openedIn(66_089_500)])))));
    ok("  ...and so is one that is not open either", lasting(standingOf(PAYER_COPY, [real], ages([PAYER, neverOpened], [PAYER_COPY, { now: null, first: null }]))));
    ok("a lookalike that was never opened, of an account that is open: the newer one, refused as a copy", standingOf(PAYER_COPY, [real], ages([PAYER, openedIn(5)], [PAYER_COPY, { now: null, first: null }])).kind === "lookalike");
    ok("opened in the same ledger: nobody can say which, refused for good", lasting(standingOf(PAYER_COPY, [real], ages([PAYER, openedIn(5)], [PAYER_COPY, openedIn(5)]))));
    // SDF's public Horizon keeps about a year of history; a sequence number needs none.
    const beyondHistory: Opening = { now: 1_000, first: null };
    ok("an account older than the history kept is dated by its sequence number: a copy of it is refused", standingOf(PAYER_COPY, [real], ages([PAYER, beyondHistory], [PAYER_COPY, openedIn(66_000_000)])).kind === "lookalike");
    const r4 = standingOf(PAYER, [copyPaidFirst], ages([PAYER, openedIn(500)], [PAYER_COPY, beyondHistory]));
    ok(
      "  ...and the one on record by the same rule: a copy paid first whose opening has left the history is still the newer one (the last review's second finding)",
      r4.kind === "new" && r4.copies[0]?.address === PAYER_COPY,
      JSON.stringify(r4),
    );
    const r5 = standingOf(PAYER, [copyPaidFirst], ages([PAYER, openedIn(500)], [PAYER_COPY, { now: 1_000, first: { ledger: 5_000, opened: false } }]));
    ok("  ...also when the oldest record kept is not its opening", r5.kind === "new" && r5.copies[0]?.address === PAYER_COPY, JSON.stringify(r5));
    ok(
      "  ...and once this phone kept a copy's opening, its leaving the history changes nothing",
      standingOf(PAYER, [copyPaidFirst], ages([PAYER, { now: 66_086_502, first: null }], [PAYER_COPY, { now: null, first: null, kept: 66_088_628 }])).kind === "new" &&
        standingOf(PAYER_COPY, [real], ages([PAYER, { now: 66_086_502, first: null, kept: 66_086_502 }], [PAYER_COPY, { now: null, first: null, kept: 66_088_628 }])).kind === "lookalike",
    );
    // A key opened once in 60,000,000 and closed a ledger later, opened again in 66,200,000 to be named in a request.
    const reopened: Opening = { now: 66_200_000, first: { ledger: 60_000_000, opened: true } };
    ok(
      "a key opened long ago, closed and opened again after the real account: asked about, it counts from its opening now, and is refused as the newer one (the last review's first finding)",
      standingOf(PAYER_COPY, [real], mergeAges(OPENED, ages([PAYER_COPY, reopened]))).kind === "lookalike" &&
        standingOf(PAYER_COPY, [real], mergeAges(OPENED, ages([PAYER_COPY, { ...reopened, kept: 60_000_000, keptFirst: 60_000_000 }]))).kind === "lookalike",
    );
    ok("  ...also one that ends like it and shares nothing else with it", standingOf(made(PAYER, OWNER, 1, 4), [real], ages([PAYER, openedIn(66_086_502)], [made(PAYER, OWNER, 1, 4), reopened])).kind === "lookalike");
    ok("  ...and one made to look like an own account: refused, though an own account is never a copy", standingOf(PAYER_COPY, [own(PAYER)], mergeAges(OPENED, ages([PAYER_COPY, reopened]))).kind === "lookalike");
    const r6 = standingOf(PAYER, [copyPaidFirst], mergeAges(OPENED, ages([PAYER_COPY, { ...reopened, kept: 66_200_000 }])));
    ok(
      "  ...paid first, it is dated by the opening it had when this phone paid it: the real account may be paid, and the key is named",
      r6.kind === "new" && r6.copies[0]?.address === PAYER_COPY,
      JSON.stringify(r6),
    );
    const between = ages([PAYER, reopened], [PAYER_COPY, openedIn(66_100_000)]);
    const later = standingOf(PAYER_COPY, [real], between);
    ok(
      "an account on record this phone first saw after it was closed and opened again counts from that opening: a lookalike opened in between is taken for the older one (the limit the README states)",
      later.kind === "new" && later.copies[0]?.address === PAYER,
      JSON.stringify(later),
    );
    ok("  ...but one this phone saw before it was closed keeps that earlier opening: the lookalike is the newer one", standingOf(PAYER_COPY, [real], mergeAges(between, ages([PAYER, { ...reopened, kept: 60_000_000 }]))).kind === "lookalike");
    const bumped = openedIn(70_000_000);
    ok(
      "a real account that moved its sequence number forward, asked about after its copy was paid first: refused as the newer one (the limit the README states; the money link is the way out)",
      standingOf(PAYER, [copyPaidFirst], mergeAges(OPENED, ages([PAYER, bumped]))).kind === "lookalike",
    );
    const stillOpen = standingOf(PAYER, [copyPaidFirst], mergeAges(OPENED, ages([PAYER_COPY, openedIn(66_088_628)])));
    ok("a copy paid first and still open, opened after the real account: the real account may be paid, and the copy is named", stillOpen.kind === "new" && stillOpen.copies[0]?.address === PAYER_COPY, JSON.stringify(stillOpen));

    // UNDECIDED MEANS BOTH: the pair the ledger cannot order is kept, and neither is paid from then on.
    const tie = ages([PAYER, openedIn(5)], [PAYER_COPY, openedIn(5)]);
    ok("the pairs a decision cannot order: the account asked about, then the one on record", JSON.stringify(undecidedPairs(PAYER_COPY, [real], tie)) === JSON.stringify([[PAYER_COPY, PAYER]]));
    ok(
      "  ...also when no opening of the one on record shows anywhere",
      JSON.stringify(undecidedPairs(PAYER_COPY, [real], ages([PAYER, { now: null, first: null }], [PAYER_COPY, openedIn(5)]))) === JSON.stringify([[PAYER_COPY, PAYER]]),
    );
    ok(
      "  ...none for a pair the ledger orders, none for an opening that could not be read (that is 'not yet'), none against an own account",
      undecidedPairs(PAYER_COPY, [real], OPENED).length === 0 &&
        undecidedPairs(PAYER_COPY, [real], ages([PAYER, null], [PAYER_COPY, openedIn(5)])).length === 0 &&
        undecidedPairs(PAYER_COPY, [own(PAYER)], ages([PAYER, { now: null, first: null }], [PAYER_COPY, openedIn(5)])).length === 0 &&
        undecidedPairs(PAYER, [own(PAYER), paid(PAYER_COPY, "Ayse")], tie).length === 0,
    );
    ok("  ...by the accounts inside muxed addresses", JSON.stringify(undecidedPairs(mux(PAYER_COPY, "5"), [saved(mux(PAYER, "9"))], tie)) === JSON.stringify([[PAYER_COPY, PAYER]]));
    const disputedReal: KnownAddress = { ...real, disputedWith: [PAYER_COPY] };
    const d1 = standingOf(PAYER, [disputedReal]);
    ok(
      "an account on record in a kept pair: refused when asked for, for good, with nothing to ask the ledger, and never 'known'",
      d1.kind === "disputed" && d1.known === disputedReal && agesNeeded(PAYER, [disputedReal]).length === 0 && payGate(PAYER, [disputedReal], NO_AGES).kind === "stop",
      JSON.stringify(d1),
    );
    const heldCopy: KnownAddress = { address: PAYER_COPY, kind: "held", disputedWith: [PAYER] };
    ok(
      "  ...and the lookalike of the pair, held back on no record, stays refused for good, whatever the ledger says of it later",
      lasting(standingOf(PAYER_COPY, [disputedReal, heldCopy], ages([PAYER, openedIn(9)], [PAYER_COPY, openedIn(1)]))) && standingOf(PAYER_COPY, [disputedReal, heldCopy], OPENED).kind === "lookalike",
    );
    const alone = standingOf(PAYER_COPY, [heldCopy]);
    ok(
      "  ...also when the account it was set against is on no record any more: refused, without calling it one this phone paid",
      alone.kind === "disputed" && refusalWords(alone, first).lines[0] === "Another account looks like this one, and this phone cannot tell which of the two was opened first, so it will not send to it.",
      JSON.stringify(alone),
    );
    ok("  ...and an account held back makes nothing else a copy of it", resemblingKnown(PAYER, [heldCopy]).length === 0 && standingOf(PAYER, [heldCopy], OPENED).kind === "new");
    const third = made(PAYER, OWNER, 4, 4);
    ok(
      "  ...a third account that resembles it is decided by the ledger: a newer one is a copy",
      standingOf(third, [disputedReal], ages([PAYER, openedIn(5)], [third, openedIn(6)])).kind === "lookalike",
    );
    ok("  ...two kept pairs on one account: refused all the same", standingOf(PAYER, [{ ...real, disputedWith: [PAYER_COPY, third] }]).kind === "disputed");
  }
  ok("openings not read yet: unsure for now, never trusted", forNow(standingOf(PAYER_COPY, [real])));
  ok("the asked account's opening unknown: unsure for now", forNow(standingOf(PAYER_COPY, [real], ages([PAYER, OPENED.get(PAYER)!], [PAYER_COPY, null]))));
  ok("the opening of the one on record unknown: unsure for now, even for the real account", forNow(standingOf(PAYER, [copyPaidFirst], ages([PAYER, OPENED.get(PAYER)!], [PAYER_COPY, null]))));
  const tailOnly = made(PAYER_COPY, OWNER, 1, 4);
  ok(
    "one older account it resembles is enough to refuse, whatever else is unknown",
    standingOf(PAYER_COPY, [paid(tailOnly, "Tail"), real], mergeAges(OPENED, ages([tailOnly, null]))).kind === "lookalike",
  );
  ok(
    "an answer that asking again cannot change is given before one that could not be read: no 'try again' that cannot help",
    lasting(standingOf(PAYER, [paid(tailOnly, "Tail"), copyPaidFirst], ages([PAYER, openedIn(10)], [tailOnly, null], [PAYER_COPY, { now: null, first: { ledger: 20, opened: false } }]))),
  );
  const two = standingOf(PAYER_COPY, [paid(tailOnly, "Tail only"), real], mergeAges(OPENED, ages([tailOnly, openedIn(1)])));
  ok("of two older accounts it could pass for, the closer one is named", two.kind === "lookalike" && two.known.address === PAYER, JSON.stringify(two));
  const t = standingOf(made(PAYER, OWNER, 1, 4), [real], ages([PAYER, openedIn(5)], [made(PAYER, OWNER, 1, 4), openedIn(6)]));
  ok("a copy alike at one end only is not said to start and end alike", t.kind === "lookalike" && !t.plain, JSON.stringify(t));
  const o = standingOf(TEST_A_COPY, [own(TEST_A)], OPENED);
  ok("a copy of its own account, opened later: refused as a copy of its own", o.kind === "lookalike" && o.known.kind === "own");
  const older = standingOf(TEST_A, [own(TEST_A_COPY)], OPENED);
  ok("an account opened before an own account it resembles is not refused, and the own account is never called a copy", older.kind === "new" && older.copies.length === 0, JSON.stringify(older));
  ok("an own account never opened on this network: a lookalike of it is refused for good", lasting(standingOf(PAYER_COPY, [own(PAYER)], ages([PAYER, { now: null, first: null }], [PAYER_COPY, openedIn(5)]))));
  ok(
    "its own account is its own, whatever it resembles, with nothing to ask",
    standingOf(PAYER_COPY, [own(PAYER_COPY), real], OPENED).kind === "own" && agesNeeded(PAYER_COPY, [own(PAYER_COPY), real]).length === 0,
  );
  ok("two of its own accounts are never set against each other", standingOf(PAYER_COPY, [own(PAYER), own(PAYER_COPY)]).kind === "own");
  ok("a copy that was paid once, and opened later, is still a copy", standingOf(PAYER_COPY, [real, paid(PAYER_COPY, "Ayse", "2026-12-11T10:00:00.000Z")], OPENED).kind === "lookalike");

  console.log("\n== /send pays no account that is not open (directGate) ==");
  {
    const g1 = directGate(SPONSOR, [real], NO_AGES);
    ok(
      "/send asks about the account itself before any direct pay, even one that resembles nothing, and waits for the answer",
      g1.kind === "wait" && directAgesNeeded(SPONSOR, [real]).join() === SPONSOR && directAgesNeeded(PAYER_COPY, [real])[0] === PAYER_COPY,
    );
    ok("  ...and still asks about every account on record it resembles", directAgesNeeded(PAYER_COPY, [real]).sort().join() === [PAYER, PAYER_COPY].sort().join() && directGate(PAYER_COPY, [real], ages([PAYER_COPY, openedIn(9)])).kind === "wait");
    ok("an account that is not open is paid with a money link instead", directGate(SPONSOR, [real], ages([SPONSOR, { now: null, first: null }])).kind === "link");
    ok("  ...also one that was open once and is closed now", directGate(SPONSOR, [real], ages([SPONSOR, closedAfter(5)])).kind === "link");
    ok("  ...and one of this phone's own accounts that is not open on this network", directGate(TEST_A, [own(TEST_A)], ages([TEST_A, { now: null, first: null }])).kind === "link");
    const copyNotOpen = directGate(PAYER_COPY, [real], OPENED);
    ok("  ...but a copy that is not open is refused as a copy first: the words say what it is", copyNotOpen.kind === "stop" && copyNotOpen.standing.kind === "lookalike", JSON.stringify(copyNotOpen));
    const unread = directGate(SPONSOR, [real], ages([SPONSOR, null]));
    ok(
      "its own opening could not be read: refused until a read works, with Check again",
      unread.kind === "stop" && unread.standing.kind === "unchecked" && asksAgain(unread.standing),
      JSON.stringify(unread),
    );
    const open = directGate(SPONSOR, [real], ages([SPONSOR, openedIn(5)]));
    ok("an open account that resembles nothing goes, as new", open.kind === "go" && open.standing.kind === "new");
    const knownOpen = directGate(PAYER, [real], ages([PAYER, openedIn(66_086_502)]));
    ok("  ...and an open account it paid goes, as known", knownOpen.kind === "go" && knownOpen.standing.kind === "known");
    ok("  ...a refusal of the decision every screen makes stays a refusal", directGate(PAYER, [{ ...real, disputedWith: [PAYER_COPY] }], ages([PAYER, openedIn(66_086_502)])).kind === "stop");
    ok(
      "asking again is offered only while a read failed",
      asksAgain({ kind: "unchecked" }) &&
        asksAgain({ kind: "unsure", known: real, lasting: false, plain: true }) &&
        !asksAgain({ kind: "unsure", known: real, lasting: true, plain: true }) &&
        !asksAgain({ kind: "lookalike", known: real, lead: 4, tail: 4, plain: true }) &&
        !asksAgain({ kind: "disputed", known: real }),
    );
  }

  console.log("\n== asking the ledger, and waiting for it ==");
  {
    const asked: string[] = [];
    const read = await readAges([PAYER, PAYER_COPY, PAYER], async (x) => (asked.push(x), OPENED.get(x) ?? null));
    ok("each account is asked once", asked.length === 2 && read.size === 2 && read.get(PAYER_COPY) === OPENED.get(PAYER_COPY));
    const broken = await readAges([PAYER, PAYER_COPY, TEST_A, TEST_B], async (x) => {
      if (x === PAYER) throw new Error("offline");
      if (x === PAYER_COPY) return Date.parse("2026-12-20T02:41:52Z") as unknown as Opening; // a time, what the reader once gave
      if (x === TEST_A) return { now: -1, first: null };
      return { now: 5, first: { ledger: 2, opened: "yes" } } as unknown as Opening;
    });
    ok("a reader that throws, or answers something that is not an opening, gives an unknown", [...broken.values()].every((v) => v === null) && broken.size === 4);
    ok("an opening as the reader gives it is taken as it is", isOpening(openedIn(1)) && isOpening(closedAfter(3)) && isOpening({ now: null, first: null }) && isOpening({ now: 0, first: null }));
    ok("payGate waits while the device's records are unread", payGate(PAYER_COPY, null, NO_AGES).kind === "wait");
    ok("  ...and while a needed opening has not been asked", payGate(PAYER_COPY, [real], NO_AGES).kind === "wait" && payGate(PAYER_COPY, [real], ages([PAYER, openedIn(1)])).kind === "wait");
    ok("  ...stops a copy", payGate(PAYER_COPY, [real], OPENED).kind === "stop");
    ok("  ...stops while the ledger cannot say", payGate(PAYER_COPY, [real], ages([PAYER, null], [PAYER_COPY, null])).kind === "stop");
    ok("  ...lets the real account go, though its copy was paid first", payGate(PAYER, [copyPaidFirst], OPENED).kind === "go");
    ok("  ...and lets an account that resembles nothing go at once, with no openings at all", payGate(SPONSOR, [real], NO_AGES).kind === "go");
    // Asking again keeps what was read until the new answer replaces it: the refusal stays on screen,
    // and the screen never falls back to a pay form that reads as if the account had passed.
    const unreadNow = ages([PAYER, openedIn(5)], [PAYER_COPY, null]);
    ok("while it asks again, the refusal stays: an unknown is kept until a new answer replaces it", payGate(PAYER_COPY, [real], unreadNow).kind === "stop");
    ok("  ...and the new answer decides", payGate(PAYER_COPY, [real], mergeAges(unreadNow, ages([PAYER_COPY, openedIn(6)]))).kind === "stop" && payGate(PAYER, [paid(PAYER_COPY, "Ayse")], mergeAges(ages([PAYER, openedIn(5)], [PAYER_COPY, null]), ages([PAYER_COPY, openedIn(6)]))).kind === "go");
    ok("a later answer replaces an earlier one", mergeAges(ages([PAYER, null]), ages([PAYER, openedIn(7)])).get(PAYER)?.now === 7);
  }

  console.log("\n== one name, two accounts (one fold: nameKey) ==");
  const AYSE = "Ay\u015fe"; // s with a cedilla
  ok("a name is compared by its first word, whatever the case", nameKey("  Ayse Yilmaz ") === "ayse" && nameKey("AYSE") === "ayse");
  ok("accents fold away, composed or not", nameKey(AYSE) === "ayse" && nameKey(AYSE.normalize("NFD")) === "ayse");
  const invisible = {
    "zero-width space": "\u200b",
    "zero-width joiner": "\u200d",
    "word joiner": "\u2060",
    "left-to-right mark": "\u200e",
    "soft hyphen": "\u00ad",
    // Not format characters, and as invisible: control characters, and what Unicode asks a screen to leave undrawn.
    "delete control (U+007F)": "\u007f",
    "bell control (U+0007)": "\u0007",
    "unassigned invisible code point (U+2065)": "\u2065",
    "Hangul filler (U+3164), drawn as a blank": "\u3164",
    "halfwidth Hangul filler (U+FFA0)": "\uffa0",
    "Hangul choseong filler (U+115F)": "\u115f",
    "Hangul jungseong filler (U+1160)": "\u1160",
    "tag character (U+E0041)": "\u{E0041}",
    "combining grapheme joiner (U+034F)": "\u034f",
    "variation selector (U+FE0F)": "\ufe0f",
  };
  for (const [what, ch] of Object.entries(invisible)) {
    ok(
      `a ${what} inside the name changes nothing, and it never reaches a screen`,
      nameKey(`Ay${ch}${AYSE.slice(2)}`) === "ayse" &&
        nameKey(`${ch}${AYSE}${ch}`) === "ayse" &&
        clampAskName(`Ay${ch}se`) === "Ayse" &&
        namesakes(`Ayse${ch}`, SPONSOR, [paid(PAYER, "Ayse")]).length === 1,
    );
  }
  ok(
    "a line break or a blank character is a space, on screen and when compared, so the two agree",
    clampAskName("Ayse\u0085") === "Ayse" && clampAskName("Ayse\u2800Kaya") === "Ayse Kaya" && nameKey("Ayse\u2800") === "ayse" && nameKey("Ayse\u0085Kaya") === "ayse",
  );
  ok("a request's name is cleaned of all of them on the way in", parseAsk("abcd", { a: "5", n: "Ayse\u3164" })?.name === "Ayse" && parseAsk("abcd", { a: "5", n: "Ay\u1160se\u007f" })?.name === "Ayse");
  ok("a Cyrillic A, a Greek capital O, fullwidth letters: read as the Latin ones", nameKey("\u0410yse") === "ayse" && nameKey("B\u039fb") === "bob" && nameKey("\uff21yse") === "ayse");
  ok("the dotless i and the dotted capital I: two spellings of one Turkish name are one", nameKey("I\u015eIK") === nameKey("I\u015f\u0131k") && nameKey("\u0130pek") === "ipek");
  ok(
    "the same name at another account is found behind each of them",
    [`Ay\u200b${AYSE.slice(2)}`, `\u0410y\u015fe`, AYSE.normalize("NFD"), "AYSE K."].every((n) => namesakes(n, SPONSOR, [paid(PAYER, "ayse yilmaz")]).length === 1),
  );
  ok("the same account is not its own namesake, nor under another tag", namesakes("Ayse", PAYER, [paid(PAYER, "Ayse")]).length === 0 && namesakes("Ayse", mux(PAYER, "3"), [paid(PAYER, "Ayse")]).length === 0);
  ok("own accounts and another name never count", namesakes("Ayse", SPONSOR, [own(TEST_A), paid(PAYER, "Mehmet")]).length === 0);
  ok("no name, no namesake", namesakes("  \u200b ", SPONSOR, [paid(PAYER, "")]).length === 0);
  ok("a request's name is composed and loses its invisible characters on the way in", parseAsk("abcd", { a: "5", n: "Ay\u200bs\u0327e" })?.name === AYSE);
  ok("a right-to-left override is taken out, so 'ecilA' reads as written and not as 'Alice'", clampAskName("\u202eecilA\u202c") === "ecilA");
  ok("a name of nothing but invisible characters is no name: the link is refused", parseAsk("abcd", { a: "5", n: "\u200b\u200e\u2066" }) === null && parseAsk("abcd", { a: "5", n: "\u3164\u115f\u0007" }) === null);

  console.log("\n== what is known comes from this device's own records ==");
  const sent = (toAddress: string, toName: string, at: string, more: Record<string, string> = {}) => ({ amount: "5.00", at, toName, toAddress, ...more });
  store.set(
    netKey("lumenia.sent"),
    JSON.stringify({
      one: sent(PAYER, "Ayse", "2026-12-05T10:00:00.000Z"),
      two: sent(PAYER, "Ayse Y", "2026-12-01T10:00:00.000Z"),
      three: sent(PAYER, "Ayse", "2026-12-09T10:00:00.000Z"),
      undecided: sent(SPONSOR, "Mehmet", "2026-12-10T10:00:00.000Z", { phase: "submitted" }),
      back: sent(OWNER, "Kim", "2026-12-08T10:00:00.000Z", { tookBackUsd: "5.00" }),
      old: sent(SIGNER_B, "\u202enaJ\u202c", "2026-12-07T10:00:00.000Z"),
      link: { amount: "5.00", at: "2026-12-11T10:00:00.000Z" },
    }),
  );
  const people = loadContacts();
  const ayse = people.find((c) => c.address === PAYER);
  ok("one row for an account paid three times", people.length === 2 && ayse?.count === 3, JSON.stringify(people));
  ok("  ...first paid on the earliest day, last on the latest", ayse?.firstAt === "2026-12-01T10:00:00.000Z" && ayse.lastAt === "2026-12-09T10:00:00.000Z");
  ok("a name kept before names were cleaned comes back cleaned", people.find((c) => c.address === SIGNER_B)?.name === "naJ");
  // The device holds its own account, and two accounts claim links produced, whose keys their makers hold too.
  const accounts = [
    { address: TEST_A, kind: "user" as const },
    { address: SIGNER_C, kind: "throwaway" as const },
    { address: PAYER_COPY, kind: "throwaway" as const },
  ];
  const known = knownAddresses(accounts);
  ok("its own accounts, then the people it paid, each with the first day", known[0]?.kind === "own" && known.some((x) => x.kind === "paid" && x.address === PAYER && x.since === "2026-12-01T10:00:00.000Z"));
  ok("a payment that was never confirmed makes nobody known", !known.some((x) => x.address === SPONSOR));
  ok("a payment whose money came back paid nobody, and makes nobody known", !known.some((x) => x.address === OWNER));
  ok(
    "own means made here on purpose: an account a claim link produced is neither own nor known",
    known.some((x) => x.address === TEST_A && x.kind === "own") && !known.some((x) => x.address === SIGNER_C || x.address === PAYER_COPY),
  );
  ok("  ...so a request naming a link's account is new, never 'another account of yours'", standingOf(SIGNER_C, known).kind === "new");
  ok(
    "  ...and a link's account made BEFORE the real one it resembles cannot make the real one a copy",
    standingOf(PAYER, known, ages([PAYER, openedIn(2_000)], [PAYER_COPY, openedIn(1_000)])).kind === "known" && agesNeeded(PAYER, known).length === 0,
  );
  ok("a request that names Ayse's account: known", standingOf(PAYER, known).kind === "known");
  ok("a request that names the copy of it, opened later: refused", standingOf(PAYER_COPY, known, OPENED).kind === "lookalike");
  ok("a request that names the copy of this device's own account, opened later: refused", standingOf(TEST_A_COPY, known, OPENED).kind === "lookalike");
  store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: E1, memo: "", memoKind: "none", at: "2026-12-10T10:00:00.000Z", firstAt: "2026-12-02T10:00:00.000Z" }));
  const withSaved = knownAddresses(accounts);
  ok("the saved cash-out address is known, dated by its first use", withSaved.some((x) => x.kind === "saved" && x.address === E1 && x.since === "2026-12-02T10:00:00.000Z"));
  ok("  ...so /send and /r refuse a copy of it as well as /send-out", standingOf(made(SPONSOR, PAYER, 4, 4), withSaved, ages([SPONSOR, openedIn(1)], [made(SPONSOR, PAYER, 4, 4), openedIn(2)])).kind === "lookalike");
  store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: E1, memo: "", memoKind: "none", at: "2026-12-10T10:00:00.000Z" }));
  ok("  ...and a record from before first use was kept is dated by the use it has", knownAddresses(accounts).some((x) => x.kind === "saved" && x.since === "2026-12-10T10:00:00.000Z"));
  {
    // /send-out found the saved address to be a copy of the address entered after it, and kept that (lib/lookalike-memory.ts keepCopies).
    const copyE = made(SPONSOR, PAYER, 4, 4);
    store.set(COPIES_KEY(), JSON.stringify([[copyE, SPONSOR]]));
    store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: copyE, memo: "7", memoKind: "text", at: "2026-12-10T10:00:00.000Z" }));
    const withCopy = knownAddresses(accounts);
    ok(
      "a saved address found to be a copy is held back, and the address it copies counts in its place, as entered (never sent to)",
      withCopy.some((x) => x.kind === "saved" && x.address === SPONSOR && x.insteadOf === copyE && x.since === undefined) && withCopy.some((x) => x.kind === "held" && x.address === copyE && x.copyOf === SPONSOR) && !withCopy.some((x) => x.kind === "saved" && x.address === copyE),
      JSON.stringify(withCopy.filter((x) => x.address === SPONSOR || x.address === copyE)),
    );
    ok("  ...so the copy is compared with it and refused", standingOf(copyE, withCopy, ages([SPONSOR, openedIn(1)], [copyE, openedIn(2)])).kind === "lookalike");
    ok("  ...and refused all the same when the ledger cannot be read", standingOf(copyE, withCopy).kind === "copied");
    ok("  ...and the saved card holds it back", savedHeldBack(readSavedDestination()) === "copy" && copiedFrom(copyE).join() === SPONSOR);
    store.set(COPIES_KEY(), JSON.stringify([[copyE, copyE], [copyE], "x", [SPONSOR, 5], [PAYER_COPY, PAYER]]));
    ok("  ...a kept copy that is not one is none", JSON.stringify(keptCopies()) === JSON.stringify([[PAYER_COPY, PAYER]]) && knownAddresses(accounts).some((x) => x.kind === "saved" && x.address === copyE) && savedHeldBack(readSavedDestination()) === null);
    store.delete(SAVED_DESTINATION_KEY());

    // An account this phone paid, found to be a copy: refused, and the older account it copies counts in its place.
    store.set(netKey("lumenia.sent"), JSON.stringify({ c: sent(PAYER_COPY, "Ayse", "2026-12-12T10:00:00.000Z"), one: sent(SIGNER_B, "naJ", "2026-12-07T10:00:00.000Z") }));
    const withPaidCopy = knownAddresses(accounts);
    ok(
      "an account this phone paid and found to be a copy keeps its record, marked with the account it copies; that one counts as asked for, never paid",
      withPaidCopy.some((x) => x.kind === "paid" && x.address === PAYER_COPY && x.copyOf === PAYER) && withPaidCopy.some((x) => x.kind === "paid" && x.address === PAYER && x.insteadOf === PAYER_COPY && x.name === undefined),
      JSON.stringify(withPaidCopy),
    );
    ok("  ...the copy is refused, with nothing to ask the ledger about it alone", standingOf(PAYER_COPY, withPaidCopy.filter((x) => x.address !== PAYER)).kind === "copied");
    ok("  ...the account it copies is new to a payment, not 'paid before', and is not taken for someone else of its name", standingOf(PAYER, withPaidCopy, OPENED).kind === "new" && namesakes("Ayse", SPONSOR, withPaidCopy).length === 1);
    const second = made(PAYER, SIGNER_C, 4, 4);
    const secondSays = standingOf(second, withPaidCopy, mergeAges(OPENED, ages([second, openedIn(66_087_000)])));
    ok(
      "  ...so another copy of it, opened between the two, is refused as well, as like an account this phone saw before",
      secondSays.kind === "lookalike" && secondSays.known.address === PAYER && refusalWords(secondSays, first).lines[0]!.startsWith("It starts and ends like an account this phone saw before, but it is a different account"),
      JSON.stringify(secondSays),
    );
    store.set(netKey("lumenia.sent"), JSON.stringify({ one: sent(SIGNER_B, "naJ", "2026-12-07T10:00:00.000Z") }));
    const held = knownAddresses(accounts);
    ok("  ...a copy whose payment came back is on no record, and is held back all the same", held.some((x) => x.kind === "held" && x.address === PAYER_COPY) && standingOf(PAYER_COPY, held).kind === "copied" && !held.some((x) => x.address === PAYER));
    store.set(netKey("lumenia.sent"), JSON.stringify({ one: sent(PAYER, "Ayse", "2026-12-05T10:00:00.000Z") }));
    store.delete(COPIES_KEY());

    // A pair this phone could not order, kept (lib/lookalike-memory.ts): its accounts on record carry it.
    store.set(DISPUTES_KEY(), JSON.stringify([[PAYER_COPY, PAYER]]));
    store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: mux(PAYER_COPY, "3"), memo: "", memoKind: "none", at: "2026-12-10T10:00:00.000Z" }));
    const marked = knownAddresses(accounts);
    ok(
      "an account on record in a kept pair carries the other account, whichever way round the pair was kept, by the account inside an M too",
      marked.find((x) => x.address === PAYER)?.disputedWith?.join() === PAYER_COPY && marked.find((x) => x.kind === "saved")?.disputedWith?.join() === PAYER,
      JSON.stringify(marked),
    );
    ok(
      "  ...so a request naming either is refused for good, never 'the same account this phone paid before', whatever the ledger says",
      lasting(standingOf(PAYER, marked)) && lasting(standingOf(PAYER, marked, OPENED)) && standingOf(PAYER_COPY, marked, OPENED).kind === "lookalike",
      JSON.stringify([standingOf(PAYER, marked), standingOf(PAYER, marked, OPENED)]),
    );
    ok("  ...the saved card holds such an address back", savedHeldBack(readSavedDestination()) === "disputed");
    ok("  ...and an own account is never in doubt", knownAddresses([{ address: PAYER, kind: "user" }]).find((x) => x.kind === "own")?.disputedWith === undefined);
    store.delete(DISPUTES_KEY());
    store.delete(SAVED_DESTINATION_KEY());
  }
  const now = "2026-12-20T10:00:00.000Z";
  const before = { address: E1, at: "2026-12-10T10:00:00.000Z", firstAt: "2026-12-02T10:00:00.000Z" };
  ok("the same account saved again keeps its first use", firstUseOf(before, E1, now) === "2026-12-02T10:00:00.000Z");
  ok("  ...under another tag too, and as the plain account", firstUseOf(before, E2, now) === "2026-12-02T10:00:00.000Z" && firstUseOf(before, SPONSOR, now) === "2026-12-02T10:00:00.000Z");
  ok("  ...a record from before first use was kept keeps the date it has", firstUseOf({ address: E1, at: "2026-12-10T10:00:00.000Z" }, E1, now) === "2026-12-10T10:00:00.000Z");
  ok("  ...another account starts again, and so does a first save", firstUseOf(before, PAYER, now) === now && firstUseOf(null, PAYER, now) === now);
  store.clear();
  ok("with nothing stored the own accounts are still known", knownAddresses(accounts).length === 1 && standingOf(TEST_A_COPY, knownAddresses(accounts), OPENED).kind === "lookalike");

  console.log("\n== when an account was opened (lib/horizon.ts loadAccountOpening) ==");
  {
    const calls: string[] = [];
    /** A Horizon that answers the account read and the history read, by path. */
    const horizon =
      (account: [number, unknown], history: [number, unknown]): typeof fetch =>
      (async (input: RequestInfo | URL) => {
        const url = String(input);
        calls.push(url);
        const [status, body] = url.includes("/operations") ? history : account;
        return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
    const net = { horizonUrl: "https://horizon.example/" };
    const cache = new Map<string, Opening>();
    /** Horizon's operation id: the ledger << 32, then the transaction's place << 12, then the operation's. */
    const opId = (ledger: number, tx = 1, op = 1) => ((BigInt(ledger) << 32n) | (BigInt(tx) << 12n) | BigInt(op)).toString();
    const seqOpenedIn = (ledger: number, used = 0) => ((BigInt(ledger) << 32n) + BigInt(used)).toString();
    const records = (...r: unknown[]) => ({ _embedded: { records: r } });
    const created = (ledger: number, account: string, op = 1) => ({ id: opId(ledger, 1, op), type: "create_account", account, created_at: "2026-12-20T02:41:52Z" });

    // The measured payer, as mainnet Horizon answered on 2026-12-21: sequence 66086502 << 32 and up.
    const payer = await loadAccountOpening(PAYER, net, {
      fetchImpl: horizon([200, { sequence: seqOpenedIn(66_086_502, 7) }], [200, records(created(66_086_502, PAYER))]),
      cache,
    });
    ok("an open account: the ledger its sequence number names", payer?.now === 66_086_502 && payer.first === undefined, JSON.stringify(payer));
    ok(
      "  ...asked of the account alone: an open account needs no history, so one that cannot be read decides nothing",
      calls.join() === `https://horizon.example/accounts/${PAYER}`,
      calls.join(" "),
    );
    ok("  ...from any provider (lib/failover.ts); a history is asked of the primary alone", !isHistoryList(`/accounts/${PAYER}`) && isHistoryList(`/accounts/${PAYER}/operations?order=asc&limit=10`));
    const asked = calls.length;
    ok("  ...and kept for the session: the second ask reads nothing", (await loadAccountOpening(PAYER, net, { fetchImpl: horizon([500, {}], [500, {}]), cache })) === payer && calls.length === asked);

    // A copy closed after it sent its dust, as the measured three are: no account, its opening still in its history.
    const closed = await loadAccountOpening(PAYER_COPY, net, { fetchImpl: horizon([404, { status: 404 }], [200, records(created(66_088_628, PAYER_COPY))]), cache });
    ok("a closed account: not open now, and its oldest record is its opening", closed?.now === null && closed.first?.ledger === 66_088_628 && closed.first.opened === true, JSON.stringify(closed));
    ok(
      "  ...asked of the account, then of its history, oldest first",
      calls.slice(asked).join() === `https://horizon.example/accounts/${PAYER_COPY},https://horizon.example/accounts/${PAYER_COPY}/operations?order=asc&limit=10`,
      calls.slice(asked).join(" "),
    );
    const before = calls.length;
    await loadAccountOpening(PAYER_COPY, net, { fetchImpl: horizon([404, {}], [404, {}]), cache });
    ok("  ...and never kept: it may be opened again, so the next ask reads again", calls.length === before + 2);
    const historyDown = await loadAccountOpening(PAYER_COPY, net, { fetchImpl: horizon([404, {}], [503, {}]), cache });
    ok(
      "a closed account whose history could not be read: still not open now, and its opening unknown, never 'nothing' (the last review's seventh finding)",
      historyDown?.now === null && !("first" in historyDown) && recordOpenedAt(historyDown) === undefined,
      JSON.stringify(historyDown),
    );

    // An address nobody opened, named in a claimable balance (testnet, 2026-12-20: /accounts 404, a create_claimable_balance first).
    const named = await loadAccountOpening(TEST_A_COPY, net, {
      fetchImpl: horizon([404, {}], [200, records({ id: opId(6_354_158), type: "create_claimable_balance", created_at: "2026-12-20T19:20:46Z" })]),
      cache,
    });
    ok("an address only named in a claimable balance: not open, and its oldest record is NOT an opening", named?.now === null && named.first?.ledger === 6_354_158 && named.first.opened === false, JSON.stringify(named));
    const sponsored = await loadAccountOpening(TEST_A, net, {
      fetchImpl: horizon(
        [404, {}],
        [200, records({ id: opId(6_353_236, 1, 1), type: "begin_sponsoring_future_reserves", sponsored_id: TEST_A }, created(6_353_236, TEST_A, 2), { id: opId(6_353_236, 1, 3), type: "change_trust" })],
      ),
      cache,
    });
    ok("a sponsored opening, whose oldest record is the sponsor's, is an opening in that ledger (testnet, 2026-12-20)", sponsored?.first?.opened === true && sponsored.first.ledger === 6_353_236, JSON.stringify(sponsored));
    const otherOpened = await loadAccountOpening(TEST_B, net, { fetchImpl: horizon([404, {}], [200, records(created(10, SPONSOR))]), cache });
    ok("  ...but another account's opening in that ledger is not this one's", otherOpened?.first?.opened === false);
    const quiet = await loadAccountOpening(SIGNER_B, net, { fetchImpl: horizon([404, {}], [404, {}]), cache });
    ok("a closed account with no history kept (older than it, or never named since): nothing dates it", quiet?.now === null && quiet.first === null && recordOpenedAt(quiet) === null, JSON.stringify(quiet));
    const bumped = await loadAccountOpening(SIGNER_C, net, { fetchImpl: horizon([200, { sequence: seqOpenedIn(70_000_000) }], [200, records(created(66_000_000, SIGNER_C))]), cache });
    ok("a sequence number bumped forward only makes the account look newer than it is", bumped?.now === 70_000_000);
    const fresh = new Map<string, Opening>();
    const unread = async (account: [number, unknown], history: [number, unknown] = [200, records()]) => loadAccountOpening(ISSUER, net, { fetchImpl: horizon(account, history), cache: fresh });
    ok("a server error on the account: null", (await unread([503, {}])) === null);
    ok("a body that is not JSON: null", (await unread([200, "<html>"])) === null);
    ok("a sequence number that is not one: null", (await unread([200, { sequence: 5 }])) === null && (await unread([200, { sequence: "-5" }])) === null);
    ok("  ...and none of those is kept", fresh.size === 0);
    const unreadHistory = async (history: [number, unknown]) => unread([404, {}], history);
    ok(
      "a history that is not one (a server error, no JSON, a list that is not a list, a record with no id): the account is not open, its opening unknown",
      (await Promise.all([[500, {}], [200, "<html>"], [200, { _embedded: {} }], [200, records({ type: "payment" })]].map((h) => unreadHistory(h as [number, unknown])))).every((x) => x?.now === null && x.first === undefined),
    );
    const throwing = (async () => {
      calls.push("thrown");
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    ok("a fetch that throws: null", (await loadAccountOpening(ISSUER, net, { fetchImpl: throwing, cache })) === null);
    const tried = calls.length;
    ok("something that is not an account is never asked about", (await loadAccountOpening(mux(TEST_A, "1"), net, { fetchImpl: throwing, cache })) === null && calls.length === tried);
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
    const started = Date.now();
    ok("a reply that never comes is given up after the timeout: null", (await loadAccountOpening(OWNER, net, { fetchImpl: hanging, cache, timeoutMs: 20 })) === null && Date.now() - started < 2_000);
    const historyHangs = (async (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).includes("/operations") ? hanging(input, init) : new Response("{}", { status: 404 })) as typeof fetch;
    const closedAnyway = await loadAccountOpening(OWNER, net, { fetchImpl: historyHangs, cache, timeoutMs: 20 });
    ok("  ...also when only the history never comes: the account is not open, its opening unknown", closedAnyway?.now === null && closedAnyway.first === undefined, JSON.stringify(closedAnyway));
    ok("what the reader gives is what the decision reads", [payer, closed, historyDown, named, sponsored, quiet, bumped, closedAnyway].every((x) => isOpening(x)));
  }

  console.log("\n== what this phone remembers (lib/lookalike-memory.ts) ==");
  {
    store.clear();
    ok(
      "each opening and each pair is kept per network",
      OPENINGS_KEY() === "lumenia.openings.testnet" && HISTORY_OPENINGS_KEY() === "lumenia.historyopenings.testnet" && DISPUTES_KEY() === "lumenia.disputes.testnet",
    );
    const ledger = new Map<string, Opening | null>([
      [PAYER, openedIn(66_086_502)],
      [PAYER_COPY, closedAfter(66_088_628)],
    ]);
    const asked: string[] = [];
    const reader = keepingOpenings(async (g) => (asked.push(g), ledger.has(g) ? ledger.get(g)! : { now: null, first: null }));
    const firstRead = await reader(PAYER);
    ok("the first read of an open account is answered as read, and the ledger its sequence number carries is kept", JSON.stringify(firstRead) === JSON.stringify({ now: 66_086_502 }) && keptOpenings().get(PAYER) === 66_086_502);
    const closedRead = await reader(PAYER_COPY);
    ok(
      "  ...an account this phone never saw open: the opening its history shows is kept, apart from the sequence numbers",
      closedRead?.now === null && !keptOpenings().has(PAYER_COPY) && keptHistoryOpenings().get(PAYER_COPY) === 66_088_628,
    );
    ledger.set(PAYER_COPY, { now: null, first: null }); // a year on, its history no longer reaches its opening
    const later = await reader(PAYER_COPY);
    ok("a later read carries what was kept, so the opening that left the history still dates it", later?.keptFirst === 66_088_628 && recordOpenedAt(later!) === 66_088_628, JSON.stringify(later));
    ledger.set(PAYER, openedIn(70_000_000)); // its sequence number moved forward
    const movedOn = await reader(PAYER);
    ok("  ...a sequence number moved forward since does not move the earliest one kept", movedOn?.now === 70_000_000 && recordOpenedAt(movedOn!) === 66_086_502 && keptOpenings().get(PAYER) === 66_086_502);
    // A key opened long ago, closed, opened again: read while it is open, its history is not kept, so it is dated by the life this phone saw.
    ledger.set(TEST_A_COPY, { now: 66_200_000, first: { ledger: 60_000_000, opened: true } });
    const again = await reader(TEST_A_COPY);
    ok("a key opened again is kept by the opening this phone saw, never by its first one", keptOpenings().get(TEST_A_COPY) === 66_200_000 && !keptHistoryOpenings().has(TEST_A_COPY) && recordOpenedAt(again!) === 66_200_000);
    ledger.set(TEST_A_COPY, { now: null, first: { ledger: 60_000_000, opened: true } });
    const closedAgain = await reader(TEST_A_COPY);
    ok("  ...also once it is closed again: what was seen in its sequence number counts, not its history", recordOpenedAt(closedAgain!) === 66_200_000 && !keptHistoryOpenings().has(TEST_A_COPY));
    ledger.set(SPONSOR, null);
    ok("a read that fails answers null and keeps nothing", (await reader(SPONSOR)) === null && !keptOpenings().has(SPONSOR));
    const malformed = keepingOpenings(async () => ({ now: -1 }) as Opening);
    ok("  ...so does an answer that is not an opening", (await malformed(ISSUER)) === null && !keptOpenings().has(ISSUER));
    ok("an address with no opening anywhere keeps nothing", (await reader(OWNER))?.now === null && !keptOpenings().has(OWNER) && !keptHistoryOpenings().has(OWNER));
    await keepingOpenings(async () => openedIn(7))(mux(SIGNER_B, "1"));
    ok("an opening is kept by the account inside an M", keptOpenings().get(SIGNER_B) === 7);
    store.set(OPENINGS_KEY(), JSON.stringify({ [PAYER]: "5", [ISSUER]: -2, [OWNER]: 9, [SPONSOR]: 1.5 }));
    ok("a kept entry that is not a ledger number is no entry", [...keptOpenings().keys()].join() === OWNER);
    store.set(OPENINGS_KEY(), "{not json");
    const emptied = keptOpenings().size === 0;
    ledger.set(PAYER, openedIn(66_086_502));
    await reader(PAYER);
    ok("  ...and a store that is not JSON is an empty one, written again by the next read", emptied && keptOpenings().get(PAYER) === 66_086_502);
    ledger.set(TEST_A, openedIn(3));
    const before = store.get(OPENINGS_KEY());
    Object.assign(localStorage, {
      setItem: () => {
        throw new Error("QuotaExceededError");
      },
    });
    const refused = await reader(TEST_A);
    Object.assign(localStorage, { setItem: (k: string, v: string) => void store.set(k, String(v)) });
    ok("storage that refuses to keep: the read still answers, and nothing is kept", refused?.now === 3 && store.get(OPENINGS_KEY()) === before);

    // Another tab can switch the phone's network while the ledger answers (lib/network.ts followClaim). What was read on
    // practice money must never be kept as real money's: it would make the account look years older than it is, for good.
    store.clear();
    ok("the network of a deployment that serves both is the practice one until the phone is switched", activeNetwork().id === "testnet");
    const switched = await keepingOpenings(async (_, net) => {
      ok("  ...the reader is asked on the network active when the question was put", net.id === "testnet");
      store.set("lumenia.network", "public");
      return openedIn(6_198_000);
    })(PAYER_COPY);
    ok(
      "a read the phone's network was switched under: answered as unread, and kept on neither network (the last review's fifth finding)",
      activeNetwork().id === "public" && switched === null && !keptOpenings().has(PAYER_COPY) && store.get(OPENINGS_KEY("testnet")) === undefined && store.get(OPENINGS_KEY("public")) === undefined,
      JSON.stringify([switched, [...store]]),
    );
    store.delete("lumenia.network");
    const knownPayer = [paid(PAYER, "Ayse")];
    const sameLedger = ages([PAYER, openedIn(5)], [PAYER_COPY, openedIn(5)]);
    await readAndKeep([PAYER_COPY], [PAYER, PAYER_COPY], knownPayer, async (g) => {
      if (g === PAYER) store.set("lumenia.network", "public"); // the first answer comes after the switch
      return sameLedger.get(g)!;
    });
    ok("  ...and no pair and no copy is kept from it, on either network", keptDisputes().length === 0 && store.get(DISPUTES_KEY("testnet")) === undefined && keptCopies().length === 0);
    store.delete("lumenia.network");
    ok("each key names its network", OPENINGS_KEY("public") === "lumenia.openings.public" && DISPUTES_KEY() === "lumenia.disputes.testnet" && COPIES_KEY() === "lumenia.copies.testnet");

    store.clear();
    const tie = ages([PAYER, openedIn(5)], [PAYER_COPY, openedIn(5)]);
    ok("a pair the ledger cannot order is kept once", keepUndecided([PAYER_COPY], [paid(PAYER, "Ayse")], tie) === 1 && JSON.stringify(keptDisputes()) === JSON.stringify([[PAYER_COPY, PAYER]]));
    ok("  ...and never twice, whichever way round it comes again", keepUndecided([PAYER], [paid(PAYER_COPY, "Ayse")], tie) === 0 && keepUndecided([PAYER_COPY], [paid(PAYER, "Ayse")], tie) === 0 && keptDisputes().length === 1);
    ok("  ...each of its accounts names the other, by the account inside an M too", disputedWith(PAYER).join() === PAYER_COPY && disputedWith(mux(PAYER_COPY, "2")).join() === PAYER && disputedWith(SPONSOR).length === 0);
    ok("a decision the ledger can make keeps nothing, nor does a read that failed", keepUndecided([PAYER_COPY], [paid(PAYER, "Ayse")], ages([PAYER, null], [PAYER_COPY, openedIn(5)])) === 0 && keepUndecided([SPONSOR], [paid(PAYER, "Ayse")], OPENED) === 0);
    ok("every account of a list is asked (/contacts)", keepUndecided([TEST_A, TEST_A_COPY], [paid(TEST_A, "A"), paid(TEST_A_COPY, "A")], ages([TEST_A, openedIn(8)], [TEST_A_COPY, openedIn(8)])) === 1 && keptDisputes().length === 2);
    store.set(DISPUTES_KEY(), JSON.stringify([[PAYER, PAYER], [PAYER, 5], "x", [PAYER_COPY, PAYER, SPONSOR], [TEST_B, TEST_B_COPY]]));
    ok("a kept pair that is not one is no pair", JSON.stringify(keptDisputes()) === JSON.stringify([[TEST_B, TEST_B_COPY]]));
    store.set(DISPUTES_KEY(), "nope");
    ok("  ...and a store that is not JSON holds none", keptDisputes().length === 0);
    store.clear();
  }

  console.log("\n== the last review's scenarios, on a device: both accounts each time, and what the device kept ==");
  {
    const DEVICE = [{ address: OWNER, kind: "user" as const }];
    /** What a confirmed direct pay leaves on this phone (lib/sent-links.ts, read by lib/contacts.ts). */
    const paidHere = (...rows: [string, string][]) =>
      store.set(netKey("lumenia.sent"), JSON.stringify(Object.fromEntries(rows.map(([to, name], i) => [`p${i}`, { amount: "5.00", at: `2026-12-0${i + 1}T10:00:00.000Z`, toName: name, toAddress: to }]))));
    /** A ledger as lib/horizon.ts loadAccountOpening answers: null is a read that fails; an address it never saw is not an account and has no history. */
    const ledgerOf = (openings: ReadonlyMap<string, Opening | null>): AgeReader => async (g) => (openings.has(g) ? openings.get(g)! : { now: null, first: null });
    /** /send, before its button and again at the moment of paying (app/(app)/send/page.tsx; the screen checks below hold it to this). */
    const sendScreen = async (to: string, ledger: AgeReader): Promise<DirectGate> => {
      const known = knownAddresses(DEVICE);
      return directGate(to, known, await readAndKeep([to], directAgesNeeded(to, known), known, ledger));
    };
    /** /r, before its button (app/(app)/r/[id]/PayAskClient.tsx). */
    const askScreen = async (to: string, ledger: AgeReader): Promise<PayGate> => {
      const known = knownAddresses(DEVICE);
      return payGate(to, known, await readAndKeep([to], agesNeeded(to, known), known, ledger));
    };
    /** /contacts: every row, by its address. */
    const peopleScreen = async (ledger: AgeReader) => {
      const known = knownAddresses(DEVICE);
      const people = loadContacts();
      const addresses = people.map((c) => c.address);
      const read = await readAndKeep(addresses, [...peopleAgesNeeded(people, known), ...neverRead(addresses)], known, ledger);
      const rows = peopleRows(people, known, read, first, shortAddress);
      return new Map(people.map((c, i) => [c.address, rows[i]!]));
    };
    /** /send-out, at its review and at its send (againstKnown). */
    const sendOutScreen = async (address: string, ledger: AgeReader) => {
      const known = knownAddresses(DEVICE);
      return destinationCheck(standingOf(address, known, await readAndKeep([address], directAgesNeeded(address, known), known, ledger)), shortAddress);
    };
    /** A decision in a few words, for a failed check's detail. */
    const said = (g: DirectGate | PayGate) =>
      g.kind === "stop" ? `stop:${g.standing.kind}${g.standing.kind === "unsure" ? (g.standing.lasting ? ":lasting" : ":for-now") : ""}` : g.kind === "go" ? `go:${g.standing.kind}` : g.kind;
    const copiesOf = (g: DirectGate | PayGate) => (g.kind === "go" && g.standing.kind !== "own" ? g.standing.copies.map((c) => c.address) : []);
    const pairs = () => JSON.stringify(keptDisputes());
    const kept = () => JSON.stringify(keptCopies());

    // 1. THE COPY PAID FIRST, AND NOT OPEN WHEN IT WAS PAID (the first finding). A forged request named a copy
    // that was not open yet, this phone paid it, the payment became the copy's oldest record, and the real
    // account was refused for good while the copy stayed known.
    store.clear();
    const notYet = new Map<string, Opening | null>([[PAYER, openedIn(66_086_502)]]); // the copy: never seen by the ledger
    const s1 = await sendScreen(PAYER_COPY, ledgerOf(notYet));
    ok("1. a forged request naming a copy that is not open yet: /send makes no payment to it, it becomes a money link", s1.kind === "link", said(s1));
    ok("   ...nothing is kept of the copy, which has no opening anywhere, and no pair", !keptOpenings().has(PAYER_COPY) && pairs() === "[]");
    // Its maker names it in a claimable balance of their own, opens it later, and sends the request again.
    const named = new Map(notYet).set(PAYER_COPY, { now: 66_100_000, first: { ledger: 66_090_000, opened: false } });
    const s1b = await sendScreen(PAYER_COPY, ledgerOf(named));
    ok("   ...once open, resembling nothing on record, it is new: a copy of an account this phone does not know is not caught", s1b.kind === "go" && s1b.standing.kind === "new", said(s1b));
    ok("   ...read when paid, and dated by its sequence number, not by the record that named it first", keptOpenings().get(PAYER_COPY) === 66_100_000);
    paidHere([PAYER_COPY, "Ayse"]);
    const r1 = await sendScreen(PAYER, ledgerOf(named));
    ok("   ...then Ayse's real request: payable, with the copy named", r1.kind === "go" && r1.standing.kind === "new" && copiesOf(r1).join() === PAYER_COPY, said(r1));
    paidHere([PAYER_COPY, "Ayse"], [PAYER, "Ayse"]);
    const c1 = await askScreen(PAYER_COPY, ledgerOf(named));
    const k1 = await sendScreen(PAYER, ledgerOf(named));
    ok(
      "   ...once she is paid, the copy asked for again is refused as the newer one, and she is 'the same account this phone paid before'",
      c1.kind === "stop" && c1.standing.kind === "lookalike" && k1.kind === "go" && k1.standing.kind === "known",
      `${said(c1)} ${said(k1)}`,
    );
    const rows1 = await peopleScreen(ledgerOf(named));
    ok("   ...on /contacts the copy loses Pay again and the real account keeps it", !rows1.get(PAYER_COPY)!.payAgain && rows1.get(PAYER)!.payAgain, JSON.stringify([...rows1]));
    ok("   ...both openings kept, no pair", keptOpenings().get(PAYER) === 66_086_502 && keptOpenings().get(PAYER_COPY) === 66_100_000 && pairs() === "[]");

    // 2. THE COPY'S OPENING GONE FROM THE HISTORY (the second finding): SDF's public Horizon keeps about a year.
    store.clear();
    paidHere([PAYER_COPY, "Ayse"], [PAYER, "Ayse"]);
    const rows2 = await peopleScreen(ledgerOf(OPENED));
    ok("2. today: the copy paid first loses Pay again, the real account keeps it", !rows2.get(PAYER_COPY)!.payAgain && rows2.get(PAYER)!.payAgain, JSON.stringify([...rows2]));
    ok(
      "   ...and both openings are kept: the real one as its sequence number carries it, the closed copy's as its history shows it",
      keptOpenings().get(PAYER) === 66_086_502 && !keptOpenings().has(PAYER_COPY) && keptHistoryOpenings().get(PAYER_COPY) === 66_088_628,
    );
    const yearOn = ledgerOf(
      new Map<string, Opening | null>([
        [PAYER, { now: 66_086_502, first: null }],
        [PAYER_COPY, { now: null, first: null }],
      ]),
    );
    const r2 = await sendScreen(PAYER, yearOn);
    const c2 = await askScreen(PAYER_COPY, yearOn);
    ok(
      "   ...a year on, with neither opening in the history: the real account is still 'the same account this phone paid before', the copy still refused",
      r2.kind === "go" && r2.standing.kind === "known" && c2.kind === "stop" && c2.standing.kind === "lookalike",
      `${said(r2)} ${said(c2)}`,
    );
    const rows2b = await peopleScreen(yearOn);
    ok("   ...and /contacts still tells them apart", !rows2b.get(PAYER_COPY)!.payAgain && rows2b.get(PAYER)!.payAgain);
    ok("   ...the kept openings did not move, and no pair", keptOpenings().get(PAYER) === 66_086_502 && keptHistoryOpenings().get(PAYER_COPY) === 66_088_628 && pairs() === "[]");
    // A phone that never read the copy's opening while it was there (records from before this was kept).
    store.delete(OPENINGS_KEY());
    store.delete(HISTORY_OPENINGS_KEY());
    const r2c = await sendScreen(PAYER, yearOn);
    const c2c = await askScreen(PAYER_COPY, yearOn);
    ok(
      "   ...a phone that never kept the copy's opening cannot order them: both refused, the real account for good, and the pair kept",
      r2c.kind === "stop" && lasting(r2c.standing) && c2c.kind === "stop" && pairs() === JSON.stringify([[PAYER, PAYER_COPY]]),
      `${said(r2c)} ${said(c2c)} ${pairs()}`,
    );
    const rows2c = await peopleScreen(yearOn);
    ok("   ...and neither row keeps Pay again, nor offers a Check again that cannot help", [...rows2c.values()].every((x) => !x.payAgain && !x.retry), JSON.stringify([...rows2c]));

    // 3. A REAL ACCOUNT THAT MOVED ITS SEQUENCE NUMBER, OR WAS CLOSED AND OPENED AGAIN, after its copy was opened. What
    // its maker cannot fake is only how late it is, so an account that made itself look later is refused as the copy
    // would be: the limit the README states. This app never moves a sequence number, and the money link is the way out.
    for (const [what, reading] of [
      ["moved its sequence number forward", openedIn(70_000_000)],
      ["was closed and opened again", { now: 66_300_000, first: { ledger: 66_086_502, opened: true } } as Opening],
    ] as const) {
      store.clear();
      paidHere([PAYER_COPY, "Ayse"]);
      const ledger = ledgerOf(new Map<string, Opening | null>([[PAYER, reading], [PAYER_COPY, closedAfter(66_088_628)]]));
      const r = await sendScreen(PAYER, ledger);
      const words = r.kind === "stop" ? refusalWords(r.standing, first, "Ayse").lines : [];
      ok(
        `3. the real account ${what}, its copy paid first here: refused as the newer one, with the money link as the way out`,
        r.kind === "stop" && r.standing.kind === "lookalike" && words.includes(copy.lookalike.payByLink("Ayse")),
        said(r),
      );
      ok("   ...and nothing is kept of it that would date it later: its sequence number now", keptOpenings().get(PAYER) === reading.now && pairs() === "[]");
      paidHere([PAYER_COPY, "Ayse"], [PAYER, "Ayse"]);
      const c = await askScreen(PAYER_COPY, ledger);
      const rAgain = await askScreen(PAYER, ledger);
      ok(
        "   ...with both on record the two readings disagree, and both are refused",
        c.kind === "stop" && c.standing.kind === "lookalike" && rAgain.kind === "stop",
        `${said(c)} ${said(rAgain)}`,
      );
    }
    // The mirror: the real account on record was closed and opened again in 63,000,000, first opened in 50,000,000.
    // A phone that saw it before it was closed keeps that opening, and a copy opened in between is the newer one.
    store.clear();
    await sendScreen(PAYER, ledgerOf(new Map([[PAYER, openedIn(50_000_000)]])));
    paidHere([PAYER, "Ayse"]);
    const today3 = ledgerOf(new Map<string, Opening | null>([[PAYER, { now: 63_000_000, first: { ledger: 50_000_000, opened: true } }], [PAYER_COPY, openedIn(56_000_000)]]));
    const c3 = await sendScreen(PAYER_COPY, today3);
    const r3 = await sendScreen(PAYER, today3);
    ok(
      "3. the real account on record was closed and opened again, and this phone saw it before: a copy opened in between is refused, the real one stays known",
      keptOpenings().get(PAYER) === 50_000_000 && c3.kind === "stop" && c3.standing.kind === "lookalike" && r3.kind === "go" && r3.standing.kind === "known",
      `${said(c3)} ${said(r3)}`,
    );
    // A phone that first saw it after it was opened again dates it from then: the limit the README states.
    store.clear();
    paidHere([PAYER, "Ayse"]);
    const c3b = await sendScreen(PAYER_COPY, today3);
    ok(
      "   ...a phone that first sees it after it was opened again takes a copy opened in between for the older one (the limit the README states)",
      c3b.kind === "go" && copiesOf(c3b).join() === PAYER,
      said(c3b),
    );

    // 7. A KEY OPENED LONG AGO, CLOSED, AND OPENED AGAIN FOR THE REQUEST (the first finding of the review after). Whoever
    // holds many keys can open and close each once, long before the real account, for the price of two fees. Its history
    // then makes it older than the real account, so the account asked about never counts by its history.
    const staged: Opening = { now: 66_200_000, first: { ledger: 65_000_000, opened: true } };
    for (const [what, key] of [["shares the first and last four characters", PAYER_COPY], ["ends like it and shares nothing else", made(PAYER, OWNER, 1, 4)]] as const) {
      store.clear();
      paidHere([PAYER, "Ayse"]);
      const ledger7 = ledgerOf(new Map<string, Opening | null>([[PAYER, openedIn(66_086_502)], [key, staged]]));
      const s7 = await sendScreen(key, ledger7);
      const a7 = await askScreen(key, ledger7);
      ok(`7. a key opened long before the real account, closed, and opened again: it ${what}, and /send and /r refuse it as the newer one`, s7.kind === "stop" && s7.standing.kind === "lookalike" && a7.kind === "stop" && a7.standing.kind === "lookalike", `${said(s7)} ${said(a7)}`);
      store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: PAYER, memo: "1", memoKind: "text", at: "2026-12-10T10:00:00.000Z" }));
      const o7 = await sendOutScreen(key, ledger7);
      ok("   ...and /send-out too, with nothing said about the real address", o7.refusal !== null && o7.warning === null && savedHeldBack(readSavedDestination()) === null, JSON.stringify(o7));
      const r7 = await sendScreen(PAYER, ledger7);
      ok("   ...the real account stays 'the same account this phone paid before', and nothing is kept against it", r7.kind === "go" && r7.standing.kind === "known" && copiesOf(r7).length === 0 && pairs() === "[]", said(r7));
      ok("   ...what this phone keeps of the key is the opening it saw, never its first one", keptOpenings().get(key) === 66_200_000 && !keptHistoryOpenings().has(key));
    }
    // The same key named first, when nothing on record resembles it: it is paid as new, and dated by the opening it had then.
    store.clear();
    const ledger7b = ledgerOf(new Map<string, Opening | null>([[PAYER, openedIn(66_086_502)], [PAYER_COPY, staged]]));
    const s7b = await sendScreen(PAYER_COPY, ledger7b);
    paidHere([PAYER_COPY, "Ayse"]);
    const r7b = await sendScreen(PAYER, ledger7b);
    ok(
      "7. such a key paid before the real account was ever asked for: the real account may be paid all the same, and the key is named",
      s7b.kind === "go" && r7b.kind === "go" && copiesOf(r7b).join() === PAYER_COPY,
      `${said(s7b)} ${said(r7b)}`,
    );

    // 4. TWO ACCOUNTS OPENED IN THE SAME LEDGER: the ledger cannot order them, and undecided means both.
    store.clear();
    paidHere([PAYER, "Ayse"]);
    const same = new Map<string, Opening | null>([[PAYER, openedIn(66_088_627)], [PAYER_COPY, openedIn(66_088_627)]]);
    const c4 = await askScreen(PAYER_COPY, ledgerOf(same));
    ok("4. a lookalike opened in the same ledger as the account on record: refused for good", c4.kind === "stop" && lasting(c4.standing), said(c4));
    ok("   ...and the pair is kept", pairs() === JSON.stringify([[PAYER_COPY, PAYER]]));
    const r4 = await sendScreen(PAYER, ledgerOf(same));
    ok("   ...so the account on record is refused too, never again 'the same account this phone paid before'", r4.kind === "stop" && r4.standing.kind === "disputed", said(r4));
    const rows4 = await peopleScreen(ledgerOf(same));
    ok(
      "   ...it loses Pay again on /contacts, says why, and offers no Check again",
      !rows4.get(PAYER)!.payAgain && !rows4.get(PAYER)!.retry && rows4.get(PAYER)!.flag === copy.lookalike.listedDisputed,
      JSON.stringify([...rows4]),
    );
    const c4b = await askScreen(PAYER_COPY, ledgerOf(new Map(same).set(PAYER_COPY, openedIn(66_000_000))));
    ok("   ...kept for good: a later reading that would favour the lookalike does not make it payable", c4b.kind === "stop", said(c4b));
    ok("   ...both openings kept, the earliest of each", keptOpenings().get(PAYER) === 66_088_627 && keptOpenings().get(PAYER_COPY) === 66_000_000);
    // The same with the copy paid as well: both rows refused, and the pair is kept from the list.
    store.clear();
    paidHere([PAYER_COPY, "Ayse"], [PAYER, "Ayse"]);
    const rows4b = await peopleScreen(ledgerOf(same));
    ok("   ...two rows opened in the same ledger: neither keeps Pay again, and the pair is kept", [...rows4b.values()].every((x) => !x.payAgain && !x.retry) && keptDisputes().length === 1, JSON.stringify([...rows4b]));

    // 5. A READ THAT FAILS: refused for now, with Check again, and nothing kept for it.
    store.clear();
    paidHere([PAYER, "Ayse"]);
    const down = new Map<string, Opening | null>([[PAYER, openedIn(66_086_502)], [PAYER_COPY, null]]);
    const c5 = await askScreen(PAYER_COPY, ledgerOf(down));
    ok("5. the lookalike's opening could not be read: refused for now, with Check again", c5.kind === "stop" && forNow(c5.standing) && asksAgain(c5.standing), said(c5));
    ok("   ...nothing kept for it, and no pair; the account on record's opening, read, is kept", !keptOpenings().has(PAYER_COPY) && pairs() === "[]" && keptOpenings().get(PAYER) === 66_086_502);
    const r5 = await sendScreen(PAYER, ledgerOf(down));
    ok("   ...the account on record stays 'the same account this phone paid before'", r5.kind === "go" && r5.standing.kind === "known", said(r5));
    const u5 = await sendScreen(SPONSOR, ledgerOf(new Map([[SPONSOR, null]])));
    ok(
      "   ...an account that resembles nothing, whose own read fails: refused for now, never paid unseen, nothing kept",
      u5.kind === "stop" && u5.standing.kind === "unchecked" && asksAgain(u5.standing) && !keptOpenings().has(SPONSOR),
      said(u5),
    );
    const c5b = await askScreen(PAYER_COPY, ledgerOf(new Map(down).set(PAYER_COPY, closedAfter(66_088_628))));
    ok("   ...asked again once the ledger answers: the copy is refused as the newer one, and the account on record is untouched", c5b.kind === "stop" && c5b.standing.kind === "lookalike" && (await sendScreen(PAYER, ledgerOf(down))).kind === "go");

    // 6. THE SAVED CASH-OUT ADDRESS FOUND TO BE A COPY (the third finding). The person cashed out once to a copy.
    store.clear();
    const savedRecord = { address: PAYER_COPY, memo: "12345", memoKind: "text", at: "2026-12-10T10:00:00.000Z", firstAt: "2026-12-02T10:00:00.000Z" };
    store.set(SAVED_DESTINATION_KEY(), JSON.stringify(savedRecord));
    const check6 = await sendOutScreen(PAYER, ledgerOf(OPENED));
    ok(
      "6. the real exchange address entered after a saved copy of it: its review opens with the warning, and the saved one is found to be the copy",
      check6.refusal === null && check6.warning === copy.lookalike.copyOnRecord(copy.lookalike.ofSaved, shortAddress(PAYER_COPY)),
      JSON.stringify(check6),
    );
    ok("   ...which this phone keeps, with the address it copies", kept() === JSON.stringify([[PAYER_COPY, PAYER]]));
    ok("   ...the saved card no longer offers it", savedHeldBack(readSavedDestination()) === "copy");
    const again6 = await sendOutScreen(PAYER_COPY, ledgerOf(OPENED));
    ok(
      "   ...entering the copy again: refused, as a copy of the address entered before",
      again6.refusal === onAddress(`${copy.lookalike.body(copy.lookalike.like(copy.lookalike.ofEntered, true), true)} ${copy.lookalike.copyAgain}`),
      again6.refusal ?? "",
    );
    const send6 = await sendScreen(PAYER_COPY, ledgerOf(OPENED));
    const ask6 = await askScreen(PAYER_COPY, ledgerOf(OPENED));
    ok("   ...and a request naming it is refused on /send and /r", send6.kind === "stop" && ask6.kind === "stop" && ask6.standing.kind === "lookalike", `${said(send6)} ${said(ask6)}`);
    const real6 = await sendScreen(PAYER, ledgerOf(OPENED));
    ok(
      "   ...while a request naming the real one goes, said as the address entered before, never as one sent to",
      real6.kind === "go" && directPayLines(real6.standing, { name: "Exchange", to: PAYER }, knownAddresses(DEVICE), first, shortAddress)[0]?.text === copy.pay.directEntered,
      said(real6),
    );
    // The same saved address, and an address the ledger cannot order against it.
    store.clear();
    store.set(SAVED_DESTINATION_KEY(), JSON.stringify(savedRecord));
    const tie6 = ledgerOf(new Map([[PAYER, openedIn(9)], [PAYER_COPY, openedIn(9)]]));
    const t6 = await sendOutScreen(PAYER, tie6);
    ok(
      "   ...an entered address the ledger cannot order against the saved one: refused, the pair kept, the saved one held back too",
      t6.refusal === onAddress(`${copy.lookalike.lastingWhy(copy.lookalike.like(copy.lookalike.ofSaved, true))} ${copy.lookalike.forgetSaved}`) && t6.forget && pairs() === JSON.stringify([[PAYER, PAYER_COPY]]) && savedHeldBack(readSavedDestination()) === "disputed",
      t6.refusal ?? "",
    );
    const t6b = await sendOutScreen(PAYER_COPY, tie6);
    ok(
      "   ...and entering the saved one itself is refused then, for good: another deposit address is the only way on",
      t6b.refusal === onAddress(`${copy.lookalike.disputedWhy(copy.lookalike.ofSaved)} ${copy.lookalike.otherAddress}`) && !t6b.forget,
      t6b.refusal ?? "",
    );

    // 10. THE SAVED ADDRESS OF A CASH-OUT MADE BEFORE THIS PHONE READ WHAT IT SENDS TO (the fourth and sixth findings
    // of the review after). It was a copy: its maker named it in a claimable balance before opening it, and closed it
    // after, so nothing dates it now, and the real exchange address entered after it cannot be told from it.
    store.clear();
    store.set(SAVED_DESTINATION_KEY(), JSON.stringify(savedRecord));
    const dated = new Map<string, Opening | null>([[PAYER, openedIn(66_086_502)], [PAYER_COPY, { now: null, first: { ledger: 60_000_000, opened: false } }]]);
    const e10 = await sendOutScreen(PAYER, ledgerOf(dated));
    ok(
      "10. the saved address nothing dates, and the real one entered: refused for good, and told to forget the saved one if this one came from the exchange's page",
      e10.refusal !== null && e10.forget && e10.refusal.endsWith(copy.lookalike.forgetSaved),
      e10.refusal ?? "",
    );
    // "Forget the saved address" (forgetSaved): the saved record goes, and what was found stays, on that one alone.
    ok("   ...forgetting it holds it back alone", forgetInPairs(PAYER_COPY) === 1 && pairs() === JSON.stringify([[PAYER, PAYER_COPY, PAYER_COPY]]));
    store.delete(SAVED_DESTINATION_KEY());
    const e10b = await sendOutScreen(PAYER, ledgerOf(dated));
    ok("   ...the real address goes on to the ledger's checks", e10b.refusal === null && e10b.warning === null, e10b.refusal ?? "");
    const c10 = await sendOutScreen(PAYER_COPY, ledgerOf(dated));
    const c10b = await sendScreen(PAYER_COPY, ledgerOf(new Map(dated).set(PAYER_COPY, openedIn(66_200_000))));
    ok(
      "   ...the forgotten one stays refused, entered again or named in a request, though it is open again",
      c10.refusal === onAddress(`${copy.lookalike.disputedHeldWhy} ${copy.lookalike.otherAddress}`) && c10b.kind === "stop" && c10b.standing.kind === "disputed",
      `${c10.refusal} ${said(c10b)}`,
    );
    // The cash-out to the real address lands and is saved: no kept pair holds it back.
    store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: PAYER, memo: "1", memoKind: "text", at: "2026-12-21T10:00:00.000Z", firstAt: "2026-12-21T10:00:00.000Z" }));
    const e10c = await sendOutScreen(PAYER, ledgerOf(dated));
    ok("   ...and once a cash-out to it is saved, it is offered again and never refused", savedHeldBack(readSavedDestination()) === null && e10c.refusal === null, e10c.refusal ?? "");

    // 11. THE SAME CASH-OUT MADE NOW: the address is read before every payment, and its opening kept.
    store.clear();
    const openThen = new Map<string, Opening | null>([[PAYER, openedIn(66_086_502)], [PAYER_COPY, openedIn(66_088_628)]]);
    const o11 = await sendOutScreen(PAYER_COPY, ledgerOf(openThen));
    ok("11. a cash-out to an address that resembles nothing: nothing is refused, and its opening is kept", o11.refusal === null && keptOpenings().get(PAYER_COPY) === 66_088_628);
    store.set(SAVED_DESTINATION_KEY(), JSON.stringify(savedRecord));
    const e11 = await sendOutScreen(PAYER, ledgerOf(dated));
    ok(
      "   ...closed since, with an earlier record naming it: the real address entered goes on, and the saved one is found to be the copy",
      e11.refusal === null && e11.warning === copy.lookalike.copyOnRecord(copy.lookalike.ofSaved, shortAddress(PAYER_COPY)) && savedHeldBack(readSavedDestination()) === "copy",
      JSON.stringify(e11),
    );
    // "Forget it" on the saved card: the copy stays a copy, entered again or named in a request.
    ok("   ...forgetting it on the saved card changes no pair", forgetInPairs(PAYER_COPY) === 0);
    store.delete(SAVED_DESTINATION_KEY());
    const c11 = await sendOutScreen(PAYER_COPY, ledgerOf(openThen));
    const c11b = await askScreen(PAYER_COPY, ledgerOf(openThen));
    ok(
      "   ...and the copy entered again, or named in a request, is refused all the same",
      c11.refusal === onAddress(`${copy.lookalike.copiedHeldWhy(copy.lookalike.like(copy.lookalike.ofHeld, true))} ${copy.lookalike.copyAgain}`) && c11b.kind === "stop" && c11b.standing.kind === "copied",
      `${c11.refusal} ${said(c11b)}`,
    );
    const e11b = await sendOutScreen(PAYER, ledgerOf(openThen));
    ok("   ...while the real address still goes on, with nothing left to say about it", e11b.refusal === null && e11b.warning === null);

    // 12. EACH RECORD READ ONCE (/contacts, /send-out): records from before this phone read what it pays.
    store.clear();
    paidHere([PAYER, "Ayse"], [PAYER_COPY, "Can"], [SPONSOR, "Mehmet"]);
    const askedOnce: string[] = [];
    const counting = (openings: ReadonlyMap<string, Opening | null>): AgeReader => async (g) => (askedOnce.push(g), ledgerOf(openings)(g));
    const today12 = new Map<string, Opening | null>([[PAYER, openedIn(66_086_502)], [PAYER_COPY, closedAfter(66_088_628)], [SPONSOR, openedIn(57_000_000)]]);
    await peopleScreen(counting(today12));
    ok("12. /contacts reads every row once, also the ones that resemble nothing", [...new Set(askedOnce)].sort().join() === [PAYER, PAYER_COPY, SPONSOR].sort().join(), askedOnce.join());
    ok("   ...and keeps an open one's sequence number and a closed one's opening in its history", keptOpenings().get(SPONSOR) === 57_000_000 && keptHistoryOpenings().get(PAYER_COPY) === 66_088_628);
    askedOnce.length = 0;
    await peopleScreen(counting(today12));
    ok("   ...after that, only the rows that resemble another are asked about", askedOnce.sort().join() === [PAYER, PAYER_COPY].sort().join(), askedOnce.join());
    const many = Array.from({ length: 25 }, (_, i) => made(OWNER, SPONSOR, 2 + (i % 3), 0).slice(0, 55) + "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[i]!);
    ok("   ...a long list is read a few at a time, over the next visits", neverRead(many).length === 20 && neverRead(many, 100).length === new Set(many).size);
    askedOnce.length = 0;
    await keepOpeningsOf([PAYER, SIGNER_C], counting(new Map([[SIGNER_C, openedIn(5)]])));
    ok("   ...and /send-out reads its saved address once, when it was never read", askedOnce.join() === SIGNER_C && keptOpenings().get(SIGNER_C) === 5 && neverRead([SIGNER_C, OWNER]).join() === OWNER);

    // 8. A COPY PAID FIRST, FOUND BY THE REAL ACCOUNT'S REQUEST, WHICH IS THEN NEVER PAID (the second finding of the
    // review after). The person leaves, pays with a money link, or takes the payment back: what was found stays found.
    store.clear();
    const whileOpen = ledgerOf(new Map<string, Opening | null>([[PAYER, openedIn(66_086_502)], [PAYER_COPY, openedIn(66_088_628)]]));
    ok("8. a forged request naming a copy of an account this phone never paid: paid as new", (await sendScreen(PAYER_COPY, whileOpen)).kind === "go");
    paidHere([PAYER_COPY, "Ayse"]);
    const r8 = await sendScreen(PAYER, ledgerOf(OPENED));
    ok(
      "   ...then the real account's request: payable, the copy named, and kept as a copy of it",
      r8.kind === "go" && r8.standing.kind === "new" && copiesOf(r8).join() === PAYER_COPY && kept() === JSON.stringify([[PAYER_COPY, PAYER]]),
      `${said(r8)} ${kept()}`,
    );
    const c8 = await sendScreen(PAYER_COPY, whileOpen);
    const a8 = await askScreen(PAYER_COPY, whileOpen);
    ok(
      "   ...so the copy asked for again is refused on /send and /r, though the real account was never paid, and never 'the same account this phone paid before'",
      c8.kind === "stop" && c8.standing.kind === "copied" && a8.kind === "stop" && refusalWords(c8.standing, first).lines[0] === copy.lookalike.copiedWhy(copy.lookalike.ofPaid("Ayse"), copy.lookalike.like(copy.lookalike.ofHeld, true)),
      `${said(c8)} ${said(a8)}`,
    );
    const rows8 = await peopleScreen(whileOpen);
    ok(
      "   ...its row on /contacts has no Pay again, says it may be a copy, and offers no Check again",
      !rows8.get(PAYER_COPY)!.payAgain && !rows8.get(PAYER_COPY)!.retry && rows8.get(PAYER_COPY)!.flag === copy.lookalike.listedCopied(copy.lookalike.like(copy.lookalike.ofHeld, true)),
      JSON.stringify([...rows8]),
    );
    const s8 = await sendOutScreen(PAYER_COPY, whileOpen);
    ok("   ...and /send-out refuses it too, with where the real address comes from", s8.refusal === onAddress(`${copy.lookalike.copiedWhy(copy.lookalike.ofPaid("Ayse"), copy.lookalike.like(copy.lookalike.ofHeld, true))} ${copy.lookalike.copyAgain}`), s8.refusal ?? "");
    const again8 = await sendScreen(PAYER, whileOpen);
    ok("   ...the real account asked for again is still payable as new, with the copy named", again8.kind === "go" && again8.standing.kind === "new" && copiesOf(again8).join() === PAYER_COPY, said(again8));
    // The payment to the copy came back: it is on no record any more, and is held back all the same.
    store.set(netKey("lumenia.sent"), JSON.stringify({ p0: { amount: "5.00", at: "2026-12-01T10:00:00.000Z", toName: "Ayse", toAddress: PAYER_COPY, tookBackUsd: "5.00" } }));
    const back8 = await sendScreen(PAYER_COPY, whileOpen);
    ok(
      "   ...a payment to the copy taken back leaves it on no record, and it is refused all the same, without being called an account this phone paid",
      back8.kind === "stop" && back8.standing.kind === "copied" && refusalWords(back8.standing, first).lines[0] === copy.lookalike.copiedHeldWhy(copy.lookalike.like(copy.lookalike.ofHeld, true)),
      said(back8),
    );

    // 9. A PAIR THIS PHONE COULD NOT ORDER, WITH THE PAYMENT TO THE ONE ON RECORD TAKEN BACK (the third finding).
    store.clear();
    paidHere([PAYER, "Ayse"]);
    const tie9 = ledgerOf(new Map([[PAYER, openedIn(9)], [PAYER_COPY, openedIn(9)]]));
    await askScreen(PAYER_COPY, tie9);
    store.set(netKey("lumenia.sent"), JSON.stringify({ p0: { amount: "5.00", at: "2026-12-01T10:00:00.000Z", toName: "Ayse", toAddress: PAYER, tookBackUsd: "5.00" } }));
    const r9 = await sendScreen(PAYER, tie9);
    const c9 = await sendScreen(PAYER_COPY, tie9);
    ok(
      "9. a pair kept while one of the two was on record, then on no record: both are refused all the same, for good",
      r9.kind === "stop" && r9.standing.kind === "disputed" && c9.kind === "stop" && c9.standing.kind === "disputed" && !asksAgain(c9.standing),
      `${said(r9)} ${said(c9)}`,
    );
    store.clear();
  }

  console.log("\n== what the screens say ==");
  {
    const lines = (standing: Standing, name: string, to: string, knownHere: KnownAddress[]) => directPayLines(standing as Cleared, { name, to }, knownHere, first, shortAddress);
    const ownLines = lines(standingOf(TEST_A, [own(TEST_A)]), "Me", TEST_A, [own(TEST_A)]);
    ok("/send, another account of this phone's: said so", ownLines.length === 1 && ownLines[0]!.text === "Goes straight to another account of yours on this phone." && ownLines[0]!.tone === "soft");
    const knownLines = lines(standingOf(PAYER, [real]), "Ayse", PAYER, [real]);
    ok(
      "/send, the account this phone paid as the same person: one grey line, from this phone's records",
      knownLines.length === 1 && knownLines[0]!.id === "direct-note" && knownLines[0]!.tone === "soft" && knownLines[0]!.text === "Goes straight to the same account this phone paid before as Ayse.",
      JSON.stringify(knownLines),
    );
    const bob = paid(TEST_B, "Bob");
    const alice = paid(TEST_A, "Alice");
    const asOther = lines(standingOf(TEST_B, [bob, alice]), "Alice", TEST_B, [bob, alice]);
    ok(
      "/send, a known account asked for under another name: the red line, not the grey one",
      asOther[0]?.tone === "danger" && asOther[0]?.text === "This phone paid this account before as Bob, not as Alice. Check with Alice first.",
      JSON.stringify(asOther),
    );
    ok(
      "  ...and the same-name check runs for a known account too",
      asOther[1]?.id === "direct-namesake" && asOther[1]?.text === "This phone paid someone called Alice before, at a different account. Check with Alice before you pay this one.",
    );
    const yilmaz = paid(TEST_A, "Ayse Yilmaz");
    const demir = paid(TEST_B, "Ayse Demir");
    const twoAyse = lines(standingOf(TEST_A, [yilmaz, demir]), "Ayse Yilmaz", TEST_A, [yilmaz, demir]);
    ok(
      "/send, the account paid as Ayse when this phone paid another Ayse too: the two told apart in grey, no alarm on a repeat payment",
      twoAyse.length === 2 &&
        twoAyse[0]!.tone === "soft" &&
        twoAyse[1]!.id === "direct-namesake" &&
        twoAyse[1]!.tone === "soft" &&
        twoAyse[1]!.text === `This phone also paid another account as Ayse (${shortAddress(TEST_B)}). This one is ${shortAddress(TEST_A)}.`,
      JSON.stringify(twoAyse),
    );
    const otherName = lines(standingOf(TEST_A, [yilmaz, demir, paid(PAYER, "Mehmet")]), "Mehmet", TEST_A, [yilmaz, demir, paid(PAYER, "Mehmet")]);
    ok("  ...but the same account asked for under another person's name keeps both red lines", otherName.every((x) => x.tone === "danger") && otherName.length === 2, JSON.stringify(otherName));
    const fresh = lines(standingOf(SPONSOR, [real]), "Mehmet Kaya", SPONSOR, [real]);
    ok(
      "/send, an account this phone never paid: the account in the request, by its 6 and 6 characters",
      fresh.length === 1 &&
        fresh[0]!.text === "Goes straight to the account in this request (GBLBAK...PDYZZ2). This phone has not paid it before. If you were not expecting this, check with Mehmet first.",
      JSON.stringify(fresh),
    );
    ok("  ...and it is never called the person's account: the name is whatever the link says", !fresh[0]!.text.includes("Mehmet's"));
    const namesake = lines(standingOf(OWNER, [real]), "Ayse", OWNER, [real]);
    ok("/send, a new account under the name of a person this phone paid elsewhere: the red same-name line", namesake.map((x) => x.id).join() === "direct-note,direct-namesake" && namesake[1]!.tone === "danger");
    const copied = lines(standingOf(PAYER, [copyPaidFirst], OPENED), "Ayse", PAYER, [copyPaidFirst]);
    ok(
      "/send, the real account when this phone paid its copy before: payable, and the copy is named",
      copied.map((x) => x.id).join() === "direct-note,direct-copy" &&
        copied[1]!.tone === "danger" &&
        copied[1]!.text ===
          `Careful: the account this phone paid before as Ayse (${shortAddress(PAYER_COPY)}) starts and ends like this account, but it was opened later. It may be a copy made to take your money. Do not use it again.`,
      JSON.stringify(copied),
    );
    const toSaved = lines(standingOf(SPONSOR, [saved(SPONSOR)]), "Exchange", SPONSOR, [saved(SPONSOR)]);
    ok("/send, the address this phone sent money out to: said so, with no name it was never paid under", toSaved.length === 1 && toSaved[0]!.text === copy.pay.directSaved);

    const stop = (s: Standing) => s as Refusal;
    const refused = refusalWords(stop(standingOf(PAYER_COPY, [real], OPENED)), first, "Ayse");
    ok(
      "the refusal says what is wrong and why: a different account, newer than the one this phone paid",
      refused.title === "This account only looks like one you know" &&
        refused.lines[0] ===
          "It starts and ends like the account this phone paid before as Ayse, but it is a different account, and a newer one. Copying the first and last characters of a real account is a known way to steal money, so this phone will not send to it.",
      JSON.stringify(refused),
    );
    ok("  ...and a way forward a copy cannot use: a money link", refused.lines.at(-2) === "You can still pay Ayse with a money link: a link needs no account address.");
    ok(
      "  ...sent in a chat the person already has, never back to whoever wrote the request",
      refused.lines.at(-1) === "Send the link to Ayse yourself, in a chat you already use with them. Whoever chose this account may not be Ayse.",
    );
    ok("  ...and the link answers no request: the amount, and not the request's id or name", payByLinkHref("0.20") === "/send?a=0.20");
    ok(
      "  ...and /send taking that way on the same screen drops the account, the request's id and its name, and keeps the rest",
      withoutRequest(`?a=0.20&req=abcd&reqName=Ayse&to=${PAYER_COPY}&seeded=1`) === "a=0.20&seeded=1" && withoutRequest("") === "",
    );
    ok("  ...never 'ask them for a new request', which names the same account again", !JSON.stringify(refused).includes("new request"));
    const oneEnd = made(PAYER, OWNER, 1, 4);
    const tailWords = refusalWords(stop(standingOf(oneEnd, [real], ages([PAYER, openedIn(5)], [oneEnd, openedIn(6)]))), first);
    ok("a copy alike at one end only is said to be made to look like it, not to start and end like it", tailWords.lines[0]!.startsWith("It looks like the account this phone paid before as Ayse, but it is a different account"), JSON.stringify(tailWords));
    const muxWords = destinationRefusal(standingOf(mux(PAYER_COPY, "77"), [saved(PAYER)], OPENED)) ?? "";
    ok("  ...and so is an address that holds a copy inside it", muxWords.startsWith("This address looks like the address this phone sent money out to before,"), muxWords);
    ok("  ...and the trick it names is the one used: never 'the first and last characters' for a one-end match",
      tailWords.lines[0]!.includes("Making an account look like a real one is a known way to steal money") && !tailWords.lines[0]!.includes("first and last characters"), tailWords.lines[0]);
    ok("  ...nor for an address that holds a copy inside it", muxWords.includes("Making an account look like a real one") && !muxWords.includes("first and last characters"), muxWords);
    const unsure = refusalWords(stop(standingOf(PAYER_COPY, [real], ages([PAYER, null], [PAYER_COPY, null]))), first, "Ayse");
    ok(
      "the refusal while an opening could not be read: what could not be done, and to try again",
      unsure.title === copy.lookalike.unsureTitle &&
        unsure.lines.includes("This phone could not check this account just now, so it will not send to it yet. Try again in a minute.") &&
        unsure.lines.at(-2) === copy.lookalike.payByLink("Ayse") &&
        unsure.lines.at(-1) === copy.lookalike.linkYourself("Ayse"),
      JSON.stringify(unsure),
    );
    const cannot = refusalWords(stop(standingOf(PAYER_COPY, [real], ages([PAYER, openedIn(5)], [PAYER_COPY, openedIn(5)]))), first, "Ayse");
    ok(
      "the refusal when the ledger cannot order the two: said as lasting, with no 'try again' that cannot help",
      cannot.title === copy.lookalike.lastingTitle &&
        cannot.lines[0] === "It starts and ends like the account this phone paid before as Ayse, and this phone cannot tell which of the two was opened first, so it will not send to it." &&
        !/try again|just now/i.test(cannot.lines.join(" ")) &&
        cannot.lines.at(-2) === copy.lookalike.payByLink("Ayse"),
      JSON.stringify(cannot),
    );
    ok("a copy of its own account is named as such", refusalWords(stop(standingOf(TEST_A_COPY, [own(TEST_A)], OPENED)), first).lines[0]!.includes("your own account"));
    const disputed = refusalWords(stop(standingOf(PAYER, [{ ...real, disputedWith: [PAYER_COPY] }])), first, "Ayse");
    ok(
      "the refusal of an account on record this phone could not order against a lookalike: what it is, why, that neither is paid, and the same way forward",
      disputed.title === "Another account looks like this one" &&
        disputed.lines[0] ===
          "It is the account this phone paid before as Ayse, but another account looks like it, and this phone cannot tell which of the two was opened first. So it will not send to either of them." &&
        !/try again|just now/i.test(disputed.lines.join(" ")) &&
        disputed.lines.at(-2) === copy.lookalike.payByLink("Ayse") &&
        disputed.lines.at(-1) === copy.lookalike.linkYourself("Ayse"),
      JSON.stringify(disputed),
    );
    const unchecked = refusalWords({ kind: "unchecked" }, first, "Ayse");
    ok(
      "the refusal when /send could not see whether the account is open: what could not be done, and to try again",
      unchecked.title === "This account could not be checked yet" && unchecked.lines[0] === copy.lookalike.unsure && unchecked.lines.at(-2) === copy.lookalike.payByLink("Ayse") && unchecked.lines.at(-1) === copy.lookalike.linkYourself("Ayse"),
      JSON.stringify(unchecked),
    );
    const readFails = directGate(PAYER, [real], ages([PAYER, null]));
    ok("  ...of an account this phone paid before: the gate says whose it is", readFails.kind === "stop" && readFails.standing.kind === "unchecked" && readFails.standing.known === real, JSON.stringify(readFails));
    const paidAsThem = refusalWords({ kind: "unchecked", known: real }, first, "Ayse");
    ok(
      "  ...so the words do not doubt that it is theirs when it was paid under that very name (the last review's seventh finding)",
      paidAsThem.lines.at(-1) === "Send the link to Ayse yourself, in a chat you already use with them.",
      JSON.stringify(paidAsThem),
    );
    ok("  ...but still say so when the request names somebody else", refusalWords({ kind: "unchecked", known: real }, first, "Mehmet").lines.at(-1) === copy.lookalike.linkYourself("Mehmet"));
    const copiedPaid = refusalWords(stop(standingOf(PAYER_COPY, [{ ...copyPaidFirst, copyOf: PAYER }])), first, "Ayse");
    ok(
      "the refusal of an account this phone paid and found to be a copy: what it is, the older account it copies, and the same way forward",
      copiedPaid.title === "This account may be a copy" &&
        copiedPaid.lines[0] ===
          "It is the account this phone paid before as Ayse, but it starts and ends like another account, which was opened before it. It may be a copy made to take your money, so this phone will not send to it again." &&
        copiedPaid.lines.at(-1) === copy.lookalike.linkYourself("Ayse"),
      JSON.stringify(copiedPaid),
    );
    const heldCopied = standingOf(made(PAYER, OWNER, 1, 4), [{ address: made(PAYER, OWNER, 1, 4), kind: "held", copyOf: PAYER }]);
    ok(
      "  ...one on no record is not called an account this phone paid, nor alike at both ends when it is not",
      heldCopied.kind === "copied" && refusalWords(heldCopied, first).lines[0] === "This account looks like another account, which was opened before it. It may be a copy made to take your money, so this phone will not send to it.",
      JSON.stringify(heldCopied),
    );
    ok(
      "/send, a request naming an account that is not open: why, and that whoever wrote it may not be them",
      copy.pay.notOpen("Ayse") ===
        "The account in this request is not open, so you pay Ayse with a money link instead. Send the link to Ayse yourself, in a chat you already use with them. Whoever chose this account may not be Ayse.",
    );
    ok(
      "  ...and Pay again to an account closed since: no request, and nobody else chose it",
      copy.pay.notOpenAgain("Ayse") === "That account is not open now, so you pay Ayse with a money link instead. Send the link to Ayse yourself, in a chat you already use with them.",
    );
    const entered = { address: PAYER, kind: "saved" as const, insteadOf: PAYER_COPY };
    ok(
      "/send, the address a saved copy copies: said as entered, never as one this phone sent money to",
      lines(standingOf(PAYER, [entered]), "Exchange", PAYER, [entered])[0]?.text === "Goes straight to the exchange address you entered before." &&
        refusalWords(stop(standingOf(PAYER_COPY, [entered], OPENED)), first).lines[0]!.startsWith("It starts and ends like the exchange address you entered before, but it is a different account"),
    );

    const home = own(TEST_A);
    const like = (of: string) => copy.lookalike.like(of, true);
    ok("/send-out, one of its own accounts: paste the exchange's address", destinationRefusal(standingOf(TEST_A, [home])) === copy.lookalike.ownAccount);
    ok(
      "/send-out, a copy of the saved address: refused, and told where the real one comes from",
      destinationRefusal(standingOf(PAYER_COPY, [home, saved(PAYER)], OPENED)) === onAddress(`${copy.lookalike.body(like(copy.lookalike.ofSaved), true)} ${copy.lookalike.copyAgain}`),
    );
    ok(
      "/send-out, an opening could not be read: nothing is sent yet, and it says to try again",
      destinationRefusal(standingOf(PAYER_COPY, [home, saved(PAYER)], ages([PAYER, null], [PAYER_COPY, openedIn(1)]))) === onAddress(`${copy.lookalike.unsureWhy(like(copy.lookalike.ofSaved))} ${copy.lookalike.unsure}`),
    );
    ok(
      "/send-out, the ledger cannot order it against the saved address: refused for good, and told to forget the saved one if this one came from the exchange",
      destinationRefusal(standingOf(PAYER_COPY, [home, saved(PAYER)], ages([PAYER, openedIn(5)], [PAYER_COPY, openedIn(5)]))) ===
        onAddress(`${copy.lookalike.lastingWhy(like(copy.lookalike.ofSaved))} ${copy.lookalike.forgetSaved}`),
    );
    ok(
      "/send-out, the saved address this phone could not order against a lookalike: refused, and copying it again would not help, so another address",
      destinationRefusal(standingOf(PAYER, [home, { ...saved(PAYER), disputedWith: [PAYER_COPY] }])) === onAddress(`${copy.lookalike.disputedWhy(copy.lookalike.ofSaved)} ${copy.lookalike.otherAddress}`),
    );
    ok(
      "/send-out, an address the ledger cannot order against one this phone paid: no saved address to forget, so another address",
      destinationRefusal(standingOf(PAYER_COPY, [home, paid(PAYER, "Ayse")], ages([PAYER, openedIn(5)], [PAYER_COPY, openedIn(5)]))) === onAddress(`${copy.lookalike.lastingWhy(like(copy.lookalike.ofPaid("Ayse")))} ${copy.lookalike.otherAddress}`),
    );
    ok("/send-out, another tag on the saved exchange account: not refused", destinationRefusal(standingOf(E2, [home, saved(E1)])) === null);
    ok("/send-out, the real exchange address when the saved one is its copy: not refused", destinationRefusal(standingOf(PAYER, [home, saved(PAYER_COPY)], OPENED)) === null);
    const realAfterCopy = destinationCheck(standingOf(PAYER, [home, saved(PAYER_COPY)], OPENED), shortAddress);
    ok(
      "  ...but its review says the saved address may be a copy, and the saved address is not offered again",
      realAfterCopy.refusal === null &&
        realAfterCopy.warning ===
          `Careful: the address this phone sent money out to before (${shortAddress(PAYER_COPY)}) starts and ends like this account, but it was opened later. It may be a copy made to take your money. Do not use it again.`,
      JSON.stringify(realAfterCopy),
    );
    const paidCopy = destinationCheck(standingOf(PAYER, [home, paid(PAYER_COPY, "Ayse")], OPENED), shortAddress);
    ok("  ...a copy this phone paid is named by the name it was paid under", paidCopy.warning === copy.lookalike.copyOnRecord(copy.lookalike.ofPaid("Ayse"), shortAddress(PAYER_COPY)));
    const refusedHere = destinationCheck(standingOf(PAYER_COPY, [home, saved(PAYER)], OPENED), shortAddress);
    ok("  ...a refused address carries no warning, and names no copy", refusedHere.refusal !== null && refusedHere.warning === null && foundCopies(PAYER_COPY, [home, saved(PAYER)], OPENED).length === 0);
    const plainCheck = destinationCheck(standingOf(SPONSOR, [home, saved(PAYER)]), shortAddress);
    ok("  ...and an address that resembles nothing goes on, with nothing to say", plainCheck.refusal === null && plainCheck.warning === null);

    const pair = [
      { address: PAYER_COPY, name: "Ayse" },
      { address: PAYER, name: "Ayse" },
    ];
    const pairKnown = [home, paid(PAYER_COPY, "Ayse", "2026-12-01T10:00:00.000Z"), paid(PAYER, "Ayse", "2026-12-10T10:00:00.000Z")];
    ok("/contacts asks the ledger about the pair, and only the pair", peopleAgesNeeded(pair, pairKnown).sort().join() === [PAYER, PAYER_COPY].sort().join());
    const rows = peopleRows(pair, pairKnown, OPENED, first, shortAddress);
    ok(
      "/contacts, the copy paid first and the real account later: the copy loses Pay again, by the ledger",
      !rows[0]!.payAgain && rows[0]!.flag === copy.lookalike.listed(like(copy.lookalike.ofPaid("Ayse"))) && !rows[0]!.retry && rows[1]!.payAgain && rows[1]!.flag === null,
      JSON.stringify(rows),
    );
    ok("  ...and the one left payable says which account it is", rows[1]!.sameName === copy.lookalike.sameName(shortAddress(PAYER)));
    const unread = peopleRows(pair, pairKnown, NO_AGES, first, shortAddress);
    ok("/contacts, while the ledger has not answered: neither has Pay again yet", unread.every((x) => !x.payAgain && x.flag === null));
    const blind = peopleRows(pair, pairKnown, ages([PAYER, null], [PAYER_COPY, null]), first, shortAddress);
    ok(
      "/contacts, an opening could not be read: both lose Pay again, say why, and may ask again",
      blind.every((x) => !x.payAgain && x.retry && x.flag === copy.lookalike.listedUnsure(like(copy.lookalike.ofPaid("Ayse")))),
      JSON.stringify(blind),
    );
    const sameLedger = peopleRows(pair, pairKnown, ages([PAYER, openedIn(5)], [PAYER_COPY, openedIn(5)]), first, shortAddress);
    ok(
      "/contacts, the ledger cannot order the two: both lose Pay again for good, with no way to ask again that cannot help",
      sameLedger.every((x) => !x.payAgain && !x.retry && x.flag === copy.lookalike.listedLasting(like(copy.lookalike.ofPaid("Ayse")))),
      JSON.stringify(sameLedger),
    );
    const kept = peopleRows([{ address: PAYER, name: "Ayse" }], [home, { ...paid(PAYER, "Ayse"), disputedWith: [PAYER_COPY] }], NO_AGES, first, shortAddress);
    ok(
      "/contacts, a row this phone once could not order against a lookalike: no Pay again, no Check again, and why",
      !kept[0]!.payAgain && !kept[0]!.retry && kept[0]!.flag === "Another account looks like this one, and this phone cannot tell which of the two was opened first.",
      JSON.stringify(kept),
    );
    const ownCopy = peopleRows([{ address: TEST_A_COPY, name: "Me" }], [own(TEST_A), paid(TEST_A_COPY, "Me")], OPENED, first, shortAddress);
    ok("/contacts, a row that copies this phone's own account says so, not 'an older one in this list'", ownCopy[0]!.flag === copy.lookalike.listed(like(copy.lookalike.ofOwn)) && !ownCopy[0]!.payAgain);
    const plain = [
      { address: SPONSOR, name: "Mehmet" },
      { address: ISSUER, name: "Kim" },
    ];
    const plainKnown = [home, paid(SPONSOR, "Mehmet"), paid(ISSUER, "Kim")];
    ok(
      "/contacts, unrelated rows: Pay again on each, and nothing to ask the ledger",
      peopleAgesNeeded(plain, plainKnown).length === 0 && peopleRows(plain, plainKnown, NO_AGES, first, shortAddress).every((x) => x.payAgain && !x.flag && !x.sameName),
    );
  }

  console.log("\n== the screens call those decisions ==");
  const app = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "(app)");
  const read = (...p: string[]) => readFileSync(join(app, ...p), "utf8");
  const send = read("send", "page.tsx");
  const ask = read("r", "[id]", "PayAskClient.tsx");
  const out = read("send-out", "page.tsx");
  const list = read("contacts", "page.tsx");
  ok("/send-out, another address in the field: the last refusal and its forget button go with the address they were about",
    /setRaw\(next\);[\s\S]{0,260}if \(next !== raw\) \{\s*setError\(""\);\s*setForgetOffered\(false\);/.test(out));
  ok("/contacts, while the ledger is asked: a row says so instead of nothing", list.includes("row.checking") && list.includes("copy.lookalike.checkingAccount"));
  const panel = readFileSync(join(app, "..", "..", "components", "brand", "LookalikeStop.tsx"), "utf8");
  /** Each mark appears, in this order. */
  const order = (text: string, ...marks: string[]) => {
    let at = -1;
    for (const mark of marks) {
      at = text.indexOf(mark, at + 1);
      if (at < 0) return false;
    }
    return true;
  };
  /**
   * The statement as written, whatever its line breaks and indentation. These checks hold the GUARD
   * itself (the condition, what it is given, and what it does), so a gate switched off, fed an empty
   * list or turned into a no-op fails here, and not only in the local browser test. What each gate
   * decides is tested above, on the functions themselves.
   */
  const has = (text: string, snippet: string) =>
    new RegExp(
      snippet
        .trim()
        .split(/\s+/)
        .map((piece) => piece.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
        .join("\\s*"),
    ).test(text);

  ok("/send no longer names an account by its last four characters", !/request\.to\.slice\(-4\)/.test(send) && !send.includes("directNote"));
  ok(
    "/send reads what this phone knows from its own records once the wallet answers, asks the ledger about the account in the request (always), and keeps what that decides for good",
    has(send, `useEffect(() => { if (status !== "ready") return; setKnown(knownAddresses(accounts)); }, [status, accounts]);`) &&
      has(send, `const to = request?.to; if (!to || !known) return; let alive = true;`) &&
      has(send, `void readAndKeep([to], directAgesNeeded(to, known), known).then((read) => { if (!alive) return; setAges((had) => mergeAges(had, read)); setRetrying(false); }); return () => { alive = false; }; }, [request?.to, known, agesAsked]);`),
  );
  ok(
    "/send draws the refusal in place of the form when the direct gate stops, and its notes only for a gate that lets the payment go",
    has(send, `const gate = request?.to ? directGate(request.to, known, ages) : null; if (request && gate?.kind === "stop") { return ( <LookalikeStop standing={gate.standing}`) &&
      has(send, `const lines = request?.to && gate?.kind === "go" ? directPayLines(gate.standing, { name: request.name, to: request.to }, known ?? [], shortName, shortAddress) : [];`) &&
      order(send, 'if (request && gate?.kind === "stop") {', "<LookalikeStop", "data-testid={line.id}"),
  );
  ok(
    "/send holds its pay button while the gate waits, and while a request naming an account that is not open turns into a money link",
    has(send, `loading={busy || (paying && (balance === null || gate?.kind === "wait" || gate?.kind === "link"))}`),
  );
  ok(
    "/send asks again at the moment of paying, keeps what that decides for good, turns an account that is not open into a money link, and a refusal becomes the screen's state, before anything is signed",
    has(send, `const directTo = request?.to;`) &&
      has(
        send,
        `if (directTo) { const fresh = knownAddresses(accounts); const freshAges = mergeAges(ages, await readAndKeep([directTo], directAgesNeeded(directTo, fresh), fresh)); const now = directGate(directTo, fresh, freshAges); if (now.kind === "link") { dropRequestFromAddress(); setNotOpen({ name: request!.name, asked: request!.nonce !== "" }); setRequest(null); return; } if (now.kind !== "go") { setKnown(fresh); setAges(freshAges); return; } }`,
      ) &&
      order(send, "async function sendOnce() {", "const directTo = request?.to;", "if (directTo) {", "signer = await getSigner();", "await payToAddress(", "to: directTo,"),
  );
  ok(
    "/send turns a request naming an account that is not open into a money link that answers no request, and says why in one line",
    has(send, `useEffect(() => { if (!request?.to || directGate(request.to, known, ages).kind !== "link") return; dropRequestFromAddress(); setNotOpen({ name: request.name, asked: request.nonce !== "" }); setRequest(null); }, [request, known, ages]);`) &&
      has(send, 'function dropRequestFromAddress(): void { const rest = withoutRequest(window.location.search); window.history.replaceState({}, "", `${window.location.pathname}${rest ? `?${rest}` : ""}`); }') &&
      has(send, `{!request && notOpen && ( <p className="mt-1 text-sm text-ink-soft" data-testid="direct-not-open"> {(notOpen.asked ? copy.pay.notOpen : copy.pay.notOpenAgain)(shortName(notOpen.name))}`),
  );
  ok("  ...never as a one-line error under a live button", !send.includes("setError(copy.lookalike"));
  ok(
    "/r reads what this phone knows once the wallet answers, asks the ledger about the account in the link, and keeps what that decides for good",
    has(ask, `const known = useMemo(() => (status === "ready" && account ? knownAddresses(accounts) : null), [status, account, accounts]);`) &&
      has(ask, `const to = ask?.to; useEffect(() => { if (!to || !known) return; const needed = agesNeeded(to, known);`) &&
      has(ask, `void readAndKeep([to], needed, known).then((read) => { if (!alive) return; setAges((had) => mergeAges(had, read)); setRetrying(false); }); return () => { alive = false; }; }, [to, known, agesAsked]);`),
  );
  ok(
    "/r refuses before its pay button, and holds the button while the gate waits",
    has(ask, `const ownRequest = !!account && !!ask.to && ask.to === account.address;`) &&
      has(ask, `const gate = ask.to && !ownRequest ? payGate(ask.to, known, ages) : null;`) &&
      has(ask, `if (account && gate?.kind === "stop") { return ( <LookalikeStop standing={gate.standing}`) &&
      has(ask, `loading={status === "loading" || gate?.kind === "wait"}`) &&
      order(ask, 'if (account && gate?.kind === "stop") {', "<LookalikeStop", "<PrimaryButton"),
  );
  ok("  ...and hands the account in the link to /send, which asks again", has(ask, `if (ask!.to) q.set("to", ask!.to);`));
  ok(
    "the way forward from a refusal makes a link that answers no request, on /r and on /send",
    has(ask, `const byLink = payByLinkHref(ask.amount);`) &&
      !ask.includes("req: ask.nonce, reqName: ask.name") &&
      has(send, "function payByLinkInstead() { dropRequestFromAddress(); setRequest(null); }") &&
      has(send, `pay={{ name: shortName(request.name), onClick: payByLinkInstead }}`),
  );
  ok(
    "a refusal draws the way out its words name: a money link, a place to go on /r and a step on the same screen on /send",
    has(panel, `const words = refusalWords(standing, firstName, pay?.name);`) &&
      has(
        panel,
        `{pay && ("href" in pay ? ( <Link href={pay.href} className={quiet}> {copy.lookalike.payByLinkCta} </Link> ) : ( <button type="button" onClick={pay.onClick} className={quiet}> {copy.lookalike.payByLinkCta} </button> ))}`,
      ) &&
      has(ask, `pay={{ name: shortName(ask.name), href: byLink }}`) &&
      has(send, `pay={{ name: shortName(request.name), onClick: payByLinkInstead }}`),
  );
  ok(
    "a refusal that asking again can answer stays on screen while it asks, busy; one that it cannot answer offers no 'Check again'",
    has(panel, `{asksAgain(standing) && onRetry && (`) &&
      has(panel, `{retrying ? copy.lookalike.checking : copy.lookalike.checkAgain}`) &&
      [send, ask].every((s) => has(s, `retrying={retrying} onRetry={() => { setRetrying(true); setAgesAsked((n) => n + 1); }}`) && !s.includes("withoutUnknown")),
  );
  ok(
    "/send says it is checking the account while the gate waits",
    has(send, `{request?.to && gate?.kind === "wait" && ( <p className="mt-1 text-sm text-ink-soft" data-testid="direct-checking"> {copy.lookalike.checkingAccount}`),
  );
  ok(
    "/contacts reads what this phone knows, asks the ledger about every row that resembles another and once about every row never read, and keeps what that decides for good",
    has(list, `const known = useMemo(() => (status === "ready" ? knownAddresses(accounts) : null), [status, accounts]);`) &&
      has(list, `if (!known) return; const addresses = contacts.map((c) => c.address); const toRead = [...new Set([...peopleAgesNeeded(contacts, known), ...neverRead(addresses)])];`) &&
      has(list, `void readAndKeep(addresses, toRead, known).then((read) => { if (!alive) return; setAges((had) => mergeAges(had, read)); setRetrying(false); }); return () => { alive = false; }; }, [contacts, known, agesAsked]);`),
  );
  ok(
    "/contacts offers Pay again only on a row peopleRows lets go, each row by its own decision, and Check again where asking can help",
    has(list, `const rows = peopleRows(contacts, known ?? [], ages, firstWord, shortAddress);`) &&
      has(list, `{contacts.map((c, i) => { const row = rows[i]!;`) &&
      has(list, '{row.payAgain && ( <Link href={`/send?to=${encodeURIComponent(c.address)}&reqName=${encodeURIComponent(c.name)}`}') &&
      has(list, `{row.retry && ( <button type="button" onClick={() => { setRetrying(true); setAgesAsked((n) => n + 1); }}`),
  );
  ok(
    "/send-out asks at the review and again at the send, through destinationCheck, keeps what that decides for good, and a refusal stops each",
    has(out, `const known = knownAddresses(accounts); const ages = await readAndKeep([address], directAgesNeeded(address, known), known); return destinationCheck(standingOf(address, known, ages), shortAddress);`) &&
      has(out, `const checked = await againstKnown(destination.address); if (checked.refusal) { setForgetOffered(checked.forget); return setError(checked.refusal); } setCopyWarning(checked.warning);`) &&
      has(out, `const checked = await againstKnown(destination.address); if (checked.refusal) { sending.current = false; setBusy(false); setStep("form"); setForgetOffered(checked.forget); return setError(checked.refusal); }`) &&
      order(out, "async function review() {", "await againstKnown(destination.address)", "await checkDestination(") &&
      order(out, "async function confirm() {", "const held = heldPayment();", "sending.current = true;", "await againstKnown(destination.address)", "signer = await getSigner();", "await sendOut("),
  );
  ok(
    "/send-out offers to forget the saved address only where that is the way forward, and forgetting it keeps what this phone found about it",
    has(out, `{forgetOffered && ( <button type="button" onClick={forgetSaved}`) &&
      has(out, `data-testid="sendout-forget-saved" > {copy.lookalike.forgetSavedCta} </button>`) &&
      has(out, `function forgetSaved() { if (saved) forgetInPairs(saved.address); setSaved(null); setForgetOffered(false); setError("");`) &&
      has(out, `async function review() { setError(""); setForgetOffered(false);`) &&
      has(out, `} setError(""); setForgetOffered(false); setNeedsPassword(false);`),
  );
  ok(
    "/send-out reads and keeps when the saved address was opened, once, when it was never read",
    has(out, `const savedAddress = saved?.address; useEffect(() => { if (savedAddress) void keepOpeningsOf([savedAddress]); }, [savedAddress]);`),
  );
  ok(
    "/send-out names a copy on record on its review, and never offers a saved address held back",
    has(out, `{copyWarning && ( <p className="text-sm text-danger" data-testid="sendout-copy"> {copyWarning}`) &&
      has(out, `const heldBack = savedHeldBack(saved);`) &&
      has(out, `{heldBack && ( <p className="mt-2 text-sm text-danger" data-testid="sendout-saved-copy"> {heldBack === "copy" ? copy.lookalike.savedCopy : copy.lookalike.savedDisputed}`) &&
      has(out, `{!heldBack && ( <button onClick={useSaved}`) &&
      has(out, `if (!saved || savedHeldBack(saved)) return;`),
  );
  ok(
    "every screen hands knownAddresses the accounts with their kind, so only the ones made here count as own",
    [send, ask, out, list].every((s) => /knownAddresses\(accounts\)/.test(s) && !/knownAddresses\(accounts\.map/.test(s)),
  );
  const memory = readFileSync(join(app, "..", "..", "lib", "lookalike-memory.ts"), "utf8");
  ok(
    "the ledger is read through lib/lookalike-memory.ts readAndKeep, which keeps each opening, each copy and each pair, and reads through lib/on-demand.ts",
    memory.includes('import { loadAccountOpening } from "./on-demand";') &&
      has(memory, `export async function readAndKeep(asked: readonly string[], needed: readonly string[], known: readonly KnownAddress[], read: LedgerReader = loadAccountOpening): Promise<Map<string, Opening | null>> { const net = activeNetwork().id; const ages = await readAges(needed, keepingOpenings(read)); if (activeNetwork().id !== net) return ages; keepUndecided(asked, known, ages); keepCopies(asked, known, ages); return ages; }`),
  );
  ok(
    "every screen reads it that way, never by importing lib/horizon.ts or by reading an opening of its own",
    [send, ask, out, list].every((s) => /import \{[^}]*\breadAndKeep\b[^}]*\} from "[./]+lib\/lookalike-memory";/.test(s) && !s.includes("readAges(") && !s.includes("loadAccountOpening") && !/from "[./]+lib\/horizon"/.test(s)),
  );
  ok("/send-out keeps the first use of the address when it saves it again", out.includes("firstAt: firstUseOf(readSavedDestination(), destination.address, now),"));
  ok("names on /send and /r are drawn isolated", send.includes("<NameIn words={copy.pay.payCta}") && send.includes("<bdi>{request.name}</bdi>") && ask.includes("<NameIn words={copy.pay.asksFor}"));

  console.log(`\n${failed === 0 ? "✅" : "❌"} LOOKALIKE SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
