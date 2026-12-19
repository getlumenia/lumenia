/**
 * THE STELLAR TO BASE PROOF, one run (SOW 3 D3). See lib/cctp-proof.ts.
 *
 *   RUN (testnet):  pnpm -C apps/sponsor cctp-proof --network testnet --key FILE --to 0x... [--amount 0.5] [--write]
 *   RUN (mainnet):  pnpm -C apps/sponsor cctp-proof --network mainnet --key FILE --to 0x... --write
 *                   (the owner's own key and money; asks you to type MAINNET; at most 1.00 USDC
 *                   unless --allow-more; the mainnet Worker must have CCTP_BURN_ENABLED=1, and
 *                   CCTP_BURN_ONLY_FOR set to this account keeps everyone else out until the proof)
 *
 *   FLAGS
 *     --network testnet|mainnet  required
 *     --key FILE                 the Stellar account's secret key, one line, chmod 600
 *     --to 0x...                 the address on Base (Base Sepolia on testnet) that receives the mint
 *     --amount N                 USDC, six decimals at most (default 1.00 on mainnet, 0.50 on testnet)
 *     --sponsor URL              override the network's sponsor
 *     --dry-run                  read /health and the quote and print the plan; sign nothing
 *     --write                    append the result to evidence/sow3/cctp-<network>-proof.md, and keep
 *                                Circle's whole Iris answer in evidence/sow3/iris-<network>-<burn>.json
 *
 *   EXIT: 0 minted on Base, 1 failed or not minted in 30 minutes, 2 usage.
 */
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { fileURLToPath } from "node:url";
import { rpc } from "@stellar/stellar-sdk";
import { getAddress, isAddress } from "viem";
import { formatProof, planProof, runCctpProof } from "../lib/cctp-proof.js";
import { SPONSOR_URL, argFail, argValue, networkArg } from "./deployment.js";
import { readKeyFile } from "./watcher-common.js";

const CLI = "cctp-proof";
const network = networkArg(CLI);
const keyFile = argValue("--key") ?? argFail(CLI, "--key FILE is required");
const toRaw = argValue("--to") ?? argFail(CLI, "--to 0x... is required");
if (!isAddress(toRaw, { strict: true })) argFail(CLI, "--to is not a valid address (check its capital letters)");
const to = getAddress(toRaw);
const amountRaw = argValue("--amount") ?? (network === "mainnet" ? "1.00" : "0.50");
const m = /^(\d+)(?:\.(\d{1,6}))?$/.exec(amountRaw);
if (!m) argFail(CLI, "--amount takes USDC with at most six decimals");
const amountStroops = BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0"));
if (network === "mainnet" && amountStroops > 10_000_000n && !process.argv.includes("--allow-more")) argFail(CLI, "the mainnet proof is 1.00 USDC; pass --allow-more to send more");
const sponsorUrl = argValue("--sponsor") ?? SPONSOR_URL[network];
const RPC = { testnet: "https://soroban-testnet.stellar.org", mainnet: "https://mainnet.sorobanrpc.com" } as const;
const server = new rpc.Server(argValue("--rpc") ?? RPC[network]);

const kp = await readKeyFile(resolve(keyFile));
console.log(`${CLI}: ${network}, account ${kp.publicKey()}, ${amountRaw} USDC to ${to}, sponsor ${sponsorUrl}`);

if (process.argv.includes("--dry-run")) {
  const quote = (await (await fetch(`${sponsorUrl.replace(/\/$/, "")}/cctp-burn/quote`)).json()) as Record<string, unknown>;
  const plan = planProof(amountStroops, quote);
  console.log(`dry run: ${plan.mode === "forwarded" ? `Circle forwards, max fee ${Number(plan.maxFeeStroops) / 1e7} USDC` : "the Worker mints, no fee"}. Nothing signed.`);
  process.exit(0);
}
if (network === "mainnet") {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(`This moves ${amountRaw} USDC of REAL money from ${kp.publicKey()} to ${to} on Base. Type MAINNET to go on: `);
  rl.close();
  if (answer.trim() !== "MAINNET") argFail(CLI, "not confirmed; nothing was sent");
}

try {
  const r = await runCctpProof(
    {
      sponsorUrl,
      network,
      source: kp.publicKey(),
      sign: (tx) => tx.sign(kp),
      rpc: server,
      fetch,
      now: Date.now,
      sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
      log: (l) => console.log(`  ${l}`),
    },
    { amountStroops, recipient: to },
  );
  const block = formatProof(r);
  console.log(`\n${block}`);
  if (process.argv.includes("--write")) {
    const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
    const file = resolve(root, `evidence/sow3/cctp-${network}-proof.md`);
    mkdirSync(dirname(file), { recursive: true });
    if (!existsSync(file)) writeFileSync(file, `# Stellar to Base proof, ${network} (SOW 3 D3)\n\nWritten by \`pnpm -C apps/sponsor cctp-proof\`, one block per run, newest last.\n\n`);
    appendFileSync(file, `${block}\n`);
    console.log(`written: ${file}`);
    if (r.circleRaw) {
      const raw = resolve(root, `evidence/sow3/iris-${network}-${r.burnHash.slice(0, 8)}.json`);
      writeFileSync(raw, `${JSON.stringify(r.circleRaw, null, 1)}\n`);
      console.log(`written: ${raw}`);
    }
  }
  process.exit(r.mintedSeenAt ? 0 : 1);
} catch (e) {
  console.error(`${CLI}: ${(e as Error).message}`);
  process.exit(1);
}
