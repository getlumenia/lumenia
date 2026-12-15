/**
 * What a refused send tells the sender (lib/send-refusal.ts), offline.
 *
 * The sentences on the left are the sponsor's own, copied from apps/sponsor/src/lib: caps.ts,
 * send-budget.ts, soroban-relay.ts, rate-limit.ts, client-signed.ts, posted-once.ts and pilot.ts. If one changes there
 * and not here, this suite still passes and the screen falls back to its general line, so change both.
 *
 * RUN: pnpm --filter @lumenia/web test:sendrefusal
 */
import { shortAddress } from "./account-label";
import { copy } from "./copy";
import { pilotLimitReached, pilotRefusal, practiceMoneyWords, sendRefusalWords, sponsorReason } from "./send-refusal";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean, detail: unknown = ""): void {
  if (cond) passed++;
  else failed++;
  console.log(`  ${cond ? "✔" : "✗"} ${label}${cond ? "" : ` ${String(detail)}`}`);
}

/** The error the send code raises for an answer of the service. */
const answer = (status: number, error: string, route = "/v2-deposit") => new Error(`${route} → ${status}: ${JSON.stringify({ error })}`);
const w = copy.sendRefusals;

const CASES: Array<[string, Error, string | null]> = [
  ["one sender's dollars for the day", answer(400, "canary cap: your sends today add up to the per-sender limit of 25.0000000 USDC; try again tomorrow"), w.yourDay("$25")],
  ["one sender's payments for the day", answer(400, "your sends today reached the per-sender limit of 5 sponsored balances; try again tomorrow", "/send-link"), w.yourPayments(5)],
  ["everybody's dollars for the day", answer(400, "canary cap: daily escrow cap of 50.0000000 USDC reached; try again tomorrow"), w.ourDay],
  ["everybody's payments for the day", answer(400, "today's budget of 40 sponsored balances is spent; try again tomorrow", "/send-link"), w.ourDay],
  ["the day's fees", answer(400, "today's sponsor fee budget is spent; try again tomorrow"), w.ourDay],
  ["more than one link may hold", answer(400, "canary cap: amount 6.0000000 USDC exceeds the per-drop cap of 5.0000000 USDC"), copy.errors.linkLimit],
  ["less than the smallest link", answer(400, "canary cap: amount 0.0010000 USDC is below the minimum of 0.0100000 USDC"), w.tooSmall],
  ["a share that is too small", answer(400, "each share is below the minimum we will sponsor (0.0100000 USDC)"), w.shareTooSmall("$0.01")],
  ["too many shares", answer(400, "a group link holds between 2 and 30 shares"), w.shares(2, 30)],
  ["too many tries", answer(429, "per-IP rate limit exceeded"), w.tooMany],
  ["the halt", answer(503, "sponsor temporarily halted"), w.halted],
  ["a busy network", answer(503, "the network is busy; try again shortly"), w.busy],
  ["a transaction past its own deadline", answer(400, "that transaction has expired; build and sign it again"), w.tooLate],
  ["one a fast clock made valid for days", answer(400, "that transaction stays valid for too long; check this device's date and time, then build and sign it again"), w.clockAhead],
  ["a counter that cannot be read", answer(400, "canary cap: daily cap counter unavailable (fail-closed): the store did not answer within 2000 ms"), w.notNow],
  ["no answer at all", new Error("couldn't reach the sponsor"), w.offline],
  ["the pilot's own refusal keeps its own screen", answer(403, "this wallet is not on the pilot allowlist yet"), null],
  ["a reason the service hid", answer(400, "request failed (ref 1a2b)"), null],
  ["an answer that is not JSON", new Error("/v2-deposit → 502: <html>bad gateway</html>"), null],
  ["nothing at all", new Error(""), null],
];

for (const [label, error, expected] of CASES) {
  const got = sendRefusalWords(error);
  ok(label, got === expected, `${JSON.stringify(got)} (expected ${JSON.stringify(expected)})`);
}

const sentences = CASES.flatMap(([, , words]) => (words ? [words] : []));
ok("every one of them says the money has not moved", sentences.every((s) => /Your money hasn't moved/.test(s)));
ok("and none carries the machinery's words", sentences.every((s) => !/sponsor|escrow|usdc|gas|stellar|canary|fee|\{|\d{3}:/i.test(s)), sentences.find((s) => /sponsor|escrow|usdc|gas|stellar|canary|fee|\{|\d{3}:/i.test(s)));
ok("a day's limit never asks for another try today", [w.ourDay, w.yourPayments(5)].every((s) => /tomorrow/.test(s) && !/in a moment|then try again/.test(s)));
ok("the halt never says that links keep working, since it refuses claims too", !/keep working/.test(w.halted) && /keep working/.test(copy.errors.linksPaused));
ok("an escaped quote in the reason does not cut it short", sponsorReason(answer(400, 'the "x" is wrong')) === 'the \\"x\\" is wrong');
ok("a value that is not an error is not a refusal", sendRefusalWords(null) === null && sendRefusalWords(undefined) === null && sponsorReason(42) === "");

const spent = answer(403, "pilot limit reached: 5 transactions used");
ok("an invited account that used its sends is told apart, with how many it had", pilotLimitReached(spent)?.limit === 5 && sendRefusalWords(spent) === null);
ok("  ...a limit of the day too, and one that does not say its number", pilotLimitReached(answer(403, "pilot limit reached: 20 transactions used today"))?.limit === 20 && pilotLimitReached(answer(403, "pilot limit reached"))?.limit === null);
ok("  ...and nobody else is", [answer(403, "this wallet is not on the pilot allowlist yet"), answer(403, "this wallet's pilot access was revoked"), answer(400, "each share is below the minimum"), new Error("pilot limit reached"), null].every((e) => pilotLimitReached(e) === null));

// The pilot's refusal, in words and with the offer that goes with it.
const PAYER = "GABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMNOPQRSTUVWXYZ234";
const refused = (error: string, status = 403) => pilotRefusal(answer(status, error), PAYER, 7);
ok("an account with no sends left is named, with the limit the answer gave, and may ask for more", refused("pilot limit reached: 5 transactions used")?.offer === "no-sends" && /GABC/.test(refused("pilot limit reached: 5 transactions used")!.words) && /all 5 of/.test(refused("pilot limit reached: 5 transactions used")!.words));
ok("  ...or with the limit the app knows, when the answer gave none", /all 7 of/.test(refused("pilot limit reached")?.words ?? ""));
for (const why of ["this wallet is not on the pilot allowlist yet", "this wallet's pilot access was revoked"]) {
  ok(`"${why}" is said in our words, and the money is safe`, refused(why)?.offer === "not-approved" && refused(why)!.words === w.inviteOnly(shortAddress(PAYER)) && /Your money hasn't moved/.test(refused(why)!.words) && !/wallet|allowlist/i.test(refused(why)!.words));
}
ok("a pilot list nobody could read is no verdict on the account", refused("pilot allowlist unavailable (fail-closed)") === null && sendRefusalWords(answer(403, "pilot counter unavailable (fail-closed): no answer")) === w.notNow);
ok("  ...and neither is any other refusal, or a 403 from in front of the service", [refused("sponsor temporarily halted", 503), pilotRefusal(new Error("/v2-deposit -> 403: <html>blocked</html>"), PAYER), pilotRefusal(null, PAYER)].every((r) => r === null));

// Practice money that did not come: the sentences of lib/faucet-budget.ts, the halt, and everything else.
const p = copy.practiceMoney;
const faucet = (status: number, error: string) => new Error(`/faucet -> ${status}: ${JSON.stringify({ error })}`);
ok("practice money: today's is gone, for the account or for the connection", [faucet(400, "this account has taken today's 10 practice dollars; try again tomorrow"), faucet(400, "too much practice money was taken from this connection today; try again tomorrow")].every((e) => practiceMoneyWords(e) === p.today));
ok("  ...a pause and a hurry have their own words", practiceMoneyWords(faucet(503, "sponsor temporarily halted")) === p.paused && practiceMoneyWords(faucet(429, "rate limited")) === p.tooMany);
ok("  ...and anything else is said in one line", [faucet(503, "faucet not configured"), new TypeError("Failed to fetch"), new Error("/faucet -> 202: not seen on the ledger"), null].every((e) => practiceMoneyWords(e) === p.later));
ok("  ...none of it in the machinery's words", Object.values(p).every((s) => !/sponsor|faucet|usdc|halted|testnet|\d{3}/i.test(s)));

console.log(failed === 0 ? `\n ✅ SEND REFUSAL TESTS PASS (${passed}/${passed + failed})` : `\n ❌ SEND REFUSAL TESTS FAIL (${failed} failed)`);
if (failed > 0) process.exit(1);
