/**
 * Offline checks for the browser half of CCTP inbound (lib/cctp.ts). The golden values are the
 * bytes that actually minted on 2026-09-19 (spike7, recipient GCU6CR7T...XB22), so a port that
 * drifts from the working encoding fails here before any real burn.
 *
 * RUN: pnpm --filter @lumenia/web test:cctp-web   (offline, no keys)
 */
import {
  askRelay,
  buildForwarderHookData,
  BurnRevertedError,
  burnToStellar,
  forgetBurn,
  keepBurn,
  keptBurn,
  fastMaxFee,
  forwarderBytes32,
  parseUsdc6,
  STELLAR_DOMAIN,
  STELLAR_TESTNET_FORWARDER,
  BASE_SEPOLIA_USDC,
  BASE_SEPOLIA_TOKEN_MESSENGER_V2,
} from "./cctp";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  console.log(`  ${cond ? "✔" : "✗"} ${name}${detail ? `  (${detail})` : ""}`);
  cond ? passed++ : failed++;
}
async function throws(name: string, fn: () => unknown, mustMention?: string) {
  try {
    await fn();
    ok(name, false, "it did NOT throw");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    ok(name, mustMention ? msg.toLowerCase().includes(mustMention.toLowerCase()) : true, msg.slice(0, 70));
  }
}

const RECIPIENT = "GCU6CR7T7CNIFBFRAKALLG46FYHMCNRRGW5I55NE5MY6RDHXLUXXXB22";
/** Printed by spike7 on 2026-09-19 for the runs that minted. */
const GOLDEN_HOOK =
  "0x0000000000000000000000000000000000000000000000000000000000000038474355364352375437434e4946424652414b414c4c4734364659484d434e52524757354935354e45354d5936524448584c55585858423232";
const GOLDEN_FORWARDER32 = "0x3de86ac50b47eaf2840fe23e48179551660fd1072fba6f445d4a6bd7af4ab93e";

async function main() {
  console.log("[golden] the bytes that minted on 2026-09-19");
  ok("hook data matches the working encoding byte for byte", buildForwarderHookData(RECIPIENT) === GOLDEN_HOOK);
  ok("hook data is 88 bytes for a G address", (buildForwarderHookData(RECIPIENT).length - 2) / 2 === 88);
  ok("the forwarder's bytes32 matches", forwarderBytes32() === GOLDEN_FORWARDER32);
  ok("constants: Stellar is domain 27 and the forwarder is Circle's testnet one", STELLAR_DOMAIN === 27 && STELLAR_TESTNET_FORWARDER === "CA66Q2WFBND6V4UEB7RD4SAXSVIWMD6RA4X3U32ELVFGXV5PJK4T4VSZ");
  ok("constants: Base Sepolia USDC and TokenMessengerV2", BASE_SEPOLIA_USDC === "0x036CbD53842c5426634e7929541eC2318f3dCF7e" && BASE_SEPOLIA_TOKEN_MESSENGER_V2 === "0x8FE6B999Dc680CcFDD5Bf7EB0974218be2542DAA");
  await throws("a hook for something that is not a Stellar address is refused", () => buildForwarderHookData("0x18762F1CB5871147ab83598956f695fa5Dc4d03D"), "not a stellar");

  console.log("\n[amounts] 6 decimals on Base, no silent rounding");
  ok("2 -> 2,000,000 units", parseUsdc6("2") === 2_000_000n);
  ok("2.5 -> 2,500,000 units", parseUsdc6("2.5") === 2_500_000n);
  ok("0.000001 -> 1 unit", parseUsdc6("0.000001") === 1n);
  await throws("7 decimals are refused, not rounded", () => parseUsdc6("1.0000001"), "amount like");
  await throws("zero is refused", () => parseUsdc6("0"), "above zero");
  await throws("text is refused", () => parseUsdc6("two"), "amount like");
  ok("the Fast fee ceiling for 1 USDC is 201 units (2 bps + 1)", fastMaxFee(1_000_000n) === 201n);
  ok("the ceiling covers Circle's measured 1.3 bps fee on 1 USDC (130 units)", fastMaxFee(1_000_000n) > 130n);
  ok("the ceiling is never zero", fastMaxFee(1n) >= 1n);

  console.log("\n[relay] how the page reads the sponsor");
  const fake = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;
  const p = await askRelay("https://s.test/", "0x" + "ab".repeat(32), fake(202, { status: "pending", detail: "Circle attestation pending_confirmations" }));
  ok("202 is pending with Circle's words", p.status === "pending" && p.detail.includes("pending_confirmations"));
  const m = await askRelay("https://s.test", "0x" + "ab".repeat(32), fake(200, { status: "minted", hash: "f8c2" }));
  ok("200 minted returns the Stellar hash", m.status === "minted" && m.hash === "f8c2");
  const u = await askRelay("https://s.test", "0x" + "ab".repeat(32), fake(202, { status: "minted", hash: "a1b2", nonce: "0x01", confirmed: false }));
  ok("202 WITH a mint hash is minted-but-confirming, never 'Circle still attesting' (a re-ask would be refused as a replay)", u.status === "minted" && u.hash === "a1b2" && u.confirmed === false);
  // The OTHER 202 a submitted mint can come back as: the RPC stopped answering while the relay
  // watched it (apps/sponsor/src/lib/cctp-relay.ts), and the worker answers {error, hash}.
  const said = await askRelay("https://s.test", "0x" + "ab".repeat(32), fake(202, { error: "submit unconfirmed", hash: "cd".repeat(32) }));
  ok("202 'submit unconfirmed' with a hash is minted-but-confirming, never 'pending'", said.status === "minted" && said.hash === "cd".repeat(32) && said.confirmed === false);
  const saidNoHash = await askRelay("https://s.test", "0x" + "ab".repeat(32), fake(202, { error: "submit unconfirmed" }));
  ok("202 'submit unconfirmed' with no hash is still a submitted mint (asking again would relay it twice)", saidNoHash.status === "minted" && saidNoHash.hash === "" && saidNoHash.confirmed === false);
  const hashOnly = await askRelay("https://s.test", "0x" + "ab".repeat(32), fake(202, { hash: "ef".repeat(32) }));
  ok("202 carrying a hash and nothing else is a submitted mint", hashOnly.status === "minted" && hashOnly.confirmed === false);
  const pendingWithJunk = await askRelay("https://s.test", "0x" + "ab".repeat(32), fake(202, { status: "pending", detail: "attesting", hash: "x" }));
  ok("an explicit 'pending' stays pending, whatever else rides along", pendingWithJunk.status === "pending");
  await throws("a refusal carries the sponsor's reason", () => askRelay("https://s.test", "0x" + "ab".repeat(32), fake(503, { error: "cctp relay not configured" })), "not configured");
  await throws("the busy network is a refusal in its own words, not a wait for Circle", () => askRelay("https://s.test", "0x" + "ab".repeat(32), fake(503, { error: "the network is busy; try again shortly" })), "network is busy");

  console.log("\n[kept] a burn is on this device from the moment it has a hash, until its money is here");
  {
    const HASH = `0x${"ab".repeat(32)}` as const;
    const steps: string[] = [];
    let receiptAsked = false;
    /** A wallet and a node that agree on everything but the burn's own outcome. */
    const clients = (status: "success" | "reverted") => ({
      wallet: { writeContract: async () => HASH } as never,
      publicClient: {
        readContract: async () => 10_000_000n,
        simulateContract: async () => ({ request: {} }),
        waitForTransactionReceipt: async () => {
          receiptAsked = true;
          return { status };
        },
      } as never,
    });
    const base = { account: "0x18762F1CB5871147ab83598956f695fa5Dc4d03D" as const, recipient: RECIPIENT, units: 1_000_000n };
    const burned = await burnToStellar({
      ...clients("success"),
      ...base,
      onProgress: (s, h) => steps.push(`${s}${h ? `:${h === HASH}` : ""}${s === "sent" ? `:${receiptAsked ? "after" : "before"} the wait` : ""}`),
    });
    ok("the hash is handed over as soon as the wallet has it, before the wait for a block", steps.join(" ") === "burning sent:true:before the wait burned:true" && burned === HASH, steps.join(" "));
    const refused = await burnToStellar({ ...clients("reverted"), ...base }).catch((e: unknown) => e);
    ok("a burn that did nothing says so by type, so the page can let go of it", refused instanceof BurnRevertedError && /reverted on Base/.test(refused.message));

    const kept = new Map<string, string>();
    const store = {
      getItem: (k: string) => kept.get(k) ?? null,
      setItem: (k: string, v: string) => void kept.set(k, v),
      removeItem: (k: string) => void kept.delete(k),
    };
    keepBurn(RECIPIENT, HASH, store);
    ok("it is read back for that account, with its time", keptBurn(RECIPIENT, store)?.hash === HASH && !Number.isNaN(Date.parse(keptBurn(RECIPIENT, store)?.at ?? "")));
    ok("another account on the same device is not offered it", keptBurn("GOTHER", store) === null);
    forgetBurn(RECIPIENT, store);
    ok("once its money is here it is gone", keptBurn(RECIPIENT, store) === null && kept.size === 0);
    kept.set(`lumenia.cctp.burn.${RECIPIENT}`, "{not json");
    ok("a record that cannot be read is none", keptBurn(RECIPIENT, store) === null);
    kept.set(`lumenia.cctp.burn.${RECIPIENT}`, JSON.stringify({ hash: "0x12" }));
    ok("neither is one whose hash is not a hash", keptBurn(RECIPIENT, store) === null);
    const blocked = {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
      removeItem: () => { throw new Error("blocked"); },
    };
    keepBurn(RECIPIENT, HASH, blocked);
    forgetBurn(RECIPIENT, blocked);
    ok("blocked storage stops nothing", keptBurn(RECIPIENT, blocked) === null && keptBurn(RECIPIENT, null) === null);
  }

  console.log(`\n${failed === 0 ? "✅" : "❌"} CCTP WEB SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

void main();
