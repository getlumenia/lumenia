/**
 * Spike 8b (CCTP outbound, the Worker's own mint on Base): one PLAIN burn of 0.1 testnet USDC from
 * Stellar testnet to Base Sepolia, relayed and MINTED by a running Worker, a local `wrangler dev` of
 * apps/sponsor with CCTP_BASE_MINTER_KEY set (lib/cctp-base-mint.ts). SOW 3 D3: "the mint on Base is
 * submitted ... by the Worker otherwise".
 *
 * What it proves, talking to the Worker over HTTP only, as the claim screen does:
 *   1. GET /cctp-burn/quote answers `workerMints: true`;
 *   2. spike 8's 0-XLM Stellar account signs an `approve` and a plain `deposit_for_burn` (max_fee 0,
 *      no hook, Standard finality) to a NEW Base Sepolia address that holds no ETH, and the Worker's
 *      POST /cctp-burn fee-bumps both (the Worker's SPONSOR_SECRET is spike 8's throwaway fee payer);
 *   3. the script only polls GET /cctp-burn/status: the Worker reads Circle's attestation, submits
 *      receiveMessage from its own Base key, and answers state "minted", mintedBy "worker", with the
 *      Stellar and Base links;
 *   4. read independently on Base Sepolia: the mint's sender is the minter key, its call is
 *      MessageTransmitterV2.receiveMessage of this burn's message, the new address received the
 *      USDC and still holds no ETH; and on Horizon: the burn's fee account is the fee payer.
 *
 * Testnet only. The new Base address's key and the hashes are kept in
 * apps/sponsor/.env.cctp-base-mint-spike.json (gitignored, 0600), so a rerun resumes instead of
 * burning twice. The Stellar account comes from spike 8's state file; the minter's ADDRESS from spike
 * 7's (its key is the Worker's secret, never read here). Secrets are never printed.
 *
 *   SPONSOR_URL=http://127.0.0.1:8797 pnpm --filter @lumenia/sponsor spike8:cctp-base-mint
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Address, Horizon, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";
import { createPublicClient, decodeFunctionData, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import {
  CCTP_APPROVE_METHOD,
  CCTP_BURN_METHOD,
  CCTP_OUT_BASE_DOMAIN,
  CCTP_OUT_PINS,
  CCTP_OUT_STANDARD_FINALITY,
  evmAddressToBytes32,
  floorToSixDecimals,
  type CctpBurnStatus,
} from "./lib/cctp-outbound.js";

if ((process.env.STELLAR_NETWORK ?? "testnet") !== "testnet") throw new Error("this spike runs on testnet only");
const SPONSOR_URL = (process.env.SPONSOR_URL ?? "").replace(/\/+$/, "");
if (!SPONSOR_URL) throw new Error("SPONSOR_URL is required: the base URL of a running Worker (a local wrangler dev) with CCTP_BASE_MINTER_KEY set");

const PINS = CCTP_OUT_PINS.testnet;
const PASSPHRASE = Networks.TESTNET;
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const SOROBAN_URL = process.env.SOROBAN_RPC ?? "https://soroban-testnet.stellar.org";
const BASE_RPC = process.env.BASE_SEPOLIA_RPC ?? "https://sepolia.base.org";
const OUT_STATE = fileURLToPath(new URL("../.env.cctp-out-spike.json", import.meta.url));
const EVM_STATE = fileURLToPath(new URL("../.env.cctp-spike.json", import.meta.url));
const STATE = fileURLToPath(new URL("../.env.cctp-base-mint-spike.json", import.meta.url));
const AMOUNT = floorToSixDecimals(BigInt(process.env.AMOUNT_STROOPS ?? "1000000")); // 0.1 USDC
const INCLUSION_FEE = "2000000";
const APPROVE_LEDGERS = 600;
const POLL_MS = 2_000;
const HARD_TIMEOUT_S = Number(process.env.HARD_TIMEOUT_S ?? 900);

type State = {
  recipientEvmKey?: string;
  recipientEvm?: string;
  approve?: string;
  burn?: string;
  burnLedgerClose?: number;
  burnConfirmedAt?: number;
  attestedSeenAt?: number;
  mint?: string;
  mintSeenAt?: number;
  mintBlockTime?: number;
  usdcBefore?: string;
  trail?: string[];
};
const load = <T>(p: string): T => JSON.parse(readFileSync(p, "utf8")) as T;
const loadState = (): State => (existsSync(STATE) ? load<State>(STATE) : {});
const saveState = (s: State): void => writeFileSync(STATE, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();

const RECEIVE_ABI = [
  {
    name: "receiveMessage",
    type: "function",
    stateMutability: "nonpayable",
    inputs: [
      { name: "message", type: "bytes" },
      { name: "attestation", type: "bytes" },
    ],
    outputs: [{ type: "bool" }],
  },
] as const;
const ERC20_ABI = [{ name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] }] as const;

async function worker<T>(path: string, init?: RequestInit): Promise<{ status: number; body: T }> {
  const res = await fetch(`${SPONSOR_URL}${path}`, init);
  const text = await res.text();
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    body = { raw: text.slice(0, 200) };
  }
  return { status: res.status, body: body as T };
}

async function main(): Promise<void> {
  const state = loadState();
  const out = load<{ recipientSecret?: string; feePayerSecret?: string }>(OUT_STATE);
  if (!out.recipientSecret || !out.feePayerSecret) throw new Error("spike 8's state has no Stellar account: run spike8:cctp-outbound first");
  const burner = Keypair.fromSecret(out.recipientSecret);
  const feePayer = Keypair.fromSecret(out.feePayerSecret).publicKey();
  const minter = load<{ address: string }>(EVM_STATE).address.toLowerCase();
  const horizon = new Horizon.Server(HORIZON_URL);
  const soroban = new rpc.Server(SOROBAN_URL);
  const base = createPublicClient({ chain: baseSepolia, transport: http(BASE_RPC) });

  // A new Base Sepolia address that has never held ETH: the recipient pays nothing on Base.
  if (!state.recipientEvmKey) {
    state.recipientEvmKey = generatePrivateKey();
    state.recipientEvm = privateKeyToAccount(state.recipientEvmKey as Hex).address;
    saveState(state);
  }
  const recipientEvm = state.recipientEvm as Hex;
  const usdcOnBase = async () => (await base.readContract({ address: PINS.base.usdc as Hex, abi: ERC20_ABI, functionName: "balanceOf", args: [recipientEvm] })) as bigint;
  const eth = (a: string) => base.getBalance({ address: a as Hex });
  console.log(`[0] Worker ${SPONSOR_URL}; Stellar account ${burner.publicKey()}; fee payer (the Worker's sponsor) ${feePayer}`);
  console.log(`    Base Sepolia recipient ${recipientEvm} (new): ETH ${await eth(recipientEvm)} wei, USDC ${Number(await usdcOnBase()) / 1e6}`);
  console.log(`    minter ${minter}: ETH ${Number(await eth(minter)) / 1e18}`);

  const quote = await worker<{ workerMints?: unknown; forwardAllowed?: unknown; forwardFee?: unknown }>("/cctp-burn/quote");
  console.log(`[1] GET /cctp-burn/quote -> ${quote.status}: workerMints ${String(quote.body.workerMints)}, forwardAllowed ${String(quote.body.forwardAllowed)}, forwardFee ${JSON.stringify(quote.body.forwardFee)}`);
  if (quote.status !== 200 || quote.body.workerMints !== true) throw new Error("the Worker does not offer its own mint (workerMints is not true)");
  if (!state.burn) {
    state.usdcBefore = (await usdcOnBase()).toString();
    saveState(state);
  }
  const usdcBefore = BigInt(state.usdcBefore ?? "0");

  /** What the browser does: build, simulate, assemble, sign with the account's own key. */
  async function signedCall(contract: string, fn: string, args: xdr.ScVal[]): Promise<Transaction> {
    const acct = await soroban.getAccount(burner.publicKey());
    const raw = new TransactionBuilder(acct, { fee: INCLUSION_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(180)
      .build();
    const sim = await soroban.simulateTransaction(raw);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn} simulation failed: ${sim.error.split("\n")[0]}`);
    const tx = rpc.assembleTransaction(raw, sim).build();
    tx.sign(burner);
    return tx;
  }
  /** POST /cctp-burn, then the ledger's own word on it. */
  async function relay(tx: Transaction, what: string): Promise<{ hash: string; closeTime: number; confirmedAt: number }> {
    const r = await worker<{ hash?: string; confirmed?: boolean; error?: string; burn?: { forwarded?: boolean; maxFee?: string } }>("/cctp-burn", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: tx.toXDR(), sourcePublicKey: burner.publicKey() }),
    });
    if (!r.body.hash) throw new Error(`POST /cctp-burn (${what}) answered ${r.status}: ${r.body.error ?? JSON.stringify(r.body).slice(0, 200)}`);
    let got = await soroban.getTransaction(r.body.hash);
    for (let i = 0; got.status !== rpc.Api.GetTransactionStatus.SUCCESS && i < 40; i++) {
      if (got.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`${what} FAILED on the ledger: ${r.body.hash}`);
      await sleep(1500);
      got = await soroban.getTransaction(r.body.hash);
    }
    if (got.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`${what} not seen on the ledger: ${r.body.hash}`);
    const confirmedAt = now();
    const closeTime = Number((got as { createdAt?: number }).createdAt ?? 0);
    const feeAccount = (await horizon.transactions().transaction(r.body.hash).call()).fee_account;
    const extra = r.body.burn ? `, forwarded=${String(r.body.burn.forwarded)}, max fee ${r.body.burn.maxFee}` : "";
    console.log(`    ${what}: ${r.body.hash} (POST answered ${r.status}${extra}; ledger ${got.ledger}, fee account ${feeAccount === feePayer ? "the fee payer" : feeAccount})`);
    if (feeAccount !== feePayer) throw new Error(`${what} was not fee-bumped by the Worker's sponsor`);
    return { hash: r.body.hash, closeTime, confirmedAt };
  }

  const me = () => new Address(burner.publicKey()).toScVal();
  const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
  const u32 = (v: number) => nativeToScVal(v, { type: "u32" });
  if (!state.burn) {
    console.log(`[2] ${Number(AMOUNT) / 1e7} USDC, a PLAIN burn (max_fee 0, no hook) to ${recipientEvm}`);
    if (!state.approve) {
      const latest = (await soroban.getLatestLedger()).sequence;
      const approveTx = await signedCall(PINS.usdcSac, CCTP_APPROVE_METHOD, [me(), new Address(PINS.tokenMessengerMinter).toScVal(), i128(AMOUNT), u32(latest + APPROVE_LEDGERS)]);
      state.approve = (await relay(approveTx, "approve")).hash;
      saveState(state);
    }
    const args = [
      me(),
      i128(AMOUNT),
      u32(CCTP_OUT_BASE_DOMAIN),
      xdr.ScVal.scvBytes(evmAddressToBytes32(recipientEvm)),
      new Address(PINS.usdcSac).toScVal(),
      xdr.ScVal.scvBytes(Buffer.alloc(32)),
      i128(0n),
      u32(CCTP_OUT_STANDARD_FINALITY),
    ];
    const burnTx = await signedCall(PINS.tokenMessengerMinter, CCTP_BURN_METHOD, args);
    const b = await relay(burnTx, "burn (plain)");
    state.burn = b.hash;
    state.burnLedgerClose = b.closeTime;
    state.burnConfirmedAt = b.confirmedAt;
    state.trail = [];
    saveState(state);
  } else {
    console.log(`[2] resuming: burn ${state.burn} already on the ledger`);
  }

  // [3] Only the Worker's status route from here on, as the claim screen polls it.
  console.log(`[3] polling GET /cctp-burn/status?hash=${state.burn}`);
  const started = now();
  let last = "";
  let st: CctpBurnStatus;
  for (;;) {
    const r = await worker<CctpBurnStatus & { error?: string }>(`/cctp-burn/status?hash=${state.burn}`);
    st = r.body;
    const line = `${r.status} ${st.state}${st.workerMint ? ` workerMint=${st.workerMint.state}${st.workerMint.reason ? ` (${st.workerMint.reason})` : ""}` : ""}${st.mintedBy ? ` mintedBy=${st.mintedBy}` : ""}`;
    if (line !== last) {
      const at = `+${((now() - (state.burnConfirmedAt ?? started)) / 1000).toFixed(1)} s`;
      console.log(`    ${at}  ${line}`);
      state.trail = [...(state.trail ?? []), `${at} ${line}`];
      last = line;
    }
    if (st.steps?.attested && !state.attestedSeenAt) state.attestedSeenAt = now();
    if (st.state === "minted") break;
    if (st.workerMint?.state === "declined" || st.workerMint?.state === "reverted") throw new Error(`the Worker will not mint: ${st.workerMint.state} (${st.workerMint.reason ?? ""})`);
    if ((now() - started) / 1000 > HARD_TIMEOUT_S) throw new Error(`no mint after ${HARD_TIMEOUT_S} s (last: ${line})`);
    await sleep(POLL_MS);
  }
  state.mintSeenAt = state.mintSeenAt ?? now();
  if (st.mintedBy !== "worker" || !st.mintTxHash) throw new Error(`minted, but not by the Worker (mintedBy ${String(st.mintedBy)})`);
  state.mint = st.mintTxHash;
  saveState(state);

  // [4] Base Sepolia, read on its own.
  const receipt = await base.waitForTransactionReceipt({ hash: st.mintTxHash as Hex, timeout: 120_000 });
  const tx = await base.getTransaction({ hash: st.mintTxHash as Hex });
  const block = await base.getBlock({ blockNumber: receipt.blockNumber });
  state.mintBlockTime = Number(block.timestamp);
  saveState(state);
  const call = decodeFunctionData({ abi: RECEIVE_ABI, data: tx.input });
  const sameMessage = call.functionName === "receiveMessage" && call.args[0].toLowerCase() === (st.message ?? "").toLowerCase();
  const l1Fee = (receipt as unknown as { l1Fee?: bigint }).l1Fee ?? 0n;
  const cost = receipt.gasUsed * receipt.effectiveGasPrice + l1Fee;
  const usdcAfter = await usdcOnBase();
  const recipientEth = await eth(recipientEvm);
  const quoteAfter = await worker<{ workerMints?: unknown }>("/cctp-burn/quote");
  const onChain = state.mintBlockTime && state.burnLedgerClose ? state.mintBlockTime - state.burnLedgerClose : null;
  const wall = state.mintSeenAt && state.burnConfirmedAt ? (state.mintSeenAt - state.burnConfirmedAt) / 1000 : null;

  console.log("\n================ RESULT ================");
  console.log(` approve  ${state.approve}  ${PINS.stellarExplorerTx}${state.approve}`);
  console.log(` burn     ${state.burn}  ${PINS.stellarExplorerTx}${state.burn}`);
  console.log(` mint     ${st.mintTxHash}  ${PINS.base.explorerTx}${st.mintTxHash}`);
  console.log(` status   state ${st.state}, mintedBy ${st.mintedBy}, steps ${JSON.stringify(st.steps)}, links ${JSON.stringify(st.links)}`);
  console.log(` mint tx  from ${tx.from.toLowerCase()} (${tx.from.toLowerCase() === minter ? "the minter key" : "NOT the minter key"}), to ${String(tx.to).toLowerCase()} (${String(tx.to).toLowerCase() === PINS.base.messageTransmitterV2 ? "MessageTransmitterV2" : "?"}), receiveMessage of this burn's message: ${sameMessage}`);
  console.log(` mint gas ${receipt.gasUsed} x ${receipt.effectiveGasPrice} wei + L1 ${l1Fee} wei = ${cost} wei (${Number(cost) / 1e18} ETH), status ${receipt.status}`);
  console.log(` Base Sepolia USDC at ${recipientEvm}: ${Number(usdcBefore) / 1e6} -> ${Number(usdcAfter) / 1e6}; its ETH: ${recipientEth} wei`);
  console.log(` burn to mint: ${onChain !== null ? `${onChain} s on chain (ledger close to Base block)` : "n/a"}; ${wall !== null ? `${wall.toFixed(1)} s wall clock (relay confirmed to the status saying minted)` : "n/a"}`);
  console.log(` quote afterwards: workerMints ${String(quoteAfter.body.workerMints)}`);
  const ok =
    receipt.status === "success" &&
    tx.from.toLowerCase() === minter &&
    String(tx.to).toLowerCase() === PINS.base.messageTransmitterV2 &&
    sameMessage &&
    usdcAfter - usdcBefore === AMOUNT / 10n &&
    recipientEth === 0n;
  console.log(ok ? "PASS" : "FAIL");
  if (!ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAIL: ${(e as Error).message}`);
  process.exitCode = 1;
});
