/**
 * Spike 13: what a real Base endpoint says when it will not take a transaction (BM-21 in
 * security/REMEDIATION_LOG.md). The Worker's own mint on Base (lib/cctp-base-mint.ts) reads an answer
 * to eth_sendRawTransaction as accepted, rejected, taken or unknown, and until this script ran those
 * readings rested on the clients' source code, not on an endpoint.
 *
 * It asks three things, on Base Sepolia only:
 *   1. THE POOL'S WORDS. One transaction per refusal (a used nonce, no funds, too little gas, a price
 *      under the base fee, ...), each sent through the module's own `broadcast`, so the verdict in the
 *      table is the verdict a mint would have got. Every transaction is a transfer of nothing from the
 *      key to itself, or cannot land at all.
 *   2. THE HTTP STATUS of a request the endpoint itself turns away: a broken body, an unknown method.
 *   3. THE RATE LIMIT: small reads in rounds until the first one is turned away, then no more. The
 *      first refusal's status, headers and body are printed, and a send made in that moment is read
 *      through `broadcast` as well.
 *
 * The key is spike 7's throwaway Base Sepolia key (apps/sponsor/.env.cctp-spike.json, gitignored). It
 * is never printed. Run it while no mint uses that key: the probe uses up a few of its nonces.
 *
 *   pnpm --filter @lumenia/sponsor spike13
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createPublicClient, http, keccak256, type Hex } from "viem";
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts";
import { baseSepolia } from "viem/chains";
import { broadcast } from "./lib/cctp-base-mint.js";
import { registerEndpoints } from "./lib/failover.js";

const URL_ = process.env.BASE_SEPOLIA_RPC ?? "https://sepolia.base.org";
const OUT = process.env.PROBE_OUT;
const MAX_READS = Number(process.env.PROBE_MAX_READS ?? 600);
const key = (JSON.parse(readFileSync(fileURLToPath(new URL("../.env.cctp-spike.json", import.meta.url)), "utf8")) as { privateKey: Hex }).privateKey;
const funded = privateKeyToAccount(key);
// This one endpoint's words, and nobody else's: without this line the module's send would carry a
// refusal on to the next endpoint (lib/failover.ts) and print that one's answer instead.
registerEndpoints(URL_, []);
const base = createPublicClient({ chain: baseSepolia, transport: http(URL_) });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** The endpoint's own bytes for one request, beside the module's reading of them. */
async function rawAsk(body: string, headers: Record<string, string> = { "content-type": "application/json" }): Promise<{ status: number; text: string; headers: Record<string, string> }> {
  const res = await fetch(URL_, { method: "POST", headers, body, signal: AbortSignal.timeout(15_000) });
  const kept: Record<string, string> = {};
  for (const h of ["retry-after", "content-type", "server", "x-ratelimit-limit", "x-ratelimit-remaining", "x-ratelimit-reset"]) {
    const v = res.headers.get(h);
    if (v) kept[h] = v;
  }
  return { status: res.status, text: (await res.text()).replace(/\s+/g, " ").slice(0, 300), headers: kept };
}
const rpcBody = (method: string, params: unknown[]): string => JSON.stringify({ jsonrpc: "2.0", id: 1, method, params });

type Row = { what: string; expect: string; verdict: string; heard: boolean; status: number; said: string };
const rows: Row[] = [];
async function send(what: string, expect: string, raw: Hex): Promise<Row> {
  // Twice on purpose: once through the module, whose verdict is what matters, and once raw, for the
  // status and the body it was read from. The bytes are the same, so the second can only repeat it.
  const read = await broadcast(URL_, raw);
  const seen = await rawAsk(rpcBody("eth_sendRawTransaction", [raw]));
  const row = { what, expect, verdict: read.verdict, heard: read.heard, status: seen.status, said: read.detail || seen.text };
  rows.push(row);
  console.log(`  ${expect.split("|").includes(read.verdict) ? "ok  " : "DIFF"} ${what}: ${read.verdict}${read.heard ? "" : " (not heard)"}; HTTP ${seen.status}; "${row.said}"`);
  return row;
}

async function main(): Promise<void> {
  const version = await rawAsk(rpcBody("web3_clientVersion", []));
  const chainId = await base.getChainId();
  if (chainId !== baseSepolia.id) throw new Error(`not Base Sepolia: chain ${chainId}`);
  const block = await base.getBlock();
  const baseFee = block.baseFeePerGas ?? 0n;
  const tip = await base.estimateMaxPriorityFeePerGas();
  const me = funded.address;
  let nonce = await base.getTransactionCount({ address: me, blockTag: "pending" });
  const balance = await base.getBalance({ address: me });
  console.log(`endpoint ${URL_}; client ${version.text}`);
  console.log(`chain ${chainId}, block ${block.number}, base fee ${baseFee} wei, tip ${tip} wei; ${me}: nonce ${nonce}, ${Number(balance) / 1e18} ETH`);

  const good = { type: "eip1559" as const, chainId, to: me as Hex, value: 0n, gas: 21_000n, maxPriorityFeePerGas: tip, maxFeePerGas: 2n * baseFee + tip };
  const sign = (a: PrivateKeyAccount, o: Partial<typeof good> & { nonce: number; data?: Hex }) => a.signTransaction({ ...good, ...o });

  console.log("\n[1] the pool's words");
  await send("a used EVM nonce", "taken", await sign(funded, { nonce: nonce - 1 }));
  const broke = privateKeyToAccount(generatePrivateKey());
  await send("a key with no ETH", "rejected", await sign(broke, { nonce: 0, to: broke.address }));
  await send("more value than the key holds", "rejected", await sign(funded, { nonce, value: balance * 2n }));
  await send("a gas limit under 21,000", "rejected", await sign(funded, { nonce, gas: 20_000n }));
  await send("a gas limit above a block's", "rejected", await sign(funded, { nonce, gas: 2_000_000_000n, maxFeePerGas: baseFee + tip }));
  await send("another chain's id", "rejected", await sign(funded, { nonce, chainId: 1337 as typeof chainId }));
  await send("130 KB of data", "rejected", await sign(funded, { nonce, gas: 6_000_000n, data: `0x${"00".repeat(131_200)}` }));
  await send("a nonce 1,000 ahead", "rejected|accepted|unknown", await sign(funded, { nonce: nonce + 1_000 }));

  // A nonce one ahead waits in the pool, so the same bytes and a second transaction for the same
  // nonce meet it there. Then the gap is filled and both nonces are used up.
  const queued = await sign(funded, { nonce: nonce + 1 });
  await send("a transaction that waits (nonce one ahead)", "accepted", queued);
  await send("the same bytes again", "accepted", queued);
  await send("another transaction for that nonce at the same price", "rejected", await sign(funded, { nonce: nonce + 1, gas: 21_001n }));
  const filler = await sign(funded, { nonce });
  await send("the transaction that fills the gap", "accepted|taken", filler);
  for (let i = 0; i < 30 && (await base.getTransactionCount({ address: me, blockTag: "latest" })) < nonce + 2; i++) await sleep(1_000);
  const after = await base.getTransactionCount({ address: me, blockTag: "latest" });
  console.log(`  (both nonces ${after >= nonce + 2 ? "are used" : `NOT used up: ${after}`}; ${keccak256(filler)} and ${keccak256(queued)})`);
  await send("a mined transaction's bytes again", "accepted|taken", filler);
  nonce = after;

  // Last, because the pool may take it and hold it: then it is replaced at a price that lands.
  const cheap = await send("a price under the base fee", "rejected|accepted", await sign(funded, { nonce, maxFeePerGas: 1n, maxPriorityFeePerGas: 1n }));
  if (cheap.verdict === "accepted") {
    await sleep(6_000);
    const still = await base.getTransactionCount({ address: me, blockTag: "latest" });
    console.log(`  (taken into the pool; six seconds later it is ${still > nonce ? "mined" : "still waiting"})`);
    if (still === nonce) await send("its replacement at a normal price", "accepted", await sign(funded, { nonce, maxFeePerGas: 4n * baseFee + 2n * tip, maxPriorityFeePerGas: 2n * tip }));
  }

  console.log("\n[2] a request the endpoint turns away itself");
  const http: Array<{ what: string; status: number; text: string; headers: Record<string, string> }> = [];
  for (const [what, body] of [
    ["a body that is not JSON", "{not json"],
    ["an unknown method", rpcBody("eth_thisDoesNotExist", [])],
    ["a transaction that is not one", rpcBody("eth_sendRawTransaction", ["0x02c0"])],
  ] as const) {
    const a = await rawAsk(body);
    http.push({ what, ...a });
    console.log(`  ${what}: HTTP ${a.status} ${JSON.stringify(a.headers)} ${a.text}`);
  }

  console.log("\n[3] the rate limit");
  const bad = await sign(funded, { nonce: Math.max(0, nonce - 1) }); // a used nonce: it can never land, whatever the answer
  const eight = JSON.stringify(Array.from({ length: 8 }, (_, i) => ({ jsonrpc: "2.0", id: i + 1, method: "eth_chainId", params: [] })));
  await sleep(1_500);
  const lone = await rawAsk(rpcBody("eth_chainId", []));
  await sleep(1_500);
  const batch = await rawAsk(eight);
  console.log(`  left in the window after one read: ${lone.headers["x-ratelimit-remaining"] ?? "not said"}; after one batch of eight: ${batch.headers["x-ratelimit-remaining"] ?? "not said"} (limit ${lone.headers["x-ratelimit-limit"] ?? "not said"})`);
  await sleep(1_500);
  let asked = 0;
  const refusals: Array<{ kind: string; status: number; text: string; headers: Record<string, string> }> = [];
  const sends: Array<{ verdict: string; heard: boolean; detail: string }> = [];
  for (let round = 0; asked < MAX_READS && !(refusals.length && sends.some((x) => !x.heard)); round++) {
    const n = 48;
    asked += n;
    const one = (i: number): Promise<void> => {
      if (i % 4 === 3) return broadcast(URL_, bad).then((x) => void sends.push(x));
      const kind = i % 4 === 2 ? "batch" : "read";
      return rawAsk(kind === "batch" ? eight : rpcBody("eth_chainId", [])).then(
        (a) => void (a.status !== 200 && refusals.push({ kind, ...a })),
        () => {},
      );
    };
    await Promise.all(Array.from({ length: n }, (_, i) => one(i)));
  }
  const shapes = [...new Set(refusals.map((a) => `${a.kind}: HTTP ${a.status} ${a.text}`))];
  console.log(`  ${asked} requests, ${refusals.length} reads or batches turned away: ${shapes.join(" | ") || "none"}`);
  if (refusals[0]) console.log(`  headers of a refusal: ${JSON.stringify(refusals[0].headers)}`);
  const readings = [...new Set(sends.map((x) => `${x.verdict}${x.heard ? "" : " (turned away)"}: "${x.detail}"`))];
  console.log(`  ${sends.length} sends among them read as: ${readings.join(" | ")}`);
  const turned = { refusals: shapes, headers: refusals[0]?.headers, sends: readings, lone: lone.headers, batch: batch.headers };

  if (OUT) writeFileSync(OUT, JSON.stringify({ at: new Date().toISOString(), endpoint: URL_, client: version, rows, http, rate: { asked, ...turned } }, null, 2));
  const diff = rows.filter((r) => !r.expect.split("|").includes(r.verdict));
  console.log(`\n${diff.length === 0 ? "PASS" : "DIFFERENT"}: ${rows.length - diff.length} of ${rows.length} readings are what the module expects`);
  if (diff.length) process.exitCode = 1;
}

main().catch((e) => {
  console.error(`FAIL: ${(e as Error).message.split("\n")[0]}`);
  process.exitCode = 1;
});
