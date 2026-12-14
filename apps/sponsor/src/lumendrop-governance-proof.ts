/**
 * ON-CHAIN GOVERNANCE PROOF: propose, wait seven days, upgrade (SOW 3 D1).
 *
 * Rewritten for LumenDrop 0.3.0 and later, whose owner can no longer replace the code in one step,
 * and for a 2-of-3 owner account: every owner transaction below is signed by two of its three keys
 * through the stellar CLI (src/cli/identity-sign.ts), the way the mainnet owner signs. It runs
 * against the LIVE testnet escrow and its real owner, with real transactions. Testnet only, by
 * construction: the network is fixed in this file.
 *
 *   pnpm -C apps/sponsor governance-proof before [--wasm-hash <hex>]
 *     1. the owner is a 2-of-3 account, and nobody else can pause, unpause, propose, cancel or
 *        install (by simulation with authorization enforced: nothing is signed or sent)
 *     2. one owner key alone is refused by the network
 *     3. two keys pause: a new deposit is refused while an escrowed link still claims (exits never
 *        pause); two keys unpause
 *     4. two keys propose the new code, or the pending proposal is read: it is public on chain,
 *        with a not_before exactly seven days after it was proposed
 *     5. against that proposal, by simulation: an early install, an install of another hash and a
 *        second proposal are each refused with the escrow's own error
 *     It also leaves one link that expires twenty minutes later, for the after phase to return.
 *
 *   pnpm -C apps/sponsor governance-proof after        (from the proposal's not_before on)
 *     6. a link is deposited under the OLD code, a moment before the install
 *     7. two keys install the proposal: nothing is pending, the installed code is the proposed
 *        hash, the owner and the pause flag are unchanged
 *     8. the link from step 6 claims under the NEW code: stored records survive the install
 *     9. when the new code has return_drop (0.4.0): the before phase's expired link is sent back
 *        to its sender by a stranger, exactly once
 *
 *   pnpm -C apps/sponsor governance-proof status
 *
 * The owner's keys are the CLI identities of ops/testnet-owner-rehearsal.sh: A = lumendrop-deployer
 * (the owner account's master key), B = lumendrop-testnet-owner-b, C = lumendrop-testnet-owner-c.
 * Throwaway accounts are funded by friendbot and get Circle's testnet USDC (1 per call) from the
 * testnet sponsor's /faucet. Every transaction is appended to evidence/sow3/governance-proof.md;
 * what the after phase needs (public keys and hashes, no secret) is kept in
 * evidence/sow3/governance-proof-state.json.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Horizon,
  Keypair,
  Networks,
  Operation,
  Transaction,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { USDC_ISSUERS } from "./lib/config.js";
import { codeKey, instanceKey, readInstance } from "./lib/escrow-snapshot.js";
import { SPONSOR_URL, argValue } from "./cli/deployment.js";
import { identityAddress, signWithIdentities } from "./cli/identity-sign.js";

const NETWORK = "testnet" as const;
const PASSPHRASE = Networks.TESTNET;
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const horizon = new Horizon.Server("https://horizon-testnet.stellar.org");
const ESCROW = process.env.LUMENDROP_CONTRACT ?? "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3";
const KEY = { A: "lumendrop-deployer", B: "lumendrop-testnet-owner-b", C: "lumendrop-testnet-owner-c" } as const;
const USDC = new Asset("USDC", USDC_ISSUERS.testnet);
/** 0.2 USDC per link, in the token's seven decimals. */
const AMOUNT = 2_000_000n;
const SEVEN_DAYS = 7 * 24 * 60 * 60;
/** The escrow's own error numbers (the same in 0.3.0 and 0.4.0). */
const ERR = { UpgradePending: 13, UpgradeTooEarly: 15, UpgradeHashMismatch: 16 } as const;

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const LOG = resolve(ROOT, "evidence/sow3/governance-proof.md");
const STATE = resolve(ROOT, "evidence/sow3/governance-proof-state.json");

interface ProofState {
  escrow: string;
  proposedHash: string;
  proposedAt: number;
  notBefore: number;
  returnLink: string;
  returnLinkExpiry: number;
  returnSender: string;
  amount: string;
  beforeAt: string;
}

/* ------------------------------------------ output ------------------------------------------ */

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): boolean {
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) passed += 1;
  else failed += 1;
  return ok;
}
function step(title: string): void {
  console.log(`\n${title}`);
}
function utc(): string {
  return new Date().toISOString().slice(0, 16).replace("T", " ");
}
function logRow(stepName: string, signedBy: string, hash: string, result: string): void {
  mkdirSync(dirname(LOG), { recursive: true });
  if (!existsSync(LOG)) {
    writeFileSync(
      LOG,
      `# Governance proof: propose, wait, upgrade (SOW 3 D1)\n\n` +
        `Written by \`apps/sponsor/src/lumendrop-governance-proof.ts\` against the testnet escrow \`${ESCROW}\`. ` +
        `Owner transactions are signed by two of the owner account's three keys (A, B, C); each hash opens on stellar.expert (testnet).\n\n` +
        `| UTC | Step | Signed by | Transaction | Result |\n|---|---|---|---|---|\n`,
    );
  }
  appendFileSync(LOG, `| ${utc()} | ${stepName} | ${signedBy} | \`${hash}\` | ${result} |\n`);
}
function fail(message: string): never {
  console.error(`\n${message}`);
  process.exit(1);
}

/* ------------------------------------------ values ------------------------------------------ */

const addrVal = (account: string) => Address.fromString(account).toScVal();
const bytesVal = (b: Uint8Array) => xdr.ScVal.scvBytes(Buffer.from(b));
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const u64 = (n: number) => nativeToScVal(BigInt(n), { type: "u64" });
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
const hex32 = (h: string) => bytesVal(Buffer.from(h, "hex"));
const nowSeconds = () => Math.floor(Date.now() / 1000);
const short = (s: string) => `${s.slice(0, 8)}...`;
const usdcText = (n: bigint) => `${n / 10_000_000n}.${(n % 10_000_000n).toString().padStart(7, "0")}`;

/** Horizon's "0.2000000" in the token's base units. */
function units(balance: string): bigint {
  const [whole, frac = ""] = balance.split(".");
  return BigInt(whole) * 10_000_000n + BigInt((frac + "0000000").slice(0, 7));
}

/* --------------------------------------- transactions --------------------------------------- */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function build(source: string, method: string, args: xdr.ScVal[]): Promise<Transaction> {
  const account = await server.getAccount(source);
  return new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(new Contract(ESCROW).call(method, ...args))
    .setTimeout(180)
    .build();
}

type Sim = { ok: true; sim: rpc.Api.SimulateTransactionSuccessResponse } | { ok: false; error: string; code: number | null };

async function simulate(source: string, method: string, args: xdr.ScVal[], authMode?: "enforce"): Promise<Sim> {
  const tx = await build(source, method, args);
  const sim = await server.simulateTransaction(tx, undefined, authMode);
  if (rpc.Api.isSimulationError(sim)) {
    const m = /Error\(Contract, #(\d+)\)/.exec(sim.error);
    return { ok: false, error: sim.error, code: m ? Number(m[1]) : null };
  }
  return { ok: true, sim: sim as rpc.Api.SimulateTransactionSuccessResponse };
}

async function view(method: string, args: xdr.ScVal[] = []): Promise<unknown> {
  const r = await simulate(identityAddress(KEY.A), method, args);
  if (!r.ok) throw new Error(`view ${method}: ${r.error.slice(0, 200)}`);
  return r.sim.result ? scValToNative(r.sim.result.retval) : undefined;
}

/** A transaction result code, e.g. "txBadAuth", from a send ERROR or a failed result. */
function resultCode(result: xdr.TransactionResult | undefined): string {
  try {
    return result ? result.result().switch().name : "unknown";
  } catch {
    return "unknown";
  }
}

async function send(tx: Transaction): Promise<{ hash: string; status: string; code?: string }> {
  let sent = await server.sendTransaction(tx);
  for (let i = 0; i < 3 && sent.status === "TRY_AGAIN_LATER"; i++) {
    await sleep(3000);
    sent = await server.sendTransaction(tx);
  }
  if (sent.status === "ERROR") return { hash: sent.hash, status: "ERROR", code: resultCode(sent.errorResult) };
  if (sent.status === "TRY_AGAIN_LATER") return { hash: sent.hash, status: "TRY_AGAIN_LATER" };
  let got = await server.getTransaction(sent.hash);
  for (let i = 0; i < 60 && got.status === rpc.Api.GetTransactionStatus.NOT_FOUND; i++) {
    await sleep(1500);
    got = await server.getTransaction(sent.hash);
  }
  const code = got.status === rpc.Api.GetTransactionStatus.FAILED ? resultCode((got as { resultXdr?: xdr.TransactionResult }).resultXdr) : undefined;
  return { hash: sent.hash, status: got.status, code };
}

async function prepared(source: string, method: string, args: xdr.ScVal[]): Promise<Transaction> {
  const tx = await build(source, method, args);
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${method} does not simulate: ${sim.error.slice(0, 240)}`);
  return rpc.assembleTransaction(tx, sim).build();
}

/** An owner call, signed by the given identities (two of three), sent and logged. */
async function ownerCall(stepName: string, keys: Array<keyof typeof KEY>, method: string, args: xdr.ScVal[]) {
  const owner = identityAddress(KEY.A);
  const tx = await prepared(owner, method, args);
  const signed = signWithIdentities(tx.toXDR(), keys.map((k) => KEY[k]), NETWORK);
  const result = await send(TransactionBuilder.fromXDR(signed, PASSPHRASE) as Transaction);
  logRow(stepName, keys.join("+"), result.hash, result.status === "SUCCESS" ? "ok" : `${result.status} ${result.code ?? ""}`.trim());
  return result;
}

/** A call by a throwaway account that signs for itself. */
async function selfCall(stepName: string, kp: Keypair, method: string, args: xdr.ScVal[]) {
  const tx = await prepared(kp.publicKey(), method, args);
  tx.sign(kp);
  const result = await send(tx);
  logRow(stepName, `throwaway ${short(kp.publicKey())}`, result.hash, result.status === "SUCCESS" ? "ok" : `${result.status} ${result.code ?? ""}`.trim());
  if (result.status !== "SUCCESS") throw new Error(`${stepName}: ${result.status} ${result.code ?? ""} (${result.hash})`);
  return result;
}

/* ------------------------------------- classic accounts ------------------------------------- */

async function friendbot(account: string): Promise<void> {
  const r = await fetch(`https://friendbot.stellar.org?addr=${account}`);
  if (!r.ok && r.status !== 400) throw new Error(`friendbot ${short(account)}: HTTP ${r.status}`);
}

async function trustUsdc(kp: Keypair): Promise<void> {
  const account = await horizon.loadAccount(kp.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: PASSPHRASE })
    .addOperation(Operation.changeTrust({ asset: USDC }))
    .setTimeout(120)
    .build();
  tx.sign(kp);
  await horizon.submitTransaction(tx);
}

async function usdcOf(account: string): Promise<bigint> {
  const a = await horizon.loadAccount(account);
  const line = a.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && b.asset_issuer === USDC.getIssuer());
  return line ? units(line.balance) : 0n;
}

/** A throwaway account with a USDC trustline, and 1 testnet USDC when `withUsdc`. */
async function throwaway(withUsdc: boolean): Promise<Keypair> {
  const kp = Keypair.random();
  await friendbot(kp.publicKey());
  await trustUsdc(kp);
  if (withUsdc) {
    const r = await fetch(`${SPONSOR_URL.testnet}/faucet`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipientPublicKey: kp.publicKey() }),
    });
    if (!r.ok) throw new Error(`the testnet faucet answered HTTP ${r.status}: ${(await r.text()).slice(0, 160)}`);
    for (let i = 0; i < 20 && (await usdcOf(kp.publicKey())) === 0n; i++) await sleep(1500);
    if ((await usdcOf(kp.publicKey())) === 0n) throw new Error("the faucet's USDC did not arrive");
  }
  return kp;
}

/* ---------------------------------------- the escrow ---------------------------------------- */

interface Pending {
  hash: string;
  notBefore: number;
  proposedAt: number;
}

async function installedCode(): Promise<string> {
  const r = await server.getLedgerEntries(instanceKey(ESCROW));
  const entry = r.entries[0];
  if (!entry) throw new Error("the escrow's instance is not live");
  const { wasmHash } = readInstance(entry.val);
  if (!wasmHash) throw new Error("the escrow's instance names no wasm");
  return wasmHash.toString("hex");
}

async function codeIsLive(hash: string): Promise<boolean> {
  const r = await server.getLedgerEntries(codeKey(Buffer.from(hash, "hex")));
  return r.entries.length > 0;
}

async function pending(): Promise<Pending | null> {
  const p = (await view("pending_upgrade")) as { wasm_hash: Uint8Array; not_before: bigint; proposed_at: bigint } | undefined | null;
  if (!p) return null;
  return { hash: Buffer.from(p.wasm_hash).toString("hex"), notBefore: Number(p.not_before), proposedAt: Number(p.proposed_at) };
}

async function ownerFacts(): Promise<string> {
  const owner = identityAddress(KEY.A);
  const onChain = String(await view("get_owner"));
  check("the escrow's owner is the account of key A", onChain === owner, short(onChain));
  const account = await horizon.loadAccount(owner);
  const signers = account.signers.filter((s) => s.weight > 0);
  const med = account.thresholds.med_threshold;
  const weights = signers.map((s) => s.weight).join("/");
  const twoOfThree = signers.length === 3 && signers.every((s) => s.weight === 1) && med === 2 && account.thresholds.high_threshold === 2;
  check("the owner account is 2-of-3 (three keys of weight 1, thresholds 2)", twoOfThree, `${signers.length} signers ${weights}, med ${med}, high ${account.thresholds.high_threshold}`);
  for (const k of [KEY.B, KEY.C]) {
    const pub = identityAddress(k);
    check(`${k} is a signer of the owner account`, signers.some((s) => s.key === pub), short(pub));
  }
  return owner;
}

/** Owner-only calls by somebody else, simulated with authorization enforced: nothing signed or sent. */
async function strangerRefusals(stranger: string, hash: string): Promise<void> {
  const calls: Array<[string, xdr.ScVal[]]> = [
    ["pause", [addrVal(stranger)]],
    ["unpause", [addrVal(stranger)]],
    ["propose_upgrade", [hex32(hash), addrVal(stranger)]],
    ["cancel_upgrade", [addrVal(stranger)]],
    ["upgrade", [hex32(hash), addrVal(stranger)]],
  ];
  for (const [method, args] of calls) {
    const r = await simulate(stranger, method, args, "enforce");
    check(`a stranger's ${method} is refused`, !r.ok, r.ok ? "it simulated" : /auth/i.test(r.error) ? "authorization" : r.error.slice(0, 80));
  }
}

/* ----------------------------------------- phases ----------------------------------------- */

async function before(): Promise<void> {
  step("[1] the owner, and the code that would be proposed");
  const owner = await ownerFacts();
  if (failed > 0) fail("the owner is not the 2-of-3 account this proof is written for; nothing was sent");
  const running = await installedCode();
  const current = await pending();
  const target = (argValue("--wasm-hash") ?? current?.hash ?? "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(target)) fail("nothing is pending: name the code to propose with --wasm-hash <hex> (upload it first)");
  console.log(`  running code ${running}\n  proposed code ${target}`);
  if (current && current.hash !== target) fail(`another proposal (${current.hash}) is pending; this proof does not cancel somebody else's proposal`);
  check("the proposed code is uploaded and live on the network", await codeIsLive(target));
  check("the proposed code differs from the running code", target !== running);
  if (failed > 0) fail("stopping before anything is sent");

  step("[2] two links escrowed by a throwaway sender (0.2 USDC each)");
  const sender = await throwaway(true);
  const payout = await throwaway(false);
  const linkA = Keypair.random();
  const linkB = Keypair.random();
  const t = nowSeconds();
  await selfCall("deposit link A (expires in a day)", sender, "deposit", [addrVal(sender.publicKey()), bytesVal(linkA.rawPublicKey()), i128(AMOUNT), u64(t + 86_400)]);
  const returnExpiry = t + 20 * 60;
  await selfCall("deposit link B (expires in 20 minutes)", sender, "deposit", [addrVal(sender.publicKey()), bytesVal(linkB.rawPublicKey()), i128(AMOUNT), u64(returnExpiry)]);
  const dropB = (await view("get_drop", [bytesVal(linkB.rawPublicKey())])) as { sender: string; amount: bigint } | null;
  check("both links are escrowed under the running code", !!dropB && dropB.amount === AMOUNT && dropB.sender === sender.publicKey());

  step("[3] nobody but the owner reaches the owner's surface");
  await strangerRefusals(sender.publicKey(), target);

  step("[4] one owner key alone is refused by the network");
  {
    const tx = await prepared(owner, "pause", [addrVal(owner)]);
    const signed = signWithIdentities(tx.toXDR(), [KEY.A], NETWORK);
    const r = await send(TransactionBuilder.fromXDR(signed, PASSPHRASE) as Transaction);
    logRow("pause signed by ONE key", "A", r.hash, r.status === "SUCCESS" ? "ACCEPTED (unexpected)" : `refused: ${r.status} ${r.code ?? ""}`.trim());
    check("a pause signed by A alone is refused", r.status !== "SUCCESS", `${r.status} ${r.code ?? ""}`.trim());
    if (r.status === "SUCCESS") {
      await ownerCall("unpause after the unexpected single-key pause", ["B", "C"], "unpause", [addrVal(owner)]);
      fail("ONE key paused the escrow: the owner is not 2-of-3. It was unpaused; stop and fix the thresholds.");
    }
  }

  step("[5] two keys pause; deposits stop, exits do not; two keys unpause");
  const paused = await ownerCall("pause", ["A", "C"], "pause", [addrVal(owner)]);
  check("A+C pause the escrow", paused.status === "SUCCESS", paused.hash);
  check("paused() reads true", (await view("paused")) === true);
  const blocked = await simulate(sender.publicKey(), "deposit", [addrVal(sender.publicKey()), bytesVal(Keypair.random().rawPublicKey()), i128(AMOUNT), u64(nowSeconds() + 86_400)]);
  check("a new deposit is refused while paused", !blocked.ok, blocked.ok ? "it simulated" : blocked.code !== null ? `#${blocked.code}` : "refused");
  const before = await usdcOf(payout.publicKey());
  const message = (await view("claim_message", [u32(1), bytesVal(linkA.rawPublicKey()), addrVal(payout.publicKey())])) as Uint8Array;
  await selfCall("claim link A while paused", sender, "claim", [bytesVal(linkA.rawPublicKey()), addrVal(payout.publicKey()), bytesVal(linkA.sign(Buffer.from(message)))]);
  check("link A claims while paused (exits never pause)", (await usdcOf(payout.publicKey())) - before === AMOUNT, `${usdcText(AMOUNT)} USDC`);
  const unpaused = await ownerCall("unpause", ["B", "C"], "unpause", [addrVal(owner)]);
  check("B+C unpause the escrow", unpaused.status === "SUCCESS", unpaused.hash);
  check("paused() reads false", (await view("paused")) === false);

  step("[6] the proposal: public on chain, seven days ahead");
  if (!current) {
    const r = await ownerCall("propose_upgrade", ["A", "B"], "propose_upgrade", [hex32(target), addrVal(owner)]);
    check("A+B propose the new code", r.status === "SUCCESS", r.hash);
  } else {
    console.log(`  the proposal was already pending (proposed ${new Date(current.proposedAt * 1000).toISOString()})`);
  }
  const p = await pending();
  if (!p) fail("nothing is pending after the proposal");
  check("pending_upgrade names the proposed hash", p.hash === target, short(p.hash));
  check("its not_before is exactly seven days after it was proposed", p.notBefore - p.proposedAt === SEVEN_DAYS, new Date(p.notBefore * 1000).toISOString());

  step("[7] against the pending proposal, by simulation (nothing signed or sent)");
  const early = await simulate(owner, "upgrade", [hex32(target), addrVal(owner)]);
  if (nowSeconds() < p.notBefore) check("installing it before not_before is refused", !early.ok && early.code === ERR.UpgradeTooEarly, early.ok ? "it simulated" : `#${early.code}`);
  const other = Keypair.random().rawPublicKey().toString("hex");
  const wrong = await simulate(owner, "upgrade", [hex32(other), addrVal(owner)]);
  check("installing another hash is refused", !wrong.ok && wrong.code === ERR.UpgradeHashMismatch, wrong.ok ? "it simulated" : `#${wrong.code}`);
  const second = await simulate(owner, "propose_upgrade", [hex32(other), addrVal(owner)]);
  check("a second proposal is refused while one is pending", !second.ok && second.code === ERR.UpgradePending, second.ok ? "it simulated" : `#${second.code}`);

  const state: ProofState = {
    escrow: ESCROW,
    proposedHash: target,
    proposedAt: p.proposedAt,
    notBefore: p.notBefore,
    returnLink: Buffer.from(linkB.rawPublicKey()).toString("hex"),
    returnLinkExpiry: returnExpiry,
    returnSender: sender.publicKey(),
    amount: AMOUNT.toString(),
    beforeAt: new Date().toISOString(),
  };
  writeFileSync(STATE, `${JSON.stringify(state, null, 2)}\n`);
  console.log(`\n  the after phase can run from ${new Date(p.notBefore * 1000).toISOString()}: pnpm -C apps/sponsor governance-proof after`);
}

async function after(): Promise<void> {
  if (!existsSync(STATE)) fail(`no ${STATE}: run the before phase first`);
  const state = JSON.parse(readFileSync(STATE, "utf8")) as ProofState;
  if (state.escrow !== ESCROW) fail(`the state file is for ${state.escrow}, not ${ESCROW}`);

  step("[1] the owner and the proposal");
  const owner = await ownerFacts();
  if (failed > 0) fail("the owner is not the 2-of-3 account this proof is written for; nothing was sent");
  const p = await pending();
  const running = await installedCode();
  const alreadyInstalled = !p && running === state.proposedHash;
  if (!alreadyInstalled) {
    if (!p || p.hash !== state.proposedHash) fail(`the pending proposal is ${p ? p.hash : "none"}, not ${state.proposedHash}`);
    const probe = await simulate(owner, "upgrade", [hex32(state.proposedHash), addrVal(owner)]);
    if (!probe.ok && probe.code === ERR.UpgradeTooEarly) fail(`too early: the proposal can be installed from ${new Date(p.notBefore * 1000).toISOString()}`);
    if (!probe.ok) fail(`the install does not simulate: ${probe.error.slice(0, 240)}`);
  } else {
    console.log("  the proposal is already installed (by another tool): steps 6 to 8 are skipped");
  }
  const ownerBefore = String(await view("get_owner"));
  const pausedBefore = (await view("paused")) === true;

  let claimLink: Keypair | null = null;
  let claimer: Keypair | null = null;
  const helper = await throwaway(true);
  if (!alreadyInstalled) {
    step("[2] a link deposited under the OLD code, a moment before the install");
    claimLink = Keypair.random();
    await selfCall("deposit link C under the old code", helper, "deposit", [addrVal(helper.publicKey()), bytesVal(claimLink.rawPublicKey()), i128(AMOUNT), u64(nowSeconds() + 86_400)]);
    claimer = await throwaway(false);

    step("[3] two keys install the proposal");
    const r = await ownerCall("upgrade (install the proposal)", ["B", "C"], "upgrade", [hex32(state.proposedHash), addrVal(owner)]);
    check("B+C install the proposed code", r.status === "SUCCESS", r.hash);
  }
  check("nothing is pending after the install", (await pending()) === null);
  check("the installed code is the proposed hash", (await installedCode()) === state.proposedHash, short(state.proposedHash));
  check("the owner is unchanged", String(await view("get_owner")) === ownerBefore, short(ownerBefore));
  check("the pause flag is unchanged", ((await view("paused")) === true) === pausedBefore, pausedBefore ? "paused" : "not paused");

  if (claimLink && claimer) {
    step("[4] the link from before the install claims under the new code");
    const was = await usdcOf(claimer.publicKey());
    const message = (await view("claim_message", [u32(1), bytesVal(claimLink.rawPublicKey()), addrVal(claimer.publicKey())])) as Uint8Array;
    await selfCall("claim link C under the new code", helper, "claim", [bytesVal(claimLink.rawPublicKey()), addrVal(claimer.publicKey()), bytesVal(claimLink.sign(Buffer.from(message)))]);
    check("link C, deposited under the old code, claims under the new code", (await usdcOf(claimer.publicKey())) - was === AMOUNT, `${usdcText(AMOUNT)} USDC`);
  }

  step("[5] the before phase's expired link goes back to its sender (0.4.0 return_drop)");
  const link = bytesVal(Buffer.from(state.returnLink, "hex"));
  const probe = await simulate(helper.publicKey(), "return_drop", [link]);
  if (!probe.ok && /MissingValue|non-existent|function/i.test(probe.error) && probe.code === null) {
    console.log("  the installed code has no return_drop (older than 0.4.0): skipped");
  } else {
    const was = await usdcOf(state.returnSender);
    await selfCall("return link B to its sender (a stranger calls)", helper, "return_drop", [link]);
    check("the stored sender got the link's amount back", (await usdcOf(state.returnSender)) - was === BigInt(state.amount), `${usdcText(BigInt(state.amount))} USDC`);
    const again = await simulate(helper.publicKey(), "return_drop", [link]);
    check("a second return of the same link is refused", !again.ok, again.ok ? "it simulated" : `#${again.code}`);
  }

  console.log(
    `\n  NEXT: pin the testnet Worker to the new code (apps/sponsor/wrangler.toml LUMENDROP_WASM_HASH = "${state.proposedHash}")` +
      `\n        and redeploy it (cd apps/sponsor && npx wrangler deploy), or the watchdog pages the unexpected wasm.`,
  );
}

async function status(): Promise<void> {
  step("the testnet escrow's governance, read only");
  await ownerFacts();
  console.log(`  running code  ${await installedCode()}`);
  const p = await pending();
  console.log(p ? `  pending       ${p.hash}, installable ${new Date(p.notBefore * 1000).toISOString()} to ${new Date((p.notBefore + 2 * SEVEN_DAYS) * 1000).toISOString()}` : "  pending       none");
  console.log(`  paused        ${(await view("paused")) === true}`);
}

async function main(): Promise<void> {
  const phase = process.argv[2] ?? "status";
  console.log(`GOVERNANCE PROOF (${phase}): LumenDrop ${short(ESCROW)} on testnet`);
  if (phase === "before") await before();
  else if (phase === "after") await after();
  else if (phase === "status") await status();
  else fail(`unknown phase "${phase}": before | after | status`);
  console.log(failed === 0 ? `\nGOVERNANCE PROOF ${phase.toUpperCase()} PASS (${passed}/${passed})` : `\nGOVERNANCE PROOF ${phase.toUpperCase()}: ${failed} FAILED (${passed} passed)`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(`\nthe proof stopped: ${(e as Error)?.message ?? e}`);
  process.exit(1);
});
