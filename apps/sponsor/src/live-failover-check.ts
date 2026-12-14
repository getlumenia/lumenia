/**
 * Live, read-only check of the Worker's failover to a second Horizon and RPC (lib/failover.ts),
 * against the real networks (NOT in CI: it needs the network). The live half of SOW 3 D3's "a test
 * that takes the primary away" for the Worker; the offline half is src/test-failover.ts.
 *
 * Each network's config (lib/config.ts makeConfig) gets primaries that cannot resolve (RFC 6761
 * .invalid names), with the researched second provider behind each (DEFAULT_FALLBACKS), and the
 * real testnet and mainnet are read through the second providers the way the Worker's modules read
 * them: lib/stellar.ts horizon(config), failoverRpc(config.sorobanRpcUrl), failoverFetch (the
 * watchdog's raw reads), all inside a subrequest meter like one Worker request.
 *
 * Reads only: getHealth, getNetwork and getLatestLedger on the RPC (the SDK and the watchdog's raw
 * JSON-RPC POST), the USDC issuer's account and the latest ledger on Horizon. No key is used: the
 * config's sponsor secret is a throwaway generated here that signs nothing.
 *
 * Two reads are expected to FAIL, and prove what a second provider may not do (lib/failover.ts
 * rules 7 and 8): an account it does not know is never "not found" on its word, and the sponsor's
 * history (the watchdog's operations scan) is never read from it.
 *
 * Base, since 2026-12-14: each network's Base endpoint taken away the same way, with BASE_FALLBACKS
 * behind it, read with the mint's own batch; then each endpoint behind it alone, on the chain it was
 * chosen for. (What a laptop cannot show is why they are there: Base's own endpoint turns away a
 * Worker, not a laptop. That measurement is in lib/failover.ts.)
 *
 * RUN: pnpm -C apps/sponsor check:live-failover
 */
import { Keypair, NotFoundError } from "@stellar/stellar-sdk";
import { BASE_FALLBACKS, DEFAULT_FALLBACKS, __setFailoverForTests, coolingEndpoints, failoverFetch, failoverRpc, registerEndpoints } from "./lib/failover.js";
import { CCTP_OUT_PINS, nonceUsedOnBase } from "./lib/cctp-outbound.js";
import { USDC_ISSUERS, defaultHorizon, defaultSorobanRpc, makeConfig, passphraseFor, type StellarNetwork } from "./lib/config.js";
import { horizon } from "./lib/stellar.js";
import { subrequestsUsed, withSubrequestMeter } from "./lib/subrequests.js";

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) passed += 1;
  else failed += 1;
}

/** Every failover log line of the read in progress (cleared before a read whose lines are checked). */
const logged: string[] = [];
const hostOf = (url: string) => new URL(url).host;
const why = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 160);

async function timed<T>(run: () => Promise<T>): Promise<{ value?: T; error?: unknown; ms: number }> {
  const t0 = Date.now();
  try {
    const value = await run();
    return { value, ms: Date.now() - t0 };
  } catch (error) {
    return { error, ms: Date.now() - t0 };
  }
}

async function readNetwork(network: StellarNetwork): Promise<void> {
  const config = makeConfig({
    network,
    sponsorSecret: Keypair.random().secret(), // a throwaway: nothing is signed
    usdcIssuer: USDC_ISSUERS[network],
    horizonUrl: `https://horizon-${network}.primary-taken-away.invalid`,
    horizonFallback: DEFAULT_FALLBACKS[defaultHorizon(network)].join(","),
    sorobanRpcUrl: `https://soroban-${network}.primary-taken-away.invalid`,
    sorobanRpcFallback: DEFAULT_FALLBACKS[defaultSorobanRpc(network)].join(","),
  });
  const issuer = USDC_ISSUERS[network];
  console.log(`\n[${network}] Horizon primary ${hostOf(config.horizonUrl)}, RPC primary ${hostOf(config.sorobanRpcUrl)}: both taken away`);
  console.log(`    behind them: ${(config.horizonFallbackUrls ?? []).map(hostOf).join(", ")} (Horizon), ${(config.sorobanRpcFallbackUrls ?? []).map(hostOf).join(", ")} (RPC)`);
  const same = (a: string | undefined, b: string) => a !== undefined && new URL(a).href === new URL(b).href;
  check(
    "makeConfig registers the researched second provider behind each taken-away primary",
    same(config.horizonFallbackUrls?.[0], DEFAULT_FALLBACKS[defaultHorizon(network)][0]) && same(config.sorobanRpcFallbackUrls?.[0], DEFAULT_FALLBACKS[defaultSorobanRpc(network)][0]),
  );

  const used = await withSubrequestMeter(async () => {
    const rpc = failoverRpc(config.sorobanRpcUrl);
    const health = await timed(() => rpc.getHealth());
    check(
      "RPC getHealth through the second provider",
      health.value?.status === "healthy",
      health.value ? `status ${health.value.status}, latestLedger ${health.value.latestLedger}, ${health.ms} ms` : why(health.error),
    );
    const chain = await timed(() => rpc.getNetwork());
    check("RPC getNetwork: the second provider serves this network", chain.value?.passphrase === passphraseFor(network), chain.value ? `"${chain.value.passphrase}", ${chain.ms} ms` : why(chain.error));
    const latest = await timed(() => rpc.getLatestLedger());
    check(
      "RPC getLatestLedger through the second provider",
      typeof latest.value?.sequence === "number" && latest.value.sequence > 0,
      latest.value ? `ledger ${latest.value.sequence}, protocol ${latest.value.protocolVersion}, ${latest.ms} ms` : why(latest.error),
    );
    const rawRpc = await timed(async () => {
      const res = await failoverFetch(config.sorobanRpcUrl, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getLatestLedger" }),
      });
      return { status: res.status, body: (await res.json()) as { result?: { sequence?: number } } };
    });
    check(
      "the watchdog's raw JSON-RPC read (failoverFetch POST getLatestLedger) through the second provider",
      rawRpc.value?.status === 200 && typeof rawRpc.value.body.result?.sequence === "number",
      rawRpc.value ? `HTTP ${rawRpc.value.status}, ledger ${rawRpc.value.body.result?.sequence}, ${rawRpc.ms} ms` : why(rawRpc.error),
    );
    const account = await timed(() => horizon(config).loadAccount(issuer));
    check(
      "lib/stellar.ts horizon(config): the USDC issuer's account through the second provider",
      account.value?.accountId() === issuer,
      account.value ? `${issuer.slice(0, 6)}...${issuer.slice(-4)}, sequence ${account.value.sequenceNumber()}, ${account.ms} ms` : why(account.error),
    );
    const ledgers = await timed(async () => {
      const res = await failoverFetch(`${config.horizonUrl}/ledgers?order=desc&limit=1`);
      const body = (await res.json()) as { _embedded?: { records?: { sequence?: number; closed_at?: string }[] } };
      return { status: res.status, record: body._embedded?.records?.[0] };
    });
    check(
      "the watchdog's raw Horizon read (failoverFetch GET /ledgers) through the second provider",
      ledgers.value?.status === 200 && typeof ledgers.value.record?.sequence === "number",
      ledgers.value ? `HTTP ${ledgers.value.status}, ledger ${ledgers.value.record?.sequence}, closed ${ledgers.value.record?.closed_at}, ${ledgers.ms} ms` : why(ledgers.error),
    );
    const cooling = coolingEndpoints();
    check("both taken-away primaries are cooling down", cooling.includes(hostOf(config.horizonUrl)) && cooling.includes(hostOf(config.sorobanRpcUrl)), cooling.join(", "));
    const spent = subrequestsUsed();

    // What a second provider may NOT do. Both reads end without an answer, which is the point.
    const stranger = Keypair.random().publicKey();
    logged.length = 0;
    const absent = await timed(() => horizon(config).loadAccount(stranger));
    check(
      'an account the second provider does not know, with the primary away: no answer, never "not found" on its word',
      absent.error !== undefined && !(absent.error instanceof NotFoundError) && logged.some((l) => l.includes("from a second provider is not an answer")),
      absent.error !== undefined ? why(absent.error) : "an account came back",
    );
    logged.length = 0;
    const history = await timed(() => failoverFetch(`${config.horizonUrl}/accounts/${issuer}/operations?order=desc&limit=1`));
    check(
      "the watchdog's scan of an account's operations, with the primary away: the read fails and the second provider is not asked",
      history.error !== undefined && !logged.some((l) => l.includes("trying ")),
      history.error !== undefined ? why(history.error) : `HTTP ${history.value?.status}`,
    );
    return spent;
  });
  // Six reads; the first RPC read and the first Horizon read each also tried the taken-away primary.
  check("one Worker request's subrequests: six reads cost eight (two primary attempts, then sticky)", used === 8, `${used} subrequests`);
}

/** The plain burn of 2026-12-11, minted on Base Sepolia (evidence/sow3/cctp-outbound-testnet.md, run 1): its CCTP nonce is spent. */
const MINTED_NONCE = "0xb26c076d22e8c691d99db5a8b7a182a61d235fb2f4bf717512b4829103f6adb9";

async function readBase(network: StellarNetwork): Promise<void> {
  const pin = CCTP_OUT_PINS[network].base;
  const behind = BASE_FALLBACKS[pin.rpcUrl] ?? [];
  const away = `https://base-${network}.primary-taken-away.invalid`;
  registerEndpoints(away, behind);
  console.log(`\n[${pin.name}] primary ${hostOf(away)}: taken away; behind it: ${behind.map(hostOf).join(", ")}`);
  const ask = async (url: string) => {
    const calls = [
      { method: "eth_chainId", params: [] },
      { method: "eth_getBlockByNumber", params: ["latest", false] },
      { method: "eth_maxPriorityFeePerGas", params: [] },
    ];
    const res = await failoverFetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(calls.map((c, i) => ({ jsonrpc: "2.0", id: i + 1, ...c }))),
    });
    const rows = (await res.json()) as Array<{ id?: number; result?: unknown }>;
    const result = (id: number) => (Array.isArray(rows) ? rows.find((r) => r.id === id)?.result : undefined);
    return { status: res.status, chain: Number(result(1)), block: Number((result(2) as { number?: string } | undefined)?.number) };
  };
  const line = (r: Awaited<ReturnType<typeof timed<Awaited<ReturnType<typeof ask>>>>>) =>
    r.value ? `HTTP ${r.value.status}, chain ${r.value.chain}, block ${r.value.block}, ${r.ms} ms` : why(r.error);
  const through = await timed(() => ask(away));
  check("a batch of reads with the primary away: answered by the next endpoint, on the pinned chain", through.value?.chain === pin.chainId && through.value.block > 0, line(through));
  for (const url of behind) {
    const alone = await timed(() => ask(url));
    check(`${hostOf(url)} alone: the pinned chain`, alone.value?.chain === pin.chainId && alone.value.block > 0, line(alone));
  }
  if (network === "testnet") {
    const spent = await timed(() => nonceUsedOnBase(away, pin.messageTransmitterV2, MINTED_NONCE));
    check("the status reader (usedNonces) with the primary away: the burn minted on 2026-12-11 is minted", spent.value === true, `${String(spent.value)}, ${spent.ms} ms`);
  }
}

async function main(): Promise<void> {
  console.log("============================================================");
  console.log(" LIVE CHECK - the Worker's failover to the second Horizon and RPC, and behind Base's endpoint, read-only");
  console.log("============================================================");
  console.log(`  run at ${new Date().toISOString()}`);
  __setFailoverForTests({
    log: (line) => {
      logged.push(line);
      console.log(`    log ${line}`);
    },
  });
  await readNetwork("testnet");
  await readNetwork("mainnet");
  await readBase("testnet");
  await readBase("mainnet");
  console.log(`\n${failed === 0 ? "PASS" : "FAIL"} LIVE FAILOVER CHECK ${passed}/${passed + failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
