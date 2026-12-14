/**
 * LIVE REPEAT CHECK: the same signed payment posted again, against a running sponsor over HTTP.
 *
 * A browser repeats a POST by itself when its connection dies before the answer comes, and the page
 * reads only the second answer. So a transaction the sponsor has taken once must never be refused
 * afterwards: not at once, and not when its time window has closed in the meantime
 * (lib/posted-once.ts). And the second post must not move or count anything.
 *
 *   1. a money link, a payment held for an address and a cash-out are taken, each with a short window
 *   2. the same bytes again at once: the transaction to look up, for all three
 *   3. the same bytes again after the window has closed: the same answer, not "has expired"
 *   4. the dollars left once for each, not twice
 *   5. a transaction that was never taken is still refused, the second time as well
 *
 * NO SECRETS NEEDED, and it can run right after a deploy. The sender comes from the sponsor's own
 * public endpoints (one of the new accounts it gives a connection in a day, and one practice dollar).
 *
 * RUN: pnpm --filter @lumenia/sponsor check:live-repeat
 *      [SPONSOR_URL=https://...]   (defaults to the deployed testnet Worker)
 */
import {
  Address,
  Asset,
  BASE_FEE,
  Claimant,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";

const SPONSOR = (process.env.SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev").replace(/\/$/, "");
const NET = Networks.TESTNET;
const HZ = new Horizon.Server("https://horizon-testnet.stellar.org");
const RPC = new rpc.Server("https://soroban-testnet.stellar.org");
/** Long enough for one of them to land, short enough to wait out. */
const WINDOW_SECONDS = 45;
const EACH = "0.1";
const WEEK_SECONDS = 604_800;

let pass = 0;
let fail = 0;
const check = (n: string, ok: boolean, d = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${n}${d ? `  (${d})` : ""}`);
  ok ? pass++ : fail++;
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

type Answer = { status: number; body: { hash?: string; error?: string; xdr?: string } };
async function post(path: string, body: unknown): Promise<Answer> {
  const res = await fetch(`${SPONSOR}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json().catch(() => ({}))) as Answer["body"] };
}

/** One payment of this check: what is posted, and the hash and the end of what was signed. */
interface Payment {
  name: string;
  path: string;
  body: { xdr: string; senderPublicKey: string; destination?: string; amount?: string };
  hash: string;
  endsAt: number;
}

async function main(): Promise<void> {
  console.log("============================================================");
  console.log(` LIVE REPEAT CHECK: ${SPONSOR}`);
  console.log("============================================================\n");

  const health = (await (await fetch(`${SPONSOR}/health`)).json()) as {
    network?: string;
    contract: string;
    sponsorPublicKey: string;
    usdcCode: string;
    usdcIssuer: string;
  };
  if (health.network !== "testnet") throw new Error(`${SPONSOR} serves ${String(health.network)}, and this check builds for testnet only; nothing was sent`);
  const usdc = new Asset(health.usdcCode, health.usdcIssuer);

  const sender = Keypair.random();
  const from = sender.publicKey();
  const opened = await post("/create-account", { recipientPublicKey: from });
  if (opened.status !== 200) throw new Error(`/create-account ${opened.status}: ${opened.body.error}`);
  const sandwich = TransactionBuilder.fromXDR(opened.body.xdr!, NET) as Transaction;
  sandwich.sign(sender);
  await HZ.submitTransaction(sandwich);
  const funded = await post("/faucet", { recipientPublicKey: from });
  if (funded.status !== 200) throw new Error(`/faucet ${funded.status}: ${funded.body.error}`);
  const balance = async () => {
    const line = (await HZ.loadAccount(from)).balances.find((b) => "asset_code" in b && b.asset_code === usdc.getCode() && b.asset_issuer === usdc.getIssuer());
    return Number(line?.balance ?? "0");
  };
  const start = await balance();
  console.log(`  sponsor ${health.sponsorPublicKey}\n  sender  ${from}, ${start.toFixed(2)} practice dollars and no XLM\n`);

  const builder = async (window = WINDOW_SECONDS) =>
    new TransactionBuilder(await HZ.loadAccount(from), { fee: BASE_FEE, networkPassphrase: NET }).setTimeout(window);
  const signed = (name: string, path: string, tx: Transaction, declared: { destination?: string; amount?: string } = {}): Payment => {
    tx.sign(sender);
    return { name, path, body: { xdr: tx.toXDR(), senderPublicKey: from, ...declared }, hash: tx.hash().toString("hex"), endsAt: Number(tx.timeBounds!.maxTime) };
  };

  const moneyLink = async (): Promise<Payment> => {
    const deposit = new Contract(health.contract).call(
      "deposit",
      Address.fromString(from).toScVal(),
      xdr.ScVal.scvBytes(Buffer.from(Keypair.random().rawPublicKey())),
      nativeToScVal(BigInt(Number(EACH) * 1e7), { type: "i128" }),
      nativeToScVal(BigInt(Math.floor(Date.now() / 1000) + WEEK_SECONDS), { type: "u64" }),
    );
    const tx = (await builder()).addOperation(deposit).build();
    const sim = await RPC.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`deposit simulation: ${sim.error}`);
    return signed("a money link", "/v2-deposit", rpc.assembleTransaction(tx, sim).build());
  };
  const heldForAnAddress = async (): Promise<Payment> => {
    const tx = (await builder())
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: from, source: health.sponsorPublicKey }))
      .addOperation(
        Operation.createClaimableBalance({
          asset: usdc,
          amount: EACH,
          claimants: [
            new Claimant(Keypair.random().publicKey(), Claimant.predicateUnconditional()),
            new Claimant(from, Claimant.predicateNot(Claimant.predicateBeforeRelativeTime(String(WEEK_SECONDS)))),
          ],
          source: from,
        }),
      )
      .addOperation(Operation.endSponsoringFutureReserves({ source: from }))
      .build();
    return signed("a payment held for an address", "/send-link", tx);
  };
  /** A stand-in for an exchange: the practice dollars go back to the account that issues them. */
  const cashOut = async (amount = EACH, window = WINDOW_SECONDS): Promise<Payment> => {
    const declared = { destination: health.usdcIssuer, amount };
    const tx = (await builder(window)).addOperation(Operation.payment({ ...declared, asset: usdc, source: from })).build();
    return signed("a cash-out", "/payout", tx, declared);
  };

  console.log(`[1] three payments, each with a window of ${WINDOW_SECONDS} seconds, and each again at once`);
  const taken: Payment[] = [];
  for (const build of [moneyLink, heldForAnAddress, cashOut]) {
    const p = await build();
    const first = await post(p.path, p.body);
    check(`${p.name} is taken`, first.status === 200, first.status === 200 ? p.hash : `${first.status} ${first.body.error}`);
    const again = await post(p.path, p.body);
    check("...and posted again, it answers with the transaction to look up", again.status === 202 && again.body.hash === p.hash, `${again.status} ${again.body.error}`);
    if (first.status === 200) taken.push(p);
  }

  const closed = Math.max(...taken.map((p) => p.endsAt)) * 1000 + 5_000;
  console.log(`\n[2] the same three after their windows have closed (${Math.max(0, Math.round((closed - Date.now()) / 1000))} seconds from now)`);
  await sleep(Math.max(0, closed - Date.now()));
  for (const p of taken) {
    const late = await post(p.path, p.body);
    check(`${p.name} is never called expired`, late.status === 202 && late.body.hash === p.hash, `${late.status} ${late.body.error}`);
  }
  const left = await balance();
  check("the dollars left once for each, not twice", Math.round((start - left) * 1e7) === Math.round(3 * Number(EACH) * 1e7), `${start} before, ${left} after`);

  console.log("\n[3] a transaction that was never taken");
  const stale = await cashOut(EACH, 1);
  await sleep(3_000);
  const refused = await post(stale.path, stale.body);
  check("one whose window closed before it came is refused, in words", refused.status === 400 && /expired/.test(refused.body.error ?? ""), `${refused.status} ${refused.body.error}`);
  const refusedAgain = await post(stale.path, stale.body);
  check("...and again the second time: nothing says that it might have gone through", refusedAgain.status === 400, `${refusedAgain.status} ${refusedAgain.body.error}`);

  console.log(`\n${fail === 0 ? "✅ LIVE REPEAT CHECK PASS" : "❌ LIVE REPEAT CHECK FAIL"} ${pass}/${pass + fail}`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error("live repeat check crashed:", e);
  process.exit(1);
});
