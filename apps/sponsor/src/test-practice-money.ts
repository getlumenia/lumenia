/**
 * Practice money (testnet), offline: two transactions of one account that collided.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:practice-money
 */
import { Account, Keypair, type Horizon, type Transaction } from "@stellar/stellar-sdk";
import { makeConfig } from "./lib/config.js";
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
    const paid = await faucetHandler(l.server, config, practice, { recipientPublicKey: to });
    check("a tap whose sequence number was taken is built again on the new one, and pays", paid.hash === l.sent[1]!.hash().toString("hex") && paid.amount === FAUCET_AMOUNT);
    check("the second transaction carries the next sequence number", BigInt(l.sent[1]!.sequence) === BigInt(l.sent[0]!.sequence) + 1n, `${l.sent[0]!.sequence} then ${l.sent[1]!.sequence}`);
    const op = l.sent[1]!.operations[0] as { type: string; destination?: string; amount?: string };
    check("and it is the same payment", op.type === "payment" && op.destination === to && Number(op.amount) === Number(FAUCET_AMOUNT));
    check("signed by the practice account", practiceKey.verify(l.sent[1]!.hash(), l.sent[1]!.signatures[0]!.signature()));

    const always = ledger(["bad_seq", "bad_seq", "bad_seq", "bad_seq"]);
    const gaveUp = await thrown(faucetHandler(always.server, config, practice, { recipientPublicKey: Keypair.random().publicKey() }));
    check(`it stops after ${PRACTICE_TX_TRIES} tries`, always.sent.length === PRACTICE_TX_TRIES && /tx_bad_seq/.test(gaveUp?.message ?? ""), always.sent.length);

    const refused = ledger(["underfunded"]);
    check("any other refusal is not tried again", (await thrown(faucetHandler(refused.server, config, practice, { recipientPublicKey: Keypair.random().publicKey() }))) !== null && refused.sent.length === 1);

    const silent = ledger(["timeout"]);
    const undecided = await thrown(faucetHandler(silent.server, config, practice, { recipientPublicKey: Keypair.random().publicKey() }));
    check("an answer that decided nothing is never tried again: it could pay twice", silent.sent.length === 1 && isSubmitUnconfirmed(undecided));
  }

  console.log(failed === 0 ? `\n ✅ PRACTICE MONEY TESTS PASS (${passed}/${passed + failed})` : `\n ❌ PRACTICE MONEY TESTS FAIL (${failed} failed)`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error("practice money test crashed:", e);
  process.exit(1);
});
