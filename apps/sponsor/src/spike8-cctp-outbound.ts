/**
 * Spike 8 (CCTP outbound): Stellar testnet to Base Sepolia, through the sponsor's outbound fee-bump
 * policy (lib/cctp-outbound.ts). SOW 3, "a second place to land".
 *
 * What it proves, on testnet, with the policy module in the loop exactly as the Worker runs it:
 *   1. a 0-XLM Stellar account (reserves sponsored, as a Lumenia claim account's are) holding Circle
 *      testnet USDC from the testnet sponsor's faucet;
 *   2. that account signs an `approve` on the USDC SAC (spender: Circle's TokenMessengerMinter) and
 *      a `deposit_for_burn_with_hook` (destination domain 6, the Base Sepolia address left-padded
 *      to 32 bytes, destination caller zero, Standard finality 2000, the Forwarding Service hook,
 *      max fee = Circle's quoted `med`); a THROWAWAY fee payer (friendbot) fee-bumps both through
 *      `relayCctpBurnHandler`, so every policy rule runs against real XDR and the real RPC;
 *   3. Circle attests (read through `readCctpBurnStatus`, the Worker's status reader) and the mint
 *      on Base Sepolia is submitted by Circle's Forwarding Service; if it has not minted within
 *      FORWARD_WAIT_S seconds of the attestation, the spike submits `receiveMessage` itself;
 *   4. leg B (PLAIN=0 skips it): a plain `deposit_for_burn` (max fee 0, no hook) of 0.3 USDC, minted
 *      by `receiveMessage` from the spike EVM key: the path the Worker takes when the Forwarding
 *      Service does not.
 * Burn-to-mint is measured twice: on chain (the Stellar ledger's close time to the Base block's
 * timestamp) and by wall clock (the relay's confirmation to the mint being seen).
 *
 * Testnet and Base Sepolia only. The fee payer and the Stellar account are throwaways kept in
 * apps/sponsor/.env.cctp-out-spike.json (gitignored, 0600) so a rerun resumes instead of burning
 * twice; the EVM key is spike 7's, read from apps/sponsor/.env.cctp-spike.json and never printed.
 *
 *   pnpm --filter @lumenia/sponsor spike8:cctp-outbound
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Address, Asset, Horizon, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";
import { createPublicClient, createWalletClient, http, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { USDC_ISSUERS, makeConfig } from "./lib/config.js";
import { signerFromSecret } from "./lib/signer.js";
import {
  CCTP_APPROVE_METHOD,
  CCTP_BURN_METHOD,
  CCTP_BURN_WITH_HOOK_METHOD,
  CCTP_FORWARD_HOOK_HEX,
  CCTP_OUT_BASE_DOMAIN,
  CCTP_OUT_PINS,
  CCTP_OUT_STANDARD_FINALITY,
  cctpBurnQuote,
  evmAddressToBytes32,
  floorToSixDecimals,
  readCctpBurnStatus,
  relayCctpBurnHandler,
  type CctpBurnStatus,
} from "./lib/cctp-outbound.js";

if ((process.env.STELLAR_NETWORK ?? "testnet") !== "testnet") throw new Error("spike 8 runs on testnet only");
// A spike must not move a shared store's counters: the budgets fall back to this process's own.
for (const k of ["KV_REST_API_URL", "KV_REST_API_TOKEN", "UPSTASH_REDIS_REST_URL", "UPSTASH_REDIS_REST_TOKEN"]) delete process.env[k];
process.env.STELLAR_NETWORK = "testnet";

const PINS = CCTP_OUT_PINS.testnet;
const PASSPHRASE = Networks.TESTNET;
const HORIZON_URL = "https://horizon-testnet.stellar.org";
const SOROBAN_URL = process.env.SOROBAN_RPC ?? "https://soroban-testnet.stellar.org";
const FAUCET_URL = process.env.FAUCET_URL ?? "https://lumenia-sponsor.avakit.workers.dev/faucet";
const BASE_RPC = process.env.BASE_SEPOLIA_RPC ?? "https://sepolia.base.org";
const OUT_STATE = fileURLToPath(new URL("../.env.cctp-out-spike.json", import.meta.url));
const EVM_STATE = fileURLToPath(new URL("../.env.cctp-spike.json", import.meta.url));
const AMOUNT_A = floorToSixDecimals(BigInt(process.env.AMOUNT_A_STROOPS ?? "5000000")); // 0.5 USDC
const AMOUNT_B = floorToSixDecimals(BigInt(process.env.AMOUNT_B_STROOPS ?? "3000000")); // 0.3 USDC
const PLAIN = process.env.PLAIN !== "0";
/** The inclusion fee the browser bids on top of the simulated resource fee (the web's deposit uses the same). */
const INCLUSION_FEE = "2000000";
const APPROVE_LEDGERS = 600;
const FORWARD_WAIT_S = Number(process.env.FORWARD_WAIT_S ?? 600);
const HARD_TIMEOUT_S = Number(process.env.HARD_TIMEOUT_S ?? 1800);

type Leg = {
  amount: string;
  forwarded: boolean;
  maxFeeStroops?: string;
  approve?: string;
  burn?: string;
  burnLedgerClose?: number;
  burnConfirmedAt?: number;
  attestedSeenAt?: number;
  mint?: string | null;
  mintedBy?: string;
  mintSeenAt?: number;
  mintBlockTime?: number;
  received?: string;
  feeExecuted?: string;
  forwardState?: string | null;
};
type OutState = {
  feePayerSecret?: string;
  recipientSecret?: string;
  created?: string;
  faucet?: string;
  a?: Leg;
  b?: Leg;
};

function loadState(): OutState {
  return existsSync(OUT_STATE) ? (JSON.parse(readFileSync(OUT_STATE, "utf8")) as OutState) : {};
}
function saveState(s: OutState): void {
  writeFileSync(OUT_STATE, `${JSON.stringify(s, null, 2)}\n`, { mode: 0o600 });
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const now = () => Date.now();

const MESSAGE_TRANSMITTER_ABI = [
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
const ERC20_ABI = [
  { name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] },
] as const;

async function main(): Promise<void> {
  const state = loadState();
  const horizon = new Horizon.Server(HORIZON_URL);
  const soroban = new rpc.Server(SOROBAN_URL);
  const usdc = new Asset("USDC", USDC_ISSUERS.testnet);
  if (usdc.contractId(PASSPHRASE) !== PINS.usdcSac) throw new Error("the testnet USDC issuer does not give the pinned SAC");

  // The EVM side: spike 7's Base Sepolia key. Only the address is ever printed.
  const evm = JSON.parse(readFileSync(EVM_STATE, "utf8")) as { address: string; privateKey: string };
  const evmAccount = privateKeyToAccount(evm.privateKey as Hex);
  if (evmAccount.address.toLowerCase() !== evm.address.toLowerCase()) throw new Error("the spike EVM key does not match its address");
  const base = createPublicClient({ chain: baseSepolia, transport: http(BASE_RPC) });
  const wallet = createWalletClient({ chain: baseSepolia, transport: http(BASE_RPC), account: evmAccount });
  const recipientEvm = evm.address;
  console.log(`[0] Base Sepolia recipient ${recipientEvm} (spike 7's address); ETH for gas ${(Number(await base.getBalance({ address: evmAccount.address })) / 1e18).toFixed(6)}`);
  const usdcOnBase = async () => (await base.readContract({ address: PINS.base.usdc as Hex, abi: ERC20_ABI, functionName: "balanceOf", args: [recipientEvm as Hex] })) as bigint;
  const baseUsdcBefore = await usdcOnBase();
  console.log(`    Base Sepolia USDC before: ${Number(baseUsdcBefore) / 1e6}`);

  // [1] The throwaway fee payer, standing in for the sponsor (friendbot funds it).
  if (!state.feePayerSecret) {
    state.feePayerSecret = Keypair.random().secret();
    saveState(state);
  }
  const feePayer = Keypair.fromSecret(state.feePayerSecret);
  if (!(await horizon.loadAccount(feePayer.publicKey()).then(() => true).catch(() => false))) {
    const r = await fetch(`https://friendbot.stellar.org/?addr=${feePayer.publicKey()}`);
    if (!r.ok) throw new Error(`friendbot returned ${r.status}`);
  }
  console.log(`[1] fee payer (throwaway, stands in for the sponsor) ${feePayer.publicKey()}`);

  // [2] The recipient: a 0-XLM account, reserves sponsored by the fee payer, with a USDC trustline.
  if (!state.recipientSecret) {
    state.recipientSecret = Keypair.random().secret();
    saveState(state);
  }
  const recipient = Keypair.fromSecret(state.recipientSecret);
  if (!state.created) {
    const payer = await horizon.loadAccount(feePayer.publicKey());
    const tx = new TransactionBuilder(payer, { fee: "10000", networkPassphrase: PASSPHRASE })
      .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: recipient.publicKey() }))
      .addOperation(Operation.createAccount({ destination: recipient.publicKey(), startingBalance: "0" }))
      .addOperation(Operation.changeTrust({ asset: usdc, source: recipient.publicKey() }))
      .addOperation(Operation.endSponsoringFutureReserves({ source: recipient.publicKey() }))
      .setTimeout(120)
      .build();
    tx.sign(feePayer, recipient);
    const r = await horizon.submitTransaction(tx);
    state.created = r.hash;
    saveState(state);
  }
  console.log(`[2] recipient ${recipient.publicKey()} (0 XLM, sponsored reserves) created in ${state.created}`);

  // [3] One testnet USDC from the testnet sponsor's faucet.
  if (!state.faucet) {
    const r = await fetch(FAUCET_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ recipientPublicKey: recipient.publicKey() }),
    });
    const body = (await r.json().catch(() => ({}))) as { hash?: string; error?: string };
    if (!r.ok || !body.hash) throw new Error(`faucet answered ${r.status}: ${body.error ?? "no hash"}`);
    state.faucet = body.hash;
    saveState(state);
  }
  const usdcBalance = async () => {
    const acct = await horizon.loadAccount(recipient.publicKey());
    const line = acct.balances.find((b) => "asset_code" in b && b.asset_code === "USDC" && "asset_issuer" in b && b.asset_issuer === USDC_ISSUERS.testnet);
    const xlm = acct.balances.find((b) => b.asset_type === "native");
    return { usdc: line ? line.balance : "0", xlm: xlm ? xlm.balance : "0" };
  };
  console.log(`[3] faucet ${state.faucet}; balances now ${JSON.stringify(await usdcBalance())}`);

  // The Worker's view: the policy module, signing with the throwaway fee payer.
  const config = makeConfig({ network: "testnet", sponsorSecret: feePayer.secret(), usdcIssuer: USDC_ISSUERS.testnet, sorobanRpcUrl: SOROBAN_URL });
  const signer = signerFromSecret(feePayer.secret());

  /** What the browser does: build, simulate (recording mode), assemble, sign. Returns the signed XDR. */
  async function signedCall(contract: string, fn: string, args: xdr.ScVal[]): Promise<Transaction> {
    const acct = await soroban.getAccount(recipient.publicKey());
    const raw = new TransactionBuilder(acct, { fee: INCLUSION_FEE, networkPassphrase: PASSPHRASE })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(180)
      .build();
    const sim = await soroban.simulateTransaction(raw);
    if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn} simulation failed: ${sim.error.split("\n")[0]}`);
    const tx = rpc.assembleTransaction(raw, sim).build();
    tx.sign(recipient);
    // For the record: the browser's recording-mode figures against an enforcing-mode simulation of the signed tx.
    const again = await soroban.simulateTransaction(tx);
    if (rpc.Api.isSimulationSuccess(again) && rpc.Api.isSimulationSuccess(sim)) {
      const a = sim.transactionData.build().resources();
      const b = again.transactionData.build().resources();
      console.log(`    ${fn}: recording sim instructions ${a.instructions()} fee ${sim.minResourceFee} | enforcing sim instructions ${b.instructions()} fee ${again.minResourceFee}`);
    }
    return tx;
  }

  async function relay(tx: Transaction, what: string): Promise<{ hash: string; closeTime: number; confirmedAt: number }> {
    const r = await relayCctpBurnHandler(config, signer, { xdr: tx.toXDR(), sourcePublicKey: recipient.publicKey() });
    let got = await soroban.getTransaction(r.hash);
    for (let i = 0; got.status !== rpc.Api.GetTransactionStatus.SUCCESS && i < 40; i++) {
      if (got.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`${what} FAILED on the ledger: ${r.hash}`);
      await sleep(1500);
      got = await soroban.getTransaction(r.hash);
    }
    if (got.status !== rpc.Api.GetTransactionStatus.SUCCESS) throw new Error(`${what} not seen on the ledger: ${r.hash}`);
    const confirmedAt = now();
    const closeTime = Number((got as { createdAt?: number }).createdAt ?? 0);
    console.log(`    ${what}: ${r.hash} (relay answered confirmed=${r.confirmed}; ledger ${got.ledger}, closed ${new Date(closeTime * 1000).toISOString()})`);
    return { hash: r.hash, closeTime, confirmedAt };
  }

  async function blockTime(txHash: string): Promise<number> {
    const receipt = await base.getTransactionReceipt({ hash: txHash as Hex });
    const block = await base.getBlock({ blockNumber: receipt.blockNumber });
    return Number(block.timestamp);
  }

  async function selfMint(st: CctpBurnStatus): Promise<string> {
    const hash = await wallet.writeContract({
      address: PINS.base.messageTransmitterV2 as Hex,
      abi: MESSAGE_TRANSMITTER_ABI,
      functionName: "receiveMessage",
      args: [st.message as Hex, st.attestation as Hex],
    });
    const receipt = await base.waitForTransactionReceipt({ hash, timeout: 120_000 });
    if (receipt.status !== "success") throw new Error(`receiveMessage reverted: ${hash}`);
    return hash;
  }

  /** Poll the Worker's status reader until minted; self-mint when told to (or when forwarding stalls). */
  async function waitForMint(leg: Leg, mode: "forwarding" | "self"): Promise<void> {
    const started = now();
    let last = "";
    let attestedAt = leg.attestedSeenAt ?? 0;
    for (;;) {
      const st = await readCctpBurnStatus("testnet", leg.burn!, { baseRpcUrl: BASE_RPC, stellarRpc: soroban });
      const line = `${st.state}${st.forwardState ? ` forward=${st.forwardState}` : ""}${st.delayReason ? ` delay=${st.delayReason}` : ""}`;
      if (line !== last) {
        console.log(`    +${((now() - (leg.burnConfirmedAt ?? started)) / 1000).toFixed(1)} s  ${line}`);
        last = line;
      }
      if (st.steps.attested && !attestedAt) {
        attestedAt = now();
        leg.attestedSeenAt = attestedAt;
        leg.feeExecuted = st.feeExecuted;
        leg.received = st.received;
      }
      if (st.state === "minted") {
        leg.forwardState = st.forwardState ?? null;
        leg.feeExecuted = st.feeExecuted ?? leg.feeExecuted;
        leg.received = st.received ?? leg.received;
        if (st.mintTxHash) {
          leg.mint = st.mintTxHash;
          leg.mintedBy =
            st.mintedBy === "forwarding-service"
              ? "Circle Forwarding Service (Iris: forwardTxHash is the mint)"
              : (leg.mintedBy ?? "another submitter (reported by Iris)");
          leg.mintSeenAt = leg.mintSeenAt ?? now();
          leg.mintBlockTime = await blockTime(st.mintTxHash);
          return;
        }
        // The nonce is spent but Iris has not named the Base transaction yet: wait a little for it.
        if (now() - started > 60_000 + (attestedAt ? attestedAt - started : 0)) {
          leg.mint = null;
          leg.mintedBy = leg.mintedBy ?? "unknown (nonce spent on Base, transaction not reported)";
          leg.mintSeenAt = leg.mintSeenAt ?? now();
          return;
        }
      }
      if (st.state === "attested" && st.message && st.attestation && !leg.mint) {
        const stalled = attestedAt && (now() - attestedAt) / 1000 > FORWARD_WAIT_S;
        if (mode === "self" || stalled) {
          console.log(`    submitting receiveMessage on Base Sepolia with the spike key (${mode === "self" ? "plain burn" : `forwarding stalled ${FORWARD_WAIT_S} s`})`);
          try {
            const mint = await selfMint(st);
            leg.mint = mint;
            leg.mintedBy = "receiveMessage from the spike EVM key";
            leg.mintSeenAt = now();
            leg.mintBlockTime = await blockTime(mint);
            leg.received = st.received;
            return;
          } catch (e) {
            console.log(`    receiveMessage did not go through (${(e as Error).message.split("\n")[0]}); reading the status again`);
          }
        }
      }
      if ((now() - started) / 1000 > HARD_TIMEOUT_S) throw new Error(`no mint after ${HARD_TIMEOUT_S} s (last state ${st.state})`);
      await sleep(3000);
    }
  }

  const evm32 = xdr.ScVal.scvBytes(evmAddressToBytes32(recipientEvm));
  const zero32 = xdr.ScVal.scvBytes(Buffer.alloc(32));
  const me = () => new Address(recipient.publicKey()).toScVal();
  const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
  const u32 = (v: number) => nativeToScVal(v, { type: "u32" });

  async function runLeg(key: "a" | "b", amount: bigint, forwarded: boolean): Promise<Leg> {
    const leg: Leg = state[key] ?? { amount: (Number(amount) / 1e7).toString(), forwarded };
    state[key] = leg;
    if (!leg.burn) {
      let maxFee = 0n;
      if (forwarded) {
        const q = await cctpBurnQuote("testnet");
        console.log(`    quote: forwardFee ${JSON.stringify(q.forwardFee)} USDC, standard fee ${q.standardFeeBps} bps, suggested max_fee ${q.suggestedMaxFeeStroops} stroops, allowed ${q.forwardAllowed}`);
        if (!q.forwardAllowed || !q.suggestedMaxFeeStroops) throw new Error("the forwarding fee is outside the policy");
        maxFee = BigInt(q.suggestedMaxFeeStroops);
      }
      leg.maxFeeStroops = maxFee.toString();
      if (!leg.approve) {
        const latest = (await soroban.getLatestLedger()).sequence;
        const approveTx = await signedCall(PINS.usdcSac, CCTP_APPROVE_METHOD, [me(), new Address(PINS.tokenMessengerMinter).toScVal(), i128(amount), u32(latest + APPROVE_LEDGERS)]);
        leg.approve = (await relay(approveTx, "approve")).hash;
        saveState(state);
      }
      const args = [me(), i128(amount), u32(CCTP_OUT_BASE_DOMAIN), evm32, new Address(PINS.usdcSac).toScVal(), zero32, i128(maxFee), u32(CCTP_OUT_STANDARD_FINALITY)];
      if (forwarded) args.push(xdr.ScVal.scvBytes(Buffer.from(CCTP_FORWARD_HOOK_HEX, "hex")));
      const burnTx = await signedCall(PINS.tokenMessengerMinter, forwarded ? CCTP_BURN_WITH_HOOK_METHOD : CCTP_BURN_METHOD, args);
      const b = await relay(burnTx, forwarded ? "burn (with the Forwarding Service hook)" : "burn (plain)");
      leg.burn = b.hash;
      leg.burnLedgerClose = b.closeTime;
      leg.burnConfirmedAt = b.confirmedAt;
      saveState(state);
    } else {
      console.log(`    resuming: burn ${leg.burn} already on the ledger`);
    }
    await waitForMint(leg, forwarded ? "forwarding" : "self");
    saveState(state);
    return leg;
  }

  console.log(`[4] leg A: ${Number(AMOUNT_A) / 1e7} USDC, burn with the Forwarding Service hook`);
  const a = await runLeg("a", AMOUNT_A, true);
  let b: Leg | undefined;
  if (PLAIN) {
    console.log(`[5] leg B: ${Number(AMOUNT_B) / 1e7} USDC, plain burn, minted by receiveMessage from the spike key`);
    b = await runLeg("b", AMOUNT_B, false);
  }

  const baseUsdcAfter = await usdcOnBase();
  const left = await usdcBalance();
  const report = (name: string, leg: Leg) => {
    const onChain = leg.mintBlockTime && leg.burnLedgerClose ? leg.mintBlockTime - leg.burnLedgerClose : null;
    const wall = leg.mintSeenAt && leg.burnConfirmedAt ? (leg.mintSeenAt - leg.burnConfirmedAt) / 1000 : null;
    console.log(` ${name}: ${leg.amount} USDC, forwarded=${leg.forwarded}, max_fee ${Number(leg.maxFeeStroops ?? 0) / 1e7} USDC`);
    console.log(`   approve  ${leg.approve}`);
    console.log(`   burn     ${leg.burn}  ${PINS.stellarExplorerTx}${leg.burn}`);
    console.log(`   mint     ${leg.mint ?? "(hash not reported)"}  ${leg.mint ? `${PINS.base.explorerTx}${leg.mint}` : ""}`);
    console.log(`   minted by ${leg.mintedBy}; forwardState ${leg.forwardState ?? "null"}; feeExecuted ${leg.feeExecuted ?? "?"}; received ${leg.received ?? "?"} USDC`);
    console.log(`   burn-to-mint: ${onChain !== null ? `${onChain} s on chain (ledger close to Base block)` : "n/a"}; ${wall !== null ? `${wall.toFixed(1)} s wall clock` : "n/a"}`);
  };
  console.log("\n================ RESULT ================");
  console.log(` Stellar account ${recipient.publicKey()} (created ${state.created}, faucet ${state.faucet})`);
  report("leg A", a);
  if (b) report("leg B", b);
  console.log(` Base Sepolia USDC at ${recipientEvm}: ${Number(baseUsdcBefore) / 1e6} -> ${Number(baseUsdcAfter) / 1e6}`);
  console.log(` left on Stellar: ${left.usdc} USDC, ${left.xlm} XLM`);
  const ok = a.mint !== undefined && (!PLAIN || (b && b.mint !== undefined));
  console.log(ok ? "PASS" : "FAIL");
  if (!ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAIL: ${(e as Error).message}`);
  process.exitCode = 1;
});
