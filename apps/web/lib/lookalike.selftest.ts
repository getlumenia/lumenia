/**
 * Lookalike self-test: the check between a request link and a payment to an account built to pass
 * for one the person knows (lib/lookalike.ts), and its use on /send, /r, /contacts and /send-out.
 *
 * THE PAIRS BELOW ARE REAL. On 2026-12-20 this project paid for two test accounts on mainnet, and
 * ten seconds after each transfer a stranger sent 0.0001 XLM from an address with the same first
 * four and last four characters as the real counterparty:
 *
 *   02:41:47 UTC  the payer opens test account A        (tx 36ca62cd)
 *   02:41:57 UTC  A receives dust from the payer's copy (tx ef8aae5d)
 *   02:41:57 UTC  the payer receives dust from A's copy (tx afffaaf8)
 *   02:42:07 UTC  the payer receives dust from B's copy (tx d2f02160)
 *
 * Invariants covered:
 *   - the measured pairs, and the shapes also seen that night (3+4, 3+5), are lookalikes
 *   - the last four characters alone, which the direct pay used to show, are one too
 *   - no two of the project's own public addresses are mistaken for each other
 *   - the SAME account is never a lookalike of itself: paid before means known
 *   - an imitation that was paid once is still an imitation, and the older account stays known
 *   - what is known comes from this device's storage (confirmed payments only), never from a link
 *   - every screen that pays an address asks, and asks again at the moment of paying
 *
 * RUN: pnpm --filter @lumenia/web exec tsx lib/lookalike.selftest.ts   (offline, no keys, no network)
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, MuxedAccount, StrKey } from "@stellar/stellar-sdk";
import { firstUseOf, knownAddresses, loadContacts, SAVED_DESTINATION_KEY } from "./contacts";
import { copy } from "./copy";
import { coincidenceBits, destinationRefusal, LOOKALIKE_BITS, nameKey, namesakes, refusalWords, resembles, sharedEnds, standingOf, type KnownAddress } from "./lookalike";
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

/** `like` with the first `lead` and the last `tail` characters of `of`. The module reads characters, not checksums. */
const made = (of: string, like: string, lead: number, tail: number) => of.slice(0, lead) + like.slice(lead, 56 - tail) + of.slice(56 - tail);

/** The muxed address of account `g` with reference tag `id`, as the library writes it. */
const mux = (g: string, id: string) => new MuxedAccount(new Account(g, "0"), id).accountId();
const own = (address: string): KnownAddress => ({ address, kind: "own" });
const paid = (address: string, name: string, since?: string): KnownAddress => ({ address, kind: "paid", name, ...(since ? { since } : {}) });

function main() {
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
  const M1 = mux(SPONSOR, "104882913");
  const M2 = mux(SPONSOR, "104882914");
  const saved = (address: string): KnownAddress => ({ address, kind: "saved", since: "2026-12-01T10:00:00.000Z" });
  ok("two tags on one exchange account share most of their characters", sharedEnds(M1, M2).lead >= 52, JSON.stringify(sharedEnds(M1, M2)));
  ok("  ...yet another tag on the saved account is that account: known, never a lookalike", standingOf(M2, [own(OWNER), saved(M1)]).kind === "known" && standingOf(mux(SPONSOR, "7"), [saved(M1)]).kind === "known");
  ok("  ...and so is the plain account inside it", standingOf(SPONSOR, [saved(M1)]).kind === "known");
  ok("an M wrapping a copy of a paid account is a lookalike of it", standingOf(mux(PAYER_COPY, "5"), [paid(PAYER, "Ayse")]).kind === "lookalike");
  ok("a G copy of the account inside a saved M is a lookalike of it", standingOf(PAYER_COPY, [saved(mux(PAYER, "9"))]).kind === "lookalike");
  ok("an M of one of the device's own accounts is its own", standingOf(mux(TEST_A, "1"), [own(TEST_A)]).kind === "own");
  ok("the same account under another tag is not its own namesake", namesakes("Ayse", mux(PAYER, "3"), [paid(PAYER, "Ayse")]).length === 0);

  console.log("\n== what the device knows about an account it is asked to pay ==");
  ok("nothing known: new", standingOf(TEST_A, []).kind === "new");
  ok("its own account: own", standingOf(TEST_A, [own(TEST_A)]).kind === "own");
  const k = standingOf(PAYER, [own(TEST_A), paid(PAYER, "Ayse", "2026-12-01T10:00:00.000Z")]);
  ok("an account it paid: known, with the name it was paid under", k.kind === "known" && k.known.name === "Ayse");
  const l = standingOf(PAYER_COPY, [own(TEST_A), paid(PAYER, "Ayse", "2026-12-01T10:00:00.000Z")]);
  ok("the copy of an account it paid: a lookalike of that account", l.kind === "lookalike" && l.known.address === PAYER && l.lead === 4 && l.tail === 4);
  const o = standingOf(TEST_A_COPY, [own(TEST_A)]);
  ok("the copy of its own account: a lookalike of its own", o.kind === "lookalike" && o.known.kind === "own");
  const s = standingOf(TEST_B_COPY, [{ address: TEST_B, kind: "saved", since: "2026-12-01T10:00:00.000Z" }]);
  ok("the copy of the address it sent out to: a lookalike of that", s.kind === "lookalike" && s.known.kind === "saved");
  ok("an unrelated account: new", standingOf(SPONSOR, [own(TEST_A), paid(PAYER, "Ayse")]).kind === "new");
  const two = standingOf(PAYER_COPY, [paid(made(PAYER_COPY, OWNER, 1, 4), "Tail only"), paid(PAYER, "Ayse")]);
  ok("of two it could pass for, the closer one is named", two.kind === "lookalike" && two.known.address === PAYER);
  const record = [paid(PAYER, "Ayse", "2026-12-01T10:00:00.000Z"), paid(PAYER_COPY, "Ayse", "2026-12-10T10:00:00.000Z")];
  const again = standingOf(PAYER_COPY, record);
  ok("a copy that was paid once is still a copy", again.kind === "lookalike" && again.known.address === PAYER);
  ok("  ...and the older account stays known", standingOf(PAYER, record).kind === "known");
  const undated = [paid(PAYER, "Ayse"), paid(PAYER_COPY, "Ayse")];
  ok("with no dates nobody is called the copy", standingOf(PAYER, undated).kind === "known" && standingOf(PAYER_COPY, undated).kind === "known");
  ok("an own account is always the older one", standingOf(TEST_A_COPY, [own(TEST_A), paid(TEST_A_COPY, "Me", "2026-01-01T00:00:00.000Z")]).kind === "lookalike");
  ok("two of its own accounts are never set against each other", standingOf(PAYER_COPY, [own(PAYER), own(PAYER_COPY)]).kind === "own");

  console.log("\n== one name, two accounts ==");
  ok("a name is compared by its first word, whatever the case", nameKey("  Ayse Yilmaz ") === "ayse" && nameKey("AYSE") === "ayse");
  const AYSE = "Ay\u015fe"; // s with a cedilla
  ok("accents fold away, composed or not", nameKey(AYSE) === "ayse" && nameKey(AYSE.normalize("NFD")) === "ayse");
  const invisible = { "zero-width space": "\u200b", "zero-width joiner": "\u200d", "word joiner": "\u2060", "left-to-right mark": "\u200e", "soft hyphen": "\u00ad" };
  for (const [what, ch] of Object.entries(invisible)) ok(`a ${what} inside the name changes nothing`, nameKey(`Ay${ch}${AYSE.slice(2)}`) === "ayse" && nameKey(`${ch}${AYSE}${ch}`) === "ayse");
  ok("a Cyrillic A, a Greek capital O, fullwidth letters: read as the Latin ones", nameKey("\u0410yse") === "ayse" && nameKey("B\u039fb") === "bob" && nameKey("\uff21yse") === "ayse");
  ok("the dotless i and the dotted capital I: two spellings of one Turkish name are one", nameKey("I\u015eIK") === nameKey("I\u015f\u0131k") && nameKey("\u0130pek") === "ipek");
  ok(
    "the same name at another account is found behind each of them",
    [`Ay\u200b${AYSE.slice(2)}`, `\u0410y\u015fe`, AYSE.normalize("NFD"), "AYSE K."].every((n) => namesakes(n, SPONSOR, [paid(PAYER, "ayse yilmaz")]).length === 1),
  );
  ok("the same first name at another account is found", namesakes("Ayse K.", SPONSOR, [paid(PAYER, "ayse yilmaz")]).length === 1);
  ok("the same account is not its own namesake", namesakes("Ayse", PAYER, [paid(PAYER, "Ayse")]).length === 0);
  ok("own accounts and another name never count", namesakes("Ayse", SPONSOR, [own(TEST_A), paid(PAYER, "Mehmet")]).length === 0);
  ok("no name, no namesake", namesakes("   ", SPONSOR, [paid(PAYER, "")]).length === 0);

  console.log("\n== a name from a link reads as written ==");
  ok("a request's name is composed and loses its invisible characters on the way in", parseAsk("abcd", { a: "5", n: "Ay\u200bs\u0327e" })?.name === "Ay\u015fe");
  ok("a right-to-left override is taken out, so 'ecilA' reads as written and not as 'Alice'", clampAskName("\u202eecilA\u202c") === "ecilA");
  ok("a name of nothing but invisible characters is no name: the link is refused", parseAsk("abcd", { a: "5", n: "\u200b\u200e\u2066" }) === null);
  ok("/send cleans the name it is handed the same way", readFileSync(join(dirname(fileURLToPath(import.meta.url)), "..", "app", "(app)", "send", "page.tsx"), "utf8").includes('const name = clampAskName(q.get("reqName") ?? "");'));

  console.log("\n== what is known comes from this device's own payments ==");
  const sent = (toAddress: string, toName: string, at: string, phase?: string) => ({ amount: "5.00", at, toName, toAddress, ...(phase ? { phase } : {}) });
  store.set(
    netKey("lumenia.sent"),
    JSON.stringify({
      one: sent(PAYER, "Ayse", "2026-12-05T10:00:00.000Z"),
      two: sent(PAYER, "Ayse Y", "2026-12-01T10:00:00.000Z"),
      three: sent(PAYER, "Ayse", "2026-12-09T10:00:00.000Z"),
      undecided: sent(SPONSOR, "Mehmet", "2026-12-10T10:00:00.000Z", "submitted"),
      old: sent(SIGNER_B, "\u202enaJ\u202c", "2026-12-07T10:00:00.000Z"),
      back: { ...sent(OWNER, "Kim", "2026-12-08T10:00:00.000Z"), tookBackUsd: "5.00" },
      link: { amount: "5.00", at: "2026-12-11T10:00:00.000Z" },
    }),
  );
  const people = loadContacts();
  const ayse = people.find((c) => c.address === PAYER);
  ok("one row for an account paid three times", people.length === 2 && ayse?.count === 3);
  ok("  ...first paid on the earliest day, last on the latest", ayse?.firstAt === "2026-12-01T10:00:00.000Z" && ayse.lastAt === "2026-12-09T10:00:00.000Z");
  ok("a name kept before names were cleaned comes back cleaned", people.find((c) => c.address === SIGNER_B)?.name === "naJ");
  const known = knownAddresses([{ address: TEST_A, kind: "user" }]);
  ok("its own accounts, then the people it paid, each with the first day", known.length === 3 && known[0]!.kind === "own" && known[1]!.kind === "paid" && known[1]!.since === "2026-12-01T10:00:00.000Z");
  ok("a payment that was never confirmed makes nobody known", !known.some((x) => x.address === SPONSOR));
  ok("a payment whose money came back paid nobody, and makes nobody known", !known.some((x) => x.address === OWNER));
  // The device also holds two accounts claim links produced, whose keys their makers hold too.
  const withLinks = knownAddresses([
    { address: TEST_A, kind: "user" },
    { address: SIGNER_C, kind: "throwaway" },
    { address: PAYER_COPY, kind: "throwaway" },
  ]);
  ok("own means made here on purpose: an account a claim link produced is neither own nor known", !withLinks.some((x) => x.address === SIGNER_C || x.address === PAYER_COPY));
  ok("  ...so a request naming a link's account is new, never 'another account of yours'", standingOf(SIGNER_C, withLinks).kind === "new");
  ok("  ...and a real account that resembles a link's account is not refused as a copy of 'your own'", standingOf(PAYER, withLinks).kind === "known");
  ok("a request that names Ayse's account: known", standingOf(PAYER, known).kind === "known");
  ok("a request that names the copy of it: refused", standingOf(PAYER_COPY, known).kind === "lookalike");
  ok("a request that names the copy of this device's own account: refused", standingOf(TEST_A_COPY, known).kind === "lookalike");
  store.clear();
  ok("with nothing stored the own accounts are still known", knownAddresses([{ address: TEST_A, kind: "user" }]).length === 1 && standingOf(TEST_A_COPY, knownAddresses([{ address: TEST_A, kind: "user" }])).kind === "lookalike");

  console.log("\n== the address this phone sent money out to ==");
  const E1 = mux(SPONSOR, "104882913");
  const E2 = mux(SPONSOR, "104882914");
  const here = [{ address: TEST_A, kind: "user" as const }];
  store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: E1, memo: "", memoKind: "none", at: "2026-12-10T10:00:00.000Z", firstAt: "2026-12-02T10:00:00.000Z" }));
  ok("the saved cash-out address is known, dated by its first use", knownAddresses(here).some((x) => x.kind === "saved" && x.address === E1 && x.since === "2026-12-02T10:00:00.000Z"));
  store.set(SAVED_DESTINATION_KEY(), JSON.stringify({ address: PAYER, memo: "1", memoKind: "text", at: "2026-12-10T10:00:00.000Z" }));
  ok("  ...a record from before first use was kept is dated by the use it has", knownAddresses(here).some((x) => x.kind === "saved" && x.since === "2026-12-10T10:00:00.000Z"));
  ok("  ...and /send and /r, which read the same list, refuse a copy of it as well as /send-out", standingOf(PAYER_COPY, knownAddresses(here)).kind === "lookalike");
  store.clear();
  const now = "2026-12-20T10:00:00.000Z";
  const kept = { address: E1, at: "2026-12-10T10:00:00.000Z", firstAt: "2026-12-02T10:00:00.000Z" };
  ok("the same account saved again keeps its first use", firstUseOf(kept, E1, now) === "2026-12-02T10:00:00.000Z");
  ok("  ...under another tag too, and as the plain account", firstUseOf(kept, E2, now) === kept.firstAt && firstUseOf(kept, SPONSOR, now) === kept.firstAt);
  ok("  ...a record from before first use was kept keeps the date it has", firstUseOf({ address: E1, at: "2026-12-10T10:00:00.000Z" }, E1, now) === "2026-12-10T10:00:00.000Z");
  ok("  ...another account starts again, and so does a first save", firstUseOf(kept, PAYER, now) === now && firstUseOf(null, PAYER, now) === now);

  console.log("\n== what the screens say ==");
  const first = (name: string) => (name.trim().split(/\s+/)[0] ?? name).slice(0, 12);
  const refusal = standingOf(PAYER_COPY, [paid(PAYER, "Ayse Yilmaz")]);
  const refused = refusal.kind === "lookalike" ? refusalWords(refusal, first, "Ayse") : null;
  ok(
    "the refusal says what is wrong and why, from this phone's records",
    refused?.title === "This account only looks like one you know" &&
      refused.lines[0] === "It starts and ends like the account this phone paid before as Ayse, but it is a different account. Copying the first and last characters of a real account is a known way to steal money, so this phone will not send to it.",
    JSON.stringify(refused),
  );
  ok("  ...and a way forward a copy cannot use: a money link", refused?.lines.at(-1) === "You can still pay Ayse with a money link: a link needs no account address.");
  ok("  ...never 'ask them for a new request', which names the same account again", !JSON.stringify(refused).includes("new request"));
  ok("/send-out, one of its own accounts: paste the exchange's address", destinationRefusal(standingOf(TEST_A, [own(TEST_A)])) === copy.lookalike.ownAccount);
  ok(
    "/send-out, a copy of the saved address: refused, and told where the real one comes from",
    destinationRefusal(standingOf(PAYER_COPY, [own(TEST_A), saved(PAYER)])) === `${copy.lookalike.body(copy.lookalike.ofSaved)} ${copy.lookalike.copyAgain}`,
  );
  ok(
    "/send, an account this phone never paid: the account in the request, never the person's",
    copy.pay.directNew("Mehmet", "GBLBAK...PDYZZ2") ===
      "Goes straight to the account in this request (GBLBAK...PDYZZ2). This phone has not paid it before. If you were not expecting this, check with Mehmet first.",
  );
  ok("/send, the same account paid before: said from this phone's records", copy.pay.directKnown("Ayse") === "Goes straight to the same account this phone paid before as Ayse.");
  ok("/send, another account under this name: this phone paid it", copy.pay.directNamesake("Ayse").startsWith("This phone paid someone called Ayse before, at a different account."));
  ok("/contacts, a row that copies this phone's own account says so, not 'an older one in this list'", copy.lookalike.listed(copy.lookalike.ofOwn).startsWith("This account starts and ends like your own account,"));

  console.log("\n== the screens ask ==");
  const app = join(dirname(fileURLToPath(import.meta.url)), "..", "app", "(app)");
  const send = readFileSync(join(app, "send", "page.tsx"), "utf8");
  const ask = readFileSync(join(app, "r", "[id]", "PayAskClient.tsx"), "utf8");
  const out = readFileSync(join(app, "send-out", "page.tsx"), "utf8");
  const list = readFileSync(join(app, "contacts", "page.tsx"), "utf8");
  const before = (text: string, first: string, then: string) => text.indexOf(first) !== -1 && text.indexOf(first) < text.indexOf(then);
  ok("/send no longer names an account by its last four characters", !/request\.to\.slice\(-4\)/.test(send) && !send.includes("directNote"));
  ok("/send refuses a lookalike before it draws the form", before(send, "<LookalikeStop standing={standing}", '{paying ? <NameIn words={copy.pay.payCta} name={request.name} /> : "Send money"}'));
  ok(
    "/send asks again at the moment of paying, before anything is signed, and a refusal becomes the screen's state",
    /if \(standingOf\(directTo, fresh\)\.kind === "lookalike"\) \{\s*setKnown\(fresh\);\s*return;\s*\}/.test(send) && before(send, "if (standingOf(directTo, fresh)", "payToAddress("),
  );
  ok("  ...never a one-line error under a live button", !send.includes("setError(copy.lookalike"));
  ok("/send holds its button until it knows", send.includes("known === null"));
  ok("/r refuses before the pay button", before(ask, "<LookalikeStop standing={standing}", "words={copy.pay.payCta}"));
  ok("/send-out asks at the review and again at the send", (out.match(/refusedDestination\(destination\.address\)/g) ?? []).length === 2 && before(out, "refusedDestination(destination.address)", "await checkDestination("));
  ok("  ...and the second ask comes before the send is signed", out.lastIndexOf("refusedDestination(destination.address)") < out.indexOf("await sendOut("));
  ok("/contacts gives a copied row no pay button", before(list, "{!copied && (", "Pay again"));
  ok("  ...and says which account it copies", list.includes("copy.lookalike.listed(ofKnown(standing.known, firstWord))"));
  ok("/send and /r offer the money link as the way forward", send.includes("pay={{ name: shortName(request.name), onClick: () => payByLinkInstead(request) }}") && ask.includes("pay={{ name: shortName(ask.name), href: byLink }}"));
  ok("/send-out says it through destinationRefusal", out.includes("return destinationRefusal(standingOf(address, knownAddresses(accounts)));"));
  ok(
    "/send: a known account asked for under another name gets the red line, saying both names",
    copy.pay.directKnownAs("Bob", "Alice") === "This phone paid this account before as Bob, not as Alice. Check with Alice first." &&
      send.includes('<p className={`mt-1 text-sm ${otherName ? "text-danger" : "text-ink-soft"}`} data-testid="direct-note">'),
  );
  ok("  ...and the same-name check runs for a known account too", send.includes('(standing?.kind === "new" || standing?.kind === "known") ? namesakes(request.name, request.to, known)'));
  ok("/send-out keeps the first use of the address when it saves it again", out.includes("firstAt: firstUseOf(readSavedDestination(), destination.address, now),"));

  console.log(`\n${failed === 0 ? "✅" : "❌"} LOOKALIKE SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main();
