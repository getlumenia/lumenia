/**
 * Group-link self-test - the pure decisions behind a link that holds a pot of shares
 * (lib/lumendrop.ts). No network, no keys, no escrow: everything here is a function of its inputs.
 *
 * Why these five, and not the happy path: each one is a place where a plausible line of code tells a
 * room of people something the ledger never said, or hands a key parser something that is not a key.
 *
 *   - the `g` hint. It rides in a query anyone can rewrite, and a clamped or float-parsed value
 *     would print a share count the escrow never agreed to.
 *   - the pot. The contract floor-divides `amount / slots`, so a pot that is not an exact multiple
 *     of the share strands dust nobody can claim until the sender takes it back.
 *   - the pool's state. `reclaim_pool` sets remaining = 0 AND claimed = slots together, so a pool the
 *     sender emptied reads with every slot marked taken. Any count derived from a total minus
 *     `remaining` reports a take-back as a full payout - and the deployed Pool struct carries no
 *     total to derive it from in the first place.
 *   - what a phone that already asked may say. "You already took your share, it's in your account on
 *     this phone" is unfalsifiable to the person reading it, so it may only be printed after
 *     somebody looked, and never off a read that failed.
 *   - what rides behind the key. A private link carries the sender's name and the lock marker after
 *     the '#', and a reader that does not split them off hands lib/claim-password.ts `S...&s=Ayse`,
 *     which is a bad secret: every private link would fail to open.
 *   - a claim the relayer stopped watching (its 202): settled from the claim transaction and the
 *     payout account on a fake clock, never from the escrow's `claimed` flag, which a take-back sets
 *     too; and claimV2 itself, with the RPC and the sponsor faked, hands the 202 back as
 *     confirmed:false whatever body it carries.
 *
 * RUN: pnpm --filter @lumenia/web exec tsx lib/lumendrop.selftest.ts   (offline, no keys, no network)
 */
import { Account, Keypair, Networks, rpc, xdr } from "@stellar/stellar-sdk";
import { readFileSync } from "node:fs";
import { makeLinkSeed, parseLinkFragment, passwordFragment } from "./claim-password";
import { loadContacts } from "./contacts";
import { testnetConfig, type NetworkConfig } from "./network";
import {
  CLAIM_SETTLE,
  claimMessageBytes,
  claimV2,
  readRelayReply,
  settleUnconfirmedClaim,
  type ClaimSettleReaders,
  groupTotal,
  isTerminalClaimOutcome,
  MAX_POOL_SLOTS,
  MIN_POOL_SLOTS,
  parseSlots,
  poolStatusOf,
  resumeDecision,
  splitGroupHint,
  v2LinkUrl,
  type ClaimLatch,
  type PreparedDeposit,
} from "./lumendrop";
import {
  UNCONFIRMED_SEND_WINDOW_MS,
  askFrom,
  confirmedSentRecord,
  forgetSent,
  openPay,
  openSend,
  payIdOf,
  pendingPayRecord,
  pendingSentRecord,
  readSentRecords,
  saveSent,
  sentIdOf,
  type SentRecord,
  shownStatus,
} from "./sent-links";
import { confirmSend } from "./refused-sends";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`  ✔ ${label}`);
  } else {
    failed++;
    console.log(`  ✗ ${label}`);
  }
}

/** USDC in integer stroops - the reference the exact-multiple cases are measured against. */
function stroops(dec: string): bigint {
  const [whole, frac = ""] = dec.trim().split(".");
  return BigInt(whole || "0") * 10_000_000n + BigInt(`${frac}0000000`.slice(0, 7));
}

/** The float multiplication this deliberately does not do. */
function floatTotal(perShare: string, slots: number): string {
  return (Number.parseFloat(perShare) * slots).toString();
}

const HOUR = 3600;
const now = 1_760_000_000; // a fixed "now" so nothing here depends on when it runs

async function main() {
  console.log("============================================================");
  console.log(" SELF-TEST - group links");
  console.log("============================================================\n");

  // --- the share count is a hint, and a hostile hint is ignored ----------------------------------
  console.log("[1] reading the `g` hint");
  ok('"6" reads as six shares', parseSlots("6") === 6);
  ok("  ...and the bounds are the relay's bounds", parseSlots(String(MIN_POOL_SLOTS)) === MIN_POOL_SLOTS && parseSlots(String(MAX_POOL_SLOTS)) === MAX_POOL_SLOTS);
  ok('"1" is ignored - a one-share pool is a single link with extra steps', parseSlots("1") === null);
  ok('"0" is ignored', parseSlots("0") === null);
  ok(`"${MAX_POOL_SLOTS + 1}" is ignored, not clamped to ${MAX_POOL_SLOTS}`, parseSlots(String(MAX_POOL_SLOTS + 1)) === null);
  ok("  ...because a clamped count would print a number the escrow never agreed to", parseSlots("999") === null);
  ok('"6.5" is ignored', parseSlots("6.5") === null);
  ok('"-3" is ignored', parseSlots("-3") === null);
  ok('"0x6" is not read as 6', parseSlots("0x6") === null);
  ok('"6e0" is not read as 6', parseSlots("6e0") === null);
  ok('"" is ignored', parseSlots("") === null);
  ok("a missing hint is ignored", parseSlots(undefined) === null && parseSlots(null) === null);
  ok("a repeated query param reads the first", parseSlots(["6", "30"]) === 6);
  ok("whitespace around it survives", parseSlots(" 6 ") === 6);

  // --- the count travels twice, because chat apps trim queries -----------------------------------
  // The fragment is the key. If the `g` copy is not split off before lib/claim-password.ts sees it,
  // every group link is a bad secret, so this is asserted against a REAL keypair rather than a
  // look-alike string.
  console.log("\n[2] the copy that rides in the #fragment");
  const kp = Keypair.random();
  const carried = splitGroupHint(`${kp.secret()}&g=6`);
  ok("the share count comes out of the fragment", carried.slots === 6);
  ok("  ...and the key comes out byte-identical", carried.fragment === kp.secret());
  ok("  ...and still opens the same link", Keypair.fromSecret(carried.fragment).publicKey() === kp.publicKey());

  const locked = splitGroupHint("p1.dGhpcy1pcy1ub3QtYS1yZWFsLXNlZWQ&g=3");
  ok("a password-locked fragment keeps its seed", locked.fragment === "p1.dGhpcy1pcy1ub3QtYS1yZWFsLXNlZWQ" && locked.slots === 3);

  const hashed = splitGroupHint(`#${kp.secret()}&g=4`);
  ok("a leading # is not part of the key", hashed.fragment === kp.secret() && hashed.slots === 4);

  const plain = splitGroupHint(kp.secret());
  ok("a single link's fragment is untouched", plain.fragment === kp.secret() && plain.slots === null);

  const nonsense = splitGroupHint(`${kp.secret()}&g=600`);
  ok("an out-of-bounds hint is dropped", nonsense.slots === null);
  ok("  ...and never becomes part of the key", nonsense.fragment === kp.secret());

  // --- the pot is an exact multiple of the share --------------------------------------------------
  console.log("\n[3] the pot the contract will floor-divide");
  ok('$2.50 x 6 is exactly $15', groupTotal("2.50", 6) === "15.0000000");
  ok("  ...and divides back to the share with nothing left over", stroops(groupTotal("2.50", 6)) / 6n === stroops("2.50") && stroops(groupTotal("2.50", 6)) % 6n === 0n);

  let exact = true;
  let dividesBack = true;
  for (const [perShare, slots] of [
    ["0.01", 30],
    ["0.07", 3],
    ["1", 2],
    ["3.33", 7],
    ["15", 6],
    ["0.03", 29],
  ] as [string, number][]) {
    const total = groupTotal(perShare, slots);
    if (stroops(total) !== stroops(perShare) * BigInt(slots)) exact = false;
    // What the contract does: amount / slots, floor. It must land back on the share exactly.
    if (stroops(total) / BigInt(slots) !== stroops(perShare)) dividesBack = false;
  }
  ok("every pot is the share times the count, in stroops", exact);
  ok("  ...so the contract's floor division strands no dust", dividesBack);
  ok('a float would have said $0.21000000000000002 for 0.07 x 3', floatTotal("0.07", 3) !== "0.21" && groupTotal("0.07", 3) === "0.2100000");

  // --- the four states a pool can be in ------------------------------------------------------------
  console.log("\n[4] what a pool can still do");
  const open = poolStatusOf({ remaining: stroops("10"), slots: 6, claimed: 2, expiry: now + HOUR }, now);
  ok("shares left, before the deadline → open", open === "open");

  const full = poolStatusOf({ remaining: 0n, slots: 6, claimed: 6, expiry: now + HOUR }, now);
  ok("every share taken, before the deadline → full", full === "full");

  const expired = poolStatusOf({ remaining: stroops("10"), slots: 6, claimed: 2, expiry: now - 1 }, now);
  ok("money still on it, past the deadline → expired (the sender can take it back)", expired === "expired");

  // THE TRAP. reclaim_pool sets remaining = 0 AND claimed = slots in the same write, so a pool the
  // sender emptied is indistinguishable from a fully-claimed one by the counter alone. It is its own
  // state, and the screens branch on it before they print any count.
  const reclaimed = poolStatusOf({ remaining: 0n, slots: 6, claimed: 6, expiry: now - 1 }, now);
  ok("emptied and past the deadline → closed, NOT full", reclaimed === "closed");

  // The count the screens render. Derived from `claimed`, because there is nothing else: the
  // deployed Pool struct has no `amount` field, so "total minus remaining" is not computable - and
  // substituting amount_per x slots reads one low for the pool's whole life whenever the pot carries
  // dust.
  const mid = { remaining: stroops("2.50") * 4n, slots: 6, claimed: 2, expiry: now + HOUR };
  ok("two taken out of six, read off `claimed`", mid.claimed === 2 && mid.slots - mid.claimed === 4);
  ok("  ...and the state agrees there is still something to take", poolStatusOf(mid, now) === "open");

  // The contract's own second guard: it refuses a share when `remaining < amount_per` even if the
  // counter disagrees. A pool that cannot pay another share is not open, whatever the counter says.
  const drained = poolStatusOf({ remaining: 0n, slots: 6, claimed: 3, expiry: now + HOUR }, now);
  ok("nothing left to pay a share with → not open", drained !== "open");

  // --- what a phone that already asked may say -----------------------------------------------------
  console.log("\n[5] the device latch, after looking");
  const latch: ClaimLatch = { state: "attempted", payout: Keypair.random().publicKey(), link: "group", at: now * 1000 };

  ok("no latch → say nothing, this is an ordinary first claim", resumeDecision({ latch: null, payoutUsd: "0", claimable: true }).say === "nothing");

  // Only a confirmed claim writes "taken" (review P1-1, P1-2). The payout may be this phone's home, which
  // every later link pays into, so its balance is evidence of nothing while the link can still pay.
  const taken: ClaimLatch = { ...latch, state: "taken" };
  const everyRead = ([null, "0", "2.5000000"] as const).flatMap((payoutUsd) => ([true, false, null] as const).map((claimable) => ({ payoutUsd, claimable })));
  ok("a confirmed claim is taken whatever the account holds now, a share swept on to another account included", everyRead.every((r) => resumeDecision({ latch: taken, ...r }).say === "taken"));
  ok("an unanswered one is never called taken, whatever the account holds", everyRead.every((r) => resumeDecision({ latch, ...r }).say !== "taken"));
  ok("money in the account, link can still pay → the share is offered, not refused over somebody else's money", resumeDecision({ latch, payoutUsd: "2.5000000", claimable: true }).say === "resume");
  ok("money in the account, link cannot pay → it is over, and the words leave open whose money that is", resumeDecision({ latch, payoutUsd: "0.0000001", claimable: false }).say === "over");
  ok("money in the account, link unreadable → say we are unsure", resumeDecision({ latch, payoutUsd: "2.5000000", claimable: null }).say === "unsure");

  ok("empty account, link can still pay → offer one resume", resumeDecision({ latch, payoutUsd: "0", claimable: true }).say === "resume");
  ok("empty account, link cannot pay → say it was missed", resumeDecision({ latch, payoutUsd: "0", claimable: false }).say === "missed");
  ok("empty account, link unreadable → say we are unsure", resumeDecision({ latch, payoutUsd: "0", claimable: null }).say === "unsure");

  // The rule this whole section exists for: a read that did not happen is not a zero, and it is
  // never grounds for telling somebody where their money is.
  const blind = [true, false, null].map((claimable) => resumeDecision({ latch, payoutUsd: null, claimable }));
  ok("a failed balance read never says anything about the money", blind.every((d) => d.say === "unsure"));
  ok("  ...and in particular never says it is taken", blind.every((d) => d.say !== "taken"));

  // --- a settled answer is a settled answer ----------------------------------------------------------
  console.log("\n[6] which outcomes end the story");
  ok("a paid claim is not a retry question", isTerminalClaimOutcome({ kind: "claimed", hash: "h", publicKey: "G", link: "group" }) === false);
  const settled = (["already-yours", "already-claimed", "no-such-drop", "expired"] as const).map((kind) =>
    isTerminalClaimOutcome(kind === "already-yours" ? { kind, publicKey: "G", link: "group" } : { kind, link: "group" }),
  );
  ok("every settled answer is final - no tap changes it", settled.every(Boolean));

  // --- what rides behind the key in a private link ---------------------------------------------------
  // D2 moved the sender's name and the lock marker out of the query and in behind the key. Each has to
  // come off before lib/claim-password.ts sees the fragment or the link does not open, so this is
  // asserted, again, against a REAL keypair and a REAL p1. seed rather than look-alike strings.
  console.log("\n[7] the name and the lock marker that ride behind the key");
  const named = splitGroupHint(`${kp.secret()}&s=Ayse`);
  ok("the sender's name comes out of the fragment", named.from === "Ayse");
  ok("  ...and the key comes out byte-identical, and still opens the same link", named.fragment === kp.secret() && Keypair.fromSecret(named.fragment).publicKey() === kp.publicKey());
  ok("  ...with no share count and no lock", named.slots === null && named.passwordLocked === false);

  const seed = makeLinkSeed();
  const lockedPrivate = splitGroupHint(`#${passwordFragment(seed)}&s=Ayse&g=3&p=1`);
  ok(
    "a locked group link: the seed, the name, three shares and the lock all come apart",
    lockedPrivate.fragment === passwordFragment(seed) && lockedPrivate.from === "Ayse" && lockedPrivate.slots === 3 && lockedPrivate.passwordLocked,
  );
  const seedBack = parseLinkFragment(lockedPrivate.fragment);
  ok("  ...and the seed is still exactly the seed", seedBack?.kind === "password" && Buffer.from(seedBack.seed).equals(Buffer.from(seed)));

  const hostile = splitGroupHint(`${kp.secret()}&s=${encodeURIComponent("Ay&p=1#S")}`);
  ok('a name like "Ay&p=1#S" comes back as that literal name', hostile.from === "Ay&p=1#S");
  ok("  ...and locks nothing, and leaves the key untouched", hostile.passwordLocked === false && hostile.fragment === kp.secret());
  const smuggled = splitGroupHint(`${kp.secret()}&s=${encodeURIComponent("x&g=6")}`);
  ok('a name like "x&g=6" adds no share count', smuggled.slots === null && smuggled.from === "x&g=6");

  const reordered = splitGroupHint(`${kp.secret()}&p=1&g=6&s=Ayse&x=1`);
  ok(
    "the order behind the key does not matter, and an unknown parameter is ignored",
    reordered.fragment === kp.secret() && reordered.slots === 6 && reordered.passwordLocked && reordered.from === "Ayse",
  );
  const twice = splitGroupHint(`${kp.secret()}&s=Ayse&s=Mallory&p=0&p=1`);
  ok("the first of a repeated parameter wins", twice.from === "Ayse" && twice.passwordLocked === false);
  ok("a pre-D2 fragment (the key and the g copy) carries no name and no lock", carried.from === null && carried.passwordLocked === false);

  const linkHex = Buffer.from(kp.rawPublicKey()).toString("hex");
  const privateGroup = v2LinkUrl({ webOrigin: "https://getlumenia.com", linkHex, amount: "2.50", from: "Ayse", fragment: kp.secret(), slots: 6 });
  const readBack = splitGroupHint(new URL(privateGroup).hash);
  ok(
    "a private group link built by v2LinkUrl reads back: the key, six shares, the name, no lock",
    readBack.fragment === kp.secret() && readBack.slots === 6 && readBack.from === "Ayse" && !readBack.passwordLocked,
  );

  await unconfirmedClaims();
  sentRecords();

  console.log(`\n${failed === 0 ? "✅" : "❌"} GROUP-LINK SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

/* ------------------------- the record a deposit writes before its POST -------------------------
 * /send and /group write a link's `lumenia.sent` record TWICE (lib/sent-links.ts): as "submitted"
 * in the deposit's onPrepared hook, before the POST, and as "confirmed" once the sponsor's 200 or
 * the escrow says the money is there. A pot that landed after the sender left used to have no
 * record at all (the old code wrote one only inside a manual re-check that said landed), so it was
 * listed nowhere and never offered back; and the "don't send it again" refusal lived in React
 * state, so a reload came back to a blank form. These pin the record's two shapes and the refusal. */
function sentRecords(): void {
  console.log("\n[9] the sent record: written before the POST, confirmed after, and a second send refused meanwhile");
  const t = now * 1000;
  const linkHex = "ab".repeat(32);
  const funder = Keypair.random().publicKey();
  const single: PreparedDeposit = {
    link: `https://getlumenia.com/v2/c/${linkHex}#SECRETKEY`,
    linkHex,
    sender: funder,
    retrySafeAfter: t + 120_000,
    innerHash: "cd".repeat(32),
    sequence: "101",
    expiry: now + 7 * 24 * HOUR,
    group: false,
    amount: "2.50",
  };
  const pending = pendingSentRecord(single, { from: "Ayse", locked: true, now: t });
  ok(
    "a one-to-one deposit's pending record: the drop id, the amount, submitted, with its deadline, expiry, name and lock",
    pending.balanceId === linkHex &&
      pending.hasLink === true &&
      pending.amount === "2.50" &&
      pending.phase === "submitted" &&
      pending.retrySafeAfter === single.retrySafeAfter &&
      pending.expiry === single.expiry &&
      pending.from === "Ayse" &&
      pending.fromAddress === funder &&
      pending.locked === true &&
      pending.slots === undefined &&
      pending.perShare === undefined &&
      pending.at === new Date(t).toISOString(),
  );
  ok("  ...and never the link itself", !JSON.stringify(pending).includes("SECRETKEY") && !JSON.stringify(pending).includes("/v2/c/"));
  const pot: PreparedDeposit = { ...single, group: true, slots: 3, amount: "2.50", total: groupTotal("2.50", 3) };
  const pendingPot = pendingSentRecord(pot, { from: "", locked: false, now: t });
  ok(
    "a pot's pending record carries the slots (what makes every reader ask get_pool), the WHOLE pot as its amount, and one share aside",
    pendingPot.slots === 3 && pendingPot.amount === "7.5000000" && pendingPot.perShare === "2.50" && pendingPot.phase === "submitted" && pendingPot.locked === false,
  );
  const unbounded = pendingSentRecord({ ...single, retrySafeAfter: Number.POSITIVE_INFINITY }, { from: "", locked: false, now: t });
  ok("a deposit with no upper time bound stores no deadline, rather than one JSON would turn into null", !("retrySafeAfter" in unbounded) && unbounded.phase === "submitted");
  ok("what was signed is kept with it, so the ledger can be asked by it and not by this phone's clock", pending.signed?.innerHash === single.innerHash && pending.signed.source === funder && pending.signed.sequence === single.sequence && pending.signed.maxTime * 1000 === single.retrySafeAfter && unbounded.signed?.maxTime === 0);

  const confirmed = confirmedSentRecord(pending);
  ok(
    "confirmed: the phase flips, the deadline goes, everything else stays (the date it was first written included)",
    confirmed.phase === "confirmed" && !("retrySafeAfter" in confirmed) && !("signed" in confirmed) && confirmed.balanceId === linkHex && confirmed.at === pending.at && confirmed.locked === true && confirmed.expiry === pending.expiry,
  );
  ok("  ...and the pending record is untouched by it", pending.phase === "submitted" && pending.retrySafeAfter === single.retrySafeAfter);
  ok("the record id is the last eight characters of the drop id", sentIdOf(linkHex) === "abababab" && sentIdOf("00".repeat(36)) === "00000000");
  ok("  ...and of a payment to a person, of what was signed: two payments with one number make one balance id", payIdOf({ innerHash: `${"0".repeat(56)}12345678` }) === "12345678");

  // --- the refusal: a submitted record younger than the window is the open send -------------------
  const legacy: SentRecord = { balanceId: "ef".repeat(32), hasLink: true, amount: "1.00", from: "", at: new Date(t).toISOString() };
  ok("an empty store has no open send", openSend({}, t) === null);
  ok("a submitted record is the open send", openSend({ a1: pending }, t + 60_000)?.id === "a1");
  ok("  ...a confirmed one is not", openSend({ a1: confirmed }, t + 60_000) === null);
  ok("  ...nor a record written before phases existed, which is a confirmed link", openSend({ a1: legacy }, t) === null);
  ok(
    "  ...nor a submitted one older than the window, so a send that could never be settled stops blocking after six hours",
    openSend({ a1: pending }, t + UNCONFIRMED_SEND_WINDOW_MS) === null && openSend({ a1: pending }, t + UNCONFIRMED_SEND_WINDOW_MS - 1)?.id === "a1" && UNCONFIRMED_SEND_WINDOW_MS === 6 * 3600_000,
  );
  ok("  ...a submitted pot blocks a one-to-one send as much as the other way round", openSend({ p1: pendingPot }, t + 1)?.rec.slots === 3);
  const older = { ...pending, at: new Date(t - 60_000).toISOString() };
  ok("two open sends: the newest is the one shown", openSend({ old: older, fresh: pending }, t + 1000)?.id === "fresh" && openSend({ fresh: pending, old: older }, t + 1000)?.id === "fresh");
  ok("a record with an unreadable date never blocks", openSend({ a1: { ...pending, at: "garbage" } }, t) === null);
  ok("a hole in the store never throws", openSend({ a1: null as unknown as SentRecord, a2: pending }, t)?.id === "a2");

  // --- a payment straight to somebody's account: kept before its POST too, settled by its transaction ---
  const payId = "00000000" + "5a".repeat(32);
  const signed = { innerHash: "12".repeat(32), source: funder, sequence: "101", maxTime: now + 180 };
  const paying = pendingPayRecord({ balanceId: payId, signed }, { amount: "5.00", toName: "Ana", toAddress: "GASKER", nonce: "req7", now: t });
  ok(
    "a direct pay's pending record: whom, how much, from which account, and what was signed, so the ledger can be asked after a reload",
    paying.phase === "submitted" && paying.balanceId === payId && paying.amount === "5.00" && paying.toName === "Ana" && paying.toAddress === "GASKER" && paying.fromAddress === funder && paying.hasLink === false && paying.signed?.innerHash === signed.innerHash && paying.nonce === "req7",
  );
  ok("  ...a contact's payment answers no request, and its record names none", !("nonce" in pendingPayRecord({ balanceId: payId, signed }, { amount: "5.00", toName: "Ana", toAddress: "GASKER", nonce: "", now: t })));
  ok("  ...confirmed, it is the plain record of a payment: nothing signed, no request left on it", ["signed", "nonce", "retrySafeAfter"].every((k) => !(k in confirmedSentRecord(paying))) && confirmedSentRecord(paying).toAddress === "GASKER" && confirmedSentRecord(paying).phase === "confirmed");
  ok("an undecided payment is the open payment, not an open link", openPay({ p: paying }, t + 1)?.id === "p" && openPay({ p: paying }, t + 1)?.rec.signed.sequence === "101" && openSend({ p: paying }, t + 1) === null);
  ok("  ...and an undecided link is no open payment", openPay({ a1: pending, p1: pendingPot }, t + 1) === null);
  ok("  ...confirmed, or older than the window, it stops being one", openPay({ p: confirmedSentRecord(paying) }, t + 1) === null && openPay({ p: paying }, t + UNCONFIRMED_SEND_WINDOW_MS) === null);
  ok("  ...and beside a link each is found as what it is", openPay({ a1: pending, p: paying }, t + 1)?.id === "p" && openSend({ a1: pending, p: paying }, t + 1)?.id === "a1");

  // /sent/[id]: what a submitted record shows, given the ledger reader's answer
  ok("the escrow is asked from the account that paid, whoever it was", askFrom({ fromAddress: "GOUTSIDEWALLET" }, "GMINE") === "GOUTSIDEWALLET");
  ok("  ...and from this device's own when the record does not name one", askFrom({}, "GMINE") === "GMINE" && askFrom({ fromAddress: "" }, "GMINE") === "GMINE" && askFrom(null, "GMINE") === "GMINE");

  ok("a submitted record and an escrow that holds the drop: pending, and the deposit is known to have landed", shownStatus(pending, "pending").status === "pending" && shownStatus(pending, "pending").landed === true);
  ok("a submitted record and an empty escrow: not confirmed yet, never settled", shownStatus(pending, "settled").status === "unconfirmed" && shownStatus(pending, "settled").landed === false);
  ok("a submitted record and a read that failed: unknown, nothing confirmed", shownStatus(pending, "unknown").status === "unknown" && shownStatus(pending, "unknown").landed === false);
  ok("a confirmed record keeps the reader's answer: settled stays settled, pending stays pending", shownStatus(confirmed, "settled").status === "settled" && shownStatus(confirmed, "pending").status === "pending" && shownStatus(confirmed, "pending").landed === false);
  ok("a record written before phases existed is a confirmed one here too", shownStatus(legacy, "settled").status === "settled");

  // --- the storage round trip, under a fake localStorage (none of this runs in a browser here) ----
  const store = new Map<string, string>();
  const G = globalThis as unknown as { localStorage?: unknown };
  G.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  try {
    ok("an empty store reads as no records", Object.keys(readSentRecords()).length === 0);
    saveSent("a1", pending);
    ok("saved as submitted, it is read back as the open send, from the network-scoped key", openSend(readSentRecords(), t)?.id === "a1" && [...store.keys()].every((k) => k.startsWith("lumenia.sent.")));
    ok("  ...and the stored text never holds the link", ![...store.values()].some((v) => v.includes("SECRETKEY")));
    confirmSend("a1");
    ok("marked confirmed in place: no open send, the record still there with its first date", openSend(readSentRecords(), t) === null && readSentRecords().a1?.phase === "confirmed" && readSentRecords().a1?.at === pending.at);
    saveSent("b2", pendingPot);
    forgetSent("b2");
    ok("forgotten: gone, the others untouched", readSentRecords().b2 === undefined && readSentRecords().a1?.phase === "confirmed");
    saveSent("p3", paying);
    ok("an undecided payment has paid nobody yet, so it makes no contact", loadContacts().length === 0);
    confirmSend("p3");
    ok("  ...and once it is confirmed it does", loadContacts().map((c) => `${c.name} ${c.address} ${c.lastAmount}`).join() === "Ana GASKER 5.00");
    forgetSent("p3");
    ok("a confirmed payment is never forgotten: only an undecided one can turn out not to have moved", readSentRecords().p3?.phase === "confirmed");
    confirmSend("zz");
    forgetSent("zz");
    ok("confirming or forgetting an id that is not there changes nothing", Object.keys(readSentRecords()).join() === "a1,p3");
    store.set([...store.keys()][0]!, "[1,2]");
    ok("a store holding something else reads as no records", Object.keys(readSentRecords()).length === 0);
    store.set([...store.keys()][0]!, "{not json");
    ok("  ...and so does one that is not JSON", Object.keys(readSentRecords()).length === 0);
  } finally {
    delete G.localStorage;
  }
}

/* ------------------------- a claim the relayer stopped watching -------------------------
 * The relayer's 202 (confirmed:false) is settled by READING, and what it reads decides whether a
 * recipient is told "it's yours", "try again" or "check back". The escrow's `claimed` flag is not
 * among the readers on purpose: LumenDrop sets it on the sender's take-back and on a claim from
 * another device too, so a claim that FAILED behind a take-back read as landed. These pin each
 * verdict to the transaction and the payout account, on a fake clock. */
async function unconfirmedClaims(): Promise<void> {
  console.log("\n[7] a claim the relayer accepted and never saw decided (settleUnconfirmedClaim)");
  const HASH = "ab".repeat(32);
  const DEADLINE = CLAIM_SETTLE.timeboundMs + CLAIM_SETTLE.marginMs; // after the 202 arrived

  /** A ledger in a script: what getTransaction and the payout's balance say at each moment. */
  const ledger = (o: {
    tx?: (t: number) => { status: string } | "throw";
    payout?: (t: number) => bigint | null | "throw";
  }) => {
    let t = 0;
    let txReads = 0;
    const readers: ClaimSettleReaders = {
      transaction: async () => {
        txReads++;
        const a = (o.tx ?? (() => ({ status: "NOT_FOUND" })))(t);
        if (a === "throw") throw new Error("rpc unreachable");
        return a;
      },
      payoutStroops: async () => {
        const a = (o.payout ?? (() => 0n))(t);
        if (a === "throw") throw new Error("horizon unreachable");
        return a;
      },
      now: () => t,
      sleep: async (ms) => void (t += ms),
    };
    return { readers, clock: () => t, reads: () => txReads };
  };
  const settle = (l: ReturnType<typeof ledger>, hash = HASH) => settleUnconfirmedClaim(hash, l.readers, { acceptedAt: 0 });

  const success = ledger({ tx: () => ({ status: "SUCCESS" }) });
  ok("the claim transaction succeeded: claimed, at the first read", (await settle(success)) === "claimed" && success.clock() === 0);
  const refused = ledger({ tx: () => ({ status: "FAILED" }) });
  ok("the claim transaction FAILED (a take-back landed first, say): not-landed, never claimed", (await settle(refused)) === "not-landed");
  const late = ledger({ tx: (t) => (t >= 30_000 ? { status: "SUCCESS" } : { status: "NOT_FOUND" }) });
  ok("not found, then found successful 30 s later: claimed", (await settle(late)) === "claimed" && late.clock() === 30_000);

  const never = ledger({});
  const neverVerdict = await settle(never);
  ok(`never found: not-landed, but only once a read at or past the deadline says so (t=${never.clock()}, deadline=${DEADLINE})`, neverVerdict === "not-landed" && never.clock() >= DEADLINE);
  ok("  ...and not a read earlier: no verdict inside the 60 s time bound plus the margin", never.clock() - CLAIM_SETTLE.stepMs < DEADLINE);

  const arrived = ledger({ payout: (t) => (t >= 10_000 ? 50_000_000n : 0n) });
  ok("not found, but the payout account holds the money: claimed (the second signal)", (await settle(arrived)) === "claimed" && arrived.clock() === 10_000);
  const dark = ledger({ tx: () => "throw", payout: () => "throw" });
  ok("the RPC and Horizon both unreachable for the whole window: unknown, never not-landed", (await settle(dark)) === "unknown");
  const rpcDown = ledger({ tx: () => "throw", payout: (t) => (t >= 4_000 ? 1n : 0n) });
  ok("the RPC down, the money in the payout: claimed", (await settle(rpcDown)) === "claimed");
  const lastReadFailed = ledger({ tx: (t) => (t >= DEADLINE ? "throw" : { status: "NOT_FOUND" }) });
  ok("not found until the deadline, then the read at the deadline fails: unknown (no final answer)", (await settle(lastReadFailed)) === "unknown");
  const odd = ledger({ tx: () => ({ status: "PENDING" }) });
  ok("a status that is not one of the three is not an answer: unknown at the deadline", (await settle(odd)) === "unknown");
  const noHash = ledger({});
  ok("a 202 that named no hash can never be 'not-landed' (nothing to look for): unknown", (await settle(noHash, "")) === "unknown" && noHash.reads() === 0);
  const noHashPaid = ledger({ payout: () => 3n });
  ok("...but the payout's balance can still say claimed", (await settle(noHashPaid, "")) === "claimed");
  /* A RESUMED claim presents the latch's payout, which may be the home account other links' money
     was swept into: its balance says nothing about this claim, so the transaction alone decides. */
  const resumedHome = ledger({ payout: () => 80_000_000n });
  const resumed = await settleUnconfirmedClaim(HASH, resumedHome.readers, { acceptedAt: 0, useBalance: false });
  ok(`a resumed claim whose payout already holds money from elsewhere: not 'claimed' on the balance (the transaction decides; got ${resumed})`, resumed === "not-landed");
  const resumedLanded = ledger({ tx: (t) => (t >= 6_000 ? { status: "SUCCESS" } : { status: "NOT_FOUND" }), payout: () => 80_000_000n });
  ok("...and when its transaction does land, it is claimed", (await settleUnconfirmedClaim(HASH, resumedLanded.readers, { acceptedAt: 0, useBalance: false })) === "claimed");

  console.log("\n[8] what a relay's reply means (readRelayReply, claimV2)");
  ok("202 {hash, confirmed:false}: undecided, with the hash", readRelayReply(202, JSON.stringify({ hash: HASH, confirmed: false }))?.hash === HASH);
  ok("202 {error:'submit unconfirmed', hash}: undecided, with the hash", readRelayReply(202, JSON.stringify({ error: "submit unconfirmed", hash: HASH }))?.hash === HASH);
  ok("202 that is not JSON: undecided, no hash, no crash", readRelayReply(202, "<html>accepted</html>")?.hash === "");
  ok("200 {hash, confirmed:false}: undecided too (the body says so)", readRelayReply(200, JSON.stringify({ hash: HASH, confirmed: false }))?.confirmed === false);
  ok("200 {hash}: not undecided", readRelayReply(200, JSON.stringify({ hash: HASH })) === null);
  ok("400: not undecided (the caller throws its refusal)", readRelayReply(400, JSON.stringify({ error: "group-claim-failed: drop-empty" })) === null);
  ok("a hash that is not 64 hex is not carried", readRelayReply(202, JSON.stringify({ hash: "nope", confirmed: false }))?.hash === "");

  // claimV2 itself, with the RPC and the sponsor faked: the 202 reaches the caller as confirmed:false.
  const proto = rpc.Server.prototype as unknown as {
    getAccount: (id: string) => Promise<Account>;
    simulateTransaction: (tx: unknown) => Promise<unknown>;
  };
  const realGet = proto.getAccount;
  const realSim = proto.simulateTransaction;
  const realFetch = globalThis.fetch;
  proto.getAccount = async (id: string) => new Account(id, "1");
  // Every simulation answers with the same bytes: enough for "this escrow holds the link", and a
  // message a dishonest RPC would like signed.
  const RPC_SAYS = Buffer.from("claim message");
  proto.simulateTransaction = async () => {
    simulated += 1;
    return { result: { auth: [], retval: xdr.ScVal.scvBytes(RPC_SAYS) } };
  };
  const NET: NetworkConfig = { ...testnetConfig(), legacyContracts: [] };
  const payout = Keypair.random().publicKey();
  const linkKey = Keypair.random();
  let lastBody = "";
  let simulated = 0;
  const answer = async (status: number, body: string) => {
    const posted: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      posted.push(String(input));
      lastBody = typeof init?.body === "string" ? init.body : "";
      return new Response(body, { status });
    }) as typeof fetch;
    try {
      return { value: await claimV2({ linkSecret: linkKey.secret(), payout, sponsorUrl: "https://sponsor.invalid", net: NET }), posted };
    } catch (e) {
      return { error: e as Error, posted };
    }
  };
  try {
    const r202 = await answer(202, JSON.stringify({ hash: HASH, confirmed: false }));
    ok("claimV2: a 202 is {hash, confirmed:false}, not a throw", "value" in r202 && r202.value?.confirmed === false && r202.value.hash === HASH);
    ok("  ...posted once, to /v2-claim", r202.posted.length === 1 && r202.posted[0]!.endsWith("/v2-claim"));
    const rSaid = await answer(202, JSON.stringify({ error: "submit unconfirmed", hash: HASH }));
    ok("claimV2: the relay's 'submit unconfirmed' 202 is confirmed:false too", "value" in rSaid && rSaid.value?.confirmed === false && rSaid.value.hash === HASH);
    const rJunk = await answer(202, "accepted");
    ok("claimV2: a 202 that is not JSON is still confirmed:false, and does not crash", "value" in rJunk && rJunk.value?.confirmed === false && rJunk.value.hash === "");
    const r200 = await answer(200, JSON.stringify({ hash: HASH }));
    ok("claimV2: a 200 is confirmed", "value" in r200 && r200.value?.confirmed === true);
    const r400 = await answer(400, JSON.stringify({ error: "group-claim-failed: drop-empty" }));
    ok("claimV2: a 400 is thrown with its body, for the classifier", "error" in r400 && /v2-claim .* 400: .*drop-empty/.test(r400.error!.message));

    /* What the link key signs (PK-1, Tamper.4). The vectors are what the deployed escrows themselves
       returned from `claim_message` on 2026-12-11 for link key 01..20: the current testnet escrow and
       the mainnet one, a single link, a group share, and a payout that is a contract. */
    console.log("\n[8b] the claim message is built here, never read from a server (claimMessageBytes)");
    const VECTORS: { net: string; contract: string; group: boolean; payout: string; hex: string }[] = [
      { net: "testnet", contract: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3", group: false, payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", hex: "01cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001182476af8ae145f8fc82979f5fe092ea226038b4beddc0df4d5c0d74e2c6a6dd0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f200000001200000000000000000000000000000000000000000000000000000000000000000000000000000000" },
      { net: "testnet", contract: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3", group: true, payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", hex: "02cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001182476af8ae145f8fc82979f5fe092ea226038b4beddc0df4d5c0d74e2c6a6dd0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f200000001200000000000000000000000000000000000000000000000000000000000000000000000000000000" },
      { net: "testnet", contract: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3", group: false, payout: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", hex: "01cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001182476af8ae145f8fc82979f5fe092ea226038b4beddc0df4d5c0d74e2c6a6dd0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b" },
      { net: "public", contract: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", group: false, payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", hex: "017ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f200000001200000000000000000000000000000000000000000000000000000000000000000000000000000000" },
      { net: "public", contract: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", group: true, payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", hex: "027ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f200000001200000000000000000000000000000000000000000000000000000000000000000000000000000000" },
      { net: "public", contract: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", group: false, payout: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", hex: "017ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b" },
    ];
    const LINK_01_20 = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
    for (const v of VECTORS) {
      const built = claimMessageBytes({ group: v.group, passphrase: v.net === "public" ? Networks.PUBLIC : Networks.TESTNET, contract: v.contract, linkPublicKey: LINK_01_20, payout: v.payout });
      ok(`${v.net} ${v.group ? "group share" : "single link"}, payout ${v.payout[0]}...: the bytes the escrow itself returns (${built.length} bytes)`, built.toString("hex") === v.hex);
    }
    const base = { group: false, passphrase: Networks.TESTNET, contract: NET.contract, linkPublicKey: linkKey.rawPublicKey(), payout };
    const mine = claimMessageBytes(base);
    const differs = (o: Partial<typeof base>) => !claimMessageBytes({ ...base, ...o }).equals(mine);
    ok(
      "every input is bound: another payout, link, escrow, network or kind gives other bytes",
      differs({ payout: Keypair.random().publicKey() }) &&
        differs({ linkPublicKey: Keypair.random().rawPublicKey() }) &&
        differs({ contract: VECTORS[3]!.contract }) &&
        differs({ passphrase: Networks.PUBLIC }) &&
        differs({ group: true }),
    );
    let shortKey = false;
    try {
      claimMessageBytes({ ...base, linkPublicKey: new Uint8Array(31) });
    } catch {
      shortKey = true;
    }
    ok("a link key that is not 32 bytes is refused, not padded", shortKey);

    simulated = 0;
    const signedRun = await answer(200, JSON.stringify({ hash: HASH }));
    const sent = JSON.parse(lastBody) as { method?: string; linkHex?: string; payout?: string; sigHex?: string; contract?: string };
    const sig = Buffer.from(sent.sigHex ?? "", "hex");
    ok("claimV2 signs the bytes built here for the payout it was given", "value" in signedRun && sig.length === 64 && linkKey.verify(mine, sig));
    ok("  ...and not the bytes the RPC answered with", !linkKey.verify(RPC_SAYS, sig));
    ok("  ...with one escrow configured the RPC is asked nothing at all before the post (no simulation)", simulated === 0);
    ok("  ...the post names the same payout, link and escrow the message binds", sent.payout === payout && sent.linkHex === Buffer.from(linkKey.rawPublicKey()).toString("hex") && sent.contract === NET.contract && sent.method === "claim");
    const src = readFileSync(new URL("./lumendrop.ts", import.meta.url), "utf8");
    ok("lib/lumendrop.ts no longer calls claim_message over RPC", !/\.call\(\s*"claim_message"/.test(src) && !src.includes('"claim_message",'));
  } finally {
    proto.getAccount = realGet;
    proto.simulateTransaction = realSim;
    globalThis.fetch = realFetch;
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
