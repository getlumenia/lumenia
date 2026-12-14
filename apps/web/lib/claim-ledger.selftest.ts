/**
 * Claim-ledger self-test: the rules the v2 claim screen follows when it turns an escrow read into
 * what it shows (lib/claim-ledger.ts). A private link carries no amount, so these rules are the only
 * thing between a slow RPC and a screen that tells somebody the wrong story about their money.
 *
 *   [a] one look at a drop: an error, an empty answer, a live record, a spent record (before and
 *       after a tap)
 *   [b] which readings may replace which: a non-answer never replaces an answer, and nothing replaces
 *       a settled screen
 *   [c] the patience timer and the settled screen
 *   [d] one look at a pot: the figure and the button, or the settled screen up front
 *   [e] the settled screens' own sentences (lib/claim-words.ts): what each answer licenses and no
 *       more, "by itself" only where the escrow sends links home, and nobody called "Someone" in the
 *       middle of a sentence
 *   [f] an escrow that would not take a deposit, in words (lib/deposit-refusal.ts)
 *   [g] how many shares a group link has left, after this phone took one
 *
 * RUN: pnpm --filter @lumenia/web test:claimledger   (offline, no keys, no network)
 */
import { afterPatience, afterSettled, decideDrop, decidePool, keepAnswer, recount, withAnswer, type LedgerRead, type PoolLook } from "./claim-ledger";
import { goneCopy, senderFirst, senderIn, settledCopy, type SettledAnswer } from "./claim-words";
import { copy } from "./copy";
import { DepositRefusedError, depositRefusalOf, depositRefusalWords, type DepositRefusal } from "./deposit-refusal";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (cond) passed++;
  else failed++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

const READING: LedgerRead = { phase: "reading" };
const AMOUNT: LedgerRead = { phase: "amount", amount: "0.2000000" };
const UNREAD: LedgerRead = { phase: "unread" };
const NONE: LedgerRead = { phase: "none" };
const SPENT: LedgerRead = { phase: "spent" };
const OFF: LedgerRead = { phase: "off" };

console.log("============================================================");
console.log(" SELF-TEST - claim ledger (what the v2 claim screen may say about the amount)");
console.log("============================================================\n");

console.log("[a] one look at a one-to-one drop");
const err = decideDrop({ kind: "error" }, false);
ok("an RPC that could not be asked is 'unread', never an empty link", same(err.ledger, UNREAD) && err.settle === null && !err.answered);
const none = decideDrop({ kind: "none" }, false);
ok("every escrow answered and none holds it: 'none', and keep asking (an RPC can lag a fresh deposit)", same(none.ledger, NONE) && none.settle === null && !none.answered);
const live = decideDrop({ kind: "drop", amount: "0.2000000", claimed: false }, false);
ok("a live record shows its figure and stops the asking", same(live.ledger, AMOUNT) && live.settle === null && live.answered);
const spentFirst = decideDrop({ kind: "drop", amount: "0.2000000", claimed: true }, false);
ok("a spent record before any tap settles the screen up front, naming the escrow's figure", same(spentFirst.ledger, SPENT) && same(spentFirst.settle, { amount: "0.2000000", why: "claimed" }) && spentFirst.answered);
const spentTapped = decideDrop({ kind: "drop", amount: "0.2000000", claimed: true }, true);
ok("...but once a tap was accepted the claim answers, and a read never swaps the screen under it", spentTapped.settle === null && same(spentTapped.ledger, AMOUNT));
const liveTapped = decideDrop({ kind: "drop", amount: "1.0000000", claimed: false }, true);
const expiredFirst = decideDrop({ kind: "drop", amount: "0.2000000", claimed: false, expired: true }, false);
ok("an expired one-to-one link on an escrow that sends links home settles the screen up front, as expired", same(expiredFirst.ledger, SPENT) && same(expiredFirst.settle, { amount: "0.2000000", why: "expired" }) && expiredFirst.answered);
const expiredTapped = decideDrop({ kind: "drop", amount: "0.2000000", claimed: false, expired: true }, true);
ok("...and after a tap the claim's own answer speaks instead", expiredTapped.settle === null && same(expiredTapped.ledger, AMOUNT));
const claimedAndExpired = decideDrop({ kind: "drop", amount: "0.2000000", claimed: true, expired: true }, false);
ok("a record both spent and past its expiry is the 'already used' screen: the flag is the ledger's fact", claimedAndExpired.settle?.why === "claimed");
ok("a live record read after a tap still shows its figure", same(liveTapped.ledger, { phase: "amount", amount: "1.0000000" }) && liveTapped.settle === null);

console.log("\n[b] which reading may replace which");
ok("a non-answer replaces 'reading'", same(keepAnswer(READING, NONE), NONE) && same(keepAnswer(READING, UNREAD), UNREAD));
ok("a non-answer replaces another non-answer (unread -> none, none -> unread)", same(keepAnswer(UNREAD, NONE), NONE) && same(keepAnswer(NONE, UNREAD), UNREAD));
ok("a non-answer never replaces a figure", same(keepAnswer(AMOUNT, NONE), AMOUNT) && same(keepAnswer(AMOUNT, UNREAD), AMOUNT));
ok("a non-answer never replaces a settled screen", same(keepAnswer(SPENT, NONE), SPENT) && same(keepAnswer(SPENT, UNREAD), SPENT));
ok("an answer replaces a non-answer", same(withAnswer(NONE, AMOUNT), AMOUNT) && same(withAnswer(UNREAD, AMOUNT), AMOUNT) && same(withAnswer(READING, AMOUNT), AMOUNT));
ok("an answer never brings the figure back over a settled screen", same(withAnswer(SPENT, AMOUNT), SPENT));
ok("'off' (no network to ask) is not an answer either", same(keepAnswer(OFF, NONE), NONE));

console.log("\n[c] the patience timer and the settled screen");
ok("patience turns an endless 'reading' into the honest 'unread' line", same(afterPatience(READING), UNREAD));
ok("...and leaves every other state alone", [AMOUNT, UNREAD, NONE, SPENT, OFF].every((l) => same(afterPatience(l), l)));
ok("a settled claim hides the figure", same(afterSettled(), SPENT));
ok("the decisions return fresh objects (no caller can change what the next one gets)", decideDrop({ kind: "none" }, false).ledger !== decideDrop({ kind: "none" }, false).ledger);

console.log("\n[d] one look at a pot");
const pot = (status: PoolLook["status"]): PoolLook => ({ perShare: "1.5000000", status });
const FRESH = { touched: false, asked: false };
const openPot = decidePool(pot("open"), FRESH);
ok("an open pot shows one share and the button", same(openPot.ledger, { phase: "amount", amount: "1.5000000" }) && openPot.settle === null);
for (const status of ["expired", "closed"] as const) {
  const d = decidePool(pot(status), FRESH);
  ok(`a pot that is ${status} settles up front, as expired: nobody has to tap to be told`, same(d.ledger, SPENT) && d.settle === "expired");
}
const fullPot = decidePool(pot("full"), FRESH);
ok("a pot with no share left settles up front, as every share taken", same(fullPot.ledger, SPENT) && fullPot.settle === "already-claimed");
for (const status of ["open", "full", "expired", "closed"] as const) {
  for (const [who, opts] of [["after a tap", { touched: true, asked: false }], ["on a phone that asked for a share before", { touched: false, asked: true }]] as const) {
    const d = decidePool(pot(status), opts);
    ok(`${status}, ${who}: the figure stays, the claim's own answer speaks`, same(d.ledger, { phase: "amount", amount: "1.5000000" }) && d.settle === null);
  }
}

console.log("\n[e] the settled screens' own sentences");
ok("a name stands where the sender is named, and a link without one says 'the sender'", senderIn("Ayse") === "Ayse" && senderFirst("Ayse") === "Ayse" && senderIn(null) === "the sender" && senderFirst(null) === "The sender");
const ANSWERS: SettledAnswer[] = [
  { kind: "already-claimed", link: "single" },
  { kind: "already-claimed", link: "single", amount: "5.0000000" },
  { kind: "already-claimed", link: "group" },
  { kind: "already-yours", link: "group" },
  { kind: "already-yours", link: "group", held: false },
  { kind: "expired", link: "single" },
  { kind: "expired", link: "group" },
  { kind: "expired", link: "group", comesBack: true },
  { kind: "expired", link: "group", comesBack: false },
  { kind: "no-such-drop", link: "single" },
  { kind: "no-such-drop", link: "group" },
];
const CHAIN_WORDS = /\b(wallet|crypto|usdc|stellar|blockchain|gas|on-chain|ledger|escrow|contract|transaction)\b/i;
for (const a of ANSWERS) {
  for (const name of ["Ayse", null]) {
    const s = settledCopy(a, name);
    const what = `${a.kind} ${a.link}${a.amount ? " with its amount" : ""}${a.comesBack === undefined ? "" : ` comesBack ${a.comesBack}`}${a.held === false ? " not held" : ""}, ${name ?? "no name"}`;
    ok(`${what}: a title and whole sentences`, s.title.length > 0 && /\.$/.test(s.body) && /^[A-Z]/.test(s.body));
    ok("  ...nobody is called Someone, and nothing is 'undefined' or 'null'", !/someone|undefined|null/i.test(`${s.title} ${s.body}`), s.body);
    ok("  ...plain words and plain punctuation", !CHAIN_WORDS.test(`${s.title} ${s.body}`) && /^[\x20-\x7e]*$/.test(`${s.title} ${s.body}`), s.body);
  }
}
const body = (a: SettledAnswer, name: string | null = null) => settledCopy(a, name).body;
ok("a used link names both ways the money can have gone, whoever moved it", ["5.0000000", undefined].every((amount) => /was claimed, or it went back to Ayse/.test(body({ kind: "already-claimed", link: "single", amount }, "Ayse"))));
ok("  ...and never says the sender TOOK it back: since 0.4.0 it can have gone back by itself", !/took it back/.test(body({ kind: "already-claimed", link: "single" })));
ok("  ...with the figure only when the escrow gave one", /\$5\.00/.test(body({ kind: "already-claimed", link: "single", amount: "5.0000000" })) && !/\$/.test(body({ kind: "already-claimed", link: "single" })));
const BY_ITSELF = /by itself/;
ok("a closed pot goes back by itself only where its escrow said so", BY_ITSELF.test(body({ kind: "expired", link: "group", comesBack: true })) && !BY_ITSELF.test(body({ kind: "expired", link: "group", comesBack: false })) && !BY_ITSELF.test(body({ kind: "expired", link: "group" })));
ok("  ...and everywhere else it is the sender's to take back", /the sender's to take back/.test(body({ kind: "expired", link: "group" })));
ok("an expired one-to-one link exists only on an escrow that sends links home, and says so", BY_ITSELF.test(body({ kind: "expired", link: "single" })));
ok("no other answer promises that anything moves by itself", ANSWERS.filter((a) => a.kind !== "expired").every((a) => !BY_ITSELF.test(body(a))));
ok("the way home is offered only where there may be money on this phone", ANSWERS.every((a) => settledCopy(a, null).home === ((a.kind === "already-claimed" && a.link === "single") || (a.kind === "already-yours" && a.held !== false))));
ok("bringing an account back is offered only when its key has left this phone", ANSWERS.every((a) => Boolean(settledCopy(a, null).restore) === (a.kind === "already-yours" && a.held === false)));

console.log("\n[e2] the older one-to-one page, once its balance is gone");
{
  const LINK = "GLINK";
  const SENDER = "GSENDER";
  const used = goneCopy(LINK, LINK, "Ada");
  const back = goneCopy(SENDER, LINK, "Ada");
  const unread = goneCopy(null, LINK, "Ada");
  const all = [used, back, unread, goneCopy(LINK, null, null), goneCopy(SENDER, LINK, null), goneCopy(null, null, null)];
  ok("the link's own account emptied it: used, and the way home is offered", /already been used/.test(used.title) && used.home && !/took it back/.test(used.body));
  ok("somebody else emptied it: it went back, with no way home and no claim that it is here", /went back/.test(back.title) && !back.home && !/in your account/.test(back.body) && /^Ada took it back/.test(back.body));
  ok("who could not be read: both are named, neither is asserted", /claimed, or Ada took it back/.test(unread.body) && unread.home);
  ok("a page that has lost the link's key cannot tell whose account it was, and names both", goneCopy(LINK, null, "Ada").body === unread.body);
  ok("a link without a name says 'the sender', never 'Someone'", all.slice(3).every((s) => !/Someone/.test(s.body)) && /^The sender took it back/.test(all[4].body));
  ok("none of them says the reader has the money as a fact", all.every((s) => !/You already have/.test(`${s.title} ${s.body}`) && (!/in your account/.test(s.body) || /If you claimed it on this phone/.test(s.body))));
  ok("plain words, plain characters", all.every((s) => !CHAIN_WORDS.test(`${s.title} ${s.body}`) && /^[\x20-\x7e]*$/.test(s.body)));
}

console.log("\n[f] an escrow that would not take a deposit, in words");
const sim = (n: number) => `HostError: Error(Contract, #${n})\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(Contract, #10)]`;
const REFUSALS: [number, DepositRefusal, string | null][] = [
  [17, "link-limit", copy.errors.linkLimit],
  [18, "escrow-limit", copy.errors.escrowLimit],
  [1000, "paused", copy.errors.linksPaused],
  [10, "not-enough", copy.errors.notEnough],
  [12, "clock", copy.errors.clockWrong],
  [1, "other", null],
  [170, "other", null],
];
for (const [n, refusal, words] of REFUSALS) {
  ok(`#${n} is "${refusal}": the first error counts, not the ones the event log repeats`, depositRefusalOf(sim(n)) === refusal);
  const e = new DepositRefusedError("deposit", sim(n));
  ok(`  ...and ${words === null ? "has no sentence of its own" : "has its sentence"}`, e.refusal === refusal && depositRefusalWords(e) === words);
}
ok("text with no contract error in it is 'other'", ["", "Error(WasmVm, MissingValue)", "Error(Auth, InvalidAction)", "timeout"].every((t) => depositRefusalOf(t) === "other"));
ok("the error keeps the text other code reads ('deposit simulation failed: ...')", /^deposit simulation failed: HostError/.test(new DepositRefusedError("deposit", sim(17)).message) && /^group deposit simulation failed: /.test(new DepositRefusedError("group deposit", sim(17)).message));
ok("only that error gets these words: an Error with the same text does not", depositRefusalWords(new Error(`deposit simulation failed: ${sim(17)}`)) === null && depositRefusalWords(null) === null);
const SENTENCES = [copy.errors.linkLimit, copy.errors.escrowLimit, copy.errors.linksPaused, copy.errors.notEnough, copy.errors.clockWrong, copy.errors.linkNotMade];
ok("every one of them says the money has not moved, in plain words", SENTENCES.every((s) => /Your money hasn't moved/.test(s) && !CHAIN_WORDS.test(s) && /^[\x20-\x7e]*$/.test(s)));
ok("  ...and only the ones that another try can fix say to try again", /try again later/i.test(copy.errors.escrowLimit) && /try again later/i.test(copy.errors.linksPaused) && !/try again/i.test(copy.errors.linkLimit) && !/try again/i.test(copy.errors.notEnough));
ok("a wrong clock says what to do first, and does not guess which way it is wrong", /Set the date and time to automatic, then try again/.test(copy.errors.clockWrong) && !/ahead|behind|fast|slow/i.test(copy.errors.clockWrong));

async function counts() {
  console.log("\n[g] the shares left, after this phone took one");
  /** A node that gives these answers in turn (an Error is a look that failed), and how often it was asked. */
  const node = (answers: Array<number | null | Error>) => {
    const at = { asked: 0, waited: 0 };
    const read = async () => {
      const a = answers[Math.min(at.asked++, answers.length - 1)];
      if (a instanceof Error) throw a;
      return a === null ? null : { sharesLeft: a };
    };
    return { at, read, wait: async (ms: number) => void (at.waited += ms) };
  };
  const left = (p: { sharesLeft: number } | null) => p?.sharesLeft ?? null;
  const fresh = node([2]);
  ok("a node that has the claim already is asked once", left(await recount(fresh.read, 3, fresh.wait)) === 2 && fresh.at.asked === 1 && fresh.at.waited === 0);
  const behind = node([1, 1, 0]);
  ok("a node one ledger behind is asked again until the count moves: never '1 left' under the last share", left(await recount(behind.read, 1, behind.wait)) === 0 && behind.at.asked === 3);
  const others = node([3, 1]);
  ok("somebody else's share in the same moment is the escrow's to say", left(await recount(others.read, 3, others.wait)) === 1);
  const resumed = node([2]);
  ok("a share taken on an earlier visit moves nothing, and the last answer stands", left(await recount(resumed.read, 2, resumed.wait)) === 2 && resumed.at.asked === 5);
  const flaky = node([new Error("429"), null, 2]);
  ok("a look that fails or finds nothing does not end it", left(await recount(flaky.read, 3, flaky.wait)) === 2);
  const down = node([new Error("down")]);
  ok("a node that never answers gives no count at all", (await recount(down.read, 3, down.wait)) === null && down.at.asked === 5);
  const blind = node([2]);
  ok("no count from before the claim: the first answer is taken", left(await recount(blind.read, null, blind.wait)) === 2 && blind.at.asked === 1);
  ok("the whole wait stays under seven seconds", down.at.waited === 6000, `${down.at.waited} ms`);
}

counts().then(
  () => {
    console.log(`\n${failed === 0 ? "PASS" : "FAIL"} CLAIM LEDGER SELF-TEST ${passed}/${passed + failed}`);
    if (failed > 0) process.exit(1);
  },
  (e) => {
    console.error("\nthe suite could not run to its end:", e);
    process.exit(1);
  },
);
