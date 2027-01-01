/**
 * Practice money (testnet), offline: the faucet's day budget, two transactions of one account that
 * collided, the stock of ready demo links, old ones going back to the account that made them, and
 * the scheduled run of the Worker that takes them back.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:practice-money
 */
import { readFileSync } from "node:fs";
import { Account, Asset, Keypair, Networks, TransactionBuilder, type Horizon, type Transaction } from "@stellar/stellar-sdk";
import { isPublicRefusal } from "./lib/caps.js";
import { makeConfig } from "./lib/config.js";
import { __resetDayCountsForTests } from "./lib/day-count.js";
import { demoLinkHandler } from "./lib/demo-link.js";
import { refillDemoPool, takeDemoLink } from "./lib/demo-pool.js";
import { DEMO_SWEEP_BATCH, DEMO_SWEEP_GRACE_SECONDS, oldDemoLinks, sweepDemoLinks, type DemoBalance } from "./lib/demo-sweep.js";
import { DEFAULT_FAUCET_PER_ACCOUNT } from "./lib/faucet-budget.js";
import { FAUCET_AMOUNT, faucetHandler } from "./lib/faucet.js";
import { haltKey, resetHaltCache } from "./lib/kill-switch.js";
import { PRACTICE_TX_TRIES } from "./lib/practice-tx.js";
import { MAINNET_SWEEP_CRON, TESTNET_SWEEP_CRON, WATCHDOG_CRON, scheduledJob } from "./lib/schedule.js";
import { resetServiceCache } from "./lib/service.js";
import { signerFromSecret } from "./lib/signer.js";
import { isSubmitUnconfirmed } from "./lib/stellar.js";
import { STORE_TIMEOUT_MS } from "./lib/store-fetch.js";

let passed = 0;
let failed = 0;
function check(label: string, ok: boolean, detail: unknown = ""): void {
  if (ok) passed++;
  else failed++;
  console.log(`  ${ok ? "✔" : "✗"} ${label}${ok ? "" : ` ${String(detail)}`}`);
}

for (const name of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN", "MAX_DAY_FAUCET_PER_ACCOUNT", "MAX_DAY_FAUCET_PER_CALLER"]) {
  delete process.env[name];
}

const practiceKey = Keypair.random();
const practice = signerFromSecret(practiceKey.secret());
const issuer = Keypair.random().publicKey();
const config = makeConfig({ network: "testnet", sponsorSecret: Keypair.random().secret(), usdcIssuer: issuer });
const usdc = new Asset("USDC", issuer);
const line = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: issuer, balance: "100" };

type Answer = "ok" | "bad_seq" | "timeout" | "underfunded";

/** Horizon as these three jobs see it: one sequence number, and an answer per submission. */
function ledger(answers: Answer[], balances: DemoBalance[] = []) {
  const sent: Transaction[] = [];
  let sequence = 100;
  const server = {
    loadAccount: async (pub: string) => Object.assign(new Account(pub, String(sequence)), { balances: [line, { asset_type: "native", balance: "50" }] }),
    claimableBalances: () => {
      const q = { claimant: () => q, order: () => q, limit: () => q, call: async () => ({ records: balances }) };
      return q;
    },
    checkMemoRequired: async () => {},
    submitTransaction: async (tx: Transaction) => {
      sent.push(tx);
      const answer = answers[sent.length - 1] ?? "ok";
      if (answer === "ok") return { hash: tx.hash().toString("hex"), ledger: 7 };
      if (answer === "timeout") throw Object.assign(new Error("gateway timeout"), { response: { status: 504, data: {} } });
      if (answer === "bad_seq") sequence++; // somebody else's transaction took the number
      const code = answer === "bad_seq" ? "tx_bad_seq" : "tx_failed";
      throw Object.assign(new Error(code), { response: { status: 400, data: { extras: { result_codes: { transaction: code } } } } });
    },
  } as unknown as Horizon.Server;
  return { server, sent };
}

async function thrown(p: Promise<unknown>): Promise<Error | null> {
  return p.then(() => null, (e: unknown) => e as Error);
}

async function main(): Promise<void> {
  console.log("\n--- two transactions of the practice account that collided ---");
  {
    const l = ledger(["bad_seq", "ok"]);
    const to = Keypair.random().publicKey();
    const paid = await faucetHandler(l.server, config, practice, { recipientPublicKey: to, caller: "203.0.113.1" });
    check("a tap whose sequence number was taken is built again on the new one, and pays", paid.hash === l.sent[1]!.hash().toString("hex") && paid.amount === FAUCET_AMOUNT);
    check("the second transaction carries the next sequence number", BigInt(l.sent[1]!.sequence) === BigInt(l.sent[0]!.sequence) + 1n, `${l.sent[0]!.sequence} then ${l.sent[1]!.sequence}`);
    const op = l.sent[1]!.operations[0] as { type: string; destination?: string; amount?: string };
    check("and it is the same payment", op.type === "payment" && op.destination === to && Number(op.amount) === Number(FAUCET_AMOUNT));
    check("signed by the practice account", practiceKey.verify(l.sent[1]!.hash(), l.sent[1]!.signatures[0]!.signature()));

    const always = ledger(["bad_seq", "bad_seq", "bad_seq", "bad_seq"]);
    const gaveUp = await thrown(faucetHandler(always.server, config, practice, { recipientPublicKey: Keypair.random().publicKey(), caller: "203.0.113.1" }));
    check(`it stops after ${PRACTICE_TX_TRIES} tries`, always.sent.length === PRACTICE_TX_TRIES && /tx_bad_seq/.test(gaveUp?.message ?? ""), always.sent.length);

    const refused = ledger(["underfunded"]);
    check("any other refusal is not tried again", (await thrown(faucetHandler(refused.server, config, practice, { recipientPublicKey: Keypair.random().publicKey(), caller: "203.0.113.1" }))) !== null && refused.sent.length === 1);

    const silent = ledger(["timeout"]);
    const undecided = await thrown(faucetHandler(silent.server, config, practice, { recipientPublicKey: Keypair.random().publicKey(), caller: "203.0.113.1" }));
    check("an answer that decided nothing is never tried again: it could pay twice", silent.sent.length === 1 && isSubmitUnconfirmed(undecided));
  }

  console.log("\n--- one person's practice money in a day ---");
  {
    __resetDayCountsForTests();
    const to = Keypair.random().publicKey();
    const l = ledger([]);
    const tap = (recipientPublicKey: string, caller: string) => faucetHandler(l.server, config, practice, { recipientPublicKey, caller });
    for (let i = 0; i < DEFAULT_FAUCET_PER_ACCOUNT; i++) await tap(to, `198.51.100.${i}`);
    check(`${DEFAULT_FAUCET_PER_ACCOUNT} taps for one account are paid`, l.sent.length === DEFAULT_FAUCET_PER_ACCOUNT);
    const over = await thrown(tap(to, "198.51.100.99"));
    check("the next one is refused from any address, in words, and nothing is signed", isPublicRefusal(over) && /this account has taken today's 10 practice dollars; try again tomorrow/.test(over?.message ?? "") && l.sent.length === DEFAULT_FAUCET_PER_ACCOUNT, over?.message);
    check("another account is still paid", (await tap(Keypair.random().publicKey(), "198.51.100.99")).amount === FAUCET_AMOUNT);

    __resetDayCountsForTests();
    process.env.MAX_DAY_FAUCET_PER_CALLER = "2";
    await tap(Keypair.random().publicKey(), "2001:db8:1:2::1");
    await tap(Keypair.random().publicKey(), "2001:db8:1:2::2");
    const sameHouse = await thrown(tap(Keypair.random().publicKey(), "2001:db8:1:2:ffff::3"));
    check("one connection's share counts a whole IPv6 allocation as one caller", isPublicRefusal(sameHouse) && /from this connection today/.test(sameHouse?.message ?? ""), sameHouse?.message);
    check("another connection is not touched by it", (await tap(Keypair.random().publicKey(), "2001:db8:9:9::1")).amount === FAUCET_AMOUNT);
    delete process.env.MAX_DAY_FAUCET_PER_CALLER;

    __resetDayCountsForTests();
    process.env.MAX_DAY_FAUCET_PER_ACCOUNT = "1";
    const again = Keypair.random().publicKey();
    await thrown(faucetHandler(ledger(["underfunded"]).server, config, practice, { recipientPublicKey: again, caller: "198.51.100.1" }));
    check("a tap the ledger refused is given back", (await tap(again, "198.51.100.1")).amount === FAUCET_AMOUNT);
    const unsure = Keypair.random().publicKey();
    await thrown(faucetHandler(ledger(["timeout"]).server, config, practice, { recipientPublicKey: unsure, caller: "198.51.100.1" }));
    check("a tap nobody ruled on stays counted: it may still land", isPublicRefusal(await thrown(tap(unsure, "198.51.100.1"))));
    delete process.env.MAX_DAY_FAUCET_PER_ACCOUNT;
  }

  console.log("\n--- the stock of ready demo links ---");
  {
    const realFetch = globalThis.fetch;
    process.env.KV_REST_API_URL = "http://store.invalid";
    process.env.KV_REST_API_TOKEN = "t";
    const list: string[] = [];
    let mode: "up" | "refuses" | "stalls" = "up";
    globalThis.fetch = (async (_url: string, init?: RequestInit) => {
      if (mode === "stalls") {
        return await new Promise<Response>((_, reject) => init?.signal?.addEventListener("abort", () => reject(init.signal!.reason)));
      }
      const answers = (JSON.parse(String(init?.body)) as string[][]).map(([command, , value]) => {
        if (mode === "refuses") return { error: "ERR max daily request limit exceeded" };
        if (command === "RPOP") return { result: list.pop() ?? null };
        if (command === "LPUSH") return { result: list.unshift(value!) };
        return { result: list.length };
      });
      return Response.json(answers);
    }) as typeof fetch;
    try {
      let minted = 0;
      const mint = async () => ({ balanceId: `balance-${++minted}`, bearerSecret: "S", amount: "5", hash: "h" }) as unknown as Awaited<ReturnType<typeof demoLinkHandler>>;
      check("an empty stock is filled to three", (await refillDemoPool("testnet", mint)) === 3 && list.length === 3);
      const first = await takeDemoLink("testnet");
      check("the oldest one is handed out, without the note of when it was made", first?.balanceId === "balance-1" && !("mintedAt" in first));
      list.push(JSON.stringify({ balanceId: "old", bearerSecret: "S", mintedAt: Date.now() - 41 * 60_000 }), "not json");
      check("one that waited too long is dropped, and the next is handed out", (await takeDemoLink("testnet"))?.balanceId === "balance-2");
      check("real money has no such stock", (await takeDemoLink("mainnet")) === null && (await refillDemoPool("mainnet", mint)) === 0 && list.length === 1);

      mode = "refuses";
      const before = minted;
      check("a store that refuses the command is an empty stock", (await takeDemoLink("testnet")) === null);
      check("and nothing is minted for a stock that cannot be counted", (await refillDemoPool("testnet", mint)) === 0 && minted === before, minted - before);

      mode = "stalls";
      // Node ends a process that waits on nothing but an AbortSignal.timeout.
      const awake = setInterval(() => {}, 1_000);
      const from = performance.now();
      check("a store that never answers is an empty stock too", (await takeDemoLink("testnet")) === null);
      const waited = performance.now() - from;
      clearInterval(awake);
      check("after one deadline, so the visitor's link is made the slow way instead of never", waited < STORE_TIMEOUT_MS + 500, Math.round(waited));
    } finally {
      globalThis.fetch = realFetch;
      delete process.env.KV_REST_API_URL;
      delete process.env.KV_REST_API_TOKEN;
    }
  }

  console.log("\n--- old demo links go back to the practice account ---");
  {
    const now = 1_790_000_000;
    const self = practiceKey.publicKey();
    const id = (n: number) => `00000000${n.toString(16).padStart(64, "0")}`;
    const balance = (n: number, from: number, over: Partial<DemoBalance> = {}): DemoBalance => ({
      id: id(n),
      asset: `USDC:${issuer}`,
      sponsor: self,
      claimants: [
        { destination: Keypair.random().publicKey(), predicate: {} },
        { destination: self, predicate: { not: { abs_before_epoch: String(from) } } },
      ],
      ...over,
    });
    const old = now - DEMO_SWEEP_GRACE_SECONDS;
    const trusted = new Set([`USDC:${issuer}`]);
    const pick = (b: DemoBalance[]) => oldDemoLinks(b, self, trusted, now);
    check("a link an hour past the moment it may be taken back is taken", pick([balance(1, old)]).join() === id(1));
    check("one second younger is left: somebody may be reading the page", pick([balance(1, old + 1)]).length === 0);
    check("a balance somebody else made is never pulled in", pick([balance(1, old, { sponsor: Keypair.random().publicKey() })]).length === 0);
    check("nor one in an asset the practice account does not trust: it would fail the rest", pick([balance(1, old, { asset: `USDC:${Keypair.random().publicKey()}` })]).length === 0);
    check("nor one without a readable time", pick([balance(1, old, { claimants: [{ destination: self, predicate: {} }] })]).length === 0);
    check(`at most ${DEMO_SWEEP_BATCH} in one run, the oldest first`, pick(Array.from({ length: 80 }, (_, i) => balance(i, old))).length === DEMO_SWEEP_BATCH && pick([balance(5, old), balance(6, old)])[0] === id(5));

    const l = ledger([], [balance(1, old), balance(2, now), balance(3, old)]);
    const run = await sweepDemoLinks(l.server, config, practice, now * 1000);
    const ops = l.sent[0]?.operations as { type: string; balanceId?: string }[];
    check("one run takes them back in one transaction", run.looked === 3 && run.taken === 2 && l.sent.length === 1 && ops.length === 2 && ops.every((o) => o.type === "claimClaimableBalance"));
    check("naming exactly the old ones", ops.map((o) => o.balanceId).join() === [id(1), id(3)].join());
    check("from the practice account, with its own signature", l.sent[0]!.source === self && practiceKey.verify(l.sent[0]!.hash(), l.sent[0]!.signatures[0]!.signature()));
    const young = ledger([], [balance(1, now)]);
    check("nothing old: nothing is sent", (await sweepDemoLinks(young.server, config, practice, now * 1000)).taken === 0 && young.sent.length === 0);

    // A fresh demo link is exactly what the sweep looks for later: the two modules must stay in step.
    const minted = ledger([]);
    await thrown(demoLinkHandler(minted.server, config, practice));
    const made = minted.sent[0]!.operations[0] as { type: string; claimants?: { destination: string; predicate: { switch(): { name: string } } }[]; asset?: Asset };
    check(
      "a new demo link names the practice account as its second claimant, in the same asset",
      made.type === "createClaimableBalance" && made.claimants?.[1]?.destination === self && made.claimants[1]!.predicate.switch().name === "claimPredicateNot" && made.asset!.equals(usdc),
    );
    check("and every transaction here parses back to what was signed", TransactionBuilder.fromXDR(minted.sent[0]!.toXDR(), Networks.TESTNET).hash().equals(minted.sent[0]!.hash()));
  }

  console.log("\n--- through the Worker: the scheduled run that takes old demo links back ---");
  {
    /* The sweep has one caller, the Worker's scheduled handler, and one slot: minutes 7, 22, 37 and 52
     * of the testnet Worker's second trigger (lib/schedule.ts). Nothing above reaches that wiring, so
     * this part drives the handler itself, with the real Horizon client over a recorded network, and
     * holds the three trigger strings to the letter: a change to the schedule fails here. */
    check(
      "the three trigger strings are what they were",
      WATCHDOG_CRON === "*/15 * * * *" && MAINNET_SWEEP_CRON === "3,18,33,48 * * * *" && TESTNET_SWEEP_CRON === "3,7,18,22,33,37,48,52 * * * *",
    );
    const toml = readFileSync(new URL("../wrangler.toml", import.meta.url), "utf8");
    const [testnetPart = "", mainnetPart = ""] = toml.split("\n[env.mainnet]\n");
    const lines = (part: string) => part.split("\n").filter((l) => /^crons\s*=/.test(l));
    check(
      "wrangler.toml gives the testnet Worker the watchdog and the shared trigger, in one line",
      JSON.stringify(lines(testnetPart)) === JSON.stringify(['crons = ["*/15 * * * *", "3,7,18,22,33,37,48,52 * * * *"]']),
      JSON.stringify(lines(testnetPart)),
    );
    check(
      "and the mainnet Worker the watchdog and the return sweep: the shared trigger is not there",
      JSON.stringify(lines(mainnetPart)) === JSON.stringify(['crons = ["*/15 * * * *", "3,18,33,48 * * * *"]']) && !mainnetPart.includes(TESTNET_SWEEP_CRON),
      JSON.stringify(lines(mainnetPart)),
    );

    const hour = Array.from({ length: 60 }, (_, m) => Date.UTC(2027, 0, 15, 8, m));
    const minutesOf = (cron: string) => hour.filter((t) => scheduledJob(cron, t) === "demo-sweep").map((t) => new Date(t).getUTCMinutes()).join(",");
    check(
      "the job is the demo link sweep at minutes 7, 22, 37 and 52 of the testnet trigger, and at no minute of the other two",
      minutesOf(TESTNET_SWEEP_CRON) === "7,22,37,52" && minutesOf(MAINNET_SWEEP_CRON) === "" && minutesOf(WATCHDOG_CRON) === "",
      `${minutesOf(TESTNET_SWEEP_CRON)} / ${minutesOf(MAINNET_SWEEP_CRON)} / ${minutesOf(WATCHDOG_CRON)}`,
    );

    const HORIZON = "https://horizon.wiring.test";
    const STORE = "https://store.wiring.test";
    const self = practiceKey.publicKey();
    const id = (n: number) => `00000000${n.toString(16).padStart(64, "0")}`;
    const waiting = (n: number, from: number, over: Partial<DemoBalance> = {}): DemoBalance => ({
      id: id(n),
      asset: `USDC:${issuer}`,
      sponsor: self,
      claimants: [
        { destination: Keypair.random().publicKey(), predicate: {} },
        { destination: self, predicate: { not: { abs_before_epoch: String(from) } } },
      ],
      ...over,
    });

    /** The network as one scheduled run sees it: every request written down, the store and Horizon answered here. */
    let balances: DemoBalance[] = [];
    let halted = false;
    const asked: { method: string; origin: string; path: string; query: string }[] = [];
    const sent: Transaction[] = [];
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const u = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
      const method = (init?.method ?? "GET").toUpperCase();
      asked.push({ method, origin: u.origin, path: u.pathname, query: u.search });
      if (u.origin === STORE) {
        if (u.pathname !== "/pipeline") return Response.json({ result: null });
        const cmds = JSON.parse(String(init?.body ?? "[]")) as string[][];
        return Response.json(cmds.map((c) => ({ result: halted && c[0] === "GET" && c[1] === haltKey("testnet") ? "1" : null })));
      }
      if (u.origin !== HORIZON) throw new Error(`a request to ${u.origin}${u.pathname}`);
      if (method === "GET" && u.pathname === "/claimable_balances") {
        const here = { href: u.href };
        return Response.json({ _links: { self: here, next: here, prev: here }, _embedded: { records: balances } });
      }
      if (method === "GET" && u.pathname === `/accounts/${self}`) {
        return Response.json({ id: self, account_id: self, sequence: "100", subentry_count: 0, balances: [line, { asset_type: "native", balance: "50" }], signers: [], data: {} });
      }
      if (method === "POST" && u.pathname === "/transactions") {
        const tx = TransactionBuilder.fromXDR(new URLSearchParams(String(init?.body)).get("tx") ?? "", Networks.TESTNET) as Transaction;
        sent.push(tx);
        return Response.json({ hash: tx.hash().toString("hex"), ledger: 7 });
      }
      throw new Error(`a Horizon request this job should not make: ${method} ${u.pathname}`);
    }) as typeof fetch;

    const ENV = {
      STELLAR_NETWORK: "testnet",
      SPONSOR_SECRET: Keypair.random().secret(),
      USDC_ISSUER: issuer,
      FAUCET_SECRET: practiceKey.secret(),
      HORIZON_URL: HORIZON,
      KV_REST_API_URL: STORE,
      KV_REST_API_TOKEN: "t",
    };
    const before = Object.fromEntries(Object.keys(ENV).map((k) => [k, process.env[k]]));
    Object.assign(process.env, ENV);
    resetServiceCache();
    resetHaltCache();
    const worker = (await import("./worker.js")).default as {
      scheduled(event: unknown, env: Record<string, unknown>, ctx: { waitUntil(p: Promise<unknown>): void }): Promise<void>;
    };
    const ctx = { waitUntil: (_p: Promise<unknown>) => undefined };
    const said: string[] = [];
    const realLog = console.log;
    const realError = console.error;
    /** One scheduled run with nothing printed: what it logged is kept, what it asked and sent is counted from here. */
    const run = async (cron: string, hour: number, minute: number) => {
      const from = { asked: asked.length, sent: sent.length, said: said.length };
      console.log = (...a: unknown[]) => void said.push(a.map(String).join(" "));
      console.error = (...a: unknown[]) => void said.push(a.map(String).join(" "));
      try {
        await worker.scheduled({ cron, scheduledTime: Date.UTC(2027, 0, 15, hour, minute) }, ENV, ctx);
      } finally {
        console.log = realLog;
        console.error = realError;
      }
      return { asked: asked.slice(from.asked), sent: sent.slice(from.sent), said: said.slice(from.said) };
    };
    const horizonAsks = (r: { asked: typeof asked }) => r.asked.filter((q) => q.origin === HORIZON).map((q) => `${q.method} ${q.path}`);

    try {
      const now = Math.floor(Date.now() / 1000);
      const old = now - DEMO_SWEEP_GRACE_SECONDS - 60;
      balances = [waiting(1, old), waiting(2, now), waiting(3, old, { sponsor: Keypair.random().publicKey() })];
      const first = await run(TESTNET_SWEEP_CRON, 8, 7);
      const ops = (first.sent[0]?.operations ?? []) as { type: string; balanceId?: string }[];
      check(
        "minute 7 of the testnet Worker's second trigger takes the old demo link back, in one transaction",
        first.sent.length === 1 && ops.length === 1 && ops[0]!.type === "claimClaimableBalance" && ops[0]!.balanceId === id(1),
        `${first.sent.length} sent; ${first.said.join(" | ").slice(0, 300)}`,
      );
      check(
        "from the practice account, with its own signature, and neither the young link nor a stranger's balance",
        first.sent[0]?.source === self && first.sent[0]!.signatures.length === 1 && practiceKey.verify(first.sent[0]!.hash(), first.sent[0]!.signatures[0]!.signature()),
      );
      check(
        "it asks Horizon for the balances that name the practice account, its account twice, and sends once: four requests",
        JSON.stringify(horizonAsks(first)) === JSON.stringify(["GET /claimable_balances", `GET /accounts/${self}`, `GET /accounts/${self}`, "POST /transactions"]) &&
          first.asked.find((q) => q.path === "/claimable_balances")?.query.includes(`claimant=${self}`) === true,
        JSON.stringify(horizonAsks(first)),
      );
      const others = [...new Set(first.asked.map((q) => q.origin))].filter((o) => o !== HORIZON && o !== STORE);
      check("and that run asks nothing of any other host: the store for the halt, and Horizon", others.length === 0 && first.asked.some((q) => q.origin === STORE), others.join(" "));
      check(
        "it says what it did in one line, and that line is all the run says: no second job shares the slot",
        first.said.length === 1 && /^\[demo-sweep\] looked at 3: 1 taken back in [0-9a-f]{64}$/.test(first.said[0]!),
        first.said.join(" | ").slice(0, 300),
      );

      const later: string[] = [];
      for (const minute of [22, 37, 52]) {
        balances = [waiting(100 + minute, old)];
        const r = await run(TESTNET_SWEEP_CRON, 8, minute);
        later.push(`${minute}:${(r.sent[0]?.operations[0] as { balanceId?: string } | undefined)?.balanceId === id(100 + minute) ? "taken" : "left"}`);
      }
      check("minutes 22, 37 and 52 are the same job", later.join(" ") === "22:taken 37:taken 52:taken", later.join(" "));

      balances = [waiting(7, old)];
      const others4: string[] = [];
      for (const minute of [3, 18, 33, 48]) {
        const r = await run(TESTNET_SWEEP_CRON, 8, minute);
        others4.push(`${minute}:${r.sent.length}:${horizonAsks(r).length}`);
      }
      check("minutes 3, 18, 33 and 48 are not: the old link is left for the next run and Horizon is not asked", others4.join(" ") === "3:0:0 18:0:0 33:0:0 48:0:0", others4.join(" "));
      const keeper = await run(TESTNET_SWEEP_CRON, 9, 48);
      check("nor is the keeper's slot", keeper.sent.length === 0 && horizonAsks(keeper).length === 0, horizonAsks(keeper).join(" "));

      halted = true;
      resetHaltCache();
      const whileHalted = await run(TESTNET_SWEEP_CRON, 8, 7);
      check("while the sponsor is halted the run sends nothing and does not even ask Horizon", whileHalted.sent.length === 0 && horizonAsks(whileHalted).length === 0, horizonAsks(whileHalted).join(" "));
      halted = false;
      resetHaltCache();

      delete process.env.FAUCET_SECRET;
      resetServiceCache();
      const noKey = await run(TESTNET_SWEEP_CRON, 8, 7);
      check("without the practice account's key there is nothing to do: no request at all", noKey.sent.length === 0 && noKey.asked.length === 0, JSON.stringify(noKey.asked));
      process.env.FAUCET_SECRET = ENV.FAUCET_SECRET;

      process.env.STELLAR_NETWORK = "mainnet";
      resetServiceCache();
      resetHaltCache();
      const onMainnet = await run(TESTNET_SWEEP_CRON, 8, 7);
      const mainnetOwn = await run(MAINNET_SWEEP_CRON, 8, 7);
      check(
        "a Worker on mainnet never runs it, whichever trigger fired and even with a key set",
        onMainnet.sent.length === 0 && horizonAsks(onMainnet).length === 0 && mainnetOwn.sent.length === 0 && horizonAsks(mainnetOwn).length === 0,
        `${horizonAsks(onMainnet).join(" ")} / ${horizonAsks(mainnetOwn).join(" ")}`,
      );
      process.env.STELLAR_NETWORK = "testnet";

      resetServiceCache();
      resetHaltCache();
      balances = [waiting(9, old)];
      const again = await run(TESTNET_SWEEP_CRON, 8, 7);
      check("and back on testnet the next run takes what waited", (again.sent[0]?.operations[0] as { balanceId?: string } | undefined)?.balanceId === id(9), again.said.join(" | ").slice(0, 300));
    } finally {
      globalThis.fetch = realFetch;
      console.log = realLog;
      console.error = realError;
      for (const [k, v] of Object.entries(before)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      resetServiceCache();
      resetHaltCache();
    }
  }

  console.log(failed === 0 ? `\n ✅ PRACTICE MONEY TESTS PASS (${passed}/${passed + failed})` : `\n ❌ PRACTICE MONEY TESTS FAIL (${failed} failed)`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error("practice money test crashed:", e);
  process.exit(1);
});
