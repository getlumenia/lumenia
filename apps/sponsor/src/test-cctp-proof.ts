/**
 * test:cctp-proof: lib/cctp-proof.ts against a played sponsor, RPC and Base (offline).
 *
 * Holds: the plan refuses before anything is signed (amount, limits, fee, nobody to mint); the run
 * goes health, quote, approve, burn, status, in that order; the posted calls are the ones the
 * sponsor's own parser accepts (forwarded and plain); halted, wrong-network, refused and failed
 * answers stop the run; the timeline and the evidence block come out of the clocks it was given.
 */
import { Account, Keypair, Networks, SorobanDataBuilder, TransactionBuilder, Address, scValToNative, xdr, type Transaction, type rpc } from "@stellar/stellar-sdk";
import { ProofError, formatProof, planProof, runCctpProof, type ProofDeps } from "./lib/cctp-proof.js";
import { cctpOutPolicyFromEnv, parseCctpOutInner, CCTP_OUT_PINS } from "./lib/cctp-outbound.js";
import { makeConfig, USDC_ISSUERS } from "./lib/config.js";
import { signerFromSecret } from "./lib/signer.js";

let pass = 0;
let fail = 0;
const ok = (label: string, cond: boolean) => {
  if (cond) pass++;
  else fail++;
  console.log(`  ${cond ? "ok  " : "FAIL"} ${label}`);
};
const throwsWith = (fn: () => unknown, re: RegExp) => {
  try {
    fn();
    return false;
  } catch (e) {
    return re.test((e as Error).message);
  }
};
async function rejectsWith(p: Promise<unknown>, re: RegExp): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    return re.test((e as Error).message);
  }
}

const QUOTE = { forwardAllowed: true, suggestedMaxFeeStroops: "499999", workerMints: false, limits: { minUsdc: "0.1", maxUsdc: "5", maxForwardFeeUsdc: "0.25" } };
const TO = "0x52908400098527886E0F7030069857D2E4169EE7";
const pins = CCTP_OUT_PINS.testnet;

console.log("[1] the plan, before anything is signed");
ok("forwarded: Circle's fee rounded up to six decimals", (() => { const p = planProof(5_000_000n, QUOTE); return p.mode === "forwarded" && p.maxFeeStroops === 500_000n; })());
ok("no forwarding but the Worker mints: plain, no fee", (() => { const p = planProof(5_000_000n, { ...QUOTE, forwardAllowed: false, workerMints: true }); return p.mode === "worker" && p.maxFeeStroops === 0n; })());
ok("neither: refused", throwsWith(() => planProof(5_000_000n, { ...QUOTE, forwardAllowed: false }), /not on offer/));
ok("a seventh decimal: refused", throwsWith(() => planProof(5_000_001n, QUOTE), /six-decimal/));
ok("outside the sponsor's limits: refused", throwsWith(() => planProof(60_000_000n, QUOTE), /outside/) && throwsWith(() => planProof(500_000n, QUOTE), /outside/));
ok("a fee over half the amount: refused", throwsWith(() => planProof(1_000_000n, { ...QUOTE, suggestedMaxFeeStroops: "600000" }), /over half/));
ok("a quote without limits: refused", throwsWith(() => planProof(5_000_000n, { forwardAllowed: true }), /no limits/));

const kp = Keypair.random();
const sponsorKp = Keypair.random();
const config = makeConfig({ network: "testnet", sponsorSecret: sponsorKp.secret(), usdcIssuer: USDC_ISSUERS.testnet });
const sponsorSigner = signerFromSecret(sponsorKp.secret());
const policy = cctpOutPolicyFromEnv("testnet");

function play(o: { health?: unknown; quote?: unknown; burnReply?: [number, unknown]; statuses?: unknown[]; base?: boolean } = {}) {
  let t = 1_800_000_000_000;
  const posted: { fn: string; contract: string; tx: Transaction }[] = [];
  const order: string[] = [];
  const statuses = [...(o.statuses ?? [
    { state: "pending-attestation", steps: { burned: true, attested: false, minted: false } },
    { state: "attested", steps: { burned: true, attested: true, minted: false } },
    { state: "minted", steps: { burned: true, attested: true, minted: true }, mintTxHash: "0x" + "e".repeat(64), mintedBy: "forwarding-service", received: "0.45", links: { base: "https://sepolia.basescan.org/tx/0x" + "e".repeat(64) } },
  ])];
  const deps: ProofDeps = {
    sponsorUrl: "https://sponsor.test/",
    network: "testnet",
    source: kp.publicKey(),
    sign: (tx) => tx.sign(kp),
    now: () => t,
    sleep: async (ms) => { t += ms; },
    rpc: {
      getAccount: async (a: string) => new Account(a, "7"),
      getLatestLedger: async () => ({ id: "x", sequence: 9000, protocolVersion: 30 }) as never,
      simulateTransaction: async () => ({ _parsed: true, latestLedger: 1, events: [], minResourceFee: "40000", transactionData: new SorobanDataBuilder().setResourceFee(40_000), result: { auth: [], retval: xdr.ScVal.scvVoid() } }) as unknown as rpc.Api.SimulateTransactionResponse,
      // A string of digits, the way the RPC sends it (and the SDK passes it on).
      getTransaction: async () => ({ status: "SUCCESS", createdAt: String(Math.floor(t / 1000)) }) as never,
    },
    fetch: (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
      if (url === "https://sponsor.test/health") { order.push("health"); return json(200, o.health ?? { network: "testnet", halt: { halted: false } }); }
      if (url === "https://sponsor.test/cctp-burn/quote") { order.push("quote"); return json(200, o.quote ?? QUOTE); }
      if (url === "https://sponsor.test/cctp-burn" && init?.method === "POST") {
        const body = JSON.parse(String(init.body)) as { xdr: string };
        const tx = TransactionBuilder.fromXDR(body.xdr, Networks.TESTNET) as Transaction;
        const ic = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract();
        const fn = ic.functionName().toString();
        posted.push({ fn, contract: Address.fromScAddress(ic.contractAddress()).toString(), tx });
        order.push(fn);
        if (fn !== "approve" && o.burnReply) return json(...o.burnReply);
        return json(200, { kind: fn === "approve" ? "approve" : "burn", hash: (fn === "approve" ? "a" : "b").repeat(64), confirmed: true });
      }
      if (url.startsWith("https://sponsor.test/cctp-burn/status?hash=")) { order.push("status"); t += 1000; return json(200, statuses.shift() ?? statuses[statuses.length - 1] ?? {}); }
      if (url === pins.base.rpcUrl) {
        const m = JSON.parse(String(init?.body)) as { method: string };
        if (o.base === false) return json(500, {});
        if (m.method === "eth_getTransactionReceipt") return json(200, { result: { blockNumber: "0x10" } });
        return json(200, { result: { timestamp: "0x" + Math.floor((t - 2000) / 1000).toString(16) } });
      }
      return json(404, {});
    }) as typeof fetch,
  };
  return { deps, posted, order };
}

console.log("\n[2] a forwarded run");
{
  const { deps, posted, order } = play();
  const r = await runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }, { pollMs: 3000 });
  ok("health, quote, approve, burn, then status until minted", order.join(",") === "health,quote,approve,deposit_for_burn_with_hook,status,status,status");
  ok("approve on Circle's USDC, burn on the TokenMessengerMinter", posted[0]!.contract === pins.usdcSac && posted[1]!.contract === pins.tokenMessengerMinter);
  const parsed = posted.map((p) => parseCctpOutInner(config, sponsorSigner, policy, p.tx.toXDR(), kp.publicKey()).call);
  ok("the sponsor's own parser accepts both calls as posted", parsed[0]!.kind === "approve" && parsed[1]!.kind === "burn" && parsed[1]!.forwarded && parsed[1]!.mintRecipient === TO.toLowerCase());
  const exp = scValToNative((posted[0]!.tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract().args()[3]!);
  ok("the allowance lives 200 ledgers past the latest", exp === 9200);
  ok("the result carries both hashes, who minted and what arrived", r.approveHash === "a".repeat(64) && r.burnHash === "b".repeat(64) && r.mintedBy === "forwarding-service" && r.received === "0.45" && r.mode === "forwarded" && r.maxFee === "0.0500000");
  ok("attestation seen before mint, both after the burn", !!r.attestedSeenAt && !!r.mintedSeenAt && Date.parse(r.attestedSeenAt) < Date.parse(r.mintedSeenAt) && Date.parse(r.burnSeenAt) <= Date.parse(r.attestedSeenAt));
  ok("the Base block time is read from the mint's receipt", r.baseBlockAt !== null);
  const md = formatProof(r);
  ok("the evidence block says PASS and carries the timings and links", md.includes("testnet PASS") && r.burnClosedAt !== null && md.includes(`| Burn ledger close | ${r.burnClosedAt} |`) && md.includes("Burn close to Base block") && md.includes(r.burnHash) && md.includes("sepolia.basescan.org") && /^[\x20-\x7e\n|]*$/.test(md));
}

console.log("\n[3] a run the Worker mints");
{
  const { deps, posted } = play({ quote: { ...QUOTE, forwardAllowed: false, workerMints: true } });
  const r = await runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }, { pollMs: 3000 });
  const call = parseCctpOutInner(config, sponsorSigner, policy, posted[1]!.tx.toXDR(), kp.publicKey()).call;
  ok("a plain burn with max_fee 0, accepted by the sponsor's parser", posted[1]!.fn === "deposit_for_burn" && call.kind === "burn" && !call.forwarded && call.maxFeeStroops === 0n && r.mode === "worker");
}

console.log("\n[4] what stops a run");
{
  const { deps, order } = play({ health: { network: "testnet", halt: { halted: true } } });
  ok("a halted sponsor stops it before the quote", (await rejectsWith(runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }), /halted/)) && !order.includes("quote"));
}
{
  const { deps } = play({ health: { network: "mainnet", halt: { halted: false } } });
  ok("a sponsor on another network stops it", await rejectsWith(runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }), /serves mainnet/));
}
{
  const { deps, posted } = play();
  ok("Circle's own contract as recipient is refused before any call",
    (await rejectsWith(runCctpProof(deps, { amountStroops: 5_000_000n, recipient: pins.base.usdc }), /Circle's own contracts/)) && posted.length === 0);
}
{
  const { deps } = play({ burnReply: [400, { error: "the transfer amount is above the limit" }] });
  ok("a refused burn names the sponsor's words", await rejectsWith(runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }), /relay burn: .*above the limit/));
}
{
  const { deps } = play({ statuses: [{ state: "burn-failed", steps: { burned: false } }] });
  ok("a burn the sponsor reports failed stops it", await rejectsWith(runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }), /burn failed/));
}
{
  const { deps } = play({ statuses: [{ state: "pending-attestation", steps: { burned: true } }], base: false });
  const r = await runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }, { pollMs: 60_000, timeoutMs: 180_000 });
  ok("no mint inside the timeout: the result says so instead of passing", r.mintedSeenAt === null && formatProof(r).includes("NOT MINTED YET"));
}
ok("ProofError names its step", new ProofError("x", "quote").message === "quote: x");

console.log(`\n${fail === 0 ? "PASS" : "FAIL"} test-cctp-proof: ${pass}/${pass + fail}`);
if (fail) process.exit(1);
