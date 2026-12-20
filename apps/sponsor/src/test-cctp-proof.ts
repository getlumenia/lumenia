/**
 * test:cctp-proof: lib/cctp-proof.ts against a played sponsor, RPC and Base (offline).
 *
 * Holds: the plan refuses before anything is signed (amount, limits, fee, nobody to mint); the run
 * goes health, quote, approve, burn, status, in that order; the posted calls are the ones the
 * sponsor's own parser accepts (forwarded and plain); halted, wrong-network, refused and failed
 * answers stop the run; the timeline and the evidence block come out of the clocks it was given;
 * the balances on both sides and Circle's own record are read around the transfer and never stop it.
 */
import { Account, Keypair, Networks, SorobanDataBuilder, TransactionBuilder, Address, nativeToScVal, scValToNative, xdr, type Transaction, type rpc } from "@stellar/stellar-sdk";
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

function play(o: { health?: unknown; quote?: unknown; burnReply?: [number, unknown]; burnLost?: "drop" | "gateway"; landsAfter?: number; neverLands?: boolean; statuses?: unknown[]; base?: boolean; iris?: boolean; irisMint?: string } = {}) {
  let t = 1_800_000_000_000;
  const posted: { fn: string; contract: string; tx: Transaction }[] = [];
  const order: string[] = [];
  const asked: string[] = [];
  let burned = false;
  let baseReads = 0;
  let lookups = 0;
  const OUTER = "c".repeat(64);
  const MINT = "0x" + "e".repeat(64);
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
      simulateTransaction: async (tx: Transaction) => {
        // The token's own balance: 1.00 before the burn, 0.50 after it.
        const fn = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract().functionName().toString();
        const retval = fn === "balance" ? nativeToScVal(burned ? 5_000_000n : 10_000_000n, { type: "i128" }) : xdr.ScVal.scvVoid();
        return { _parsed: true, latestLedger: 1, events: [], minResourceFee: "40000", transactionData: new SorobanDataBuilder().setResourceFee(40_000), result: { auth: [], retval } } as unknown as rpc.Api.SimulateTransactionResponse;
      },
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
        if (fn !== "approve") burned = true;
        if (fn !== "approve" && o.burnReply) return json(...o.burnReply);
        if (fn !== "approve" && o.burnLost === "drop") throw new TypeError("fetch failed");
        if (fn !== "approve" && o.burnLost === "gateway") return new Response("<html>502 Bad Gateway</html>", { status: 502 });
        return json(200, { kind: fn === "approve" ? "approve" : "burn", hash: (fn === "approve" ? "a" : "b").repeat(64), confirmed: true });
      }
      if (url.startsWith("https://sponsor.test/cctp-burn/status?hash=")) { order.push("status"); t += 1000; return json(200, statuses.shift() ?? statuses[statuses.length - 1] ?? {}); }
      if (url === pins.base.rpcUrl) {
        const m = JSON.parse(String(init?.body)) as { method: string };
        if (o.base === false) return json(500, {});
        if (m.method === "eth_getTransactionReceipt") return json(200, { result: { blockNumber: "0x10" } });
        // The recipient's USDC on Base: 1.000000 before, 1.450000 after.
        if (m.method === "eth_call") return json(200, { result: "0x" + (baseReads++ === 0 ? 1_000_000 : 1_450_000).toString(16).padStart(64, "0") });
        return json(200, { result: { timestamp: "0x" + Math.floor((t - 2000) / 1000).toString(16) } });
      }
      // Horizon, asked by the burn's inner hash once the sponsor's answer is lost.
      if (url.startsWith("https://horizon-testnet.stellar.org/transactions/")) {
        lookups += 1;
        const inner = url.split("/").pop()!;
        const signed = posted.find((p) => p.fn !== "approve");
        if (o.neverLands || !signed || inner !== signed.tx.hash().toString("hex") || lookups <= (o.landsAfter ?? 2)) return json(404, { status: 404 });
        return json(200, { hash: OUTER, successful: true, inner_transaction: { hash: inner } });
      }
      if (url.startsWith(`${pins.irisUrl}/v2/messages/27?transactionHash=`)) {
        asked.push(url);
        if (o.iris === false) return json(404, {});
        return json(200, { messages: [{ status: "complete", cctpVersion: 2, eventNonce: "0x" + "1".repeat(64), forwardState: "COMPLETE", forwardTxHash: o.irisMint ?? MINT, destinationMintTxHash: o.irisMint ?? MINT, decodedMessage: { sourceDomain: "27", destinationDomain: "6", finalityThresholdExecuted: "2000", decodedMessageBody: { amount: "500000", maxFee: "50000", feeExecuted: "50000", mintRecipient: TO.toLowerCase() } } }] });
      }
      return json(404, {});
    }) as typeof fetch,
  };
  return { deps, posted, order, asked, lookups: () => lookups, OUTER };
}

console.log("\n[2] a forwarded run");
{
  const { deps, posted, order, asked } = play();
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
  ok("the balances before and after: the account's USDC on Stellar and the recipient's on Base",
    r.balances.stellarBefore === "1.0000000" && r.balances.stellarAfter === "0.5000000" && r.balances.baseBefore === "1.000000" && r.balances.baseAfter === "1.450000" &&
      md.includes("| USDC of the account on Stellar, before and after | 1.0000000 -> 0.5000000 |") && md.includes("| USDC of the recipient on Base, before and after | 1.000000 -> 1.450000 |"));
  ok("Circle's record, read once the mint is seen: status complete, 27 to 6, and it names the same mint",
    r.circle?.status === "complete" && r.circle.sourceDomain === "27" && r.circle.destinationDomain === "6" && r.circle.destinationMintTxHash === r.mintTxHash && md.includes("status complete") && md.includes("(the mint above)"));
  ok("...asked by the burn's hash in lowercase hex without 0x, and its whole answer kept for the evidence",
    asked.length === 1 && asked[0]!.endsWith(`transactionHash=${"b".repeat(64)}`) && JSON.stringify(r.circleRaw).includes("eventNonce"));
}

console.log("\n[2b] what Circle's record and the balances may not do");
{
  const { deps } = play({ iris: false });
  const r = await runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }, { pollMs: 3000 });
  const md = formatProof(r);
  ok("an Iris that does not answer does not stop a run that minted: PASS, and the record says n/a", r.mintedSeenAt !== null && r.circle === null && md.includes("testnet PASS") && md.includes("n/a (Iris did not answer)"));
}
{
  const { deps } = play({ irisMint: "0x" + "f".repeat(64) });
  const r = await runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }, { pollMs: 3000 });
  ok("a record that names another mint is said, not passed over", formatProof(r).includes("(NOT the mint above)"));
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
  ok("...Circle is not asked, and a Base that does not answer leaves its balances n/a", r.circle === null && r.balances.baseBefore === null && r.balances.baseAfter === null && formatProof(r).includes("| USDC of the recipient on Base, before and after | n/a -> n/a |"));
}
console.log("\n[9] the sponsor's answer to the burn is lost (testnet run 7, 2026-12-20)");
{
  const { deps, posted, lookups, OUTER } = play({ burnLost: "drop", landsAfter: 2 });
  const r = await runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }, { pollMs: 3000 });
  ok("a dropped connection after the burn: the run finds the burn on the ledger by the hash it signed, and passes", r.burnHash === OUTER && r.mintedSeenAt !== null && formatProof(r).includes("testnet PASS"));
  ok("...the burn was posted once, never again", posted.filter((p) => p.fn !== "approve").length === 1 && lookups() === 3);
}
{
  const { deps, posted, OUTER } = play({ burnLost: "gateway", landsAfter: 0 });
  const r = await runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }, { pollMs: 3000 });
  ok("a gateway's 502 in place of the sponsor's answer is looked for on the ledger, not taken as a refusal", r.burnHash === OUTER && posted.filter((p) => p.fn !== "approve").length === 1);
}
{
  const { deps, posted } = play({ burnLost: "drop", neverLands: true });
  ok("a lost answer and nothing on the ledger past the call's time bounds: the run stops and says nothing moved",
    await rejectsWith(runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }), /relay burn: .*can no longer land: nothing moved, and nothing was posted twice/));
  ok("...and still posted the burn only once", posted.filter((p) => p.fn !== "approve").length === 1);
}
{
  const { deps } = play({ burnReply: [503, { error: "busy, try again" }] });
  ok("the sponsor's own JSON 503 is still a refusal, not a lost answer", await rejectsWith(runCctpProof(deps, { amountStroops: 5_000_000n, recipient: TO }), /relay burn: the sponsor answered HTTP 503/));
}

ok("ProofError names its step", new ProofError("x", "quote").message === "quote: x");

console.log(`\n${fail === 0 ? "PASS" : "FAIL"} test-cctp-proof: ${pass}/${pass + fail}`);
if (fail) process.exit(1);
