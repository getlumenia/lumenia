/** The protocol tripwire (lib/protocol-tripwire.ts), offline: the two alerts and the RPC read. */
import {
  PROTOCOL_AHEAD_TITLE,
  PROTOCOL_UNVERIFIED_TITLE,
  VERIFIED_PROTOCOL,
  protocolAlerts,
  readProtocol,
  readProtocols,
} from "./lib/protocol-tripwire.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass += 1;
  else fail += 1;
}

const answer = (body: unknown, status = 200): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as unknown as typeof fetch;

async function main(): Promise<void> {
  console.log("[1] the alerts");
  const same = protocolAlerts({ testnet: 30, mainnet: 30 }, 30);
  check("equal protocols at the verified version: nothing", same.length === 0);
  const ahead = protocolAlerts({ testnet: 31, mainnet: 30 }, 31);
  check("testnet ahead, both verified: one heads-up", ahead.length === 1 && ahead[0].title === PROTOCOL_AHEAD_TITLE);
  check("the heads-up is keyed by the pair (one mail per pair)", ahead[0].key === "t31-m30");
  check("the heads-up says what to run before the vote", /offline gate/.test(ahead[0].detail) && /protocol 31/.test(ahead[0].detail));
  const both = protocolAlerts({ testnet: 31, mainnet: 30 }, 30);
  check("testnet ahead AND above the verified version: two alerts", both.length === 2 && both.some((a) => a.title === PROTOCOL_UNVERIFIED_TITLE));
  const unverified = both.find((a) => a.title === PROTOCOL_UNVERIFIED_TITLE)!;
  check("the unverified page is a condition (no key: it repeats until fixed)", unverified.key === undefined);
  check("it names the network and the constant to raise", /testnet runs protocol 31/.test(unverified.detail) && /VERIFIED_PROTOCOL/.test(unverified.detail));
  check("mainnet above the verified version pages too", protocolAlerts({ testnet: 31, mainnet: 31 }, 30).some((a) => /mainnet runs protocol 31/.test(a.detail)));
  check("mainnet ahead of testnet (never expected) is not a heads-up", !protocolAlerts({ testnet: 30, mainnet: 31 }, 31).some((a) => a.title === PROTOCOL_AHEAD_TITLE));
  check("an unread network raises nothing about the pair", protocolAlerts({ testnet: 31, mainnet: null }, 31).length === 0);
  check("today's verified version is 30", VERIFIED_PROTOCOL === 30);
  check("no em-dash in any alert", ![...ahead, ...both].some((a) => a.detail.includes("—") || a.title.includes("—")));

  console.log("[2] reading a network");
  check("a getLatestLedger answer is read", (await readProtocol("https://rpc.test", answer({ jsonrpc: "2.0", id: 1, result: { protocolVersion: 30, sequence: 1 } }))) === 30);
  check("an HTTP error reads as unknown", (await readProtocol("https://rpc.test", answer({}, 503))) === null);
  check("a malformed answer reads as unknown", (await readProtocol("https://rpc.test", answer({ result: { protocolVersion: "30" } }))) === null);
  check("a thrown fetch reads as unknown", (await readProtocol("https://rpc.test", (async () => { throw new Error("down"); }) as unknown as typeof fetch)) === null);
  const urls: string[] = [];
  const spy = (async (url: string) => {
    urls.push(url);
    return new Response(JSON.stringify({ result: { protocolVersion: url.includes("testnet") ? 31 : 30 } }));
  }) as unknown as typeof fetch;
  const both2 = await readProtocols({}, spy);
  check("both networks are read, from their default RPCs", both2.testnet === 31 && both2.mainnet === 30 && urls.length === 2);

  console.log(fail === 0 ? `\n PROTOCOL TRIPWIRE TESTS PASS (${pass}/${pass})` : `\n PROTOCOL TRIPWIRE TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
