/**
 * Lookalike self-test: the check between a request link (or a pasted cash-out address) and a payment
 * to an account built to pass for one the person knows (lib/lookalike.ts), what the device counts as
 * known (lib/contacts.ts), the ledger reader that says which of two accounts was opened first
 * (lib/horizon.ts loadAccountOpenedAt), and the decisions /send, /r, /contacts and /send-out make
 * with them.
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
 * When each account was opened is the time of its first operation, read from mainnet Horizon
 * (/accounts/<G>/operations?order=asc&limit=1) on 2026-12-20: every copy opened after the account it
 * copies, 5 seconds after for the test accounts and about 3 hours after for the payer. That is the
 * rule the module decides by, so the tests below decide with those times.
 *
 * Invariants covered:
 *   - the measured pairs, and the shapes also seen that night (3+4, 3+5), resemble; the last four
 *     characters alone do too; no two of the project's own public addresses are taken for each other
 *   - two unrelated accounts cross the line about once in 500,000 pairs (summed from the scoring)
 *   - muxed addresses are read as the library reads them; another tag on one account is that account;
 *     an M wrapping a copy is a copy, and a G copy of the account inside a saved M is one too
 *   - WHICH IS THE COPY IS THE LEDGER'S: the one opened later is refused whichever this phone paid
 *     first, the real account is never refused because its copy was paid here first, an age that
 *     cannot be read refuses for now, and an own account is never called a copy
 *   - names are compared through one fold, so invisible, borrowed and decomposed letters do not
 *     switch the same-name warning off; a link's name is cleaned on the way in
 *   - what is known comes from this device's own storage: own means kind "user" (a claim link's
 *     account never is), a payment taken back paid nobody, and the saved cash-out address counts,
 *     dated by its first use
 *   - the ledger reader reads the first operation's time, from the primary alone, keeps an answer for
 *     the session and never keeps an unknown
 *   - the screens' decisions (payGate, directPayLines, refusalWords, destinationRefusal, peopleRows)
 *   - the screens call those decisions before their buttons and again at the moment of paying
 *
 * RUN: pnpm --filter @lumenia/web test:lookalike   (offline, no keys, no network)
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, MuxedAccount, StrKey } from "@stellar/stellar-sdk";
import { shortAddress } from "./account-label";
import { firstUseOf, knownAddresses, loadContacts, SAVED_DESTINATION_KEY } from "./contacts";
import { copy } from "./copy";
import { isHistoryList } from "./failover";
import { loadAccountOpenedAt } from "./horizon";
import {
  agesNeeded,
  coincidenceBits,
  destinationRefusal,
  directPayLines,
  LOOKALIKE_BITS,
  mergeAges,
  nameKey,
  namesakes,
  NO_AGES,
  payGate,
  peopleAgesNeeded,
  peopleRows,
  readAges,
  refusalWords,
  resembles,
  resemblingKnown,
  sharedEnds,
  standingOf,
  withoutUnknown,
  type Ages,
  type Cleared,
  type KnownAddress,
  type Refusal,
  type Standing,
} from "./lookalike";
import { clampAskName, parseAsk } from "./request";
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

/** When each was opened: the first operation mainnet Horizon holds for it, read 2026-12-20. */
const OPENED: Ages = new Map([
  [PAYER, Date.parse("2026-12-19T23:44:40Z")], // tx d4a1969b
  [PAYER_COPY, Date.parse("2026-12-20T02:41:52Z")], // tx ac97dc8d
  [TEST_A, Date.parse("2026-12-20T02:41:47Z")], // tx 36ca62cd
  [TEST_A_COPY, Date.parse("2026-12-20T02:41:52Z")], // tx ac97dc8d
  [TEST_B, Date.parse("2026-12-20T02:41:57Z")], // tx da893032
  [TEST_B_COPY, Date.parse("2026-12-20T02:42:02Z")], // tx e37dd0bc
]);

/** `like` with the first `lead` and the last `tail` characters of `of`. The module reads characters, not checksums. */
const made = (of: string, like: string, lead: number, tail: number) => of.slice(0, lead) + like.slice(lead, 56 - tail) + of.slice(56 - tail);
/** The muxed address of account `g` with reference tag `id`, as the library writes it. */
const mux = (g: string, id: string) => new MuxedAccount(new Account(g, "0"), id).accountId();

const own = (address: string): KnownAddress => ({ address, kind: "own" });
const paid = (address: string, name: string, since?: string): KnownAddress => ({ address, kind: "paid", name, ...(since ? { since } : {}) });
const saved = (address: string, since = "2026-12-01T10:00:00.000Z"): KnownAddress => ({ address, kind: "saved", since });
/** How /send and /r shorten a name. */
const first = (name: string) => (name.trim().split(/\s+/)[0] ?? name).slice(0, 12);
const ages = (...pairs: [string, number | null][]): Ages => new Map(pairs);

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
  ok("the copy of an account it paid, opened later: a lookalike of that account", l.kind === "lookalike" && l.known.address === PAYER && l.lead === 4 && l.tail === 4, JSON.stringify(l));
  ok("  ...the ledger is asked about the two accounts, and only those", agesNeeded(PAYER_COPY, [own(OWNER), real]).sort().join() === [PAYER, PAYER_COPY].sort().join());
  const both = [own(OWNER), copyPaidFirst, real];
  ok("this phone paid the copy FIRST: the copy is still the copy", standingOf(PAYER_COPY, both, OPENED).kind === "lookalike");
  const r1 = standingOf(PAYER, both, OPENED);
  ok("  ...and the real account is known, not refused, with the copy on record named", r1.kind === "known" && r1.copies.length === 1 && r1.copies[0]!.address === PAYER_COPY, JSON.stringify(r1));
  const r2 = standingOf(PAYER, [own(OWNER), copyPaidFirst], OPENED);
  ok("only the copy was ever paid here: the real account is new and may be paid, and the copy is named", r2.kind === "new" && r2.copies[0]?.address === PAYER_COPY, JSON.stringify(r2));
  ok(
    "the test accounts, copied 5 seconds after they opened, decide the same way round",
    standingOf(TEST_A_COPY, [paid(TEST_A, "A")], OPENED).kind === "lookalike" &&
      standingOf(TEST_A, [paid(TEST_A_COPY, "A")], OPENED).kind === "new" &&
      standingOf(TEST_B_COPY, [paid(TEST_B, "B")], OPENED).kind === "lookalike" &&
      standingOf(TEST_B, [paid(TEST_B_COPY, "B")], OPENED).kind === "new",
  );
  ok("ages not read yet: unsure, never trusted", standingOf(PAYER_COPY, [real]).kind === "unsure");
  ok("the asked account's age unknown: unsure", standingOf(PAYER_COPY, [real], ages([PAYER, OPENED.get(PAYER)!], [PAYER_COPY, null])).kind === "unsure");
  ok("the age of the one on record unknown: unsure, even for the real account", standingOf(PAYER, [copyPaidFirst], ages([PAYER, OPENED.get(PAYER)!], [PAYER_COPY, null])).kind === "unsure");
  ok("opened in the same second: nobody can say which, unsure", standingOf(PAYER_COPY, [real], ages([PAYER, 1_000], [PAYER_COPY, 1_000])).kind === "unsure");
  const tailOnly = made(PAYER_COPY, OWNER, 1, 4);
  ok(
    "one older account it resembles is enough to refuse, whatever else is unknown",
    standingOf(PAYER_COPY, [paid(tailOnly, "Tail"), real], mergeAges(OPENED, ages([tailOnly, null]))).kind === "lookalike",
  );
  const two = standingOf(PAYER_COPY, [paid(tailOnly, "Tail only"), real], mergeAges(OPENED, ages([tailOnly, 0])));
  ok("of two older accounts it could pass for, the closer one is named", two.kind === "lookalike" && two.known.address === PAYER, JSON.stringify(two));
  const o = standingOf(TEST_A_COPY, [own(TEST_A)], OPENED);
  ok("a copy of its own account, opened later: refused as a copy of its own", o.kind === "lookalike" && o.known.kind === "own");
  const older = standingOf(TEST_A, [own(TEST_A_COPY)], OPENED);
  ok("an account opened before an own account it resembles is not refused, and the own account is never called a copy", older.kind === "new" && older.copies.length === 0, JSON.stringify(older));
  ok(
    "its own account is its own, whatever it resembles, with nothing to ask",
    standingOf(PAYER_COPY, [own(PAYER_COPY), real], OPENED).kind === "own" && agesNeeded(PAYER_COPY, [own(PAYER_COPY), real]).length === 0,
  );
  ok("two of its own accounts are never set against each other", standingOf(PAYER_COPY, [own(PAYER), own(PAYER_COPY)]).kind === "own");
  ok("a copy that was paid once, and opened later, is still a copy", standingOf(PAYER_COPY, [real, paid(PAYER_COPY, "Ayse", "2026-12-11T10:00:00.000Z")], OPENED).kind === "lookalike");

  console.log("\n== asking the ledger, and waiting for it ==");
  {
    const asked: string[] = [];
    const read = await readAges([PAYER, PAYER_COPY, PAYER], async (x) => (asked.push(x), OPENED.get(x) ?? null));
    ok("each account is asked once", asked.length === 2 && read.size === 2 && read.get(PAYER_COPY) === OPENED.get(PAYER_COPY));
    const broken = await readAges([PAYER, PAYER_COPY], async (x) => {
      if (x === PAYER) throw new Error("offline");
      return Number.NaN;
    });
    ok("a reader that throws, or answers something that is not a time, gives an unknown", broken.get(PAYER) === null && broken.get(PAYER_COPY) === null);
    ok("payGate waits while the device's records are unread", payGate(PAYER_COPY, null, NO_AGES).kind === "wait");
    ok("  ...and while a needed age has not been asked", payGate(PAYER_COPY, [real], NO_AGES).kind === "wait" && payGate(PAYER_COPY, [real], ages([PAYER, 1])).kind === "wait");
    ok("  ...stops a copy", payGate(PAYER_COPY, [real], OPENED).kind === "stop");
    ok("  ...stops while the ledger cannot say", payGate(PAYER_COPY, [real], ages([PAYER, null], [PAYER_COPY, null])).kind === "stop");
    ok("  ...lets the real account go, though its copy was paid first", payGate(PAYER, [copyPaidFirst], OPENED).kind === "go");
    ok("  ...and lets an account that resembles nothing go at once, with no ages at all", payGate(SPONSOR, [real], NO_AGES).kind === "go");
    const retried = withoutUnknown(ages([PAYER, 5], [PAYER_COPY, null]));
    ok("asking again drops the unknowns, so the gate waits for a new answer", retried.size === 1 && payGate(PAYER_COPY, [real], retried).kind === "wait");
    ok("a later answer replaces an earlier one", mergeAges(ages([PAYER, null]), ages([PAYER, 7])).get(PAYER) === 7);
  }

  console.log("\n== one name, two accounts (one fold: nameKey) ==");
  const AYSE = "Ay\u015fe"; // s with a cedilla
  ok("a name is compared by its first word, whatever the case", nameKey("  Ayse Yilmaz ") === "ayse" && nameKey("AYSE") === "ayse");
  ok("accents fold away, composed or not", nameKey(AYSE) === "ayse" && nameKey(AYSE.normalize("NFD")) === "ayse");
  const invisible = { "zero-width space": "\u200b", "zero-width joiner": "\u200d", "word joiner": "\u2060", "left-to-right mark": "\u200e", "soft hyphen": "\u00ad" };
  for (const [what, ch] of Object.entries(invisible)) ok(`a ${what} inside the name changes nothing`, nameKey(`Ay${ch}${AYSE.slice(2)}`) === "ayse" && nameKey(`${ch}${AYSE}${ch}`) === "ayse");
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
  ok("a name of nothing but invisible characters is no name: the link is refused", parseAsk("abcd", { a: "5", n: "\u200b\u200e\u2066" }) === null);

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
    standingOf(PAYER, known, ages([PAYER, 2_000], [PAYER_COPY, 1_000])).kind === "known" && agesNeeded(PAYER, known).length === 0,
  );
  ok("a request that names Ayse's account: known", standingOf(PAYER, known).kind === "known");
  ok("a request that names the copy of it, opened later: refused", standingOf(PAYER_COPY, known, OPENED).kind === "lookalike");
  ok("a request that names the copy of this device's own account, opened later: refused", standingOf(TEST_A_COPY, known, OPENED).kind === "lookalike");
  store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: E1, memo: "", memoKind: "none", at: "2026-12-10T10:00:00.000Z", firstAt: "2026-12-02T10:00:00.000Z" }));
  const withSaved = knownAddresses(accounts);
  ok("the saved cash-out address is known, dated by its first use", withSaved.some((x) => x.kind === "saved" && x.address === E1 && x.since === "2026-12-02T10:00:00.000Z"));
  ok("  ...so /send and /r refuse a copy of it as well as /send-out", standingOf(made(SPONSOR, PAYER, 4, 4), withSaved, ages([SPONSOR, 1], [made(SPONSOR, PAYER, 4, 4), 2])).kind === "lookalike");
  store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: E1, memo: "", memoKind: "none", at: "2026-12-10T10:00:00.000Z" }));
  ok("  ...and a record from before first use was kept is dated by the use it has", knownAddresses(accounts).some((x) => x.kind === "saved" && x.since === "2026-12-10T10:00:00.000Z"));
  const now = "2026-12-20T10:00:00.000Z";
  const before = { address: E1, at: "2026-12-10T10:00:00.000Z", firstAt: "2026-12-02T10:00:00.000Z" };
  ok("the same account saved again keeps its first use", firstUseOf(before, E1, now) === "2026-12-02T10:00:00.000Z");
  ok("  ...under another tag too, and as the plain account", firstUseOf(before, E2, now) === "2026-12-02T10:00:00.000Z" && firstUseOf(before, SPONSOR, now) === "2026-12-02T10:00:00.000Z");
  ok("  ...a record from before first use was kept keeps the date it has", firstUseOf({ address: E1, at: "2026-12-10T10:00:00.000Z" }, E1, now) === "2026-12-10T10:00:00.000Z");
  ok("  ...another account starts again, and so does a first save", firstUseOf(before, PAYER, now) === now && firstUseOf(null, PAYER, now) === now);
  store.clear();
  ok("with nothing stored the own accounts are still known", knownAddresses(accounts).length === 1 && standingOf(TEST_A_COPY, knownAddresses(accounts), OPENED).kind === "lookalike");

  console.log("\n== when an account was opened (lib/horizon.ts loadAccountOpenedAt) ==");
  {
    const calls: string[] = [];
    const answering = (status: number, body: unknown): typeof fetch =>
      (async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
      }) as typeof fetch;
    const net = { horizonUrl: "https://horizon.example/" };
    const cache = new Map<string, number>();
    const opened = { _embedded: { records: [{ type: "create_account", created_at: "2026-12-20T02:41:52Z" }] } };
    const at = await loadAccountOpenedAt(PAYER_COPY, net, { fetchImpl: answering(200, opened), cache });
    ok("the time of the account's first operation, in ms", at === Date.parse("2026-12-20T02:41:52Z"), at);
    ok("  ...asked of the account's operations, oldest first, one record", calls[0] === `https://horizon.example/accounts/${PAYER_COPY}/operations?order=asc&limit=1`, calls[0]);
    ok("  ...a list of history, which lib/failover.ts asks of the primary alone", isHistoryList(`/accounts/${PAYER_COPY}/operations?order=asc&limit=1`));
    ok("  ...and kept for the session: the second ask reads nothing", (await loadAccountOpenedAt(PAYER_COPY, net, { fetchImpl: answering(500, {}), cache })) === at && calls.length === 1);
    ok("an account that does not exist (404): null", (await loadAccountOpenedAt(PAYER, net, { fetchImpl: answering(404, { status: 404 }), cache })) === null);
    const later = await loadAccountOpenedAt(PAYER, net, { fetchImpl: answering(200, { _embedded: { records: [{ created_at: "2026-12-19T23:44:40Z" }] } }), cache });
    ok("  ...and an unknown is never kept: the next ask tries again", later === Date.parse("2026-12-19T23:44:40Z") && calls.length === 3);
    ok("an empty history: null", (await loadAccountOpenedAt(TEST_A, net, { fetchImpl: answering(200, { _embedded: { records: [] } }), cache })) === null);
    ok("a record with no time: null", (await loadAccountOpenedAt(TEST_A, net, { fetchImpl: answering(200, { _embedded: { records: [{ type: "payment" }] } }), cache })) === null);
    ok("a body that is not JSON, and a server error: null", (await loadAccountOpenedAt(TEST_A, net, { fetchImpl: answering(200, "<html>"), cache })) === null && (await loadAccountOpenedAt(TEST_A, net, { fetchImpl: answering(503, {}), cache })) === null);
    const throwing = (async () => {
      calls.push("thrown");
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    ok("a fetch that throws: null", (await loadAccountOpenedAt(TEST_A, net, { fetchImpl: throwing, cache })) === null);
    const before = calls.length;
    ok("something that is not an account is never asked about", (await loadAccountOpenedAt(mux(TEST_A, "1"), net, { fetchImpl: throwing, cache })) === null && calls.length === before);
    const hanging = ((_: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener("abort", () => reject(new Error("aborted"))))) as typeof fetch;
    const started = Date.now();
    ok("a reply that never comes is given up after the timeout: null", (await loadAccountOpenedAt(TEST_B, net, { fetchImpl: hanging, cache, timeoutMs: 20 })) === null && Date.now() - started < 2_000);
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
    ok("the refusal says what is wrong and why: a different account, opened after the one this phone paid", refused.title === "This account only looks like one you know" && refused.lines[0]!.startsWith("It starts and ends like the account this phone paid before as Ayse, but it is a different account, opened after that one."));
    ok("  ...and a way forward a copy cannot use: a money link", refused.lines.at(-1) === "You can still pay Ayse with a money link: a link needs no account address.");
    ok("  ...never 'ask them for a new request', which names the same account again", !JSON.stringify(refused).includes("new request"));
    const unsure = refusalWords(stop(standingOf(PAYER_COPY, [real], ages([PAYER, null], [PAYER_COPY, null]))), first, "Ayse");
    ok(
      "the refusal while the ledger cannot say: what could not be done, and to try again",
      unsure.title === copy.lookalike.unsureTitle &&
        unsure.lines.includes("This phone could not check this account just now, so it will not send to it yet. Try again in a minute.") &&
        unsure.lines.at(-1) === copy.lookalike.payByLink("Ayse"),
      JSON.stringify(unsure),
    );
    ok("a copy of its own account is named as such", refusalWords(stop(standingOf(TEST_A_COPY, [own(TEST_A)], OPENED)), first).lines[0]!.includes("your own account"));

    const home = own(TEST_A);
    ok("/send-out, one of its own accounts: paste the exchange's address", destinationRefusal(standingOf(TEST_A, [home])) === copy.lookalike.ownAccount);
    ok(
      "/send-out, a copy of the saved address: refused, and told where the real one comes from",
      destinationRefusal(standingOf(PAYER_COPY, [home, saved(PAYER)], OPENED)) === `${copy.lookalike.body(copy.lookalike.ofSaved)} ${copy.lookalike.copyAgain}`,
    );
    ok("/send-out, the ledger could not say: nothing is sent yet", destinationRefusal(standingOf(PAYER_COPY, [home, saved(PAYER)], ages([PAYER, null], [PAYER_COPY, 1]))) === `${copy.lookalike.unsureWhy(copy.lookalike.ofSaved)} ${copy.lookalike.unsure}`);
    ok("/send-out, another tag on the saved exchange account: not refused", destinationRefusal(standingOf(E2, [home, saved(E1)])) === null);
    ok("/send-out, the real exchange address when the saved one is its copy: not refused", destinationRefusal(standingOf(PAYER, [home, saved(PAYER_COPY)], OPENED)) === null);

    const pair = [
      { address: PAYER_COPY, name: "Ayse" },
      { address: PAYER, name: "Ayse" },
    ];
    const pairKnown = [home, paid(PAYER_COPY, "Ayse", "2026-12-01T10:00:00.000Z"), paid(PAYER, "Ayse", "2026-12-10T10:00:00.000Z")];
    ok("/contacts asks the ledger about the pair, and only the pair", peopleAgesNeeded(pair, pairKnown).sort().join() === [PAYER, PAYER_COPY].sort().join());
    const rows = peopleRows(pair, pairKnown, OPENED, first, shortAddress);
    ok(
      "/contacts, the copy paid first and the real account later: the copy loses Pay again, by the ledger",
      !rows[0]!.payAgain && rows[0]!.flag === copy.lookalike.listed(copy.lookalike.ofPaid("Ayse")) && rows[1]!.payAgain && rows[1]!.flag === null,
      JSON.stringify(rows),
    );
    ok("  ...and the one left payable says which account it is", rows[1]!.sameName === copy.lookalike.sameName(shortAddress(PAYER)));
    const unread = peopleRows(pair, pairKnown, NO_AGES, first, shortAddress);
    ok("/contacts, while the ledger has not answered: neither has Pay again yet", unread.every((x) => !x.payAgain && x.flag === null));
    const blind = peopleRows(pair, pairKnown, ages([PAYER, null], [PAYER_COPY, null]), first, shortAddress);
    ok("/contacts, the ledger could not say: both lose Pay again, and say why", blind.every((x) => !x.payAgain && x.flag === copy.lookalike.listedUnsure));
    const ownCopy = peopleRows([{ address: TEST_A_COPY, name: "Me" }], [own(TEST_A), paid(TEST_A_COPY, "Me")], OPENED, first, shortAddress);
    ok("/contacts, a row that copies this phone's own account says so, not 'an older one in this list'", ownCopy[0]!.flag === copy.lookalike.listed(copy.lookalike.ofOwn) && !ownCopy[0]!.payAgain);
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
  /** Each mark appears, in this order. */
  const order = (text: string, ...marks: string[]) => {
    let at = -1;
    for (const mark of marks) {
      at = text.indexOf(mark, at + 1);
      if (at < 0) return false;
    }
    return true;
  };
  ok("/send no longer names an account by its last four characters", !/request\.to\.slice\(-4\)/.test(send) && !send.includes("directNote"));
  ok("/send draws the refusal in place of the form when the gate stops", order(send, "const gate = request?.to ? payGate(request.to, known, ages) : null;", 'if (request && gate?.kind === "stop") {', "<LookalikeStop", "data-testid={line.id}"));
  ok("/send holds its pay button while the gate waits", send.includes('loading={busy || (paying && (balance === null || gate?.kind === "wait"))}'));
  ok("/send's notes are directPayLines', for a gate that lets the payment go", send.includes('const lines = request?.to && gate?.kind === "go" ? directPayLines(gate.standing,'));
  ok(
    "/send asks again at the moment of paying, and a refusal becomes the screen's state, before anything is signed",
    /if \(payGate\(directTo, fresh, freshAges\)\.kind !== "go"\) \{\s*setKnown\(fresh\);\s*setAges\(freshAges\);\s*return;\s*\}/.test(send) &&
      order(send, "async function sendOnce() {", "const fresh = knownAddresses(accounts);", "if (payGate(directTo, fresh, freshAges)", "signer = await getSigner();", "await payToAddress("),
  );
  ok("  ...never as a one-line error under a live button", !send.includes("setError(copy.lookalike"));
  ok("/r refuses before its pay button, and holds the button while the gate waits", order(ask, 'if (account && gate?.kind === "stop") {', "<LookalikeStop", "<PrimaryButton") && ask.includes('loading={status === "loading" || gate?.kind === "wait"}'));
  ok("/contacts offers Pay again only on a row peopleRows lets go", list.includes("const rows = peopleRows(contacts, known ?? [], ages,") && order(list, "{row.payAgain && (", "Pay again"));
  ok(
    "/send-out asks at the review and again at the send, through destinationRefusal",
    (out.match(/await refusedDestination\(destination\.address\)/g) ?? []).length === 2 &&
      order(out, "await refusedDestination(destination.address)", "await checkDestination(") &&
      order(out, "async function confirm() {", "const held = heldPayment();", "sending.current = true;", "await refusedDestination(destination.address)", "signer = await getSigner();", "await sendOut(") &&
      out.includes("return destinationRefusal(standingOf(address, known, ages));"),
  );
  ok(
    "every screen hands knownAddresses the accounts with their kind, so only the ones made here count as own",
    [send, ask, out, list].every((s) => /knownAddresses\(accounts\)/.test(s) && !/knownAddresses\(accounts\.map/.test(s)),
  );
  ok("every screen reads the ledger through lib/on-demand.ts, never by importing lib/horizon.ts", [send, ask, out, list].every((s) => s.includes("loadAccountOpenedAt") && !/from "[./]+lib\/horizon"/.test(s)));
  ok("/send-out keeps the first use of the address when it saves it again", out.includes("firstAt: firstUseOf(readSavedDestination(), destination.address, now),"));
  ok("names on /send and /r are drawn isolated", send.includes("<NameIn words={copy.pay.payCta}") && send.includes("<bdi>{request.name}</bdi>") && ask.includes("<NameIn words={copy.pay.asksFor}"));

  console.log(`\n${failed === 0 ? "✅" : "❌"} LOOKALIKE SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

void main().catch((e) => {
  console.error(e);
  process.exit(1);
});
