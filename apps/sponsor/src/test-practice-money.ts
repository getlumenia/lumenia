/**
 * Practice money (testnet), offline: the faucet's day budget, and two transactions of one account
 * that collided.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:practice-money
 */
import { Account, Keypair, type Horizon, type Transaction } from "@stellar/stellar-sdk";
import { isPublicRefusal } from "./lib/caps.js";
import { makeConfig } from "./lib/config.js";
import { __resetDayCountsForTests } from "./lib/day-count.js";
import { DEFAULT_FAUCET_PER_ACCOUNT } from "./lib/faucet-budget.js";
import { FAUCET_AMOUNT, faucetHandler } from "./lib/faucet.js";
import { PRACTICE_TX_TRIES } from "./lib/practice-tx.js";
import { signerFromSecret } from "./lib/signer.js";
import { isSubmitUnconfirmed } from "./lib/stellar.js";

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
const line = { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: issuer, balance: "100" };

type Answer = "ok" | "bad_seq" | "timeout" | "underfunded";

/** Horizon as these jobs see it: one sequence number, and an answer per submission. */
function ledger(answers: Answer[]) {
  const sent: Transaction[] = [];
  let sequence = 100;
  const server = {
    loadAccount: async (pub: string) => Object.assign(new Account(pub, String(sequence)), { balances: [line, { asset_type: "native", balance: "50" }] }),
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

  console.log(failed === 0 ? `\n ✅ PRACTICE MONEY TESTS PASS (${passed}/${passed + failed})` : `\n ❌ PRACTICE MONEY TESTS FAIL (${failed} failed)`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error("practice money test crashed:", e);
  process.exit(1);
});
