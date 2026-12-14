/**
 * The public link checker (lib/pasted-link.ts and lib/link-check.ts): the links the product really
 * makes are recognised, the key in them is never read, a text with anything else in it that could be
 * an address gets no answer, and no sentence promises more than the escrow that holds the link said.
 *
 * RUN: pnpm --filter @lumenia/web test:linkcheck   (offline: the ledger is a handful of fakes)
 */
import { Keypair } from "@stellar/stellar-sdk";
import { answerWords, checkLink, type LinkAnswer, type LinkReaders } from "./link-check";
import { v2LinkUrl, type DropState, type PoolState } from "./lumendrop";
import { NEAR_CLAIM_PATH } from "./near/config";
import { testnetConfig } from "./network";
import { notCheckedWords, readPastedLink, type PastedLink } from "./pasted-link";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean, detail = "") {
  if (cond) {
    passed++;
    console.log(`  ✓ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}${detail ? `  (${detail})` : ""}`);
  }
}

const HOST = "getlumenia.com";
const read = (text: string, host = HOST) => readPastedLink(text, host);

async function main() {
  console.log("\n[1] the links the product makes");
  const key = Keypair.random();
  const linkHex = Buffer.from(key.rawPublicKey()).toString("hex");
  const made = (over: Partial<Parameters<typeof v2LinkUrl>[0]> = {}) =>
    v2LinkUrl({ webOrigin: `https://${HOST}`, linkHex, amount: "5", from: "Ayse", fragment: key.secret(), ...over });
  const single = read(made());
  ok("a private link", single.kind === "escrow" && single.linkHex === linkHex && !single.group && !single.mainnet);
  const rich = read(made({ preview: "rich" }));
  ok("a link whose sender chose to show the amount", rich.kind === "escrow" && rich.linkHex === linkHex && !rich.group);
  const group = read(made({ slots: 6 }));
  ok("a group link", group.kind === "escrow" && group.group);
  const real = read(made({ mainnet: true, src: "ext" }));
  ok("a real-money link made in the extension", real.kind === "escrow" && real.mainnet);
  const locked = read(made({ passwordLocked: true, fragment: "p1.c2VlZA" }));
  ok("a link with a password", locked.kind === "escrow" && locked.linkHex === linkHex);
  const balance = "00000000" + "ab".repeat(32);
  const first = read(`https://${HOST}/c/x?b=${balance}&a=5#${key.secret()}`);
  ok("the first kind of practice link", first.kind === "practice" && first.balanceId === balance);
  ok("a link that is only its key says so", read(`https://${HOST}${NEAR_CLAIM_PATH}#ed25519:abc`).kind === "key-only");

  console.log("\n[2] the key is never read");
  const all = [made(), made({ preview: "rich" }), made({ slots: 6 }), `https://${HOST}/c/x?b=${balance}#${key.secret()}`];
  ok("no answer carries it", all.every((l) => !JSON.stringify(read(l)).includes(key.secret())));
  ok("  ...and the answer is the same without it", all.every((l) => JSON.stringify(read(l)) === JSON.stringify(read(l.split("#")[0]))));

  console.log("\n[3] what people paste");
  ok("a whole message with the link in it", read(`Ayse sent you $5: ${made()}`).kind === "escrow");
  ok("a link without its https://", read(made().replace("https://", "")).kind === "escrow");
  ok("with www and in capitals", read(made().replace(HOST, "WWW.GetLumenia.com")).kind === "escrow");
  ok("spaces and a new line around it", read(`  ${made()}\n`).kind === "escrow");
  ok("a word, an empty box, a number", ["hello", "", "12345", "   "].every((t) => read(t).kind === "not-a-link"));
  ok("a page of ours that is no link", read(`https://${HOST}/how-it-works`).kind === "not-a-link");
  ok("a link cut short", read(`https://${HOST}/v2/c/${linkHex.slice(0, 40)}`).kind === "not-a-link");

  console.log("\n[4] somebody else's page");
  for (const bad of [
    made().replace(HOST, "getlumenla.com"),
    made().replace(HOST, "getlumenia.com.example.org"),
    made().replace(`https://${HOST}`, `https://${HOST}@example.org`),
    `example.org/v2/c/${linkHex}`,
  ]) {
    ok(`not looked up: ${new URL(/^https/.test(bad) ? bad : `https://${bad}`).hostname}`, read(bad).kind === "elsewhere");
  }
  // One of them can carry a real link inside it. What opens is the first host in the word.
  for (const carrier of ["https://getlumenia-claim.com/?u=", "getlumenia-claim.com/?u=", "getlumenia-claim.com/", "www.getlumenia-claim.com?", "getlumenia-claim.com:8080/", "Claim:getlumenia-claim.com/"]) {
    const got = read(`You got $50! Claim it: ${carrier}${made()}`);
    ok(`our link inside ${carrier} is theirs`, got.kind === "elsewhere", JSON.stringify(got));
  }
  // A message can put a real link beside the one it wants tapped. An answer about the first would vouch for both.
  const beside = (other: string) => read(`You got money! ${made()} claim it here: ${other}`);
  for (const other of [
    "https://getlumenia-claim.com/x",
    "(getlumenia-claim.com/x).",
    made().replace(HOST, "getlumenla.com"),
    "https://getlumenia-claim%2Ecom/x", // a browser opens getlumenia-claim.com
    "http://1572395042/claim", // a host written as one number
    "http://[2001:db8::1]/claim",
    "getlumenia-claim.com/@ayse",
    "tg://resolve?domain=claim",
    "\uff47etlumenia-claim\uff0ecom/x", // wide letters and a wide dot
    "getlumenia\u200b-claim.com/x", // a mark nobody sees
    "getlumenia-claim\u3002com/x",
    "93.184.216.34/claim",
    "getlumenia.com@getlumenia-claim.com/x", // our name in front of theirs
  ]) {
    const got = beside(other);
    ok(`a real link beside ${other.slice(0, 32)} gets no answer`, got.kind === "several" && got.foreign, JSON.stringify(got));
  }
  ok("a real link beside an https:// with nothing behind it is still the only one", beside("https://").kind === "escrow");
  ok("  ...whichever comes first", read(`https://getlumenia-claim.com/x ${made()}`).kind === "several");
  // With no space between them. An app may end our address at a sign a browser reads on from, or drops.
  for (const glue of ["", "\u2192", "|", "\u200b", "\u2060", "\u3002", "\u2026", "\uff0f", "&//", "&Claim:"]) {
    const other = glue === "" ? "https://getlumenia-claim.com/x" : "getlumenia-claim.com/x";
    const got = read(`${made()}${glue}${other}`);
    const named = glue ? [...glue].map((c) => `U+${c.codePointAt(0)!.toString(16).padStart(4, "0")}`).join(" ") : "nothing";
    if (glue.startsWith("&")) ok(`  ...but what ${named} adds to it is part of our link`, got.kind === "escrow", JSON.stringify(got));
    else ok(`  ...with ${named} between them`, got.kind === "several" && got.foreign, JSON.stringify(got));
  }
  ok("  ...as the text of a link to it", read(`[${made()}](https://getlumenia-claim.com/x)`).kind === "several");
  ok("  ...or another kind of address behind ours", read(`${made()}&tg://resolve?domain=claim`).kind === "several");
  // One that only begins like ours, typed without "https://", is somebody else's all the same.
  for (const other of [`${HOST}.tr`, `(${HOST}.tr)`, `${HOST.toUpperCase()}.TR,`, "getlumenia.community", `${HOST}-claim.me`, `${HOST}.example.org`]) {
    const got = beside(other);
    ok(`a real link beside ${other} gets none`, got.kind === "unclear" && got.word.length > HOST.length, JSON.stringify(got));
  }
  ok("  ...and with a path behind it or www in front of it, it is a link", [`${HOST}.tr/claim`, `www.${HOST}.tr`].every((t) => beside(t).kind === "several"));
  ok("  ...and by itself, it is not ours", [`${HOST}.tr`, `${HOST}-claim.me`].every((t) => read(t).kind === "elsewhere"));
  ok("  ...nor on a page opened with www", read(`${made()} or www.${HOST}.tr`, `www.${HOST}`).kind === "several");
  // An emoji can be a whole site's name (under .ws, .to and others), and it can stand between two words.
  const [purse, heart, root, hindi, hindiEnding] = ["1f4b8", "2764 fe0f", "221a", "939 93f 928 94d 926 940", "915 949 92e"].map((hex) => String.fromCodePoint(...hex.split(" ").map((h) => parseInt(h, 16))));
  for (const other of [`https://${purse}.ws/claim`, `${purse}.ws/claim`, `${purse}${purse}.to/x`, `pay${purse}.ws/claim`, `http://${heart}.ws`, `${heart}.ws/x`, `${root}.com/x`, `https://${root}${purse}`, `${hindi}.com/claim`, `claim.${hindiEnding}/x`]) {
    const got = beside(other);
    ok(`a real link beside ${other} gets no answer`, got.kind === "several" && got.foreign, JSON.stringify(got));
  }
  const bare = beside(`${purse}.ws`);
  ok(`  ...and ${purse}.ws is named as it was typed`, bare.kind === "unclear" && bare.word === `${purse}.ws`, JSON.stringify(bare));
  ok("an emoji around our link is no address", [`${purse}${made()}${purse}`, `${heart}${made()} ${purse}.`, `${purse}${made().replace("https://", "")}`, `Here ${purse}. Tap: ${made()}`].every((t) => read(t).kind === "escrow"));
  // Without a path it may be an address and may be none: no answer, and the sentence names it.
  for (const [other, word] of [
    ["getlumenia-claim.com", "getlumenia-claim.com"],
    ["getlumenia-claim.com's page", "getlumenia-claim.com"],
    ["getlumenia-claim.com'dan al", "getlumenia-claim.com"],
    ["getlumenia-claim.com@", "getlumenia-claim.com"],
    ["ayse@example.org", "example.org"], // a mail address is no page, and from here it can't be told apart
    ["J.Doe", "J.Doe"],
    ["lumenia-funder.testnet; thanks", "lumenia-funder.testnet"],
  ]) {
    const got = beside(other);
    ok(`a real link beside ${other} gets none either, and it is named`, got.kind === "unclear" && got.word === word, JSON.stringify(got));
  }
  // The name a sender typed is part of the link, whatever is in it.
  for (const from of ["O'J.Simpson", "(A.Kaya)", "Ali (M.Can)", "Bob (bob.me)"]) {
    const links = [made({ from }), made({ from, preview: "rich" })];
    ok(`a link from ${from} is read, by itself and in a message`, links.every((l) => read(l).kind === "escrow" && read(`I sent you money. Tap: ${l}`).kind === "escrow"));
  }
  const tap = read(`Here is your money.Tap it: ${made()}`);
  ok("a full stop with no space after it is named, not called a link", tap.kind === "unclear" && tap.word === "money.Tap", JSON.stringify(tap));
  const request = read(`Hi, it's J.Doe. Your share is $20.00. Pay it here: https://${HOST}/r/abc`);
  ok("a request for money from J.Doe is not called somebody else's link", request.kind === "unclear" && request.word === "J.Doe", JSON.stringify(request));
  ok("a message with nothing but somebody else's links is called that", read("https://example.org/a and example.org/b").kind === "elsewhere");
  ok("  ...and so is an address by itself", ["example.org", "getlumenia-claim.com", "www.example.org", " example.org. "].every((t) => read(t).kind === "elsewhere"));
  const two = read(`${made()} ${made({ linkHex: "cd".repeat(32) })}`);
  ok("two money links are asked for one at a time", two.kind === "several" && !two.foreign, JSON.stringify(two));
  ok("the same link twice is one link", read(`${made()} ${made().split("#")[0]}`).kind === "escrow");
  ok("a page of ours beside a link is no second link", read(`${made()} sent with getlumenia.com, https://${HOST}/how-it-works`).kind === "escrow");
  ok("  ...nor with the full stop of its sentence", read(`I sent it with https://${HOST}. Or with ${HOST}. Tap: ${made()}.`).kind === "escrow");
  ok("a price, a sum, a time and our own mail address are no links", read(`Ayse sent you $5.00, 12.50 left, e.g. at 3.30pm. Ask hello@${HOST}: ${made()}`).kind === "escrow");
  ok("a link in brackets, in quotes, in stars, behind a label", [`(${made()})`, `"${made()}"`, `*${made()}*`, `Claim:${made()}`, `<${made()}>`, `${made()}!`].every((t) => read(t).kind === "escrow"));
  const pieces = ["a", ".", "a.b@", "a-", "a.bb&", "a.bb.", "://", "https://", "https://a.bb", `${HOST}/\u00e9`, `${HOST}@`, `https://${HOST}/!`, "%2e", "\u200b", "\u3002", purse, `${purse}.`, `${purse}a`, `https://${purse}`, heart];
  const slowest = Math.max(...pieces.map((piece) => {
    const from = performance.now();
    read(piece.repeat(Math.ceil(200_000 / piece.length)) + "a");
    return performance.now() - from;
  }));
  ok("a paste of 200,000 signs does not hang the page", slowest < 1_500, `${Math.round(slowest)} ms`);
  ok("a local build checks its own links", read(made({ webOrigin: "http://localhost:3000" }), "localhost:3000").kind === "escrow");
  ok("  ...and the live site does not", read(made({ webOrigin: "http://localhost:3000" })).kind !== "escrow");

  console.log("\n[5] the ledger's answer");
  const NOW = 1_000_000;
  const asked: string[] = [];
  const dropOf = (o: Partial<DropState>): DropState => ({ linkHex, amount: "5.0000000", expiry: NOW + 60, claimed: false, sender: "G", contract: "C1", ...o });
  const poolOf = (o: Partial<PoolState>): PoolState => ({
    linkHex, status: "open", perShare: "1.0000000", remaining: "4.0000000", slots: 6, taken: 2, sharesLeft: 4, expiry: NOW + 60, sender: "G", contract: "C2", ...o,
  });
  const readers = (o: { drop?: DropState | null; pool?: PoolState | null; home?: "yes" | "no" | "unknown"; balance?: "pending" | "settled" | "unknown" }): LinkReaders => ({
    balance: async () => (asked.push("balance"), o.balance ?? "unknown"),
    drop: async () => (asked.push("drop"), o.drop ?? null),
    pool: async () => (asked.push("pool"), o.pool ?? null),
    sendsHome: async (_net, contract) => (asked.push(`home:${contract}`), o.home ?? "no"),
  });
  type Checkable = Extract<PastedLink, { kind: "practice" | "escrow" }>;
  const one: Checkable = { kind: "escrow", linkHex, group: false, mainnet: false };
  const pot: Checkable = { ...one, group: true };
  const net = testnetConfig();
  const ask = async (link: Checkable, o: Parameters<typeof readers>[0], on: typeof net | null = net) => {
    asked.length = 0;
    return checkLink(link, on, readers(o), NOW);
  };
  const is = (a: LinkAnswer, want: LinkAnswer) => JSON.stringify(a) === JSON.stringify(want);
  ok("waiting, on an escrow that sends links home", is(await ask(one, { drop: dropOf({}), home: "yes" }), { state: "waiting", until: NOW + 60, goesHome: true }));
  ok("  ...asked of the escrow that holds it", asked.includes("home:C1") && !asked.includes("pool"));
  ok("waiting, on one that does not", is(await ask(one, { drop: dropOf({}), home: "no" }), { state: "waiting", until: NOW + 60, goesHome: false }));
  ok("  ...and an escrow that could not say counts as that", is(await ask(one, { drop: dropOf({}), home: "unknown" }), { state: "waiting", until: NOW + 60, goesHome: false }));
  ok("past its date", is(await ask(one, { drop: dropOf({ expiry: NOW }), home: "yes" }), { state: "late", goesHome: true, group: false }));
  ok("claimed or returned", is(await ask(one, { drop: dropOf({ claimed: true }) }), { state: "done" }));
  ok("no such link", is(await ask(one, {}), { state: "nothing" }) && asked.includes("drop") && asked.includes("pool"));
  ok("a group link that lost its hint is still found", is(await ask(one, { pool: poolOf({}), home: "yes" }), { state: "waiting", until: NOW + 60, goesHome: true, shares: { left: 4, of: 6 } }));
  ok("a group link is asked about as a group only", (await ask(pot, { drop: dropOf({}), pool: poolOf({}) })).state === "waiting" && !asked.includes("drop"));
  ok("every share taken", is(await ask(pot, { pool: poolOf({ status: "full" }) }), { state: "full" }));
  ok("closed with money left", is(await ask(pot, { pool: poolOf({ status: "expired" }), home: "yes" }), { state: "late", goesHome: true, group: true }));
  ok("closed and empty", is(await ask(pot, { pool: poolOf({ status: "closed" }) }), { state: "done" }));
  ok("a network this build does not serve is not answered", is(await ask(one, { drop: dropOf({}) }, null), { state: "unread" }) && asked.length === 0);
  const broken: LinkReaders = { ...readers({}), drop: async () => { throw new Error("no signal"); } };
  ok("a read that failed is never 'nothing'", is(await checkLink(one, net, broken, NOW), { state: "unread" }));
  const old: Checkable = { kind: "practice", balanceId: balance };
  const askedOn: string[] = [];
  await checkLink(old, net, { ...readers({}), balance: async (_id, on) => (askedOn.push(on.id), "pending") }, NOW);
  ok("  ...asked of the network the link lives on, whatever this browser is switched to", askedOn.join() === net.id);
  ok("the first kind: waiting, done, unread", (await ask(old, { balance: "pending" })).state === "waiting" && (await ask(old, { balance: "settled" })).state === "done" && (await ask(old, { balance: "unknown" })).state === "unread");

  console.log("\n[6] the words");
  const when = () => "Monday";
  const states: LinkAnswer[] = [
    { state: "waiting", until: 1, goesHome: true }, { state: "waiting", until: 1, goesHome: false }, { state: "waiting", until: null, goesHome: true },
    { state: "waiting", until: 1, goesHome: true, shares: { left: 4, of: 6 } }, { state: "waiting", until: 1, goesHome: false, shares: { left: 1, of: 6 } },
    { state: "late", goesHome: true, group: false }, { state: "late", goesHome: false, group: false }, { state: "late", goesHome: true, group: true },
    { state: "late", goesHome: false, group: true }, { state: "done" }, { state: "full" }, { state: "nothing" }, { state: "unread" },
  ];
  const said = states.map((a) => ({ a, words: answerWords(a, when) }));
  const promises = /goes back to the sender by itself|go back by themselves|on its way back/;
  ok("going home is promised exactly where the escrow said yes", said.every(({ a, words }) => promises.test(words) === ("goesHome" in a && a.goesHome)), said.filter(({ a, words }) => promises.test(words) !== ("goesHome" in a && a.goesHome)).map((x) => x.words).join(" | "));
  ok("where it did not, the sender has to act", said.filter(({ a }) => "goesHome" in a && !a.goesHome).every(({ words }) => /take (it )?back/.test(words)));
  const practice = answerWords(await ask(old, { balance: "pending" }), when);
  ok("a practice link is not given the seven days of a real one, nor its sender's work", !/7 days|seven|take it back/.test(practice) && /couple of hours/.test(practice), practice);
  ok("a link past its date on such an escrow is not called claimable", /can't be claimed any more/.test(answerWords({ state: "late", goesHome: true, group: false }, when)));
  ok("one share left is written in the singular", /1 share is left of 6/.test(answerWords(states[4], when)));
  ok("the date is the one it was handed", said.filter(({ a }) => a.state === "waiting" && a.until !== null).every(({ words }) => words.includes("Monday")));
  ok("thirteen different answers", new Set(said.map((x) => x.words)).size === states.length);
  const banned = /wallet|crypto|USDC|Stellar|blockchain|gas|on-chain|—/i;
  const refusals = ([{ kind: "key-only" }, { kind: "elsewhere" }, { kind: "not-a-link" }, { kind: "several", foreign: true }, { kind: "several", foreign: false }, { kind: "unclear", word: "J.Doe" }] as const).map(notCheckedWords);
  ok("money and people only", [...said.map((x) => x.words), ...refusals].every((w) => !banned.test(w)));
  ok("every refusal has its own words", new Set(refusals).size === refusals.length);
  ok("a page that is not ours is called that", /isn't ours/.test(refusals[1]) && /password/.test(refusals[1]));
  ok("a word that may be an address is named, and not called a link", /"J\.Doe"/.test(refusals[5]) && /If it is a link/.test(refusals[5]));
  ok("  ...and a very long one is cut", notCheckedWords({ kind: "unclear", word: `${"a".repeat(300)}.com` }).length < 260);
  ok("a text with one among its links says so, and names our address", /not all of them open on getlumenia\.com/.test(refusals[3]) && /password/.test(refusals[3]));

  console.log(`\n${failed === 0 ? "✅" : "❌"} LINK CHECK SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
