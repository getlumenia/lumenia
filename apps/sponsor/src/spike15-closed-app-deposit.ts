/**
 * Spike 15: a sender who closes the app while their link is being made (PK-27 in
 * security/REMEDIATION_LOG.md). The platform cancels the work of a request whose connection drops, so
 * what is open is what the Worker still does for a visitor who has gone: the deposit is already on its
 * way to the ledger, and the link has to be on the return list, or on LumenDrop 0.4.0 it would not come
 * home by itself when nobody opens it.
 *
 * It signs a deposit of 0.1 practice USDC into the testnet escrow, posts it to a DEPLOYED Worker's
 * `/v2-deposit`, drops the connection CUT_MS later and then asks two others: the ledger, whether the
 * link holds money, and the Worker, whether it knows when that link goes home. A local `wrangler dev`
 * answers for neither, because a platform that cancels requests is the thing under test; the offline
 * half is test-cancelled-request.ts.
 *
 *   SPONSOR_URL=https://... [CUT_MS=700] pnpm --filter @lumenia/sponsor spike15
 *
 * Each run leaves one link with 0.1 practice USDC in the shared testnet escrow, expired after LIFE_S,
 * whose money goes back to the same throwaway account (spike 8's). The link's key is not kept: nobody
 * is meant to claim it. Secrets are never printed.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Address, Keypair, Networks, Operation, TransactionBuilder, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";

const SPONSOR_URL = (process.env.SPONSOR_URL ?? "").replace(/\/+$/, "");
const CUT_MS = Number(process.env.CUT_MS ?? 2_000);
const LIFE_S = Number(process.env.LIFE_S ?? 3_600);
const ESCROW = process.env.LUMENDROP_CONTRACT_ID ?? "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3";
const AMOUNT = 1_000_000n; // 0.1 USDC in Stellar's seven decimals
if (!SPONSOR_URL) throw new Error("SPONSOR_URL is required: a deployed testnet Worker");

const soroban = new rpc.Server(process.env.SOROBAN_RPC ?? "https://soroban-testnet.stellar.org");
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const at = (ms: number): string => new Date(ms).toISOString().slice(11, 23);
const state = JSON.parse(readFileSync(fileURLToPath(new URL("../.env.cctp-out-spike.json", import.meta.url)), "utf8")) as { recipientSecret: string };
const sender = Keypair.fromSecret(state.recipientSecret);

type Health = { network?: string; version?: { id?: string; tag?: string }; returns?: { waiting?: number } };
const health = async (): Promise<Health> => (await (await fetch(`${SPONSOR_URL}/health`)).json()) as Health;

async function call(fn: string, args: xdr.ScVal[], timeout: number) {
  return new TransactionBuilder(await soroban.getAccount(sender.publicKey()), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.invokeContractFunction({ contract: ESCROW, function: fn, args }))
    .setTimeout(timeout)
    .build();
}

/** The escrow's own record of a link, or null while it has none. */
async function stored(link: Buffer): Promise<{ amount: bigint; sender: string } | null> {
  const sim = await soroban.simulateTransaction(await call("get_drop", [xdr.ScVal.scvBytes(link)], 30));
  if (rpc.Api.isSimulationError(sim) || !sim.result) return null;
  return (scValToNative(sim.result.retval) as { amount: bigint; sender: string } | null) ?? null;
}

async function main(): Promise<void> {
  const before = await health();
  if (before.network !== undefined && before.network !== "testnet") throw new Error("testnet only");
  console.log(`Worker ${SPONSOR_URL}, version ${before.version?.id ?? "?"} tag ${before.version?.tag ?? "?"}; ${before.returns?.waiting ?? "?"} links on its return list`);

  const link = Keypair.random().rawPublicKey();
  const linkHex = link.toString("hex");
  const expiry = Math.floor(Date.now() / 1_000) + LIFE_S;
  const raw = await call(
    "deposit",
    [new Address(sender.publicKey()).toScVal(), xdr.ScVal.scvBytes(link), nativeToScVal(AMOUNT, { type: "i128" }), nativeToScVal(BigInt(expiry), { type: "u64" })],
    180,
  );
  const sim = await soroban.simulateTransaction(raw);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`deposit simulation failed: ${sim.error.split("\n")[0]}`);
  const tx = rpc.assembleTransaction(raw, sim).build();
  tx.sign(sender);
  console.log(`link ${linkHex}: 0.1 USDC from ${sender.publicKey()}, expires ${new Date(expiry * 1_000).toISOString()}`);

  const cut = new AbortController();
  const sentAt = Date.now();
  const answer = fetch(`${SPONSOR_URL}/v2-deposit`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ xdr: tx.toXDR(), senderPublicKey: sender.publicKey() }),
    signal: cut.signal,
  }).then(
    (r) => `an answer arrived first (HTTP ${r.status}): CUT_MS is too long for this run`,
    (e: Error) => `no answer (${e.name})`,
  );
  await sleep(CUT_MS);
  cut.abort();
  console.log(`  the app closed ${Date.now() - sentAt} ms into the request (${at(Date.now())}): ${await answer}`);

  // The ledger first: a deposit that never landed says nothing about the list.
  let drop = await stored(link);
  for (let i = 0; i < 30 && !drop; i++) {
    await sleep(1_000);
    drop = await stored(link);
  }
  if (!drop) throw new Error("the deposit is not in the escrow after 30 s: closed before it was sent, so there is nothing to list");
  console.log(`  in the escrow at ${at(Date.now())}: ${Number(drop.amount) / 1e7} USDC from ${drop.sender}`);

  // Past the moment the Worker itself would have finished, then the one question that matters.
  await sleep(8_000);
  const asked = await fetch(`${SPONSOR_URL}/v2-return`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ linkHex, kind: "drop" }),
  });
  const said = (await asked.json().catch(() => ({}))) as { status?: string; dueAt?: number };
  console.log(`  the Worker about this link's return: HTTP ${asked.status} ${JSON.stringify(said)}`);
  console.log(`  ${(await health()).returns?.waiting ?? "?"} links on its return list now`);
  const ok = asked.status === 200 && said.status === "waiting" && said.dueAt === expiry;
  console.log(ok ? "PASS: the link is on the list, with the expiry the escrow stores" : "FAIL: nobody will send this link home");
  if (!ok) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAIL: ${(e as Error).message.split("\n")[0]}`);
  process.exitCode = 1;
});
