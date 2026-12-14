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
 *   [f] an escrow that would not take a deposit, in words (lib/deposit-refusal.ts)
 *
 * RUN: pnpm --filter @lumenia/web test:claimledger   (offline, no keys, no network)
 */
import { afterPatience, afterSettled, decideDrop, keepAnswer, withAnswer, type LedgerRead } from "./claim-ledger";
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

const CHAIN_WORDS = /\b(wallet|crypto|usdc|stellar|blockchain|gas|on-chain|ledger|escrow|contract|transaction)\b/i;
console.log("\n[f] an escrow that would not take a deposit, in words");
const sim = (n: number) => `HostError: Error(Contract, #${n})\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(Contract, #10)]`;
const REFUSALS: [number, DepositRefusal, string | null][] = [
  [17, "link-limit", copy.errors.linkLimit],
  [18, "escrow-limit", copy.errors.escrowLimit],
  [1000, "paused", copy.errors.linksPaused],
  [10, "not-enough", copy.errors.notEnough],
  [1, "other", null],
  [12, "other", null],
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
const SENTENCES = [copy.errors.linkLimit, copy.errors.escrowLimit, copy.errors.linksPaused, copy.errors.notEnough, copy.errors.linkNotMade];
ok("every one of them says the money has not moved, in plain words", SENTENCES.every((s) => /Your money hasn't moved/.test(s) && !CHAIN_WORDS.test(s) && /^[\x20-\x7e]*$/.test(s)));
ok("  ...and only the ones that another try can fix say to try again", /try again later/i.test(copy.errors.escrowLimit) && /try again later/i.test(copy.errors.linksPaused) && !/try again/i.test(copy.errors.linkLimit) && !/try again/i.test(copy.errors.notEnough));

console.log(`\n${failed === 0 ? "PASS" : "FAIL"} CLAIM LEDGER SELF-TEST ${passed}/${passed + failed}`);
if (failed > 0) process.exit(1);
