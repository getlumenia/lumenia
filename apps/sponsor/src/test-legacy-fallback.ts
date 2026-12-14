/**
 * LEGACY-CONTRACT FALLBACK PROOF (testnet) — the migration safety net for a contract upgrade.
 *
 * When the escrow contract is replaced, links already sitting in someone's chat still point at
 * drops held by the SUPERSEDED contract, and only that contract can release them. This proves
 * the relayer keeps those exits working while sending all NEW escrow to the current contract:
 *
 *   1. a drop deposited into the SUPERSEDED contract is claimable through the relayer
 *      (walletless + gasless, exactly as before the upgrade);
 *   2. a drop deposited into the CURRENT contract is claimable with no `contract` argument
 *      (the default path is unchanged);
 *   3. a foreign contract id is REJECTED — the fallback is an allowlist, not a free-for-all;
 *   4. NEW escrow (/v2-deposit) into a superseded contract is REJECTED — old escrows are
 *      exit-only, so the population there can only shrink.
 *
 * The escrows the testnet Worker lists as superseded take the practice USDC it left on 2026-09-06,
 * which nobody hands out any more, so a run cannot put a link in one. It makes a superseded escrow of
 * its own instead: a second instance of the code the live escrow runs, on the same USDC.
 * LUMENDROP_LEGACY names a real one, once there is one on today's USDC.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:legacy
 * NEEDS: internet (Horizon + Soroban RPC + friendbot, and the testnet sponsor's /faucet for one test
 * dollar). No secret: the relay under test runs in this process, so its sponsor is a throwaway account.
 */
import {
  rpc,
  Horizon,
  Address,
  Asset,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  BASE_FEE,
  nativeToScVal,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { makeConfig } from "./lib/config.js";
import { signerFromSecret } from "./lib/signer.js";
import { relayClaimHandler, relayDepositHandler } from "./lib/soroban-relay.js";
import { USDC_ISSUERS } from "./lib/config.js";
import { instanceKey, readInstance } from "./lib/escrow-snapshot.js";
import { SPONSOR_URL, wranglerVar } from "./cli/deployment.js";

const NET = Networks.TESTNET;
const RPC = new rpc.Server("https://soroban-testnet.stellar.org");
const HZ = new Horizon.Server("https://horizon-testnet.stellar.org");

const CURRENT = process.env.LUMENDROP_CONTRACT ?? wranglerVar("testnet", "LUMENDROP_CONTRACT")!;
const USDC = new Asset("USDC", USDC_ISSUERS.testnet);
const SPONSOR = Keypair.random();

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
let pass = 0,
  fail = 0;
const check = (n: string, ok: boolean, d = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${n}${d ? `  (${d})` : ""}`);
  ok ? pass++ : fail++;
};

async function friendbot(pub: string) {
  const r = await fetch(`https://friendbot.stellar.org?addr=${pub}`);
  if (!r.ok && r.status !== 400) throw new Error(`friendbot ${pub}: ${r.status}`);
}
async function classicTx(source: Keypair, ...ops: xdr.Operation[]) {
  const acc = await HZ.loadAccount(source.publicKey());
  const b = new TransactionBuilder(acc, { fee: BASE_FEE, networkPassphrase: NET });
  for (const o of ops) b.addOperation(o);
  const tx = b.setTimeout(60).build();
  tx.sign(source);
  await HZ.submitTransaction(tx);
}
async function usdcBalance(pub: string): Promise<string> {
  const acc = await HZ.loadAccount(pub);
  const l = acc.balances.find((b: any) => b.asset_code === "USDC" && b.asset_issuer === USDC.getIssuer());
  return l ? l.balance : "0";
}
/** Build + sign one contract operation as `source`, and submit it directly (no relayer). */
async function invoke(source: Keypair, label: string, op: xdr.Operation) {
  const acc = await RPC.getAccount(source.publicKey());
  const tx = new TransactionBuilder(acc, { fee: "1000000", networkPassphrase: NET })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const sim = await RPC.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`sim ${label}: ${sim.error}`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(source);
  const sent = await RPC.sendTransaction(prepared);
  if (sent.status === "ERROR") throw new Error(`send ${label}: ${JSON.stringify(sent.errorResult)}`);
  let g = await RPC.getTransaction(sent.hash);
  for (let i = 0; i < 30 && g.status === "NOT_FOUND"; i++) {
    await sleep(1500);
    g = await RPC.getTransaction(sent.hash);
  }
  if (g.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`${label} tx ${g.status}`);
  return g.returnValue;
}
/** Read the exact message the link key must sign, from a specific contract. */
async function claimMessage(contract: string, source: string, linkPub: Uint8Array, payout: string) {
  const acc = await RPC.getAccount(source);
  const tx = new TransactionBuilder(acc, { fee: "1000000", networkPassphrase: NET })
    .addOperation(
      new Contract(contract).call(
        "claim_message",
        nativeToScVal(1, { type: "u32" }),
        xdr.ScVal.scvBytes(Buffer.from(linkPub)),
        Address.fromString(payout).toScVal(),
      ),
    )
    .setTimeout(60)
    .build();
  const sim = await RPC.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`claim_message on ${contract}: ${sim.error}`);
  return scValToNative((sim as rpc.Api.SimulateTransactionSuccessResponse).result!.retval) as Uint8Array;
}

const B = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));
const addr = (p: string) => Address.fromString(p).toScVal();
const expiry7d = () => nativeToScVal(BigInt(Math.floor(Date.now() / 1000) + 7 * 24 * 3600), { type: "u64" });

/** Deposit `stroops` of USDC behind a fresh link key in `contract`; returns the link keypair. */
async function depositInto(contract: string, sender: Keypair, stroops: bigint) {
  const link = Keypair.random();
  await invoke(sender, "deposit", new Contract(contract).call(
    "deposit",
    addr(sender.publicKey()),
    B(link.rawPublicKey()),
    nativeToScVal(stroops, { type: "i128" }),
    expiry7d(),
  ));
  return link;
}

/** This run's superseded escrow: the live escrow's code again, on the same USDC, owned by a throwaway account. */
async function standInEscrow(owner: Keypair): Promise<string> {
  const entry = (await RPC.getLedgerEntries(instanceKey(CURRENT))).entries[0];
  const wasmHash = entry ? readInstance(entry.val).wasmHash : null;
  if (!wasmHash) throw new Error(`no live escrow at ${CURRENT}`);
  const created = await invoke(owner, "create the superseded escrow", Operation.createCustomContract({
    address: Address.fromString(owner.publicKey()),
    wasmHash,
    constructorArgs: [addr(USDC.contractId(NET)), addr(owner.publicKey())],
  }));
  return Address.fromScVal(created!).toString();
}

/** A payout account that can hold USDC (fresh, trustlined). */
async function newPayout(): Promise<Keypair> {
  const kp = Keypair.random();
  await friendbot(kp.publicKey());
  await classicTx(kp, Operation.changeTrust({ asset: USDC }));
  return kp;
}

async function main() {
  console.log("============================================================");
  console.log(" LEGACY-CONTRACT FALLBACK PROOF (testnet)");
  console.log("============================================================\n");

  console.log("[1] fund the relay's sponsor, and a sender with the faucet's one test dollar");
  await friendbot(SPONSOR.publicKey());
  const sender = Keypair.random();
  await friendbot(sender.publicKey());
  await classicTx(sender, Operation.changeTrust({ asset: USDC }));
  const paid = await fetch(`${SPONSOR_URL.testnet}/faucet`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ recipientPublicKey: sender.publicKey() }),
  });
  if (!paid.ok) throw new Error(`the testnet faucet answered HTTP ${paid.status}: ${(await paid.text()).slice(0, 160)}`);
  for (let i = 0; i < 20 && Number(await usdcBalance(sender.publicKey())) === 0; i++) await sleep(1500);

  const LEGACY = process.env.LUMENDROP_LEGACY ?? (await standInEscrow(SPONSOR));
  console.log(`  current: ${CURRENT.slice(0, 10)}...   superseded: ${LEGACY.slice(0, 10)}...`);
  const config = makeConfig({
    network: "testnet",
    sponsorSecret: SPONSOR.secret(),
    usdcIssuer: USDC.getIssuer() ?? "",
    lumendropContract: CURRENT,
    lumendropLegacyContracts: [LEGACY],
  });
  const signer = signerFromSecret(config.sponsorSecret);

  console.log("[2] a drop in the SUPERSEDED contract — the 'link already sent' case");
  const oldLink = await depositInto(LEGACY, sender, 3_000_000n);
  check("0.3 USDC escrowed in the superseded contract", (await usdcBalance(sender.publicKey())) === "0.7000000");

  const payoutA = await newPayout();
  const msgA = await claimMessage(LEGACY, payoutA.publicKey(), oldLink.rawPublicKey(), payoutA.publicKey());
  const resA = await relayClaimHandler(config, signer, {
    method: "claim",
    linkHex: Buffer.from(oldLink.rawPublicKey()).toString("hex"),
    payout: payoutA.publicKey(),
    sigHex: Buffer.from(oldLink.sign(Buffer.from(msgA))).toString("hex"),
    contract: LEGACY,
  });
  check("the relayer claimed it from the superseded contract", !!resA.hash, resA.hash.slice(0, 12) + "…");
  check("the payout received the 0.3 USDC", (await usdcBalance(payoutA.publicKey())) === "0.3000000");

  console.log("[3] a drop in the CURRENT contract — the default path, no `contract` argument");
  const newLink = await depositInto(CURRENT, sender, 4_000_000n);
  const payoutB = await newPayout();
  const msgB = await claimMessage(CURRENT, payoutB.publicKey(), newLink.rawPublicKey(), payoutB.publicKey());
  const resB = await relayClaimHandler(config, signer, {
    method: "claim",
    linkHex: Buffer.from(newLink.rawPublicKey()).toString("hex"),
    payout: payoutB.publicKey(),
    sigHex: Buffer.from(newLink.sign(Buffer.from(msgB))).toString("hex"),
  });
  check("the relayer claimed it from the current contract", !!resB.hash, resB.hash.slice(0, 12) + "…");
  check("the payout received the 0.4 USDC", (await usdcBalance(payoutB.publicKey())) === "0.4000000");

  console.log("[4] the fallback is an ALLOWLIST — a foreign contract is refused");
  const foreign = USDC.contractId(NET); // the USDC SAC, not an escrow
  let refused = false;
  let reason = "";
  try {
    await relayClaimHandler(config, signer, {
      method: "claim",
      linkHex: Buffer.from(Keypair.random().rawPublicKey()).toString("hex"),
      payout: payoutB.publicKey(),
      sigHex: "00".repeat(64),
      contract: foreign,
    });
  } catch (e) {
    refused = true;
    reason = (e as Error).message;
  }
  check("a contract outside the allowlist is rejected", refused, reason);
  check("the rejection happens BEFORE any network spend", /contract not allowed/.test(reason), reason);

  console.log("[5] superseded escrows are EXIT-ONLY — new deposits there are refused");
  const strayLink = Keypair.random();
  const strayAcc = await RPC.getAccount(sender.publicKey());
  const strayTx = new TransactionBuilder(strayAcc, { fee: "1000000", networkPassphrase: NET })
    .addOperation(
      new Contract(LEGACY).call(
        "deposit",
        addr(sender.publicKey()),
        B(strayLink.rawPublicKey()),
        nativeToScVal(1_000_000n, { type: "i128" }),
        expiry7d(),
      ),
    )
    .setTimeout(60)
    .build();
  const straySim = await RPC.simulateTransaction(strayTx);
  if (rpc.Api.isSimulationError(straySim)) throw new Error(`stray deposit sim: ${straySim.error}`);
  const strayPrepared = rpc.assembleTransaction(strayTx, straySim).build();
  strayPrepared.sign(sender);
  let depositRefused = false;
  let depositReason = "";
  try {
    await relayDepositHandler(config, signer, {
      xdr: strayPrepared.toEnvelope().toXDR("base64"),
      senderPublicKey: sender.publicKey(),
    });
  } catch (e) {
    depositRefused = true;
    depositReason = (e as Error).message;
  }
  check("a /v2-deposit into a superseded contract is rejected", depositRefused, depositReason);
  check("new escrow can only ever grow in the CURRENT contract", /wrong contract/.test(depositReason), depositReason);

  console.log("\n============================================================");
  console.log(fail === 0 ? ` ✅ LEGACY FALLBACK PROOF PASS (${pass}/${pass})` : ` ❌ ${fail} FAILURES (${pass} passed)`);
  console.log("============================================================");
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error("\n💥", e?.message ?? e);
  process.exit(1);
});
