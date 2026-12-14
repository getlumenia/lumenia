/**
 * Spike 14: a recipient who closes the tab while their money is on its way to Base (BM-21 in
 * security/REMEDIATION_LOG.md). The claim screen's own poll makes the Worker mint a plain burn
 * (spike 8b), so what is open is what happens when nobody polls any more. Two ways to leave:
 *
 *   mid      The burn is attested and the screen's poll has just gone out. The tab closes while the
 *            Worker is still working on that request: the connection is dropped CUT_MS after the
 *            request was sent, and no answer is ever read. `ctx.waitUntil` has to carry the mint.
 *   before   The tab closes right after the burn, before Circle attests it. Nothing ever asks the
 *            Worker about it: its own 15-minute run has to find the burn on its list and mint it.
 *
 * Either way this script then looks at Base and at Circle only, never at the Worker again. It runs
 * against a DEPLOYED testnet Worker that has CCTP_BASE_MINTER_KEY set, because a platform that drops
 * requests is the thing under test; a local `wrangler dev` answers for neither.
 *
 *   SPONSOR_URL=https://... MODE=mid pnpm --filter @lumenia/sponsor spike14
 *
 * The burner is spike 8's 0-XLM testnet account, the recipient a new Base Sepolia address each time.
 * Secrets are never printed.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Address, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, xdr, type Transaction } from "@stellar/stellar-sdk";
import { createPublicClient, decodeFunctionData, http, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { CCTP_APPROVE_METHOD, CCTP_BURN_METHOD, CCTP_OUT_BASE_DOMAIN, CCTP_OUT_PINS, CCTP_OUT_STANDARD_FINALITY, evmAddressToBytes32, parseBurnMessage } from "./lib/cctp-outbound.js";
import { closeSecondOf } from "./lib/tx-time.js";

const SPONSOR_URL = (process.env.SPONSOR_URL ?? "").replace(/\/+$/, "");
const MODE = process.env.MODE ?? "mid";
const CUT_MS = Number(process.env.CUT_MS ?? 900);
const WAIT_S = Number(process.env.WAIT_S ?? (MODE === "mid" ? 60 : 1_500));
if (!SPONSOR_URL) throw new Error("SPONSOR_URL is required: a deployed testnet Worker with CCTP_BASE_MINTER_KEY set");
if (MODE !== "mid" && MODE !== "before") throw new Error("MODE is mid or before");

const PINS = CCTP_OUT_PINS.testnet;
const IRIS = "https://iris-api-sandbox.circle.com";
const AMOUNT = 1_000_000n; // 0.1 USDC in Stellar's seven decimals
const soroban = new rpc.Server(process.env.SOROBAN_RPC ?? "https://soroban-testnet.stellar.org");
const base = createPublicClient({ chain: baseSepolia, transport: http(process.env.BASE_SEPOLIA_RPC ?? "https://sepolia.base.org") });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (ms: number): string => new Date(ms).toISOString().slice(11, 23);
const state = JSON.parse(readFileSync(fileURLToPath(new URL("../.env.cctp-out-spike.json", import.meta.url)), "utf8")) as { recipientSecret: string };
const burner = Keypair.fromSecret(state.recipientSecret);

const RECEIVE_ABI = [
  { name: "receiveMessage", type: "function", stateMutability: "nonpayable", inputs: [{ name: "message", type: "bytes" }, { name: "attestation", type: "bytes" }], outputs: [{ type: "bool" }] },
] as const;
const ERC20_ABI = [{ name: "balanceOf", type: "function", stateMutability: "view", inputs: [{ name: "a", type: "address" }], outputs: [{ type: "uint256" }] }] as const;

type IrisMessage = { status?: string; message?: string; attestation?: string; destinationMintTxHash?: string | null };
async function iris(hash: string): Promise<IrisMessage | null> {
  const res = await fetch(`${IRIS}/v2/messages/${CCTP_OUT_SOURCE}?transactionHash=${hash}`, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
  if (!res || !res.ok) return null;
  return ((await res.json()) as { messages?: IrisMessage[] }).messages?.[0] ?? null;
}
const CCTP_OUT_SOURCE = 27;

async function signedCall(contract: string, fn: string, args: xdr.ScVal[]): Promise<Transaction> {
  const acct = await soroban.getAccount(burner.publicKey());
  const raw = new TransactionBuilder(acct, { fee: "2000000", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
    .setTimeout(180)
    .build();
  const sim = await soroban.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${fn} simulation failed: ${sim.error.split("\n")[0]}`);
  const tx = rpc.assembleTransaction(raw, sim).build();
  tx.sign(burner);
  return tx;
}

async function relay(tx: Transaction, what: string): Promise<{ hash: string; closed: number }> {
  const res = await fetch(`${SPONSOR_URL}/cctp-burn`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ xdr: tx.toXDR(), sourcePublicKey: burner.publicKey() }),
  });
  const body = (await res.json().catch(() => ({}))) as { hash?: string; error?: string };
  if (!body.hash) throw new Error(`POST /cctp-burn (${what}) answered ${res.status}: ${body.error ?? "?"}`);
  for (let i = 0; i < 40; i++) {
    const got = await soroban.getTransaction(body.hash);
    if (got.status === rpc.Api.GetTransactionStatus.SUCCESS) {
      const closed = closeSecondOf(got) ?? 0;
      console.log(`  ${what} ${body.hash} (ledger ${got.ledger}, closed ${at(closed * 1000)})`);
      return { hash: body.hash, closed };
    }
    if (got.status === rpc.Api.GetTransactionStatus.FAILED) throw new Error(`${what} failed on the ledger: ${body.hash}`);
    await sleep(1_000);
  }
  throw new Error(`${what} was not seen on the ledger: ${body.hash}`);
}

async function main(): Promise<void> {
  const health = (await (await fetch(`${SPONSOR_URL}/health`)).json()) as { network?: string; version?: { id?: string; tag?: string } };
  if (health.network !== undefined && health.network !== "testnet") throw new Error("testnet only");
  const quote = (await (await fetch(`${SPONSOR_URL}/cctp-burn/quote`)).json()) as { workerMints?: boolean };
  console.log(`Worker ${SPONSOR_URL}, version ${health.version?.id ?? "?"} tag ${health.version?.tag ?? "?"}; its quote says workerMints ${String(quote.workerMints)}`);
  if (quote.workerMints !== true) throw new Error("this Worker offers no mint on Base: CCTP_BASE_MINTER_KEY is not set, or its log says why ([base-mint] the quote offers no mint ...)");

  const recipient = privateKeyToAccount(generatePrivateKey()).address;
  const usdc = () => base.readContract({ address: PINS.base.usdc as Hex, abi: ERC20_ABI, functionName: "balanceOf", args: [recipient] });
  console.log(`burner ${burner.publicKey()}; recipient ${recipient} (new, holds nothing)`);

  const me = new Address(burner.publicKey()).toScVal();
  const i128 = (v: bigint) => nativeToScVal(v, { type: "i128" });
  const u32 = (v: number) => nativeToScVal(v, { type: "u32" });
  const latest = (await soroban.getLatestLedger()).sequence;
  await relay(await signedCall(PINS.usdcSac, CCTP_APPROVE_METHOD, [me, new Address(PINS.tokenMessengerMinter).toScVal(), i128(AMOUNT), u32(latest + 600)]), "approve");
  const burn = await relay(
    await signedCall(PINS.tokenMessengerMinter, CCTP_BURN_METHOD, [
      me,
      i128(AMOUNT),
      u32(CCTP_OUT_BASE_DOMAIN),
      xdr.ScVal.scvBytes(evmAddressToBytes32(recipient)),
      new Address(PINS.usdcSac).toScVal(),
      xdr.ScVal.scvBytes(Buffer.alloc(32)),
      i128(0n),
      u32(CCTP_OUT_STANDARD_FINALITY),
    ]),
    "burn",
  );

  // Circle is asked directly, so the Worker's first look at an attested burn is the one that is cut off.
  let m: IrisMessage | null = null;
  for (let i = 0; i < 120 && m?.status !== "complete"; i++) {
    m = await iris(burn.hash);
    if (m?.status !== "complete") await sleep(1_000);
  }
  if (m?.status !== "complete" || !m.message) throw new Error("Circle has not attested the burn in two minutes");
  const attested = Date.now();
  const nonce = parseBurnMessage(m.message).nonce;
  console.log(`  attested ${at(attested)}, CCTP nonce ${nonce}`);

  let left = attested;
  if (MODE === "mid") {
    const cut = new AbortController();
    const sentAt = Date.now();
    const poll = fetch(`${SPONSOR_URL}/cctp-burn/status?hash=${burn.hash}`, { signal: cut.signal }).then(
      (r) => `an answer arrived first (HTTP ${r.status}): CUT_MS is too long for this run`,
      (e: Error) => `no answer (${e.name})`,
    );
    await sleep(CUT_MS);
    cut.abort();
    left = Date.now();
    console.log(`  the tab closed ${left - sentAt} ms into its poll (${at(left)}): ${await poll}`);
  } else {
    console.log("  the tab closed right after the burn: the Worker is not asked about it at all");
  }

  // From here on: Base and Circle only.
  const until = Date.now() + WAIT_S * 1_000;
  while (Date.now() < until && (await usdc()) === 0n) await sleep(MODE === "mid" ? 1_000 : 5_000);
  const landed = await usdc();
  if (landed === 0n) throw new Error(`nothing landed on Base in ${WAIT_S} s`);
  let mint: string | null = null;
  for (let i = 0; i < 30 && !mint; i++) {
    mint = (await iris(burn.hash))?.destinationMintTxHash ?? null;
    if (!mint) await sleep(2_000);
  }
  if (!mint) throw new Error("the money landed, but Circle does not name the transaction yet");
  const receipt = await base.getTransactionReceipt({ hash: mint as Hex });
  const tx = await base.getTransaction({ hash: mint as Hex });
  const block = await base.getBlock({ blockNumber: receipt.blockNumber });
  const call = decodeFunctionData({ abi: RECEIVE_ABI, data: tx.input });
  const minedAt = Number(block.timestamp) * 1_000;
  console.log("\nRESULT");
  console.log(`  mint ${mint} (block ${receipt.blockNumber}, ${at(minedAt)}, ${receipt.status}, ${receipt.gasUsed} gas)`);
  console.log(`  sent by ${tx.from.toLowerCase()}, the Worker's minter if it is the key this Worker was given`);
  console.log(`  receiveMessage of this burn's message: ${call.args[0].toLowerCase() === m.message.toLowerCase()}`);
  console.log(`  ${Number(landed) / 1e6} USDC at the recipient, which holds ${await base.getBalance({ address: recipient })} wei of ETH`);
  console.log(`  ${((minedAt - left) / 1000).toFixed(0)} s after the tab ${MODE === "mid" ? "closed" : "would have seen the attestation"}; burn to mint ${(minedAt / 1000 - burn.closed).toFixed(0)} s`);
  const ok = receipt.status === "success" && landed === AMOUNT / 10n && call.args[0].toLowerCase() === m.message.toLowerCase();
  console.log(ok ? "PASS" : "FAIL");
  if (!ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAIL: ${(e as Error).message.split("\n")[0]}`);
  process.exitCode = 1;
});
