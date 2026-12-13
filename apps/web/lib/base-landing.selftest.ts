/**
 * Base landing self-test (SOW 3 D3): lib/base-landing.ts and lib/base-landing-net.ts.
 *
 * What it holds:
 *   [a] the pins equal the sponsor's own (apps/sponsor/src/lib/cctp-outbound.ts CCTP_OUT_PINS);
 *   [b] the switch: on for practice money, off for real money unless NEXT_PUBLIC_BASE_LANDING=1;
 *   [c] the amounts the screen shows before anything is signed (six-decimal floor, the limit, the
 *       fee, the plain burn the Worker mints, every refusal) and the rounding direction of each figure;
 *   [d] the Base address rules, the same ones the sponsor refuses on;
 *   [e] the contract arguments, and THE SPONSOR'S OWN PARSER accepting what this module builds
 *       (approve, forwarded burn, plain burn) and refusing a tampered one;
 *   [f] strict reading of the quote, relay and status answers, and the resume record;
 *   [g] the whole send against a played sponsor, RPC and Horizon: order, phases, 200 and 202, refusals.
 *
 * RUN: pnpm --filter @lumenia/web test:base-landing   (offline, no keys, no network)
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, Keypair, Operation, SorobanDataBuilder, TransactionBuilder, Networks, scValToNative, xdr, type Transaction, type rpc } from "@stellar/stellar-sdk";
import {
  APPROVE_LEDGERS,
  BASE_DOMAIN,
  BASE_LANDING_PINS,
  BURN_METHOD,
  FORWARD_HOOK_HEX,
  PLAIN_BURN_METHOD,
  STANDARD_FINALITY,
  approveArgs,
  baseLandingEnabled,
  burnArgs,
  centsDown,
  centsUp,
  LINK_WAIT_MS,
  floorToSix,
  keepReading,
  landingKey,
  mintRecipientBytes32,
  parseBaseAddress,
  parseLandingRecord,
  parseQuote,
  parseRelayed,
  parseStatus,
  planLanding,
  statusPathFor,
  usdToStroops,
  type BaseQuote,
} from "./base-landing";
import { LandingError, readDollars, readLandingStatus, readQuote, sendToBase, type LandingIo } from "./base-landing-net";
import { localSignerFromSeed } from "./signer";
import type { NetworkConfig } from "./network";
import { USDC_ISSUER } from "./network";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean) {
  if (cond) {
    passed++;
    console.log(`  ok   ${label}`);
  } else {
    failed++;
    console.log(`  FAIL ${label}`);
  }
}
async function rejects(p: Promise<unknown>, test: (e: unknown) => boolean = () => true): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    return test(e);
  }
}

const here = dirname(fileURLToPath(import.meta.url));
const T = BASE_LANDING_PINS.testnet;
const M = BASE_LANDING_PINS.public;
const USD = (s: string) => usdToStroops(s);

async function main() {
  /* ------------------------------------ [a] ------------------------------------ */
  console.log("[a] the pins are the sponsor's pins");
  const sponsorSrc = readFileSync(resolve(here, "../../sponsor/src/lib/cctp-outbound.ts"), "utf8");
  const pinsBlock = sponsorSrc.slice(sponsorSrc.indexOf("export const CCTP_OUT_PINS"), sponsorSrc.indexOf("export function cctpOutPins"));
  const testBlock = pinsBlock.slice(pinsBlock.indexOf("testnet: {"), pinsBlock.indexOf("mainnet: {"));
  const mainBlock = pinsBlock.slice(pinsBlock.indexOf("mainnet: {"));
  const inBlock = (block: string, v: string | number) => block.includes(typeof v === "number" ? `chainId: ${v}` : `"${v}"`);
  for (const [name, pins, block] of [["testnet", T, testBlock], ["mainnet", M, mainBlock]] as const) {
    ok(`${name}: TokenMessengerMinter, USDC, chain id and both explorers match`,
      [pins.tokenMessengerMinter, pins.usdcSac, pins.baseExplorerTx, pins.stellarExplorerTx].every((v) => inBlock(block, v)) && inBlock(block, pins.baseChainId));
    ok(`${name}: the four Circle contracts on Base match`, pins.baseCircleContracts.length === 4 && pins.baseCircleContracts.every((v) => inBlock(block, v)));
  }
  ok("domain, finality and the forward hook match the sponsor's constants",
    sponsorSrc.includes(`CCTP_OUT_BASE_DOMAIN = ${BASE_DOMAIN};`) && sponsorSrc.includes(`CCTP_OUT_STANDARD_FINALITY = ${STANDARD_FINALITY};`) && sponsorSrc.includes(`"${FORWARD_HOOK_HEX}"`));
  ok("the allowance lives inside the sponsor's 1,000-ledger bound", APPROVE_LEDGERS > 0 && APPROVE_LEDGERS <= 1000);

  /* ------------------------------------ [b] ------------------------------------ */
  console.log("\n[b] the switch");
  ok("unset: on for practice money, off for real money", baseLandingEnabled({ isMainnet: false }, undefined) && !baseLandingEnabled({ isMainnet: true }, undefined));
  ok("'1' turns it on for real money, '0' off for practice money", baseLandingEnabled({ isMainnet: true }, "1") && !baseLandingEnabled({ isMainnet: false }, "0"));
  ok("anything else is the default", !baseLandingEnabled({ isMainnet: true }, "yes") && baseLandingEnabled({ isMainnet: false }, "true"));

  /* ------------------------------------ [c] ------------------------------------ */
  console.log("\n[c] the amounts");
  ok("dollars to stroops", USD("1") === 10_000_000n && USD("0.0000001") === 1n && USD("12.5") === 125_000_000n);
  ok("...refusing anything else", [" ", "1.12345678", "-1", "1,5", "abc"].every((v) => { try { usdToStroops(v); return false; } catch { return true; } }));
  ok("the six-decimal floor drops only the seventh digit", floorToSix(10_000_009n) === 10_000_000n && floorToSix(10_000_010n) === 10_000_010n);
  ok("'at least' rounds down, 'at most' rounds up", centsDown(USD("0.9499999")) === "$0.94" && centsUp(USD("0.0500001")) === "$0.06" && centsUp(USD("0.05")) === "$0.05" && centsDown(USD("12")) === "$12.00");
  const q: BaseQuote = { forwardAllowed: true, maxFeeStroops: USD("0.05"), minStroops: USD("0.1"), maxStroops: USD("5"), maxForwardFeeStroops: USD("0.25"), workerMints: false };
  const p1 = planLanding(USD("1.0000001"), q);
  ok("a forwarded transfer: everything in six decimals goes, the seventh digit stays",
    p1.ok && p1.forwarded && p1.burnStroops === USD("1") && p1.keptStroops === 1n && p1.feeStroops === USD("0.05") && p1.receivedStroops === USD("0.95"));
  const p2 = planLanding(USD("12"), q);
  ok("above the per-transfer limit: the limit goes, the rest stays", p2.ok && p2.burnStroops === USD("5") && p2.keptStroops === USD("7"));
  const p3 = planLanding(USD("1"), { ...q, maxFeeStroops: 499_999n });
  ok("Circle's fee is rounded UP to six decimals (never under what Circle asked)", p3.ok && p3.feeStroops === 500_000n);
  const p4 = planLanding(USD("1.2345678"), { ...q, forwardAllowed: false, workerMints: true });
  ok("no forwarding but the Worker mints: a plain burn with no fee, everything arrives", p4.ok && !p4.forwarded && p4.feeStroops === 0n && p4.receivedStroops === p4.burnStroops && p4.burnStroops === USD("1.234567"));
  const p5 = planLanding(USD("1"), { ...q, forwardAllowed: false, workerMints: false });
  ok("neither: not offered, and the reason says the money stays", !p5.ok && p5.code === "unavailable" && p5.reason.includes("stays here"));
  ok("forwarding allowed but no fee quoted counts as no forwarding", (() => { const r = planLanding(USD("1"), { ...q, maxFeeStroops: null }); return !r.ok && r.code === "unavailable"; })());
  ok("an empty account", (() => { const r = planLanding(0n, q); return !r.ok && r.code === "empty"; })());
  ok("below the minimum names both figures", (() => { const r = planLanding(USD("0.0999999"), q); return !r.ok && r.code === "below-min" && r.reason.includes("$0.10") && r.reason.includes("$0.09"); })());
  ok("a fee above the sponsor's ceiling is refused", (() => { const r = planLanding(USD("5"), { ...q, maxFeeStroops: USD("0.3") }); return !r.ok && r.code === "fee-too-high"; })());
  ok("a fee over half the transfer is refused", (() => { const r = planLanding(USD("0.15"), { ...q, maxFeeStroops: USD("0.08") }); return !r.ok && r.code === "fee-too-high"; })());

  /* ------------------------------------ [d] ------------------------------------ */
  console.log("\n[d] the Base address");
  const good = "0x52908400098527886E0F7030069857D2E4169EE7"; // an EIP-55 test vector
  const r1 = parseBaseAddress(`  ${good}\n`, T);
  ok("a checksummed address passes, trimmed, and comes back checksummed", r1.ok && r1.address === good);
  const r2 = parseBaseAddress(good.toLowerCase(), T);
  ok("all lowercase passes and is checksummed on the way out", r2.ok && r2.address === good);
  ok("a typo in a checksummed address is caught", !parseBaseAddress("0x52908400098527886E0F7030069857D2E4169Ee7", T).ok);
  ok("empty, short, long, no 0x and non-hex are refused",
    ["", "0x1234", `${good}00`, good.slice(2), "0xZZ908400098527886E0F7030069857D2E4169EE7"].every((v) => !parseBaseAddress(v, T).ok));
  ok("the zero address and the reserved system range are refused",
    !parseBaseAddress("0x0000000000000000000000000000000000000000", T).ok && !parseBaseAddress("0x0000000000000000000000000000000000000001", T).ok && !parseBaseAddress("0x000000000000000000000000000000000000ffff", T).ok);
  ok("...but an address just past that range is a real address", parseBaseAddress("0x0000000000000000000000000000000000010000", T).ok);
  ok("Circle's own contracts are refused in any case, on each network",
    !parseBaseAddress("0x036CbD53842c5426634e7929541eC2318f3dCF7e", T).ok && !parseBaseAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913", M).ok);
  const b32 = mintRecipientBytes32(good);
  ok("mint_recipient: 12 zero bytes, then the 20 address bytes", b32.length === 32 && b32.subarray(0, 12).every((x) => x === 0) && Buffer.from(b32.subarray(12)).toString("hex") === good.slice(2).toLowerCase());

  /* ------------------------------------ [e] ------------------------------------ */
  console.log("\n[e] the calls, through the sponsor's own parser");
  const recipient = Keypair.random();
  const src = recipient.publicKey();
  const aArgs = approveArgs(src, T, USD("1"), 1200);
  const aNat = aArgs.map((a) => scValToNative(a));
  ok("approve: from, spender = TokenMessengerMinter, amount, expiration", aArgs.length === 4 && aNat[0] === src && aNat[1] === T.tokenMessengerMinter && aNat[2] === USD("1") && aNat[3] === 1200);
  const fArgs = burnArgs(src, T, USD("1"), good, USD("0.05"), true);
  const fNat = fArgs.map((a) => scValToNative(a));
  ok("forwarded burn: nine arguments, Base, the padded recipient, zero caller, the fee, Standard, the hook",
    fArgs.length === 9 && fNat[0] === src && fNat[1] === USD("1") && fNat[2] === BASE_DOMAIN && Buffer.from(fNat[3] as Uint8Array).equals(Buffer.from(b32)) &&
      fNat[4] === T.usdcSac && Buffer.from(fNat[5] as Uint8Array).equals(Buffer.alloc(32)) && fNat[6] === USD("0.05") && fNat[7] === STANDARD_FINALITY &&
      Buffer.from(fNat[8] as Uint8Array).toString("hex") === FORWARD_HOOK_HEX);
  const pArgs = burnArgs(src, T, USD("1"), good, USD("0.05"), false);
  ok("plain burn: eight arguments and max_fee 0 whatever fee was passed", pArgs.length === 8 && scValToNative(pArgs[6]!) === 0n);

  const cctp = await import("../../sponsor/src/lib/cctp-outbound");
  const cfgMod = await import("../../sponsor/src/lib/config");
  const sigMod = await import("../../sponsor/src/lib/signer");
  const sponsor = Keypair.random();
  const config = cfgMod.makeConfig({ network: "testnet", sponsorSecret: sponsor.secret(), usdcIssuer: cfgMod.USDC_ISSUERS.testnet });
  const signer = sigMod.signerFromSecret(sponsor.secret());
  const policy = cctp.cctpOutPolicyFromEnv("testnet");
  const signedXdr = (contract: string, fn: string, args: xdr.ScVal[], kp = recipient) => {
    const tx = new TransactionBuilder(new Account(kp.publicKey(), "41"), { fee: "2000000", networkPassphrase: Networks.TESTNET })
      .addOperation(Operation.invokeContractFunction({ contract, function: fn, args }))
      .setTimeout(180)
      .build();
    tx.sign(kp);
    return tx.toXDR();
  };
  const accepts = (x: string) => {
    try {
      return cctp.parseCctpOutInner(config, signer, policy, x, src).call;
    } catch (e) {
      console.log(`       sponsor refused: ${(e as Error).message}`);
      return null;
    }
  };
  const ca = accepts(signedXdr(T.usdcSac, "approve", aArgs));
  ok("the sponsor accepts this module's approve", ca?.kind === "approve" && ca.amountStroops === USD("1") && ca.expirationLedger === 1200);
  const cf = accepts(signedXdr(T.tokenMessengerMinter, BURN_METHOD, fArgs));
  ok("the sponsor accepts this module's forwarded burn, reading the same recipient and fee",
    cf?.kind === "burn" && cf.forwarded && cf.mintRecipient === good.toLowerCase() && cf.maxFeeStroops === USD("0.05") && cf.amountStroops === USD("1"));
  const cp = accepts(signedXdr(T.tokenMessengerMinter, PLAIN_BURN_METHOD, pArgs));
  ok("the sponsor accepts this module's plain burn", cp?.kind === "burn" && !cp.forwarded && cp.maxFeeStroops === 0n);
  let refused = false;
  try {
    cctp.parseCctpOutInner(config, signer, policy, signedXdr(T.tokenMessengerMinter, BURN_METHOD, burnArgs(src, T, USD("1"), good, USD("0.05"), true).map((a, i) => (i === 2 ? xdr.ScVal.scvU32(0) : a))), src);
  } catch {
    refused = true;
  }
  ok("...and refuses the same burn pointed at another domain", refused);
  ok("...and a six-decimal floor is what makes a seventh-digit amount acceptable",
    accepts(signedXdr(T.tokenMessengerMinter, PLAIN_BURN_METHOD, burnArgs(src, T, floorToSix(USD("1.2345678")), good, 0n, false))) !== null);

  /* ------------------------------------ [f] ------------------------------------ */
  console.log("\n[f] reading the sponsor's answers");
  const quoteBody = { network: "testnet", forwardAllowed: true, suggestedMaxFeeStroops: "500000", limits: { minUsdc: "0.1", maxUsdc: "5", maxForwardFeeUsdc: "0.25" }, workerMints: false };
  const pq = parseQuote(quoteBody);
  ok("a quote is read with its limits in stroops", !!pq && pq.maxFeeStroops === 500_000n && pq.minStroops === USD("0.1") && pq.maxStroops === USD("5") && pq.maxForwardFeeStroops === USD("0.25") && !pq.workerMints);
  ok("...workerMints only when it is exactly true", parseQuote({ ...quoteBody, workerMints: true })?.workerMints === true && parseQuote({ ...quoteBody, workerMints: "true" })?.workerMints === false);
  ok("...a null fee is allowed (Circle quoted none)", parseQuote({ ...quoteBody, suggestedMaxFeeStroops: null })?.maxFeeStroops === null);
  ok("...and anything malformed is no quote",
    [null, [], {}, { ...quoteBody, limits: null }, { ...quoteBody, forwardAllowed: "yes" }, { ...quoteBody, suggestedMaxFeeStroops: "5e5" }, { ...quoteBody, limits: { ...quoteBody.limits, minUsdc: "x" } }].every((b) => parseQuote(b) === null));
  const H = "a".repeat(64);
  ok("a relayed approve", parseRelayed({ kind: "approve", hash: H.toUpperCase(), confirmed: true }, "approve")?.hash === H);
  ok("a relayed burn keeps a status path the sponsor gave", parseRelayed({ kind: "burn", hash: H, confirmed: true, burn: { statusPath: `/cctp-burn/status?hash=${H}` } }, "burn")?.statusPath === statusPathFor(H));
  ok("...but not a path elsewhere", parseRelayed({ kind: "burn", hash: H, confirmed: true, burn: { statusPath: "https://evil.example/x" } }, "burn")?.statusPath === undefined);
  ok("the wrong kind or a bad hash is no answer", parseRelayed({ kind: "burn", hash: H }, "approve") === null && parseRelayed({ kind: "approve", hash: "12" }, "approve") === null);
  const st = parseStatus({ state: "minted", steps: { burned: true, attested: true, minted: true }, links: { stellar: "https://stellar.expert/explorer/testnet/tx/x", base: "https://sepolia.basescan.org/tx/0x1" }, received: "0.95" });
  ok("a minted status with both links and what arrived", !!st && st.steps.minted && st.stellarLink !== null && st.baseLink !== null && st.received === "0.95");
  const odd = parseStatus({ state: "attested", steps: { burned: true, attested: false, minted: true }, links: { stellar: "javascript:alert(1)", base: null } });
  ok("a later step never shows done before an earlier one, and only https links are kept", !!odd && !odd.steps.minted && !odd.steps.attested && odd.stellarLink === null);
  ok("an unknown state is no status", parseStatus({ state: "lost", steps: {} }) === null);
  const rec = { v: 1, account: src, network: "testnet", address: good, burnStroops: "10000000", feeStroops: "500000", burnHash: H, statusPath: statusPathFor(H), at: 1 };
  ok("the resume record is read for its own account only", parseLandingRecord(JSON.stringify(rec), src)?.burnHash === H && parseLandingRecord(JSON.stringify(rec), Keypair.random().publicKey()) === null);
  ok("...and refused when malformed", [null, "{", JSON.stringify({ ...rec, v: 2 }), JSON.stringify({ ...rec, burnHash: "x" }), JSON.stringify({ ...rec, statusPath: "/other" })].every((r) => parseLandingRecord(r, src) === null));
  ok("the record key names the account", landingKey(src) === `lumenia:base-landing:${src}`);
  /* When the screen stops asking. The first body is the sponsor's REAL answer on 2026-12-11 at 21:30:13 UTC,
     one second after Circle's Forwarding Service minted burn 94608ee0...195d on Base Sepolia: Base already
     showed the nonce spent, Circle's API still said PENDING and named no transaction. */
  const arrivedNoLink = parseStatus({
    network: "testnet",
    burnTxHash: "94608ee0c4b763d3aa654341eb108f518fd7e8aa2926821b868f0f22b327195d",
    state: "minted",
    steps: { burned: true, attested: true, minted: true },
    links: { stellar: "https://stellar.expert/explorer/testnet/tx/94608ee0c4b763d3aa654341eb108f518fd7e8aa2926821b868f0f22b327195d", base: null },
    forwarded: true,
    forwardState: "PENDING",
    received: "0.247728",
    mintTxHash: null,
    mintedBy: "unknown",
  });
  const arrivedWithLink = parseStatus({
    state: "minted",
    steps: { burned: true, attested: true, minted: true },
    links: { stellar: "https://stellar.expert/explorer/testnet/tx/x", base: "https://sepolia.basescan.org/tx/0x10f8c8e98e26b22d763c6c70a9992657d0228daacaaeefd99b0ae024631ccefd" },
    received: "0.247728",
  });
  ok("arrived, and Circle has not named the transaction on Base yet: the step is done, with what arrived, and no link", !!arrivedNoLink && arrivedNoLink.steps.minted && arrivedNoLink.received === "0.247728" && arrivedNoLink.baseLink === null);
  ok("...so the screen keeps asking for the link", !!arrivedNoLink && keepReading(arrivedNoLink, 0) && keepReading(arrivedNoLink, LINK_WAIT_MS - 1));
  ok("...for five minutes and no longer (a mint somebody else submitted may never get one)", LINK_WAIT_MS === 300_000 && !!arrivedNoLink && !keepReading(arrivedNoLink, LINK_WAIT_MS) && !keepReading(arrivedNoLink, LINK_WAIT_MS * 10));
  ok("arrived with its link: it stops at once", !!arrivedWithLink && !keepReading(arrivedWithLink, 0));
  ok("a failed burn stops at once; every state before the mint keeps reading, however long it takes",
    !keepReading({ state: "burn-failed", baseLink: null }, 0) &&
      (["not-found", "pending-attestation", "attested"] as const).every((state) => keepReading({ state, baseLink: null }, 0) && keepReading({ state, baseLink: null }, LINK_WAIT_MS * 100)));
  const screen = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), "../components/claim/BaseLanding.tsx"), "utf8");
  ok("the claim screen takes that decision from keepReading (no stop of its own on the first \"minted\")", /if \(!keepReading\(s, .+\)\) return;/.test(screen) && !/if \(s\.state === "minted"\) return;/.test(screen));

  /* ------------------------------------ [g] ------------------------------------ */
  console.log("\n[g] the whole send, against a played sponsor, RPC and Horizon");
  const net: NetworkConfig = {
    id: "testnet",
    passphrase: Networks.TESTNET,
    horizonUrl: "https://horizon.test",
    rpcUrl: "https://rpc.test",
    contract: "C",
    legacyContracts: [],
    sponsorUrl: "https://sponsor.test",
    isMainnet: false,
  };
  type Posted = { kind: string; fn: string; contract: string; tx: Transaction };
  function play(opts: { approve?: [number, unknown]; burn?: [number, unknown]; txStatus?: string[]; quote?: [number, unknown]; horizon?: [number, unknown] } = {}) {
    const posted: Posted[] = [];
    const statuses = [...(opts.txStatus ?? [])];
    const io: LandingIo = {
      sleep: async () => {},
      rpc: () => ({
        getAccount: async (a: string) => new Account(a, "100"),
        getLatestLedger: async () => ({ id: "x", sequence: 5000, protocolVersion: 30 }) as never,
        simulateTransaction: async () =>
          ({ _parsed: true, latestLedger: 1, events: [], minResourceFee: "50000", transactionData: new SorobanDataBuilder().setResourceFee(50_000), result: { auth: [], retval: xdr.ScVal.scvVoid() } }) as unknown as rpc.Api.SimulateTransactionResponse,
        getTransaction: async () => ({ status: statuses.shift() ?? "NOT_FOUND" }) as never,
      }),
      fetch: (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input);
        const json = (status: number, body: unknown) => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
        if (url === "https://sponsor.test/cctp-burn" && init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as { xdr: string; sourcePublicKey: string };
          const tx = TransactionBuilder.fromXDR(body.xdr, Networks.TESTNET) as Transaction;
          const ic = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract();
          const fn = ic.functionName().toString();
          const kind = fn === "approve" ? "approve" : "burn";
          posted.push({ kind, fn, contract: (await import("@stellar/stellar-sdk")).Address.fromScAddress(ic.contractAddress()).toString(), tx });
          const reply = kind === "approve" ? (opts.approve ?? [200, { kind, hash: "b".repeat(64), confirmed: true }]) : (opts.burn ?? [200, { kind, hash: "c".repeat(64), confirmed: true, burn: { statusPath: `/cctp-burn/status?hash=${"c".repeat(64)}` } }]);
          return json(reply[0], reply[1]);
        }
        if (url === "https://sponsor.test/cctp-burn/quote") return json(...(opts.quote ?? [200, quoteBody]));
        if (url.startsWith("https://sponsor.test/cctp-burn/status")) return json(200, { state: "pending-attestation", steps: { burned: true, attested: false, minted: false }, links: { stellar: "https://stellar.expert/explorer/testnet/tx/c", base: null } });
        if (url === `https://horizon.test/accounts/${src}`) return json(...(opts.horizon ?? [200, { balances: [{ asset_code: "USDC", asset_issuer: "GOTHER", balance: "9.0000000" }, { asset_code: "USDC", asset_issuer: USDC_ISSUER.testnet, balance: "1.0000001" }] }]));
        return json(404, { error: "not found" });
      }) as typeof fetch,
    };
    return { io, posted };
  }
  const keySigner = localSignerFromSeed(recipient.rawSecretKey());
  const plan = planLanding(USD("1.0000001"), q);
  if (!plan.ok) throw new Error("plan");
  {
    const { io, posted } = play();
    const phases: string[] = [];
    const out = await sendToBase({ net, sponsorUrl: "https://sponsor.test/", signer: keySigner, address: good, plan, onPhase: (p) => phases.push(p), io });
    ok("approve on Circle's USDC, then the forwarded burn on the TokenMessengerMinter, in that order",
      posted.length === 2 && posted[0]!.fn === "approve" && posted[0]!.contract === T.usdcSac && posted[1]!.fn === BURN_METHOD && posted[1]!.contract === T.tokenMessengerMinter);
    ok("both are signed by the recipient alone", posted.every((x) => x.tx.source === src && x.tx.signatures.length === 1 && recipient.verify(x.tx.hash(), x.tx.signatures[0]!.signature())));
    const exp = scValToNative((posted[0]!.tx.operations[0] as unknown as { func: xdr.HostFunction }).func.invokeContract().args()[3]!);
    ok("the allowance expires APPROVE_LEDGERS after the latest ledger", exp === 5000 + APPROVE_LEDGERS);
    ok("the phases are told in order and the burn's status path comes back", phases.join(",") === "approving,sending" && out.burnHash === "c".repeat(64) && out.statusPath === statusPathFor("c".repeat(64)));
    ok("each posted call passes the sponsor's parser as posted", posted.every((x) => accepts(x.tx.toXDR()) !== null));
  }
  {
    const p4ok = planLanding(USD("1"), { ...q, forwardAllowed: false, workerMints: true });
    if (!p4ok.ok) throw new Error("plan4");
    const { io, posted } = play();
    await sendToBase({ net, sponsorUrl: "https://sponsor.test", signer: keySigner, address: good, plan: p4ok, io });
    ok("a Worker-minted plan posts the plain burn", posted[1]?.fn === PLAIN_BURN_METHOD);
  }
  {
    const { io, posted } = play({ approve: [202, { hash: "d".repeat(64), confirmed: false }], txStatus: ["NOT_FOUND", "SUCCESS"] });
    await sendToBase({ net, sponsorUrl: "https://sponsor.test", signer: keySigner, address: good, plan, io });
    ok("an undecided approve (202) is waited for on the ledger before the burn", posted.length === 2);
  }
  {
    const { io, posted } = play({ approve: [202, { hash: "d".repeat(64), confirmed: false }], txStatus: ["FAILED"] });
    ok("an approve the ledger turned down stops before any burn",
      (await rejects(sendToBase({ net, sponsorUrl: "https://sponsor.test", signer: keySigner, address: good, plan, io }), (e) => e instanceof LandingError && e.kind === "failed")) && posted.length === 1);
  }
  {
    const { io, posted } = play({ approve: [202, { error: "submit unconfirmed" }] });
    ok("an undecided approve with no hash is 'unknown', and nothing is burned",
      (await rejects(sendToBase({ net, sponsorUrl: "https://sponsor.test", signer: keySigner, address: good, plan, io }), (e) => e instanceof LandingError && e.kind === "unknown")) && posted.length === 1);
  }
  {
    const { io } = play({ burn: [400, { error: "the transfer amount 9.0000000 USDC is above the limit of 5.0000000 USDC" }] });
    ok("a sponsor refusal comes back in its own words",
      await rejects(sendToBase({ net, sponsorUrl: "https://sponsor.test", signer: keySigner, address: good, plan, io }), (e) => e instanceof LandingError && e.kind === "refused" && e.message.includes("above the limit")));
  }
  {
    const { io } = play({ burn: [500, "<html>oops</html>"] });
    ok("a server error never shows its body to the person",
      await rejects(sendToBase({ net, sponsorUrl: "https://sponsor.test", signer: keySigner, address: good, plan, io }), (e) => e instanceof LandingError && !e.message.includes("html")));
  }
  {
    const { io } = play();
    ok("the quote is read through the sponsor", (await readQuote("https://sponsor.test", io)).maxFeeStroops === 500_000n);
    ok("the balance is the pinned issuer's line only", (await readDollars(net, src, io)) === USD("1.0000001"));
    ok("the status is read from the path", (await readLandingStatus("https://sponsor.test", statusPathFor("c".repeat(64)), io)).steps.burned);
  }
  {
    const { io } = play({ horizon: [404, { status: 404 }], quote: [503, { error: "x" }] });
    ok("a missing account holds nothing", (await readDollars(net, src, io)) === 0n);
    ok("an unreadable quote is a refusal, so nothing is signed", await rejects(readQuote("https://sponsor.test", io), (e) => e instanceof LandingError && e.kind === "refused"));
  }

  console.log(`\n${failed === 0 ? "PASS" : "FAIL"} BASE LANDING SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error("\nbase landing self-test crashed:", e);
  process.exit(1);
});
