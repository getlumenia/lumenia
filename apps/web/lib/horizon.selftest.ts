/**
 * Horizon read self-test — the pure seams behind "did my money show up?".
 *
 * Both bugs these cover were silent and user-visible. The first: activity matched on the asset
 * CODE alone, so any token calling itself USDC rendered as money. The second: a fresh account's
 * newest ledger effects are its CREATION effects, so filtering an 8-row window returned nothing
 * and /account said "No money in or out yet" while the balance above it said $20.
 *
 * mergeActivity carries the third: consolidating a per-link account into home debits one and
 * credits the other for the SAME money, which would read as "Sent $20" beside "Received $20".
 *
 * The claimable-balance reader carries the fourth (D2 private links): the v1 claim page no longer
 * believes an amount written in its URL, it reads the ledger, so the reader must print only the
 * dollar the claim can actually deliver, say "gone" only on a 404, and say "unknown" for anything
 * it could not finish, a read that hangs included. Driven through an injected fetch: no network.
 *
 * RUN: pnpm --filter @lumenia/web test:horizon   (offline, no network)
 */
import {
  claimableAmountFrom,
  isUsdcMovement,
  loadBalanceClaimer,
  loadClaimableAmount,
  loadSubmitOutcome,
  mergeActivity,
  toActivityItem,
  type ActivityItem,
} from "./horizon";
import { LEGACY_TESTNET_USDC_ISSUER, USDC_ISSUER, testnetConfig } from "./network";
import { Account, Keypair, Networks, Operation, TransactionBuilder } from "@stellar/stellar-sdk";
import { EVERY_MS, GIVE_UP_MS, submitOrConfirm } from "./submit";
import { balanceHeadline } from "./balance-headline";
import { markTakenBackIn, settledWords, type TakeBackRecord } from "./taken-back";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  console.log(`  ${cond ? "✔" : "✗"} ${name}${detail ? `  (${detail})` : ""}`);
  cond ? passed++ : failed++;
}

const ISSUER = "GDO7HI2WKTMDLDG54XKAVE6BTJ5BYXE7PAYQNM5535J2SJNXR334ECYC";
const IMPOSTOR = "GBADIMPOSTORISSUERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";
const credit = (over: Partial<Record<string, unknown>> = {}) => ({
  id: "e1",
  type: "account_credited",
  asset_code: "USDC",
  asset_issuer: ISSUER,
  amount: "20.0000000",
  created_at: "2026-07-28T10:00:00Z",
  ...over,
});

console.log("============================================================");
console.log(" SELF-TEST — Horizon reads");
console.log("============================================================\n");

console.log("[filter] only the exact dollars this account holds count as money");
{
  ok("a real USDC credit counts", isUsdcMovement(credit(), ISSUER));
  ok("a real USDC debit counts", isUsdcMovement(credit({ type: "account_debited" }), ISSUER));
  ok("a LOOK-ALIKE USDC from another issuer does NOT", !isUsdcMovement(credit({ asset_issuer: IMPOSTOR }), ISSUER));
  ok("XLM does not", !isUsdcMovement(credit({ asset_code: undefined }), ISSUER));

  // The effects that used to fill an 8-row window on a brand-new account.
  for (const t of ["account_created", "trustline_created", "account_sponsorship_created", "signer_created"]) {
    ok(`a ${t} effect is not a movement`, !isUsdcMovement(credit({ type: t }), ISSUER));
  }
}

console.log("\n[map] the ledger effect becomes the row a person reads");
{
  const item = toActivityItem(credit());
  ok("credit maps to 'in'", item.direction === "in");
  ok("debit maps to 'out'", toActivityItem(credit({ type: "account_debited" })).direction === "out");
  ok("amount and time carry over", item.usd === "20.0000000" && item.at === "2026-07-28T10:00:00Z");
}

console.log("\n[merge] several accounts, one honest list");
{
  const home: ActivityItem[] = [
    { id: "h1", direction: "in", usd: "5", at: "2026-07-28T12:00:00Z" },
    { id: "h2", direction: "out", usd: "3", at: "2026-07-28T09:00:00Z" },
  ];
  const link: ActivityItem[] = [
    { id: "l1", direction: "in", usd: "20", at: "2026-07-28T11:00:00Z" },
    // the sweep's other half: the SAME money leaving the throwaway for home
    { id: "l2", direction: "out", usd: "20", at: "2026-07-28T11:00:05Z" },
  ];
  const merged = mergeActivity([{ items: home, isHome: true }, { items: link, isHome: false }], 20);

  ok("newest first", merged.map((m) => m.id).join(",") === "h1,l1,h2", merged.map((m) => m.id).join(","));
  ok("money paid to a per-link account IS shown", merged.some((m) => m.id === "l1"));
  ok(
    "the sweep's phantom 'Sent' is NOT shown (same money, counted once)",
    !merged.some((m) => m.id === "l2"),
  );
  ok("the home account's own outgoing IS shown", merged.some((m) => m.id === "h2"));
  ok("the limit is honoured", mergeActivity([{ items: home, isHome: true }], 1).length === 1);
  ok(
    "duplicate effect ids collapse",
    mergeActivity([{ items: home, isHome: true }, { items: home, isHome: true }], 20).length === 2,
  );
}

console.log("\n[claimable] the v1 claim page prints only what the ledger holds for this link");
const PINNED = USDC_ISSUER.testnet;
const BEARER = "GCLAIMBEARERXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";
const SENDER = "GSENDERRECLAIMXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX";
const BALANCE_ID = "00000000" + "ab".repeat(32);
const record = (over: Partial<Record<string, unknown>> = {}) => ({
  id: BALANCE_ID,
  asset: `USDC:${PINNED}`,
  amount: "0.5000000",
  claimants: [
    { destination: BEARER, predicate: { unconditional: true } },
    { destination: SENDER, predicate: { not: { rel_before: "3600" } } },
  ],
  ...over,
});
{
  const got = claimableAmountFrom(record(), PINNED, BEARER);
  ok("the pinned dollar, claimable by this link's key, is the amount", got.state === "amount" && got.usd === "0.5000000");
  ok("read without a key, the same balance is still the amount", claimableAmountFrom(record(), PINNED).state === "amount");
  ok(
    "a LOOK-ALIKE USDC from another issuer is NOT money",
    claimableAmountFrom(record({ asset: `USDC:${IMPOSTOR}` }), PINNED, BEARER).state === "unknown",
  );
  ok(
    "the RETIRED practice issuer is not money the claim can deliver",
    claimableAmountFrom(record({ asset: `USDC:${LEGACY_TESTNET_USDC_ISSUER}` }), PINNED, BEARER).state === "unknown",
  );
  ok("XLM is not the dollar", claimableAmountFrom(record({ asset: "native" }), PINNED, BEARER).state === "unknown");
  ok(
    "a balance this link's key cannot claim is not 'verified' (somebody else's id, our key)",
    claimableAmountFrom(record(), PINNED, "GSOMEONEELSEXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX").state === "unknown",
  );
  ok(
    "the sender's time-locked RECLAIM claim does not count as the link's claim",
    claimableAmountFrom(record(), PINNED, SENDER).state === "unknown",
  );
  for (const amount of ["0.0000000", "-1.0000000", "1e3", "abc", "", "0.12345678", 5]) {
    ok(`amount ${JSON.stringify(amount)} is never printed`, claimableAmountFrom(record({ amount }), PINNED).state === "unknown");
  }
  ok("no record at all is unknown", claimableAmountFrom(null, PINNED).state === "unknown");
}

/** A fetch that answers once with `status` and `body`, and remembers what it was asked. */
function fakeFetch(status: number, body: unknown, seen: string[] = []): typeof fetch {
  return (async (input: RequestInfo | URL) => {
    seen.push(String(input));
    return new Response(typeof body === "string" ? body : JSON.stringify(body), { status });
  }) as typeof fetch;
}

/* ------------------------------ an unconfirmed submission ------------------------------
 * loadSubmitOutcome is what decides whether a payment the sponsor answered 202 for may be made
 * again ("failed") or must not be ("pending", "unknown"). A wrong "failed" is a second payment, so
 * every path to it is pinned here, against a Horizon played by a fake fetch. */
async function submitOutcomes(): Promise<void> {
  console.log("\n[unconfirmed] what the ledger did with a submission nobody saw decided");
  const SOURCE = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
  const OUTER = "ab".repeat(32);
  const INNER = "cd".repeat(32);
  const MAX_TIME = 1_800_000_000; // the transaction's own upper time bound, unix seconds
  const iso = (unix: number) => new Date(unix * 1000).toISOString();

  /** Horizon, answered per path: the latest ledger's close time, each hash, the source account. */
  const horizon = (o: {
    closedAt?: number | "error";
    /** The newest ledger's number, when the answer names one. */
    ledger?: number;
    tx?: Record<string, { status: number; successful?: boolean } | "throw">;
    account?: { status: number; sequence?: string } | "throw";
    /** The account's own list of transactions, newest first. */
    list?: Record<string, unknown>[] | "throw";
  }) => {
    const seen: string[] = [];
    const impl = (async (input: RequestInfo | URL) => {
      const url = String(input);
      seen.push(url);
      if (url.includes("/ledgers?")) {
        if (o.closedAt === "error" || o.closedAt === undefined) return new Response("down", { status: 503 });
        return new Response(JSON.stringify({ _embedded: { records: [{ closed_at: iso(o.closedAt), ...(o.ledger ? { sequence: o.ledger } : {}) }] } }), { status: 200 });
      }
      const tx = url.match(/\/transactions\/([0-9a-f]+)$/);
      if (tx) {
        const a = o.tx?.[tx[1]!];
        if (a === "throw") throw new TypeError("Failed to fetch");
        if (!a) return new Response(JSON.stringify({ status: 404 }), { status: 404 });
        return new Response(JSON.stringify({ successful: a.successful }), { status: a.status });
      }
      if (/\/accounts\/\w+\/transactions\?/.test(url)) {
        if (o.list === "throw") throw new TypeError("Failed to fetch");
        if (!o.list) return new Response("down", { status: 503 });
        return new Response(JSON.stringify({ _embedded: { records: o.list } }), { status: 200 });
      }
      if (url.includes("/accounts/")) {
        const a = o.account;
        if (a === "throw") throw new TypeError("Failed to fetch");
        if (!a) return new Response("{}", { status: 500 });
        return new Response(JSON.stringify(a.sequence !== undefined ? { sequence: a.sequence } : {}), { status: a.status });
      }
      return new Response("{}", { status: 404 });
    }) as typeof fetch;
    return { impl, seen };
  };
  const check = { hashes: [OUTER, INNER], source: SOURCE, sequence: "101", maxTime: MAX_TIME };
  const NET = { horizonUrl: "https://horizon.invalid/" };
  const outcome = (h: ReturnType<typeof horizon>, c: Partial<typeof check> & { closesSource?: boolean } = {}) =>
    loadSubmitOutcome({ ...check, ...c }, NET, { fetchImpl: h.impl });

  ok("in a ledger and successful: landed", (await outcome(horizon({ closedAt: MAX_TIME, tx: { [OUTER]: { status: 200, successful: true } } }))) === "landed");
  ok("found by OUR hash when the sponsor's is unknown: landed", (await outcome(horizon({ closedAt: MAX_TIME, tx: { [INNER]: { status: 200, successful: true } } }), { hashes: [INNER] })) === "landed");
  ok("in a ledger and failed: failed (nothing it carried moved)", (await outcome(horizon({ tx: { [OUTER]: { status: 200, successful: false } } }))) === "failed");
  ok(
    "not seen, sequence unused, and the ledger is past the time bound plus the margin: failed (it can never land)",
    (await outcome(horizon({ closedAt: MAX_TIME + 61, account: { status: 200, sequence: "100" } }))) === "failed",
  );
  ok(
    "...but NOT inside the margin: a lagging Horizon instance may not have it yet",
    (await outcome(horizon({ closedAt: MAX_TIME + 30, account: { status: 200, sequence: "100" } }))) === "pending",
  );
  ok("not seen and still inside its time bound: pending", (await outcome(horizon({ closedAt: MAX_TIME - 100, account: { status: 200, sequence: "100" } }))) === "pending");
  ok(
    "no ledger time at all: never 'failed' on a guess",
    (await outcome(horizon({ closedAt: "error", account: { status: 200, sequence: "100" } }))) === "pending",
  );
  ok(
    "no upper time bound: never 'failed' by time",
    (await outcome(horizon({ closedAt: MAX_TIME * 2, account: { status: 200, sequence: "100" } }), { maxTime: 0 })) === "pending",
  );
  ok(
    "its sequence number was used and neither hash is known: unknown, never a guess about whose it was",
    (await outcome(horizon({ closedAt: MAX_TIME + 999, account: { status: 200, sequence: "101" } }))) === "unknown",
  );
  {
    /* The fourth read: whose transaction used the number. Records as Horizon wrote them for a
       fee-bumped payment (testnet, 2026-12-14): the outer hash names the record, the inner one is in it. */
    const USED = { closedAt: MAX_TIME - 100, account: { status: 200, sequence: "103" } };
    const entry = (sequence: string, o: { outer?: string; inner?: string; ok?: boolean; source?: string } = {}) => ({
      hash: o.outer ?? "ee".repeat(32),
      source_account: o.source ?? SOURCE,
      source_account_sequence: sequence,
      successful: o.ok ?? true,
      ...(o.inner ? { inner_transaction: { hash: o.inner }, fee_bump_transaction: { hash: o.outer ?? "ee".repeat(32) } } : {}),
    });
    ok(
      "another payment of the same account used its number: failed, at once, whatever its deadline (it can never land now)",
      (await outcome(horizon({ ...USED, list: [entry("103"), entry("102"), entry("101", { inner: "11".repeat(32) }), entry("100")] }))) === "failed",
    );
    ok(
      "...also when that other payment itself failed: a failed one uses up its number too",
      (await outcome(horizon({ ...USED, list: [entry("101", { ok: false })] }))) === "failed",
    );
    ok(
      "the list names it when the look by hash did not: landed, by our own hash under the sponsor's",
      (await outcome(horizon({ ...USED, list: [entry("102"), entry("101", { inner: INNER })] }), { hashes: [INNER] })) === "landed",
    );
    ok("...by the sponsor's hash", (await outcome(horizon({ ...USED, list: [entry("101", { outer: OUTER, inner: "22".repeat(32) })] }), { hashes: [OUTER.toUpperCase()] })) === "landed");
    ok("...and failed when it is ours and it failed", (await outcome(horizon({ ...USED, list: [entry("101", { inner: INNER, ok: false })] }))) === "failed");
    ok(
      "a list that does not show the number answers nothing: unknown",
      (await outcome(horizon({ ...USED, list: [entry("103"), entry("102")] }))) === "unknown" && (await outcome(horizon({ ...USED, list: [] }))) === "unknown",
    );
    ok(
      "somebody else's transaction with the same number, paid TO this account, is not its own: unknown",
      (await outcome(horizon({ ...USED, list: [entry("101", { source: "GSOMEBODYELSE" })] }))) === "unknown",
    );
    ok("a list that cannot be read: unknown", (await outcome(horizon({ ...USED, list: "throw" }))) === "unknown");
    const damaged = { ...entry("101"), successful: undefined };
    ok("a record that does not say how it ended: unknown", (await outcome(horizon({ ...USED, list: [damaged] }))) === "unknown");
    const h = horizon({ ...USED, list: [entry("101")] });
    await outcome(h);
    const asked = h.seen[h.seen.length - 1] ?? "";
    ok("failed ones are asked for too, newest first", asked.includes(`/accounts/${SOURCE}/transactions?`) && asked.includes("include_failed=true") && asked.includes("order=desc"), asked);
    const unused = horizon({ closedAt: MAX_TIME - 100, account: { status: 200, sequence: "100" }, list: [] });
    await outcome(unused);
    ok("a number nobody used needs no fourth read", !unused.seen.some((u) => u.includes("/transactions?")));
  }
  ok("the source account unreadable: unknown", (await outcome(horizon({ closedAt: MAX_TIME + 999, account: "throw" }))) === "unknown");
  ok("the source account answering 500: unknown", (await outcome(horizon({ closedAt: MAX_TIME + 999, account: { status: 500 } }))) === "unknown");
  ok("a payer's account that is gone: unknown (a payment does not close its source)", (await outcome(horizon({ closedAt: MAX_TIME + 999, account: { status: 404 } }))) === "unknown");
  ok(
    "a transaction read that fails does not stop the account from answering",
    (await outcome(horizon({ closedAt: MAX_TIME + 61, tx: { [OUTER]: "throw" }, account: { status: 200, sequence: "100" } }))) === "failed",
  );
  // The sweep merges its own source away (closesSource).
  // A throwaway made in ledger 5000 starts at sequence 5000 << 32, so its sweep carries that plus one.
  const BORN = 5000;
  const SWEEP_SEQ = ((BigInt(BORN) << 32n) + 1n).toString();
  const sweep = { closesSource: true, sequence: SWEEP_SEQ };
  ok(
    "a sweep whose account is gone, on a Horizon twelve ledgers past the account's creation: landed (that is the merge)",
    (await outcome(horizon({ closedAt: MAX_TIME - 100, ledger: BORN + 12, account: { status: 404 } }), sweep)) === "landed",
  );
  ok(
    "...but a Horizon that may not have seen the account created yet says 404 for it too: pending, the key stays",
    (await outcome(horizon({ closedAt: MAX_TIME - 100, ledger: BORN + 11, account: { status: 404 } }), sweep)) === "pending",
  );
  ok("...and with no ledger number to hold the 404 against: unknown", (await outcome(horizon({ account: { status: 404 } }), sweep)) === "unknown");
  ok(
    "...and a sequence number that names no creation ledger: unknown, never a guess",
    (await outcome(horizon({ closedAt: MAX_TIME - 100, ledger: BORN + 500, account: { status: 404 } }), { closesSource: true })) === "unknown",
  );
  ok(
    "a sweep whose account is still there with its sequence used: failed (it did not land)",
    (await outcome(horizon({ closedAt: MAX_TIME - 100, account: { status: 200, sequence: "101" } }), { closesSource: true })) === "failed",
  );
  {
    const h = horizon({ closedAt: MAX_TIME, account: { status: 200, sequence: "100" } });
    await outcome(h);
    ok("the ledger is read FIRST, then the hashes, then the account", h.seen[0]?.includes("/ledgers?order=desc&limit=1") === true && h.seen[h.seen.length - 1]?.includes(`/accounts/${SOURCE}`) === true, h.seen.join(" | "));
    ok("...against the network it was given, with no double slash", h.seen.every((u) => u.startsWith("https://horizon.invalid/") && !u.includes(".invalid//")));
  }

  /* Two providers (lib/failover.ts rules 7 and 9). `any` is whichever provider answers a read with
     failover; `primary` is the primary asked alone. "It did not happen" is the primary's to say. */
  const outcome2 = (any: ReturnType<typeof horizon>, primary: ReturnType<typeof horizon>, c: Partial<typeof check> & { closesSource?: boolean } = {}) =>
    loadSubmitOutcome({ ...check, ...c }, NET, { fetchImpl: any.impl, primaryFetchImpl: primary.impl });
  {
    const any = horizon({ closedAt: MAX_TIME + 999, account: { status: 200, sequence: "100" } });
    const primary = horizon({ closedAt: MAX_TIME + 61, account: { status: 200, sequence: "100" } });
    const out = await outcome2(any, primary);
    ok(
      "the ledger time and the account are asked of the primary alone, the hashes of any provider",
      out === "failed" &&
        primary.seen.length === 2 &&
        primary.seen[0]!.includes("/ledgers?") &&
        primary.seen[1]!.includes("/accounts/") &&
        any.seen.length === 2 &&
        any.seen.every((u) => u.includes("/transactions/")),
      `${out} | primary ${primary.seen.length} | any ${any.seen.length}`,
    );
  }
  ok(
    "a second provider that is ahead cannot make it 'failed': its clock is past the bound, the primary's is not",
    (await outcome2(horizon({ closedAt: MAX_TIME + 999, account: { status: 200, sequence: "100" } }), horizon({ closedAt: MAX_TIME - 10, account: { status: 200, sequence: "100" } }))) === "pending",
  );
  ok(
    "a second provider that is behind cannot make it 'failed' either: the primary has the record",
    (await outcome2(horizon({ closedAt: MAX_TIME + 999, tx: { [OUTER]: { status: 200, successful: true } } }), horizon({ closedAt: MAX_TIME + 999, account: { status: 200, sequence: "101" } }))) === "landed",
  );
  {
    /* The primary turns this connection away (a room behind one Wi-Fi). Who used the number is a record,
       so whichever provider shows it has answered; what no provider shows stays unknown. */
    const away = () => horizon({ closedAt: "error", account: "throw" });
    const used = (o: { inner?: string; ok?: boolean; sequence?: string }) => ({
      hash: "ee".repeat(32), source_account: SOURCE, source_account_sequence: o.sequence ?? "101", successful: o.ok ?? true,
      inner_transaction: { hash: o.inner ?? "11".repeat(32) },
    });
    ok("the primary away, and a second provider shows that another payment used the number: failed", (await outcome2(horizon({ list: [used({})] }), away())) === "failed");
    ok("...shows that it was this one: landed, or failed with it", (await outcome2(horizon({ list: [used({ inner: INNER })] }), away())) === "landed" && (await outcome2(horizon({ list: [used({ inner: INNER, ok: false })] }), away())) === "failed");
    ok("...does not show the number: unknown, however far its own clock and account are", (await outcome2(horizon({ closedAt: MAX_TIME + 999, account: { status: 200, sequence: "300" }, list: [used({ sequence: "300" })] }), away())) === "unknown");
    const limited = horizon({ closedAt: "error", account: { status: 429 } });
    ok("...the same when the primary answers 429", (await outcome2(horizon({ list: [used({})] }), limited)) === "failed");
    const sweepLook = horizon({ list: [used({})] });
    ok("a sweep is not settled this way: what closes an account is the primary's to say", (await outcome2(sweepLook, away(), { closesSource: true })) === "unknown" && !sweepLook.seen.some((u) => u.includes("/transactions?")));
  }
  ok(
    "the primary down, the payment on a second provider's ledger: landed (a record is a fact)",
    (await outcome2(horizon({ tx: { [INNER]: { status: 200, successful: true } } }), horizon({ closedAt: "error", account: "throw" }))) === "landed",
  );
  ok(
    "the primary down, the payment on nobody's ledger: unknown, never 'failed' on a second provider's word",
    (await outcome2(horizon({ closedAt: MAX_TIME + 999, account: { status: 200, sequence: "100" } }), horizon({ closedAt: "error", account: "throw" }))) === "unknown",
  );
  {
    const list = [{ hash: "ee".repeat(32), source_account: SOURCE, source_account_sequence: "101", successful: true }];
    const used = { closedAt: MAX_TIME - 10, account: { status: 200, sequence: "101" } };
    ok(
      "whose transaction used the number is the primary's to say: a second provider's list is never asked",
      (await outcome2(horizon({ ...used, list }), horizon(used))) === "unknown" && (await outcome2(horizon(used), horizon({ ...used, list }))) === "failed",
    );
  }
  ok(
    "a sweep, the primary down, a second provider that has never seen the account: unknown, the key stays",
    (await outcome2(horizon({ closedAt: MAX_TIME + 999, ledger: BORN + 500, account: { status: 404 } }), horizon({ closedAt: "error", account: "throw" }), sweep)) === "unknown",
  );
}

/*
 * submitOrConfirm (lib/submit.ts): Horizon's reply to POST /transactions can be lost while the
 * transaction lands (testnet f6530217...ef1070, 2026-10-09: in a ledger 3 seconds after it was sent,
 * and the claim screen waited on the reply). Driven with an instant clock: no network, no waiting.
 */
async function submitOrConfirmCases() {
  console.log("\n[submit] a lost Horizon reply is answered by the ledger, never by waiting or by sending again");
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), "100"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "200" }))
    .setTimeout(180)
    .build();
  const hash = tx.hash().toString("hex");
  const NET = { horizonUrl: "https://horizon.invalid/" };
  const server = { submitTransaction: async () => ({}) } as unknown as Parameters<typeof submitOrConfirm>[0];
  const never = () => new Promise<unknown>(() => {});
  const clockFor = () => {
    let t = 0;
    return { sleep: async (ms: number) => { t += ms; }, now: () => t };
  };
  const refusal = (status: number) => Object.assign(new Error(`Request failed with status ${status}`), { response: { status } });
  const outcomes = (list: ("landed" | "failed" | "pending" | "unknown")[]) => {
    let i = 0;
    const asked = { n: 0 };
    return { asked, outcome: async () => { asked.n++; return list[Math.min(i++, list.length - 1)]; } };
  };
  const settle = async (p: Promise<unknown>) => p.then((v) => ({ v, e: null as unknown }), (e: unknown) => ({ v: null, e }));

  {
    let sent = 0;
    const o = outcomes(["pending"]);
    const r = await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: async () => { sent++; return { hash }; } }));
    const v = r.v as { hash: string; confirmedBy: string } | null;
    ok("Horizon answers first: its answer decides", v?.confirmedBy === "horizon" && v.hash === hash && sent === 1, JSON.stringify(v));
  }
  {
    let sent = 0;
    const o = outcomes(["pending", "landed"]);
    const r = await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: () => { sent++; return never(); } }));
    const v = r.v as { confirmedBy: string } | null;
    ok("a reply that never comes: the ledger says landed, so it is done", v?.confirmedBy === "ledger" && sent === 1, JSON.stringify(v));
  }
  {
    const lost = new TypeError("fetch failed");
    const o = outcomes(["unknown", "landed"]);
    const r = await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: async () => { throw lost; } }));
    ok("a reset connection, then the ledger says landed: done, not an error", (r.v as { confirmedBy?: string } | null)?.confirmedBy === "ledger");
  }
  {
    const lost = new TypeError("fetch failed");
    const o = outcomes(["failed"]);
    const r = await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: async () => { throw lost; } }));
    ok("a reset connection, and the ledger says it failed: the original error, unchanged", r.e === lost);
  }
  {
    const no = refusal(400);
    const o = outcomes(["landed"]);
    const r = await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: async () => { throw no; } }));
    ok("Horizon's own 400 is a decided refusal: thrown as it is", r.e === no);
  }
  {
    const gateway = refusal(504);
    const o = outcomes(["pending", "landed"]);
    const r = await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: async () => { throw gateway; } }));
    ok("Horizon's 504 is not a refusal: the ledger is asked, and it landed", (r.v as { confirmedBy?: string } | null)?.confirmedBy === "ledger");
  }
  {
    const lost = new TypeError("fetch failed");
    const o = outcomes(["pending"]);
    const r = await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: async () => { throw lost; } }));
    const bound = Math.ceil(GIVE_UP_MS / EVERY_MS) + 1;
    ok("the ledger never decides: the original error, after a bounded number of reads", r.e === lost && o.asked.n <= bound, `${o.asked.n} reads, bound ${bound}`);
  }
  {
    const o = outcomes(["failed"]);
    const r = await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: never }));
    ok("the ledger says failed and Horizon stays silent: a clear error, not a screen that waits forever", r.e instanceof Error && /failed on the ledger/.test((r.e as Error).message));
  }
  {
    let sent = 0;
    const o = outcomes(["pending", "pending", "landed"]);
    await settle(submitOrConfirm(server, tx, NET, { ...clockFor(), outcome: o.outcome, submit: () => { sent++; return never(); } }));
    ok("nothing is ever sent twice", sent === 1, `${sent} submissions`);
  }
}

/* What /home may say about the balance read: three states, and a figure only when the ledger gave
 * one (lib/balance-headline.ts). The screen used to print $0.00 for "not read yet" and for "the
 * read failed", above "No activity yet". */
function headlineCases(): void {
  console.log("\n[headline] what /home may say about the balance read: loading | unreadable | amount");
  const say = (usd: string | null, failed: boolean, reading: boolean) => balanceHeadline({ usd, failed, reading });
  ok("nothing read yet, read in flight: loading, not $0.00", say(null, false, true).kind === "loading");
  ok("nothing read yet, nothing in flight either: still loading, never a figure", say(null, false, false).kind === "loading");
  ok("the first read failed: unreadable, not $0.00", say(null, true, false).kind === "unreadable");
  ok("a retry after a failure reads as loading again", say(null, true, true).kind === "loading");
  const zero = say("0.0000000", false, false);
  ok("the ledger said zero: $0.00 is the amount, because it was read", zero.kind === "amount" && zero.usd === "0.0000000" && !zero.stale);
  const kept = say("20.0000000", true, false);
  ok("a figure read earlier survives a failed re-read, marked stale", kept.kind === "amount" && kept.usd === "20.0000000" && kept.stale);
  const retrying = say("20.0000000", true, true);
  ok("  ...and is not called stale while the re-read is still running", retrying.kind === "amount" && !retrying.stale);
  const blind = [say(null, false, true), say(null, false, false), say(null, true, false), say(null, true, true)];
  ok("no state renders a figure the ledger did not give", blind.every((h) => h.kind !== "amount"));
}

/* What /sent may say once the held money is gone (lib/taken-back.ts). The escrow keeps one
 * `claimed` flag for claimed and taken back alike, so the words come from this device's own
 * take-back mark, and without one they hedge. "Received" is said by nobody. */
function settledCases(): void {
  console.log("\n[settled] what /sent may say once the held money is gone");
  const link = settledWords({});
  ok("a link with no take-back mark: Settled, never Received", link.pill.label === "Settled" && link.pill.status === "received");
  ok("  ...and the sentence names both ways it can have gone", /claimed it/.test(link.body) && /it came back to you/.test(link.body));
  ok("  ...without saying who brought it back: no mark here, and since 0.4.0 it can come back by itself", !/you took/i.test(link.body) && !/by itself/.test(link.body));
  const back = settledWords({ tookBackUsd: "5.0000000" });
  ok("a link this device took back: You took back $5.00, and the link is closed", back.body === "You took back $5.00. The link is closed.");
  ok("  ...under a pill that is not the green received one", back.pill.status === "returned" && back.pill.label === "Taken back");
  const direct = settledWords({ toName: "Ayse" });
  ok("a payment to a person, no mark: hedged, naming them", direct.pill.label === "Settled" && direct.body.includes("Ayse") && /took it back/.test(direct.body));
  const directBack = settledWords({ toName: "Ayse", tookBackUsd: "2.5000000" });
  ok("a payment to a person this device took back: You took back $2.50, and no talk of a link", directBack.body.startsWith("You took back $2.50") && !/link/i.test(directBack.body));
  ok("no settled sentence or pill ever says received", [link, back, direct, directBack].every((w) => !/received/i.test(w.body) && !/received/i.test(w.pill.label)));

  const all: Record<string, TakeBackRecord & { slots?: number }> = {
    a1: { balanceId: "L1" },
    b2: { balanceId: "L2", tookBackUsd: "1.0000000" },
    c3: { balanceId: "L1", slots: 3 },
    d4: {},
  };
  ok(
    "the mark lands on every record for the link and on no other",
    markTakenBackIn(all, "L1", "5.0000000") && all.a1?.tookBackUsd === "5.0000000" && all.c3?.tookBackUsd === "5.0000000" && all.b2?.tookBackUsd === "1.0000000",
  );
  ok("a link this device has no record of marks nothing, so nothing is written", !markTakenBackIn(all, "L9", "5.0000000"));
  ok("a record with no balance id is skipped, not matched", all.d4?.tookBackUsd === undefined);
}

async function main() {
  console.log("\n[claimable] the read itself: amount | gone (404 only) | unknown (everything else)");
  const NET = testnetConfig();
  {
    const seen: string[] = [];
    const got = await loadClaimableAmount(BALANCE_ID, NET, { claimant: BEARER, fetchImpl: fakeFetch(200, record(), seen) });
    ok("200 with the pinned dollar is the amount", got.state === "amount" && got.usd === "0.5000000");
    ok(
      "it asks the TEST network's Horizon for exactly this balance",
      seen.length === 1 && seen[0] === `${NET.horizonUrl.replace(/\/$/, "")}/claimable_balances/${BALANCE_ID}`,
      seen[0],
    );
  }
  ok("404 is gone", (await loadClaimableAmount(BALANCE_ID, NET, { fetchImpl: fakeFetch(404, { status: 404 }) })).state === "gone");
  for (const status of [400, 429, 500, 503]) {
    ok(
      `${status} is unknown, never gone`,
      (await loadClaimableAmount(BALANCE_ID, NET, { fetchImpl: fakeFetch(status, { status }) })).state === "unknown",
    );
  }
  ok(
    "a look-alike asset over the wire is unknown",
    (await loadClaimableAmount(BALANCE_ID, NET, { fetchImpl: fakeFetch(200, record({ asset: `USDC:${IMPOSTOR}` })) }))
      .state === "unknown",
  );
  ok(
    "a body that is not JSON is unknown",
    (await loadClaimableAmount(BALANCE_ID, NET, { fetchImpl: fakeFetch(200, "<html>oops</html>") })).state === "unknown",
  );
  {
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    ok("offline (fetch rejects) is unknown", (await loadClaimableAmount(BALANCE_ID, NET, { fetchImpl: offline })).state === "unknown");
  }
  {
    // A Horizon that never answers: the read must give up and say unknown, not spin forever.
    const hang = ((_input: RequestInfo | URL, init?: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      })) as typeof fetch;
    const t0 = Date.now();
    const got = await loadClaimableAmount(BALANCE_ID, NET, { fetchImpl: hang, timeoutMs: 50 });
    const ms = Date.now() - t0;
    ok("a read that hangs is abandoned as unknown", got.state === "unknown" && ms < 2_000, `${ms} ms`);
  }
  {
    const seen: string[] = [];
    const got = await loadClaimableAmount("", NET, { fetchImpl: fakeFetch(200, record(), seen) });
    ok("no balance id is unknown, and nothing is asked", got.state === "unknown" && seen.length === 0);
  }
  {
    const seen: string[] = [];
    await loadClaimableAmount("../accounts/x?y", NET, { fetchImpl: fakeFetch(404, {}, seen) });
    ok(
      "a hostile id stays one path segment",
      seen[0]?.endsWith("/claimable_balances/..%2Faccounts%2Fx%3Fy") === true,
      seen[0],
    );
  }

  console.log("\n[claimer] who emptied a balance that is gone: the history's answer, never a guess");
  {
    const SENDER = "GDZCSNRRGSIOE3BNUPVFCOOLNAWMD2LKDSNXRQY5U5NRBSMVDFZOZ6IL";
    const made = { type: "create_claimable_balance", source_account: SENDER, transaction_successful: true };
    const took = (claimant: string | undefined, extra: Record<string, unknown> = {}) => ({ type: "claim_claimable_balance", claimant, source_account: claimant ?? BEARER, transaction_successful: true, ...extra });
    const page = (records: unknown[]) => ({ _embedded: { records } });
    const ask = (status: number, body: unknown, seen?: string[]) => loadBalanceClaimer(BALANCE_ID, NET, { fetchImpl: fakeFetch(status, body, seen) });
    const seen: string[] = [];
    const used = await ask(200, page([took(BEARER), made]), seen);
    ok("the link's own account took it: the link was used", used.state === "claimed" && used.by === BEARER);
    ok("it asks the balance's own history, newest first, on the network it is given", seen[0] === `${NET.horizonUrl.replace(/\/$/, "")}/claimable_balances/${BALANCE_ID}/operations?order=desc&limit=10`, seen[0]);
    const back = await ask(200, page([took(SENDER), made]));
    ok("the sender took it: named as the sender's account", back.state === "claimed" && back.by === SENDER);
    const noClaimant = await ask(200, page([took(undefined), made]));
    ok("a claim record without the claimant field is read by its source", noClaimant.state === "claimed" && noClaimant.by === BEARER);
    ok("only its creation in the history: nobody has taken it", (await ask(200, page([made]))).state === "waiting");
    ok("a claim that FAILED took nothing", (await ask(200, page([took(BEARER, { transaction_successful: false }), made]))).state === "waiting");
    ok("an empty history is unknown, not 'nobody took it'", (await ask(200, page([]))).state === "unknown");
    ok("a history that names neither is unknown", (await ask(200, page([{ type: "payment" }]))).state === "unknown");
    for (const status of [404, 429, 500]) ok(`${status} is unknown`, (await ask(status, {})).state === "unknown");
    ok("a body of another shape is unknown", (await ask(200, { hello: 1 })).state === "unknown" && (await ask(200, "<html>oops</html>")).state === "unknown");
    const unasked: string[] = [];
    ok("no balance id is unknown, and nothing is asked", (await loadBalanceClaimer("", NET, { fetchImpl: fakeFetch(200, {}, unasked) })).state === "unknown" && unasked.length === 0);
  }

  await submitOutcomes();
  await submitOrConfirmCases();
  headlineCases();
  settledCases();

  console.log(`\n${failed === 0 ? "✅" : "❌"} HORIZON SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
