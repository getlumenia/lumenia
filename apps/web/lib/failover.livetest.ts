/**
 * Failover to the second Horizon and RPC in the web client, live and read-only (NOT in CI: it needs
 * the network). The live half of SOW 3 D3's "a test that takes the primary away"; the offline half
 * is lib/failover.selftest.ts. Every primary in lib/network.ts is pointed at a host that cannot
 * resolve (an RFC 6761 .invalid name), with the researched second provider behind it
 * (lib/failover.ts DEFAULT_FALLBACKS), and the real testnet and mainnet are read through the second
 * providers by the modules the app itself uses.
 *
 * Reads only: getHealth, getNetwork and getLatestLedger on the RPC, the USDC issuer's account and
 * the latest ledger on Horizon, one app reader per network (lib/payout.ts checkDestination,
 * lib/swap.ts quoteStrictSend), and one CORS preflight per second provider (the request a browser
 * makes before the app's own, sent from a neutral origin). Nothing is signed and nothing is sent.
 *
 * Two reads are expected to FAIL, and prove what a second provider may not do (lib/failover.ts
 * rules 7 and 8): an account it does not know is never "not found" on its word, and an account's
 * history is never read from it.
 *
 * RUN (from apps/web): npx tsx lib/failover.livetest.ts
 */
import { Keypair, NotFoundError } from "@stellar/stellar-sdk";
import { DEFAULT_FALLBACKS, __setFailoverForTests, coolingEndpoints, endpointsFor, failoverFetch } from "./failover";
import { failoverHorizon, failoverRpc } from "./failover-clients";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = ""): void {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (cond) passed += 1;
  else failed += 1;
}

/** Each primary taken away: a name under .invalid never resolves (RFC 6761). */
const TAKEN_AWAY = {
  NEXT_PUBLIC_HORIZON: "https://horizon-testnet.primary-taken-away.invalid",
  NEXT_PUBLIC_SOROBAN_RPC: "https://soroban-testnet.primary-taken-away.invalid",
  NEXT_PUBLIC_HORIZON_MAINNET: "https://horizon-mainnet.primary-taken-away.invalid",
  NEXT_PUBLIC_SOROBAN_RPC_MAINNET: "https://soroban-mainnet.primary-taken-away.invalid",
};
/** Behind each, the provider the app uses behind the real default primary. */
const SECOND = {
  NEXT_PUBLIC_HORIZON_FALLBACK: DEFAULT_FALLBACKS["https://horizon-testnet.stellar.org"][0],
  NEXT_PUBLIC_SOROBAN_RPC_FALLBACK: DEFAULT_FALLBACKS["https://soroban-testnet.stellar.org"][0],
  NEXT_PUBLIC_HORIZON_FALLBACK_MAINNET: DEFAULT_FALLBACKS["https://horizon.stellar.org"][0],
  NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_MAINNET: DEFAULT_FALLBACKS["https://mainnet.sorobanrpc.com"][0],
};

const hostOf = (url: string) => new URL(url).host;

async function timed<T>(run: () => Promise<T>): Promise<{ value?: T; error?: unknown; ms: number }> {
  const t0 = Date.now();
  try {
    const value = await run();
    return { value, ms: Date.now() - t0 };
  } catch (error) {
    return { error, ms: Date.now() - t0 };
  }
}

const why = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e)).slice(0, 160);

/** What a browser asks before the app's own request to `url`; a neutral origin, no credentials. */
async function preflight(url: string, method: "GET" | "POST", headers: string): Promise<{ status: number; allowOrigin: string | null; allowHeaders: string | null }> {
  const res = await fetch(url, {
    method: "OPTIONS",
    headers: { Origin: "https://example.com", "Access-Control-Request-Method": method, "Access-Control-Request-Headers": headers },
  });
  void res.body?.cancel().catch(() => {});
  return { status: res.status, allowOrigin: res.headers.get("access-control-allow-origin"), allowHeaders: res.headers.get("access-control-allow-headers") };
}

async function main(): Promise<void> {
  console.log("============================================================");
  console.log(" LIVE TEST - failover to the second Horizon and RPC (web client), read-only");
  console.log("============================================================");
  console.log(`  run at ${new Date().toISOString()}`);
  const env = process.env as Record<string, string | undefined>;
  for (const k of Object.keys(env)) if (k.startsWith("NEXT_PUBLIC_")) delete env[k];
  Object.assign(env, TAKEN_AWAY, SECOND, {
    // Mainnet configured with the public values the browser extension also ships, so lib/network.ts
    // hands it out; nothing here writes to it.
    NEXT_PUBLIC_LUMENDROP_CONTRACT_MAINNET: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4",
    NEXT_PUBLIC_SPONSOR_URL_MAINNET: "https://lumenia-sponsor-mainnet.avakit.workers.dev",
  });
  const logged: string[] = [];
  __setFailoverForTests({
    log: (line) => {
      logged.push(line);
      console.log(`    log ${line}`);
    },
  });
  const network = await import("./network");
  const { checkDestination } = await import("./payout");
  const { quoteStrictSend } = await import("./swap");

  const mainnet = network.mainnetConfig();
  const nets = [network.testnetConfig(), ...(mainnet ? [mainnet] : [])];
  ok("mainnet is configured for this run (lib/network.ts mainnetConfig)", mainnet !== null);

  for (const net of nets) {
    const issuer = network.USDC_ISSUER[net.id];
    console.log(`\n[${net.id}] Horizon primary ${hostOf(net.horizonUrl)}, RPC primary ${hostOf(net.rpcUrl)}: both taken away`);
    const hzList = endpointsFor(net.horizonUrl);
    const rpcList = endpointsFor(net.rpcUrl);
    console.log(`    Horizon endpoints: ${hzList.map(hostOf).join(" -> ")}; RPC endpoints: ${rpcList.map(hostOf).join(" -> ")}`);
    ok(
      `the second providers are registered behind the taken-away primaries (${hostOf(hzList[1] ?? "x:")} for Horizon, ${hostOf(rpcList[1] ?? "x:")} for the RPC)`,
      hzList.length === 2 && rpcList.length === 2,
    );

    const server = failoverRpc(net.rpcUrl);
    const health = await timed(() => server.getHealth());
    ok(
      "RPC getHealth through the second provider",
      health.value?.status === "healthy",
      health.value ? `status ${health.value.status}, latestLedger ${health.value.latestLedger}, ${health.ms} ms` : why(health.error),
    );
    const chain = await timed(() => server.getNetwork());
    ok("RPC getNetwork: the second provider serves this network", chain.value?.passphrase === net.passphrase, chain.value ? `"${chain.value.passphrase}", protocol ${chain.value.protocolVersion}, ${chain.ms} ms` : why(chain.error));
    const latest = await timed(() => server.getLatestLedger());
    ok(
      "RPC getLatestLedger through the second provider",
      typeof latest.value?.sequence === "number" && latest.value.sequence > 0,
      latest.value ? `ledger ${latest.value.sequence}, protocol ${latest.value.protocolVersion}, ${latest.ms} ms` : why(latest.error),
    );

    const account = await timed(() => failoverHorizon(net.horizonUrl).loadAccount(issuer));
    ok(
      "Horizon account read (the USDC issuer) through the second provider",
      account.value?.accountId() === issuer,
      account.value ? `${issuer.slice(0, 6)}...${issuer.slice(-4)}, sequence ${account.value.sequenceNumber()}, ${account.ms} ms` : why(account.error),
    );
    const ledgers = await timed(async () => {
      const res = await failoverFetch(`${net.horizonUrl}/ledgers?order=desc&limit=1`, { headers: { accept: "application/json" } });
      const body = (await res.json()) as { _embedded?: { records?: { sequence?: number; closed_at?: string; protocol_version?: number }[] } };
      return { status: res.status, record: body._embedded?.records?.[0] };
    });
    ok(
      "Horizon latest ledger by plain fetch (failoverFetch) through the second provider",
      ledgers.value?.status === 200 && typeof ledgers.value.record?.sequence === "number",
      ledgers.value
        ? `HTTP ${ledgers.value.status}, ledger ${ledgers.value.record?.sequence}, closed ${ledgers.value.record?.closed_at}, protocol ${ledgers.value.record?.protocol_version}, ${ledgers.ms} ms`
        : why(ledgers.error),
    );

    if (net.id === "testnet") {
      const dest = await timed(() => checkDestination(issuer, issuer));
      ok("app reader lib/payout.ts checkDestination (testnet, the active network) through the second provider", dest.value?.exists === true, dest.value ? `${JSON.stringify(dest.value)}, ${dest.ms} ms` : why(dest.error));
    }
    const quote = await timed(() => quoteStrictSend(net, "10"));
    ok(
      `app reader lib/swap.ts quoteStrictSend (${net.id}) through the second provider`,
      quote.error === undefined,
      quote.error === undefined
        ? `${quote.value ? `10 XLM buys ${quote.value.destAmount} USDC over ${quote.value.path.length} hop(s)` : "no path offered (an honest empty)"}, ${quote.ms} ms`
        : why(quote.error),
    );

    // What a second provider may NOT do. Both reads end without an answer, which is the point.
    const stranger = Keypair.random().publicKey();
    logged.length = 0;
    const absent = await timed(() => failoverHorizon(net.horizonUrl).loadAccount(stranger));
    ok(
      'an account the second provider does not know, with the primary away: no answer, never "not found" on its word',
      absent.error !== undefined && !(absent.error instanceof NotFoundError) && logged.some((l) => l.includes("from a second provider is not an answer")),
      absent.error !== undefined ? why(absent.error) : "an account came back",
    );
    logged.length = 0;
    const history = await timed(() => failoverFetch(`${net.horizonUrl}/accounts/${issuer}/operations?order=desc&limit=1`, { headers: { accept: "application/json" } }));
    ok(
      "an account's history, with the primary away: the read fails and the second provider is not asked",
      history.error !== undefined && !logged.some((l) => l.includes("trying ")),
      history.error !== undefined ? why(history.error) : `HTTP ${history.value?.status}`,
    );

    const cooling = coolingEndpoints();
    ok("the taken-away primaries are cooling down, so the calls after the first went straight to the second provider", cooling.includes(hostOf(net.horizonUrl)) && cooling.includes(hostOf(net.rpcUrl)), cooling.join(", "));

    const hzSecond = hzList[1] ?? "";
    const rpcSecond = rpcList[1] ?? "";
    const pfHz = await timed(() => preflight(`${hzSecond.replace(/\/$/, "")}/accounts/${issuer}`, "GET", "x-client-name,x-client-version"));
    ok(
      `CORS preflight at ${hostOf(hzSecond || "x:")} (Horizon) allows a browser's request`,
      (pfHz.value?.status ?? 0) < 300 && Boolean(pfHz.value?.allowOrigin),
      pfHz.value ? `HTTP ${pfHz.value.status}, allow-origin ${pfHz.value.allowOrigin}, allow-headers ${pfHz.value.allowHeaders}` : why(pfHz.error),
    );
    const pfRpc = await timed(() => preflight(rpcSecond, "POST", "content-type,x-client-name,x-client-version"));
    ok(
      `CORS preflight at ${hostOf(rpcSecond || "x:")} (RPC) allows a browser's request`,
      (pfRpc.value?.status ?? 0) < 300 && Boolean(pfRpc.value?.allowOrigin),
      pfRpc.value ? `HTTP ${pfRpc.value.status}, allow-origin ${pfRpc.value.allowOrigin}, allow-headers ${pfRpc.value.allowHeaders}` : why(pfRpc.error),
    );
  }

  console.log(`\n${failed === 0 ? "PASS" : "FAIL"} FAILOVER LIVE TEST ${passed}/${passed + failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
