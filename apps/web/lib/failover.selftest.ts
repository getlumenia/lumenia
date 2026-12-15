/**
 * Failover to a second Horizon and Soroban RPC in the web client (lib/failover.ts, its clients in
 * lib/failover-clients.ts), offline: the test that takes the primary away (SOW 3 D3, the web half; the Worker's half is
 * apps/sponsor/src/test-failover.ts). Every provider is a local HTTP server on 127.0.0.1: a primary
 * that is down (a closed port), answers 503 or 429, resets the connection or never answers, and a
 * secondary that answers (for Horizon under a path, the way Ankr serves it, with links that name its
 * bare origin over http). It proves:
 *
 *   [1] the endpoint lists: the researched second provider behind each default primary, the four
 *       NEXT_PUBLIC_*_FALLBACK variables as lib/network.ts registers them, the Worker's table equal;
 *   [2] RPC reads move on to the secondary, the primary is skipped for the sticky period and tried
 *       first again after it, a 404 or a JSON-RPC error is an answer, an outage of both never
 *       doubles the calls;
 *   [3] a send that may have reached the network is never sent again (submitOrConfirm settles it
 *       against the ledger through the secondary), and a refused one (429) moves on once;
 *   [4] Horizon reads and paging through a path-prefixed secondary;
 *   [5] failoverFetch, the caller's own abort and the caller's own attempt bound included;
 *   [6] the app's own readers with the primaries in lib/network.ts taken away: balance, claim amount,
 *       submit outcome, destination check, receive check, price quote, /stats paging, escrow read;
 *   [7] connect-src (next.config.ts) allows the second providers, path-scoped, and nothing broader;
 *   [8] no Horizon or RPC client in the app is built without failover (held against the source).
 *
 * RUN (from apps/web): npx tsx lib/failover.selftest.ts   (offline, no keys, no network)
 */
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, Address, Keypair, NetworkError, Networks, NotFoundError, Operation, TransactionBuilder, nativeToScVal, xdr, type Transaction } from "@stellar/stellar-sdk";
import nextConfig from "../next.config";
import {
  ATTEMPT_TIMEOUT_MS,
  DEFAULT_FALLBACKS,
  PRIMARY_ONLY_TIMEOUT_MS,
  RATE_LIMIT_COOL_MS,
  READ_METHODS,
  STICKY_MS,
  __resetFailoverForTests,
  __setFailoverForTests,
  connectSources,
  coolingEndpoints,
  endpointsFor,
  failoverFetch,
  fallbacksFor,
  isHistoryList,
  linkOnPrimary,
  registerEndpoints,
} from "./failover";
import { failoverHorizon, failoverRpc, primaryHorizon, primaryRpc } from "./failover-clients";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = ""): void {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (cond) passed += 1;
  else failed += 1;
}

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));

/* ---------------------------------------------------------------- local providers ----------- */

type Mode = "ok" | "503" | "502" | "504" | "429" | "404" | "410" | "403" | "reset" | "hang" | "stall" | "rpc-error";
/** A path-prefixed provider, the way Ankr serves testnet Horizon. */
const PREFIX = "/http/stellar_testnet_horizon";
/** Circle's testnet USDC, the issuer lib/network.ts pins (USDC_ISSUER.testnet). */
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const HASH = "ab".repeat(32);
const VOID = xdr.ScVal.scvVoid().toXDR("base64");
/** The account /stats reads (the sponsor's), and the source of the test transactions. */
const sponsorKey = Keypair.random();
const CLAIMANT = Keypair.random().publicKey();

interface Provider {
  name: string;
  /** This provider's ledger number, which is also the sequence of every account it serves. */
  ledger: number;
  url: string;
  port: number;
  mode: Mode;
  /** One mode for one JSON-RPC method ("rpc:sendTransaction") or one route ("POST /transactions", "GET /accounts"). */
  modes: Map<string, Mode>;
  hits: string[];
  /** Transaction hashes this provider's ledger holds as applied and successful. */
  landed: Set<string>;
  /** The numbers of an account this provider shows as used, and by which transaction. */
  used: Map<string, string>;
  /** Host the operations page's next link names; unset, this provider's own bare origin over http (Ankr's way). */
  nextLinkHost: string | null;
  /** What an escrow view (simulateTransaction) returns; unset, None: "this escrow holds nothing for this link". */
  viewXdr: string | null;
  count(prefix: string): number;
  close(): Promise<void>;
}

function opRecords(n: number, type: string, extra: Record<string, unknown> = {}): Record<string, unknown>[] {
  return Array.from({ length: n }, () => ({ type, created_at: "2026-12-11T19:00:00Z", transaction_successful: true, ...extra }));
}

async function provider(name: string, ledger: number): Promise<Provider> {
  const sockets = new Set<Socket>();
  const p = { name, ledger, url: "", port: 0, mode: "ok", modes: new Map(), hits: [], landed: new Set(), used: new Map(), nextLinkHost: null, viewXdr: null } as unknown as Provider;
  const server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () => {
      const body = Buffer.concat(chunks).toString("utf8");
      const path = req.url ?? "/";
      let rpcMethod = "";
      if (req.method === "POST" && body.startsWith("{")) {
        try {
          rpcMethod = String((JSON.parse(body) as { method?: unknown }).method ?? "");
        } catch {
          /* not JSON-RPC */
        }
      }
      const route = path.startsWith(PREFIX) ? path.slice(PREFIX.length) || "/" : path;
      const bare = route.split("?")[0];
      p.hits.push(rpcMethod ? `rpc:${rpcMethod}` : `${req.method} ${path}`);
      const mode =
        (rpcMethod
          ? p.modes.get(`rpc:${rpcMethod}`)
          : (p.modes.get(`${req.method} ${bare}`) ?? p.modes.get(`${req.method} /${bare.split("/")[1] ?? ""}`))) ?? p.mode;
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": typeof payload === "string" ? "text/plain" : "application/json" });
        res.end(typeof payload === "string" ? payload : JSON.stringify(payload));
      };
      const notFound = () => send(404, { type: "https://stellar.org/horizon-errors/not_found", title: "Resource Missing", status: 404 });
      if (mode === "hang") return;
      if (mode === "stall") {
        // The headers at once, the start of a body, and then nothing, ever.
        res.writeHead(200, { "content-type": "application/json" });
        res.write('{"name":"');
        return;
      }
      if (mode === "reset") {
        req.socket.destroy();
        return;
      }
      if (mode === "503" || mode === "502" || mode === "504") return send(Number(mode), "upstream unavailable");
      if (mode === "429") return send(429, "error code: 1015");
      if (mode === "404") return notFound();
      if (mode === "410") return send(410, { type: "https://stellar.org/horizon-errors/before_history", title: "Data Requested Is Before Recorded History", status: 410 });
      if (mode === "403") return send(403, "an API key is required");
      if (mode === "rpc-error") return send(200, { jsonrpc: "2.0", id: 1, error: { code: -32602, message: "invalid params" } });
      const rpcResult = (result: unknown) => send(200, { jsonrpc: "2.0", id: 1, result });
      switch (rpcMethod) {
        case "getNetwork":
          return rpcResult({ passphrase: name, protocolVersion: 30, friendbotUrl: "" });
        case "getHealth":
          return rpcResult({ status: "healthy", latestLedger: ledger, oldestLedger: 1, ledgerRetentionWindow: 10 });
        case "sendTransaction":
          return rpcResult({ status: "PENDING", hash: HASH, latestLedger: ledger, latestLedgerCloseTime: "0" });
        case "getTransaction":
          return rpcResult({ status: "NOT_FOUND", latestLedger: ledger, latestLedgerCloseTime: "0", oldestLedger: 1, oldestLedgerCloseTime: "0" });
        case "simulateTransaction":
          // A view that returns None: "this escrow holds nothing for this link".
          return rpcResult({ latestLedger: ledger, minResourceFee: "0", results: [{ auth: [], xdr: p.viewXdr ?? VOID }] });
        case "":
          break;
        default:
          return send(200, { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "method not found" } });
      }
      if (req.method === "POST" && bare.startsWith("/transactions")) return send(200, { hash: `${name}-tx`, ledger, successful: true });
      if (req.method === "POST") return send(200, { accepted: name });
      if (bare.endsWith("/health")) {
        // The sponsor's /health, which /stats reads for the account whose history it pages.
        return send(200, { sponsorPublicKey: sponsorKey.publicKey(), usdcIssuer: ISSUER, usdcCode: "USDC" });
      }
      if (bare === "/ledgers") {
        // Like Ankr's Horizon: the links name the bare origin over http, without the path prefix.
        return send(200, {
          _links: { next: { href: `http://127.0.0.1:${p.port}/ledgers?cursor=${ledger}&limit=1&order=desc` }, self: { href: "" }, prev: { href: "" } },
          _embedded: { records: [{ id: `${name}-ledger`, sequence: ledger, paging_token: String(ledger), closed_at: new Date().toISOString() }] },
        });
      }
      const txRead = /^\/transactions\/([0-9a-f]{64})$/.exec(bare);
      if (txRead) return p.landed.has(txRead[1]) ? send(200, { id: txRead[1], hash: txRead[1], ledger, successful: true }) : notFound();
      const spent = /^\/accounts\/(G[A-Z2-7]{55})\/transactions$/.exec(bare);
      if (spent) {
        const records = [...p.used].map(([sequence, hash]) => ({ hash, source_account: spent[1], source_account_sequence: sequence, successful: true }));
        return send(200, { _embedded: { records } });
      }
      const ops = /^\/accounts\/(G[A-Z2-7]{55})\/operations$/.exec(bare);
      if (ops) {
        const later = route.includes("cursor=");
        const records = later
          ? opRecords(3, "create_account")
          : [...opRecords(150, "create_account"), ...opRecords(50, "create_claimable_balance", { asset: `USDC:${ISSUER}`, amount: "1.0000000" })];
        const host = p.nextLinkHost ?? `127.0.0.1:${p.port}`;
        return send(200, {
          _links: { next: { href: `http://${host}/accounts/${ops[1]}/operations?cursor=${later ? 2 : 1}&limit=200&order=desc` } },
          _embedded: { records },
        });
      }
      const acct = /^\/accounts\/(G[A-Z2-7]{55})$/.exec(bare);
      if (acct) {
        return send(200, {
          id: acct[1],
          account_id: acct[1],
          sequence: String(ledger),
          subentry_count: 1,
          thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 },
          flags: { auth_required: false, auth_revocable: false, auth_immutable: false, auth_clawback_enabled: false },
          signers: [],
          data: {},
          balances: [
            { asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: "12.5000000" },
            { asset_type: "native", balance: "3.0000000" },
          ],
          name,
        });
      }
      if (bare === "/claimable_balances") {
        // A list of what is there now (state, not history), with Ankr's kind of next link.
        return send(200, {
          _links: { next: { href: `http://127.0.0.1:${p.port}/claimable_balances?claimant=${CLAIMANT}&cursor=${ledger}&limit=1&order=asc` }, self: { href: "" }, prev: { href: "" } },
          _embedded: { records: [{ id: `${name}-balance`, paging_token: String(ledger), asset: `USDC:${ISSUER}`, amount: "5.0000000", claimants: [] }] },
        });
      }
      if (bare.startsWith("/claimable_balances/")) {
        return send(200, {
          id: decodeURIComponent(bare.slice("/claimable_balances/".length)),
          asset: `USDC:${ISSUER}`,
          amount: "5.0000000",
          claimants: [{ destination: CLAIMANT, predicate: { unconditional: true } }],
        });
      }
      if (bare === "/paths/strict-send") {
        return send(200, {
          _embedded: {
            records: [
              {
                source_asset_type: "native",
                source_amount: "10.0000000",
                destination_asset_type: "credit_alphanum4",
                destination_asset_code: "USDC",
                destination_asset_issuer: ISSUER,
                destination_amount: name === "secondary" ? "1.2345678" : "1.0000000",
                path: [],
              },
            ],
          },
        });
      }
      return send(200, { network_passphrase: name });
    });
  });
  server.on("connection", (s: Socket) => {
    sockets.add(s);
    s.on("close", () => sockets.delete(s));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  p.port = (server.address() as AddressInfo).port;
  p.url = `http://127.0.0.1:${p.port}`;
  p.count = (prefix) => p.hits.filter((h) => h.startsWith(prefix)).length;
  p.close = () =>
    new Promise<void>((resolve) => {
      for (const s of sockets) s.destroy();
      server.close(() => resolve());
    });
  return p;
}

/** A loopback url nothing listens on: the primary taken away entirely. */
async function closedPort(): Promise<string> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${port}`;
}

const ALL: Provider[] = [];
let clock = 1_000_000;
const logs: string[] = [];
/** Forget every cooldown and registration; a fake clock, a short attempt timeout, a log to read. */
function fresh(): void {
  __resetFailoverForTests();
  __setFailoverForTests({ attemptTimeoutMs: 300, now: () => clock, log: (line) => logs.push(line) });
  for (const p of ALL) {
    p.mode = "ok";
    p.modes.clear();
    p.used.clear();
    p.hits.length = 0;
    p.landed.clear();
    p.nextLinkHost = null;
    p.viewXdr = null;
  }
  logs.length = 0;
}

async function thrown(run: () => Promise<unknown>): Promise<unknown> {
  try {
    await run();
    return undefined;
  } catch (e) {
    return e;
  }
}

const statusOf = (e: unknown) => (e as { response?: { status?: number } } | undefined)?.response?.status;
/** A Horizon SDK read the provider failed with a 503. The SDK keeps the BODY as `response`, so the status is only in the message. */
const horizonDown = (e: unknown) => e instanceof NetworkError && !(e instanceof NotFoundError) && e.message === "Service Unavailable";
const hostOf = (url: string) => new URL(url).host;

let seq = 1;
function tx(): Transaction {
  seq += 1;
  const t = new TransactionBuilder(new Account(sponsorKey.publicKey(), String(seq)), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "999999" }))
    .setTimeout(60)
    .build();
  t.sign(sponsorKey);
  return t;
}

/** The connect-src next.config.ts sends in production with exactly these Horizon/RPC variables set. */
const CSP_KEYS = [
  "NEXT_PUBLIC_HORIZON",
  "NEXT_PUBLIC_HORIZON_MAINNET",
  "NEXT_PUBLIC_SOROBAN_RPC",
  "NEXT_PUBLIC_SOROBAN_RPC_MAINNET",
  "NEXT_PUBLIC_HORIZON_FALLBACK",
  "NEXT_PUBLIC_HORIZON_FALLBACK_MAINNET",
  "NEXT_PUBLIC_SOROBAN_RPC_FALLBACK",
  "NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_MAINNET",
  "NODE_ENV",
];
async function connectSrc(set: Record<string, string> = {}): Promise<string[]> {
  const env = process.env as Record<string, string | undefined>;
  const saved = Object.fromEntries(CSP_KEYS.map((k) => [k, env[k]]));
  for (const k of CSP_KEYS) delete env[k];
  Object.assign(env, { NODE_ENV: "production", ...set });
  try {
    const entries = (await nextConfig.headers?.()) ?? [];
    const value = entries.find((e) => e.source === "/:path*")?.headers.find((h) => h.key.toLowerCase() === "content-security-policy")?.value ?? "";
    const directive = value
      .split(";")
      .map((d) => d.trim().split(/\s+/))
      .find((parts) => parts[0] === "connect-src");
    return directive ? directive.slice(1) : [];
  } finally {
    for (const k of CSP_KEYS) {
      if (saved[k] === undefined) delete env[k];
      else env[k] = saved[k];
    }
  }
}

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next" || entry.name.startsWith(".")) continue;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name) && !/\.(selftest|livetest)\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

async function main(): Promise<void> {
  console.log("============================================================");
  console.log(" SELF-TEST - failover to a second Horizon and RPC (web client)");
  console.log("============================================================");
  const primary = await provider("primary", 100);
  const secondary = await provider("secondary", 200);
  const third = await provider("third", 300);
  ALL.push(primary, secondary, third);
  const down = await closedPort();
  let downRpc = await closedPort();
  while (downRpc === down) downRpc = await closedPort();

  /* The app's testnet primaries as a deployment would set them, both taken away (nothing listens
     there), with the local secondary behind each: Horizon under Ankr's path, the RPC at the root.
     Set before lib/network.ts loads, the way a build inlines them. Mainnet stays unconfigured
     (MAINNET_CONFIGURED false), with its Horizon at the default and its RPC failover off. */
  const env = process.env as Record<string, string | undefined>;
  for (const k of Object.keys(env)) if (k.startsWith("NEXT_PUBLIC_")) delete env[k];
  env.NEXT_PUBLIC_HORIZON = down;
  env.NEXT_PUBLIC_HORIZON_FALLBACK = `${secondary.url}${PREFIX}`;
  env.NEXT_PUBLIC_SOROBAN_RPC = downRpc;
  env.NEXT_PUBLIC_SOROBAN_RPC_FALLBACK = secondary.url;
  env.NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_MAINNET = "none";
  env.NEXT_PUBLIC_SPONSOR_URL = `${secondary.url}/sponsor`;
  const network = await import("./network");
  const horizon = await import("./horizon");
  const { submitOrConfirm } = await import("./submit");
  const { checkDestination } = await import("./payout");
  const { ensureCanReceive } = await import("./receivable");
  const { quoteStrictSend } = await import("./swap");
  const { loadStats } = await import("./stats");
  const lumendrop = await import("./lumendrop");

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[1] the endpoint lists");
  fresh();
  ok(
    "each default primary has the researched second provider behind it",
    fallbacksFor("https://horizon-testnet.stellar.org")[0] === "https://rpc.ankr.com/http/stellar_testnet_horizon" &&
      fallbacksFor("https://horizon.stellar.org")[0] === "https://horizon.stellar.lobstr.co" &&
      fallbacksFor("https://soroban-testnet.stellar.org")[0] === "https://rpc.ankr.com/stellar_testnet_soroban" &&
      fallbacksFor("https://mainnet.sorobanrpc.com")[0] === "https://soroban-rpc.mainnet.stellar.gateway.fm",
  );
  ok(
    "the table covers exactly the four default primaries in lib/network.ts",
    Object.keys(DEFAULT_FALLBACKS).sort().join() ===
      ["https://horizon-testnet.stellar.org", "https://horizon.stellar.org", "https://soroban-testnet.stellar.org", "https://mainnet.sorobanrpc.com"].sort().join(),
  );
  ok("a primary set on purpose gets no public fallback behind it", fallbacksFor("https://rpc.example").length === 0 && fallbacksFor(primary.url).length === 0);
  ok('"none" turns failover off even behind a default primary', fallbacksFor("https://horizon-testnet.stellar.org", "none").length === 0 && fallbacksFor("https://horizon.stellar.org", " NONE ").length === 0);
  const listed = fallbacksFor("https://rpc.example", "https://a.example, https://b.example/path/");
  ok("a configured list is kept in order", listed.length === 2 && listed[0] === "https://a.example/" && listed[1] === "https://b.example/path/", listed.join(" "));
  logs.length = 0;
  const dropped = fallbacksFor("https://rpc.example", "http://evil.example/KEYINPATH, https://q.example/?key=1, http://127.0.0.1:9");
  ok("plain http off loopback and a query string are dropped; http on loopback is kept", dropped.length === 1 && dropped[0] === "http://127.0.0.1:9/", dropped.join(" "));
  ok("the log names the host of a dropped entry, never its path or query", logs.some((l) => l.includes("evil.example")) && !logs.some((l) => l.includes("KEYINPATH") || l.includes("key=1")));
  network.registerFailoverLists();
  ok(
    "lib/network.ts registers NEXT_PUBLIC_HORIZON_FALLBACK behind NEXT_PUBLIC_HORIZON",
    endpointsFor(network.testnetConfig().horizonUrl).join() === `${down}/,${secondary.url}${PREFIX}`,
    endpointsFor(network.testnetConfig().horizonUrl).join(),
  );
  ok("...and NEXT_PUBLIC_SOROBAN_RPC_FALLBACK behind NEXT_PUBLIC_SOROBAN_RPC", endpointsFor(network.testnetConfig().rpcUrl).join() === `${downRpc}/,${secondary.url}/`);
  ok(
    "...a mainnet Horizon left at its default gets the researched provider; the mainnet RPC set to \"none\" gets none",
    endpointsFor("https://horizon.stellar.org").join() === "https://horizon.stellar.org/,https://horizon.stellar.lobstr.co/" &&
      endpointsFor("https://mainnet.sorobanrpc.com").length === 1,
  );
  const netSrc = readFileSync(join(WEB_ROOT, "lib", "network.ts"), "utf8");
  ok(
    "lib/network.ts writes each fallback variable out in full (Next inlines only a literal process.env.NEXT_PUBLIC_ name)",
    ["NEXT_PUBLIC_HORIZON_FALLBACK", "NEXT_PUBLIC_SOROBAN_RPC_FALLBACK", "NEXT_PUBLIC_HORIZON_FALLBACK_MAINNET", "NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_MAINNET"].every((k) =>
      new RegExp(`process\\.env\\.${k}\\)`).test(netSrc),
    ) && /^registerFailoverLists\(\);$/m.test(netSrc),
  );
  const workerSrc = readFileSync(join(WEB_ROOT, "..", "sponsor", "src", "lib", "failover.ts"), "utf8");
  ok(
    "the Worker's failover module carries the same four pairs",
    Object.entries(DEFAULT_FALLBACKS).every(([p, [f]]) => new RegExp(`"${p.replace(/[.]/g, "\\.")}":\\s*\\["${f.replace(/[.]/g, "\\.")}"\\]`).test(workerSrc)),
  );
  ok("the constants are the documented ones", STICKY_MS === 60_000 && ATTEMPT_TIMEOUT_MS === 6_000 && READ_METHODS.has("simulateTransaction") && !READ_METHODS.has("sendTransaction"));

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[2] RPC reads with the primary taken away");
  fresh();
  registerEndpoints(down, [secondary.url]);
  ok("primary down (nothing listening): the read is answered by the secondary", (await failoverRpc(down).getNetwork()).passphrase === "secondary");
  ok("and the primary is now cooling down", coolingEndpoints().includes(hostOf(down)));
  ok("the log names the hosts involved", logs.some((l) => l.includes(hostOf(down)) && l.includes(hostOf(secondary.url))));

  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  const rpcA = failoverRpc(primary.url);
  primary.mode = "503";
  ok("primary answers 503: the read is answered by the secondary", (await rpcA.getNetwork()).passphrase === "secondary" && primary.count("rpc:") === 1 && secondary.count("rpc:") === 1);
  await rpcA.getHealth();
  ok("within the sticky period the next read skips the primary", primary.count("rpc:") === 1 && secondary.count("rpc:") === 2);
  clock += STICKY_MS - 1;
  await rpcA.getHealth();
  ok("one millisecond before it ends, still skipped", primary.count("rpc:") === 1 && secondary.count("rpc:") === 3);
  clock += 2;
  primary.mode = "ok";
  ok("after the sticky period the primary is tried first again, and answers", (await rpcA.getNetwork()).passphrase === "primary" && primary.count("rpc:") === 2 && secondary.count("rpc:") === 3);
  ok("an answer ends the primary's cooldown", !coolingEndpoints().includes(hostOf(primary.url)));

  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "429";
  ok("primary answers 429: the read moves on", (await failoverRpc(primary.url).getNetwork()).passphrase === "secondary");
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "reset";
  ok("primary resets the connection: the read moves on", (await failoverRpc(primary.url).getNetwork()).passphrase === "secondary");
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const t0 = Date.now();
  const slow = await failoverRpc(primary.url).getNetwork();
  const waited = Date.now() - t0;
  ok("primary never answers: the read moves on after the attempt timeout", slow.passphrase === "secondary" && waited >= 250 && waited < 3_000, `${waited} ms`);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "404";
  const e404 = await thrown(() => failoverRpc(primary.url).getNetwork());
  ok("a 404 is an answer: thrown as it is, nothing moves on, nothing cools down", statusOf(e404) === 404 && secondary.hits.length === 0 && coolingEndpoints().length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "rpc-error";
  const eRpc = await thrown(() => failoverRpc(primary.url).getNetwork());
  ok("a JSON-RPC error inside a 200 is an answer too", (eRpc as { code?: number } | undefined)?.code === -32602 && secondary.hits.length === 0 && coolingEndpoints().length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "503";
  const eAll = await thrown(() => failoverRpc(primary.url).getNetwork());
  ok("both down: one attempt at each, and the last failure is thrown", statusOf(eAll) === 503 && primary.hits.length === 1 && secondary.hits.length === 1);
  await thrown(() => failoverRpc(primary.url).getNetwork());
  ok("both cooling: exactly one attempt, at the one whose cooldown ends first", primary.hits.length === 2 && secondary.hits.length === 1);
  fresh();
  registerEndpoints(primary.url, []);
  primary.mode = "503";
  await thrown(() => failoverRpc(primary.url).getNetwork());
  ok("a list of one leaves the client as it was: one attempt, no secondary", primary.hits.length === 1 && secondary.hits.length === 0);

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[3] sends are never sent twice");
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const eSend = await thrown(() => failoverRpc(primary.url).sendTransaction(tx()));
  ok("sendTransaction answered 503: rethrown, not resent", statusOf(eSend) === 503 && secondary.count("rpc:sendTransaction") === 0);
  ok("but the primary cools down, so the reads that settle it go elsewhere", coolingEndpoints().includes(hostOf(primary.url)));
  ok("the log says it was not resent", logs.some((l) => l.includes("on a send, not resent")));
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("rpc:sendTransaction", "reset");
  const eReset = await thrown(() => failoverRpc(primary.url).sendTransaction(tx()));
  ok("sendTransaction whose connection drops (it may have reached the network): rethrown, not resent", eReset !== undefined && statusOf(eReset) === undefined && secondary.count("rpc:sendTransaction") === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("rpc:sendTransaction", "429");
  const sent429 = await failoverRpc(primary.url).sendTransaction(tx());
  ok(
    "sendTransaction answered 429 (refused before anything was done): moves on once, and the secondary takes it",
    sent429.hash === HASH && primary.count("rpc:sendTransaction") === 1 && secondary.count("rpc:sendTransaction") === 1,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const relayRpc = failoverRpc(primary.url);
  await relayRpc.getNetwork();
  await relayRpc.sendTransaction(tx());
  ok("after a read found the primary down, the send goes straight to the secondary", primary.hits.length === 1 && secondary.count("rpc:sendTransaction") === 1);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("POST /transactions", "504");
  const eSubmit = await thrown(() => failoverHorizon(primary.url).submitTransaction(tx()));
  ok("Horizon submit answered 504: rethrown as it is, not resent", statusOf(eSubmit) === 504 && secondary.hits.length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("POST /transactions", "429");
  const submitted = (await failoverHorizon(primary.url).submitTransaction(tx())) as unknown as { hash?: string };
  ok("Horizon submit answered 429: sent once more, to the secondary, which answers", submitted.hash === "secondary-tx" && primary.hits.length === 1 && secondary.hits.length === 1);
  fresh();
  registerEndpoints(primary.url, [`${secondary.url}${PREFIX}`]);
  primary.mode = "503";
  const settled = tx();
  secondary.landed.add(settled.hash().toString("hex"));
  let fakeNow = 0;
  const confirmed = await submitOrConfirm(failoverHorizon(primary.url), settled, { horizonUrl: primary.url }, { sleep: async () => {}, now: () => (fakeNow += 1_000) });
  ok(
    "lib/submit.ts submitOrConfirm with the primary answering 503: the send is not resent, the ledger reads go to the secondary and settle it",
    confirmed.confirmedBy === "ledger" &&
      primary.count("POST ") === 1 &&
      secondary.count("POST ") === 0 &&
      secondary.count(`GET ${PREFIX}/transactions/${settled.hash().toString("hex")}`) >= 1,
    `${confirmed.confirmedBy} | ${primary.hits.join(",")} | ${secondary.hits.join(",")}`,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const form = { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: "tx=AAAA" };
  const raw503 = await failoverFetch(`${primary.url}/transactions`, form);
  ok("failoverFetch: a Horizon POST /transactions answered 503 comes back as it is, not resent", raw503.status === 503 && secondary.hits.length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "reset";
  const eAsync = await thrown(() => failoverFetch(`${primary.url}/transactions_async`, form));
  ok("failoverFetch: a POST /transactions_async whose connection drops is rethrown, not resent", eAsync !== undefined && secondary.hits.length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const rpcBody = (method: string) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }) });
  const send503 = await failoverFetch(primary.url, rpcBody("sendTransaction"));
  ok("failoverFetch: a sendTransaction POST answered 503 comes back as it is, not resent", send503.status === 503 && secondary.hits.length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "429";
  const send429 = await failoverFetch(primary.url, rpcBody("sendTransaction"));
  ok("failoverFetch: a sendTransaction POST answered 429 moves on once", send429.status === 200 && secondary.count("rpc:sendTransaction") === 1);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const unknownPost = await failoverFetch(`${primary.url}/anything`, { method: "POST", body: JSON.stringify({ any: "thing" }) });
  ok("failoverFetch: a POST not known to be a read is treated as a send (503 back as it is, not resent)", unknownPost.status === 503 && secondary.hits.length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const mixed = await failoverFetch(primary.url, {
    method: "POST",
    body: JSON.stringify([
      { jsonrpc: "2.0", id: 1, method: "getHealth" },
      { jsonrpc: "2.0", id: 2, method: "sendTransaction" },
    ]),
  });
  ok("failoverFetch: a JSON-RPC batch with one send in it is a send", mixed.status === 503 && secondary.hits.length === 0);

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[4] Horizon reads with the primary taken away");
  fresh();
  registerEndpoints(down, [`${secondary.url}${PREFIX}`]);
  const hz = failoverHorizon(down);
  const page = await hz.ledgers().order("desc").limit(1).call();
  ok("primary down: /ledgers is answered by a path-prefixed secondary", page.records[0]?.sequence === 200 && secondary.hits[0] === `GET ${PREFIX}/ledgers?order=desc&limit=1`, secondary.hits[0]);
  const eOlder = await thrown(() => page.next());
  ok(
    "...but older ledgers, read from a cursor, are history: asked of the primary alone, never of the secondary",
    eOlder !== undefined && secondary.hits.length === 1,
    String((eOlder as Error | undefined)?.message),
  );
  fresh();
  registerEndpoints(down, [`${secondary.url}${PREFIX}`]);
  const held = await failoverHorizon(down).claimableBalances().claimant(CLAIMANT).limit(1).call();
  await held.next();
  ok(
    "a list of what is there now is paged through the secondary: the next page follows a link that names its bare origin over http (Ankr's), under the prefix",
    held.records[0]?.id === "secondary-balance" && (secondary.hits[1] ?? "").startsWith(`GET ${PREFIX}/claimable_balances?claimant=${CLAIMANT}&cursor=200`),
    secondary.hits[1],
  );
  ok("the log names hosts, never the provider's path", logs.length > 0 && !logs.some((l) => l.includes(PREFIX)));
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "404";
  const eAccount = await thrown(() => failoverHorizon(primary.url).loadAccount(sponsorKey.publicKey()));
  ok("an account Horizon does not know is an answer (NotFoundError), not a failover", eAccount instanceof NotFoundError && secondary.hits.length === 0);

  console.log("\n[4b] a second provider says what is there, never what is not");
  const known = sponsorKey.publicKey();
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "404";
  const eNotHere = await thrown(() => failoverHorizon(primary.url).loadAccount(known));
  ok(
    "primary 503, secondary 404: the primary's failure comes back, never a NotFoundError on the secondary's word",
    horizonDown(eNotHere) && primary.hits.length === 1 && secondary.hits.length === 1,
    String((eNotHere as Error | undefined)?.message),
  );
  ok("...and the secondary is not cooling down for it (it answered)", coolingEndpoints().length === 1 && logs.some((l) => /HTTP 404 from a second provider is not an answer/.test(l)), coolingEndpoints().join(","));
  primary.mode = "ok";
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const viaLastResort = await failoverHorizon(primary.url).loadAccount(known);
  ok(
    "the primary cooling down, the secondary answering 404: the primary is asked after all, and its answer is the answer",
    viaLastResort.sequenceNumber() === String(primary.ledger) && secondary.hits.length === 1 && primary.hits.length === 1,
    `sequence ${viaLastResort.sequenceNumber()} | secondary ${secondary.hits.length}, primary ${primary.hits.length}`,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  await thrown(() => failoverHorizon(primary.url).feeStats());
  primary.mode = "404";
  secondary.mode = "410";
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const eGone = await thrown(() => failoverHorizon(primary.url).loadAccount(known));
  ok(
    "...a 410 the same way, and a 404 from the PRIMARY is the answer (NotFoundError)",
    eGone instanceof NotFoundError && secondary.hits.length === 1 && primary.hits.length === 1,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "404";
  const rawNotHere = await failoverFetch(`${primary.url}/claimable_balances/00000000${"cd".repeat(32)}`);
  ok("failoverFetch: primary 503, secondary 404 comes back as the primary's 503, never as 404", rawNotHere.status === 503 && secondary.hits.length === 1);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "403";
  const refused = await failoverFetch(`${primary.url}/accounts/${CLAIMANT}`);
  ok(
    "a second provider that asks for a key (403) is not answering: the primary's failure comes back and the secondary cools down",
    refused.status === 503 && coolingEndpoints().length === 2,
    `${refused.status} | ${coolingEndpoints().length} cooling`,
  );

  console.log("\n[4c] a list of history comes from the primary alone");
  const HISTORY: [string, boolean][] = [
    ["/accounts/GA/operations?limit=200&order=desc", true],
    ["/accounts/GA/effects", true],
    ["/accounts/GA/payments?cursor=now", true],
    ["/accounts/GA/transactions", true],
    ["/accounts/GA/trades", true],
    ["/claimable_balances/00/operations", true],
    ["/liquidity_pools/ab/trades", true],
    ["/offers/7/trades", true],
    ["/operations?order=desc", true],
    ["/trades?base_asset_type=native", true],
    ["/trade_aggregations?resolution=60000", true],
    ["/ledgers", true],
    ["/ledgers?order=asc", true],
    ["/ledgers?cursor=9&order=desc&limit=1", true],
    ["/ledgers?order=desc&limit=1", false],
    ["/ledgers/123", false],
    ["/ledgers/123/transactions", false],
    ["/transactions/" + HASH, false],
    ["/transactions/" + HASH + "/operations", false],
    ["/operations/77/effects", false],
    ["/accounts/GA", false],
    ["/accounts/GA/offers", false],
    ["/claimable_balances?claimant=GA", false],
    ["/claimable_balances/00", false],
    ["/paths/strict-send?source_amount=1", false],
    ["/fee_stats", false],
    ["", false],
    ["/", false],
  ];
  const wrong = HISTORY.filter(([suffix, want]) => isHistoryList(suffix) !== want).map(([suffix]) => suffix || "(root)");
  ok(`isHistoryList: ${HISTORY.length} paths, an account's past and the network-wide lists yes, one record and what is there now no`, wrong.length === 0, wrong.join(", "));
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const eHistory = await thrown(() => failoverHorizon(primary.url).operations().forAccount(known).limit(200).order("desc").call());
  const rawHistory = await failoverFetch(`${primary.url}/accounts/${known}/operations?limit=200&order=desc`);
  ok(
    "the primary failing: an account's operations are not read from the secondary (the SDK call fails, the raw read is the primary's 503)",
    horizonDown(eHistory) && rawHistory.status === 503 && secondary.hits.length === 0 && primary.hits.length === 2,
    `${(eHistory as Error | undefined)?.message} ${rawHistory.status} | secondary ${secondary.hits.length}`,
  );
  primary.mode = "ok";
  primary.hits.length = 0;
  const whileCooling = await failoverFetch(`${primary.url}/accounts/${known}/operations?limit=200&order=desc`);
  ok(
    "...and it is asked of the primary even while the primary is cooling down",
    whileCooling.status === 200 && primary.hits.length === 1 && secondary.hits.length === 0 && coolingEndpoints().length === 0,
  );
  fresh();
  __setFailoverForTests({ primaryOnlyTimeoutMs: 150 });
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const tH = Date.now();
  const eHistoryHang = await thrown(() => failoverFetch(`${primary.url}/accounts/${known}/effects`));
  ok(
    "...within its own bound: a primary that never answers ends the read in FailoverTimeoutError",
    (eHistoryHang as Error | undefined)?.name === "FailoverTimeoutError" && Date.now() - tH < 2_000 && secondary.hits.length === 0,
    `${Date.now() - tH} ms`,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  third.mode = "503";
  const client = failoverHorizon(primary.url).httpClient as unknown as { get(url: string): Promise<unknown> };
  const eOther = await thrown(() => client.get(`${third.url}/friendbot?addr=x`));
  ok("a request to another host through the same client (a friendbot) passes through untouched", statusOf(eOther) === 503 && third.hits.length === 1 && secondary.hits.length === 0);

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[5] fetch with failover (the app's raw reads)");
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const got = await failoverFetch(`${primary.url}/accounts/${CLAIMANT}`);
  ok("a GET under the primary is answered by the secondary", got.status === 200 && ((await got.json()) as { name?: string }).name === "secondary" && secondary.hits[0] === `GET /accounts/${CLAIMANT}`);
  third.mode = "503";
  const other = await failoverFetch(`${third.url}/anything`);
  ok("a url under no primary goes straight through, once, 503 and all", other.status === 503 && third.hits.length === 1 && secondary.hits.length === 1);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const health = await failoverFetch(primary.url, rpcBody("getHealth"));
  ok("a JSON-RPC read POST moves on", health.status === 200 && secondary.count("rpc:getHealth") === 1);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "502";
  const lastOne = await failoverFetch(`${primary.url}/fee_stats`);
  ok("when no endpoint answers a read, the primary's own failure comes back as it is (the caller's own handling)", lastOne.status === 503 && primary.hits.length === 1 && secondary.hits.length === 1);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const aborted = new AbortController();
  aborted.abort();
  const eAbort = await thrown(() => failoverFetch(`${primary.url}/fee_stats`, { signal: aborted.signal }));
  ok("the caller's own abort is rethrown, moves nothing, cools nothing", eAbort !== undefined && secondary.hits.length === 0 && coolingEndpoints().length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const bytes = await failoverFetch(primary.url, { method: "POST", body: new TextEncoder().encode('{"method":"getHealth"}') });
  ok("a body that cannot be sent twice gets one attempt", bytes.status === 503 && secondary.hits.length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const asRequest = await failoverFetch(new Request(`${primary.url}/fee_stats`));
  ok("a Request object gets one attempt", asRequest.status === 503 && primary.hits.length === 1 && secondary.hits.length === 0);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const t1 = Date.now();
  const late = await failoverFetch(`${primary.url}/fee_stats`);
  ok("a GET the primary never answers moves on after the attempt timeout", late.status === 200 && Date.now() - t1 < 3_000 && secondary.hits.length === 1);
  fresh();
  __setFailoverForTests({ attemptTimeoutMs: 2_000 });
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const t2 = Date.now();
  const quick = await failoverFetch(`${primary.url}/fee_stats`, undefined, { attemptTimeoutMs: 100 });
  const quickMs = Date.now() - t2;
  ok("a caller's own attemptTimeoutMs bounds each attempt: 100 ms moves on long before the module's 2 s", quick.status === 200 && quickMs < 1_000 && secondary.hits.length === 1, `${quickMs} ms`);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  secondary.mode = "hang";
  const t3 = Date.now();
  const eBound = await thrown(() => failoverFetch(`${primary.url}/fee_stats`, undefined, { attemptTimeoutMs: 150 }));
  const boundMs = Date.now() - t3;
  ok(
    "...and the last attempt too: both never answer, FailoverTimeoutError after one bound each",
    (eBound as Error | undefined)?.name === "FailoverTimeoutError" && boundMs >= 250 && boundMs < 2_000 && primary.hits.length === 1 && secondary.hits.length === 1,
    `${boundMs} ms`,
  );
  fresh();
  third.mode = "hang";
  const t4 = Date.now();
  const eSingle = await thrown(() => failoverFetch(`${third.url}/anything`, undefined, { attemptTimeoutMs: 150 }));
  ok("...and a url under no primary gets the same bound on its one attempt", (eSingle as Error | undefined)?.name === "FailoverTimeoutError" && Date.now() - t4 < 1_500 && third.hits.length === 1);

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[5b] cooldowns, the last resort, a body that stalls, the primary alone");
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "429";
  await failoverFetch(`${primary.url}/fee_stats`);
  primary.mode = "ok";
  primary.hits.length = 0;
  clock += RATE_LIMIT_COOL_MS - 1;
  await failoverFetch(`${primary.url}/fee_stats`);
  const stillSkipped = primary.hits.length === 0;
  clock += 2;
  await failoverFetch(`${primary.url}/fee_stats`);
  ok(
    `a 429 cools the primary for ${RATE_LIMIT_COOL_MS / 1000} s, not ${STICKY_MS / 1000}: it is up, it only said "slow down"`,
    RATE_LIMIT_COOL_MS < STICKY_MS && stillSkipped && primary.hits.length === 1 && logs.some((l) => /HTTP 429; trying .*skipped for 10 s/.test(l)),
    logs[0],
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  await failoverFetch(`${primary.url}/fee_stats`);
  primary.mode = "ok";
  secondary.mode = "503";
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const lastResort = await failoverFetch(`${primary.url}/accounts/${CLAIMANT}`);
  ok(
    "the primary cooling down and the secondary failing: a read asks the primary once before giving up, and is answered",
    lastResort.status === 200 && ((await lastResort.json()) as { name?: string }).name === "primary" && secondary.hits.length === 1 && primary.hits.length === 1,
  );
  ok("...which ends the primary's cooldown (it answered) and starts the secondary's", coolingEndpoints().length === 1);
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "503";
  await failoverFetch(`${primary.url}/fee_stats`);
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const outage = await failoverFetch(`${primary.url}/fee_stats`);
  ok(
    "every endpoint cooling down and still failing: one attempt, an outage of everything never doubles the calls",
    outage.status === 503 && primary.hits.length + secondary.hits.length === 1,
    `${primary.hits.length} + ${secondary.hits.length}`,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  await failoverFetch(`${primary.url}/fee_stats`);
  primary.hits.length = 0;
  secondary.hits.length = 0;
  primary.modes.set("POST /transactions", "ok");
  const sendWhileCooling = await failoverFetch(`${primary.url}/transactions`, { method: "POST", body: "tx=AAAA" });
  ok(
    "a SEND has no last resort: with the primary cooling down it goes to the secondary, once",
    sendWhileCooling.status === 200 && secondary.hits.length === 1 && primary.hits.length === 0,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "stall";
  const tS = Date.now();
  const pastStall = await failoverFetch(`${primary.url}/accounts/${CLAIMANT}`);
  ok(
    "a primary that sends its headers and then stalls on the body is read past like one that never answered",
    pastStall.status === 200 && ((await pastStall.json()) as { name?: string }).name === "secondary" && Date.now() - tS < 3_000 && coolingEndpoints().length === 1,
    `${Date.now() - tS} ms`,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "stall";
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 80);
  const tA = Date.now();
  const eStalled = await thrown(() => failoverFetch(`${primary.url}/accounts/${CLAIMANT}`, { signal: stop.signal }));
  ok(
    "the caller's abort still reaches a body that stalls: rethrown at once, the secondary not asked, nothing cooling",
    eStalled !== undefined && Date.now() - tA < 250 && secondary.hits.length === 0 && coolingEndpoints().length === 0,
    `${Date.now() - tA} ms`,
  );
  fresh();
  third.mode = "stall";
  const tB = Date.now();
  const eBody = await thrown(() => failoverFetch(`${third.url}/anything`, undefined, { attemptTimeoutMs: 150 }));
  ok(
    "a caller's attemptTimeoutMs covers the body too: a stalled one ends in FailoverTimeoutError",
    (eBody as Error | undefined)?.name === "FailoverTimeoutError" && Date.now() - tB < 1_500,
    `${Date.now() - tB} ms`,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  const whole = await failoverFetch(`${primary.url}/accounts/${CLAIMANT}`);
  ok(
    "an answer read inside the attempt keeps its status, its content type and its url, and reads as JSON once",
    whole.status === 200 && (whole.headers.get("content-type") ?? "").includes("application/json") && whole.url === `${primary.url}/accounts/${CLAIMANT}` && ((await whole.json()) as { name?: string }).name === "primary",
    whole.url,
  );
  fresh();
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const alone = await failoverFetch(`${primary.url}/accounts/${CLAIMANT}`, undefined, { primaryOnly: true });
  const aloneAgain = await failoverFetch(`${primary.url}/accounts/${CLAIMANT}`, undefined, { primaryOnly: true });
  ok(
    "primaryOnly: the primary's 503 comes back, the secondary is never asked, and the primary is asked again while cooling down",
    alone.status === 503 && aloneAgain.status === 503 && primary.hits.length === 2 && secondary.hits.length === 0,
  );
  const eRpcAlone = await thrown(() => primaryRpc(primary.url).getHealth());
  const eHorizonAlone = await thrown(() => primaryHorizon(primary.url).loadAccount(CLAIMANT));
  ok(
    "primaryRpc and primaryHorizon: the same for the SDK's clients",
    statusOf(eRpcAlone) === 503 && horizonDown(eHorizonAlone) && secondary.hits.length === 0,
    `${statusOf(eRpcAlone)} ${(eHorizonAlone as Error | undefined)?.message}`,
  );
  fresh();
  __setFailoverForTests({ primaryOnlyTimeoutMs: 150 });
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const tP = Date.now();
  const eAloneHang = await thrown(() => primaryRpc(primary.url).getHealth());
  ok(
    `...bounded: PRIMARY_ONLY_TIMEOUT_MS is ${PRIMARY_ONLY_TIMEOUT_MS / 1000} s, and a primary that never answers ends the call there`,
    PRIMARY_ONLY_TIMEOUT_MS === 15_000 && eAloneHang !== undefined && Date.now() - tP < 2_000 && secondary.hits.length === 0,
    `${Date.now() - tP} ms`,
  );

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[6] the app's own readers, with the primaries in lib/network.ts taken away");
  const testnet = network.testnetConfig();
  fresh();
  network.registerFailoverLists();
  const account = Keypair.random().publicKey();
  const bal = await horizon.loadBalance(account);
  ok(
    "lib/horizon.ts loadBalance: the balance comes from the second Horizon, under its path",
    bal?.usd === "12.5000000" && secondary.count(`GET ${PREFIX}/accounts/${account}`) === 1,
    JSON.stringify(bal),
  );
  fresh();
  network.registerFailoverLists();
  const amount = await horizon.loadClaimableAmount("00000000" + "cd".repeat(32), testnet, { claimant: CLAIMANT });
  ok("lib/horizon.ts loadClaimableAmount: the claim amount is read through the secondary", amount.state === "amount" && amount.usd === "5.0000000", JSON.stringify(amount));
  fresh();
  registerEndpoints(primary.url, [`${secondary.url}${PREFIX}`]);
  primary.mode = "hang";
  const t5 = Date.now();
  const pastHang = await horizon.loadClaimableAmount("00000000" + "cd".repeat(32), { id: "testnet", horizonUrl: primary.url }, { claimant: CLAIMANT });
  ok(
    "...a primary that never answers is read past inside the reader's own 10 s timeout",
    pastHang.state === "amount" && Date.now() - t5 < 3_000 && secondary.hits.length === 1,
    `${Date.now() - t5} ms`,
  );
  fresh();
  registerEndpoints(primary.url, [`${secondary.url}${PREFIX}`]);
  primary.mode = "hang";
  const ownTimeout = await horizon.loadClaimableAmount("00000000" + "cd".repeat(32), { id: "testnet", horizonUrl: primary.url }, { claimant: CLAIMANT, timeoutMs: 100 });
  ok(
    "...and its own shorter timeout is the caller's abort: unknown, the secondary not asked, nothing cooling",
    ownTimeout.state === "unknown" && secondary.hits.length === 0 && coolingEndpoints().length === 0,
  );
  fresh();
  network.registerFailoverLists();
  const hash = "ef".repeat(32);
  secondary.landed.add(hash);
  const outcome = await horizon.loadSubmitOutcome({ hashes: [hash], source: sponsorKey.publicKey(), sequence: "5", maxTime: 0 }, testnet);
  ok("lib/horizon.ts loadSubmitOutcome: a lost send is settled through the secondary", outcome === "landed" && secondary.count(`GET ${PREFIX}/transactions/${hash}`) === 1, outcome);
  fresh();
  network.registerFailoverLists();
  const dest = await checkDestination(account, ISSUER);
  ok("lib/payout.ts checkDestination: the destination is looked up through the secondary", dest.exists && dest.canHoldDollars && !dest.memoRequired, JSON.stringify(dest));
  fresh();
  network.registerFailoverLists();
  const receivable = await ensureCanReceive(Keypair.random().publicKey(), async () => {
    throw new Error("no key is needed for an account that can already hold dollars");
  });
  ok("lib/receivable.ts ensureCanReceive: the account is read through the secondary (ready, no key asked for)", receivable.state === "ready", JSON.stringify(receivable));
  fresh();
  network.registerFailoverLists();
  const quote = await quoteStrictSend(testnet, "10");
  ok("lib/swap.ts quoteStrictSend: the price comes from the secondary", quote?.destAmount === "1.2345678" && secondary.count(`GET ${PREFIX}/paths/strict-send?`) === 1, quote?.destAmount);
  fresh();
  network.registerFailoverLists();
  const stats = await loadStats();
  ok(
    "lib/stats.ts: the sponsor's history is the primary's alone, so with the primary away the page has no numbers (null), never a second provider's shorter list",
    stats.practice === null && secondary.hits.filter((h) => h.includes("/operations")).length === 0,
    JSON.stringify(stats.practice),
  );
  fresh();
  network.registerFailoverLists();
  const landed = await lumendrop.v2DepositLanded("ab".repeat(32), "", { net: testnet });
  ok(
    "lib/lumendrop.ts v2DepositLanded: 'nothing moved' is the primary's to say, so with the primary away an empty view on the second RPC is unknown",
    landed === "unknown" && secondary.count("rpc:simulateTransaction") === 1,
    String(landed),
  );
  fresh();
  network.registerFailoverLists();
  secondary.viewXdr = xdr.ScVal.scvU32(7).toXDR("base64");
  const there = await lumendrop.v2DepositLanded("ab".repeat(32), "", { net: testnet });
  ok("...and a deposit the second RPC does hold is there (true): a provider may say what is there", there === true && secondary.count("rpc:simulateTransaction") === 1, String(there));
  fresh();
  network.registerFailoverLists();
  const noSender = await lumendrop.v2SenderOf("ab".repeat(32), { net: testnet });
  ok(
    "lib/lumendrop.ts v2SenderOf: with the primary away an empty view on the second RPC is unknown, never 'nothing can come back' (an account is closed on that word)",
    noSender === "unknown",
    String(noSender),
  );
  fresh();
  network.registerFailoverLists();
  secondary.viewXdr = nativeToScVal({ sender: new Address(sponsorKey.publicKey()), amount: 10_000_000n, expiry: 1_800_000_000, claimed: false }).toXDR("base64");
  const namedSender = await lumendrop.v2SenderOf("ab".repeat(32), { net: testnet });
  ok("...and an entry the second RPC does hold names its sender", namedSender === sponsorKey.publicKey(), String(namedSender));
  const dropView = (claimed: boolean) => nativeToScVal({ sender: new Address(sponsorKey.publicKey()), amount: 10_000_000n, expiry: 1_800_000_000, claimed }).toXDR("base64");
  const poolView = (remaining: bigint) =>
    nativeToScVal({ sender: new Address(sponsorKey.publicKey()), amount_per: 5_000_000n, remaining, slots: 2, claimed: remaining > 0n ? 0 : 2, expiry: 1_800_000_000 }).toXDR("base64");
  fresh();
  network.registerFailoverLists();
  secondary.viewXdr = dropView(true);
  const spentAway = await lumendrop.v2SenderOf("ab".repeat(32), { net: testnet });
  ok(
    "...a spent entry (claimed, taken back or returned) on the second RPC is unknown with the primary away: 'nothing can come back' is the primary's to say",
    spentAway === "unknown",
    String(spentAway),
  );
  const ownNet = { ...testnet, rpcUrl: primary.url };
  const senderWithPrimary = async (view: string | null, group = false) => {
    fresh();
    registerEndpoints(primary.url, [`${secondary.url}${PREFIX}`]);
    primary.viewXdr = view;
    return lumendrop.v2SenderOf("ab".repeat(32), { net: ownNet, group });
  };
  const liveOwn = await senderWithPrimary(dropView(false));
  ok("...the primary's own live entry names its sender, and the second RPC is not asked", liveOwn === sponsorKey.publicKey() && secondary.hits.length === 0, String(liveOwn));
  const spentOwn = await senderWithPrimary(dropView(true));
  ok("...the primary's own spent entry means nothing can come back (null), so the account behind a settled link is not kept apart for good", spentOwn === null, String(spentOwn));
  const noneOwn = await senderWithPrimary(null);
  ok("...and no entry on any escrow, on the primary's word, is null", noneOwn === null && secondary.hits.length === 0, String(noneOwn));
  const poolLive = await senderWithPrimary(poolView(3n), true);
  const poolSpent = await senderWithPrimary(poolView(0n), true);
  ok(
    "...a group link names its sender while anything remains on it, dust included, and is null once nothing does",
    poolLive === sponsorKey.publicKey() && poolSpent === null,
    `${String(poolLive)} ${String(poolSpent)}`,
  );
  fresh();
  registerEndpoints(primary.url, [`${secondary.url}${PREFIX}`]);
  primary.viewXdr = nativeToScVal({ sender: "not an address", amount: 1n, expiry: 1, claimed: false }).toXDR("base64");
  const oddSender = await lumendrop.v2SenderOf("ab".repeat(32), { net: ownNet });
  ok("...an entry whose sender does not read as an address is unknown, never a guess", oddSender === "unknown", String(oddSender));
  fresh();
  registerEndpoints(primary.url, [`${secondary.url}${PREFIX}`]);
  primary.mode = "503";
  secondary.viewXdr = dropView(false);
  const liveSecond = await lumendrop.v2SenderOf("ab".repeat(32), { net: ownNet });
  ok("...with this primary down, the second RPC's live entry still names the sender (it keeps an account open, it closes none)", liveSecond === sponsorKey.publicKey(), String(liveSecond));
  fresh();
  network.registerFailoverLists();
  const gone = await horizon.loadClaimableAmount("00000000" + "cd".repeat(32), testnet, { claimant: CLAIMANT });
  secondary.modes.set("GET /claimable_balances", "404");
  const notGone = await horizon.loadClaimableAmount("00000000" + "cd".repeat(32), testnet, { claimant: CLAIMANT });
  ok(
    "lib/horizon.ts loadClaimableAmount: a second provider's 404 is never 'gone' (unknown instead); its record is the amount",
    gone.state === "amount" && notGone.state === "unknown",
    `${gone.state} ${notGone.state}`,
  );
  fresh();
  network.registerFailoverLists();
  const refusedPayment = { hashes: ["12".repeat(32)], source: sponsorKey.publicKey(), sequence: "5", maxTime: 1 };
  const lostNothing = await horizon.loadSubmitOutcome(refusedPayment, testnet);
  ok(
    "lib/horizon.ts loadSubmitOutcome: with the primary away a payment nobody has is unknown, never 'failed' on the second provider's account and clock",
    lostNothing === "unknown" && secondary.hits.every((h) => h.includes("/transactions/") || h.includes("/transactions?")),
    `${lostNothing} | ${secondary.hits.join(" ")}`,
  );
  secondary.used.set("5", "34".repeat(32));
  const overtaken = await horizon.loadSubmitOutcome(refusedPayment, testnet);
  ok("...unless the second provider shows which other transaction used its number: that is a record, and the payment is dead", overtaken === "failed", overtaken);
  const unsure = await thrown(() => horizon.holdDollarsAnywhere([sponsorKey.publicKey()]));
  ok("lib/horizon.ts holdDollarsAnywhere: with the primary away nobody says that an account about to lose its key is empty", unsure !== undefined && secondary.count(`GET ${PREFIX}/accounts/${sponsorKey.publicKey()} `) === 0, String(unsure));
  const plainList = await failoverFetch(`${testnet.horizonUrl}/accounts/${sponsorKey.publicKey()}/transactions?limit=200`).then((r) => r.status, () => "thrown");
  ok("...and every other caller of that list still has it from the primary alone (rule 8)", plainList !== 200, String(plainList));

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[7] connect-src allows the second providers, and nothing broader");
  fresh();
  ok(
    "connectSources: an endpoint under a path is that path and everything below it, never the host",
    JSON.stringify(connectSources(["https://rpc.ankr.com/stellar_testnet_soroban"])) ===
      JSON.stringify(["https://rpc.ankr.com/stellar_testnet_soroban", "https://rpc.ankr.com/stellar_testnet_soroban/"]),
  );
  ok(
    "connectSources: an endpoint at a host's root is its origin, once",
    JSON.stringify(connectSources(["https://horizon.stellar.lobstr.co/", "https://horizon.stellar.lobstr.co"])) === JSON.stringify(["https://horizon.stellar.lobstr.co"]),
  );
  ok("connectSources: nothing for http off loopback, a query string, or a value that is not a url", connectSources(["http://evil.example", "https://q.example/?key=1", "nonsense"]).length === 0);
  const odd = connectSources(["https://p.example/v1;script-src *", "https://p.example/a,b"]);
  ok(
    'connectSources: a path can never end the directive or the policy (";" and "," go in percent-encoded, a space already is)',
    odd.length === 4 && odd.every((s) => !/[;,\s]/.test(s)) && odd[0] === "https://p.example/v1%3Bscript-src%20*" && odd[2] === "https://p.example/a%2Cb",
    odd.join(" | "),
  );
  const oddPolicy = await connectSrc({ NEXT_PUBLIC_HORIZON_FALLBACK: "https://p.example/v1;script-src *" });
  ok(
    "...so a fallback variable with a \";\" in its path stays inside connect-src: the policy gains no directive and the sources after it are still there",
    oddPolicy.includes("https://p.example/v1%3Bscript-src") && !oddPolicy.includes("*") && oddPolicy.includes("https://horizon.stellar.lobstr.co"),
    oddPolicy.filter((s) => s.includes("p.example")).join(" | "),
  );
  registerEndpoints("https://horizon-testnet.stellar.org", ["https://rpc.ankr.com/http/stellar_testnet_horizon"]);
  const P = "https://horizon-testnet.stellar.org";
  ok(
    "linkOnPrimary: a link Ankr wrote (its bare origin over http) comes back under the primary",
    linkOnPrimary("http://rpc.ankr.com/accounts/GA/operations?cursor=9&limit=200&order=desc", P) === `${P}/accounts/GA/operations?cursor=9&limit=200&order=desc`,
  );
  ok(
    "linkOnPrimary: a link under the provider's own path comes back under the primary; one on the primary stays",
    linkOnPrimary("https://rpc.ankr.com/http/stellar_testnet_horizon/ledgers?cursor=3", P) === `${P}/ledgers?cursor=3` && linkOnPrimary(`${P}/ledgers?cursor=4`, P) === `${P}/ledgers?cursor=4`,
  );
  ok(
    "linkOnPrimary: a link to any other host or scheme is never followed",
    linkOnPrimary("http://169.254.169.254/latest/meta-data/", P) === null &&
      linkOnPrimary("https://evil.example/accounts", P) === null &&
      linkOnPrimary("file:///etc/passwd", P) === null &&
      linkOnPrimary("not a url", P) === null,
  );
  const SECOND = [
    "https://rpc.ankr.com/http/stellar_testnet_horizon",
    "https://rpc.ankr.com/http/stellar_testnet_horizon/",
    "https://rpc.ankr.com/stellar_testnet_soroban",
    "https://rpc.ankr.com/stellar_testnet_soroban/",
    "https://horizon.stellar.lobstr.co",
    "https://soroban-rpc.mainnet.stellar.gateway.fm",
  ];
  const shipped = await connectSrc();
  ok("production, default primaries: connect-src allows each second provider", SECOND.every((s) => shipped.includes(s)), shipped.join(" "));
  ok(
    "...rpc.ankr.com only on its two Stellar paths, never as a whole host",
    !shipped.includes("https://rpc.ankr.com") && !shipped.includes("https://rpc.ankr.com/") && shipped.filter((s) => s.includes("rpc.ankr.com")).every((s) => SECOND.includes(s)),
  );
  const custom = await connectSrc({ NEXT_PUBLIC_HORIZON_FALLBACK: "https://h2.example/base/", NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_MAINNET: "none" });
  ok(
    "the fallback variables move the policy with them: a chosen provider is allowed on its path, \"none\" allows nothing",
    custom.includes("https://h2.example/base") &&
      custom.includes("https://h2.example/base/") &&
      !custom.some((s) => s.includes("stellar_testnet_horizon")) &&
      !custom.includes("https://soroban-rpc.mainnet.stellar.gateway.fm") &&
      custom.includes("https://rpc.ankr.com/stellar_testnet_soroban") &&
      custom.includes("https://horizon.stellar.lobstr.co"),
    custom.join(" "),
  );
  const insecure = await connectSrc({ NEXT_PUBLIC_HORIZON_FALLBACK: "http://evil.example, https://ok.example" });
  ok("a fallback that is not https is never allowed", insecure.includes("https://ok.example") && !insecure.some((s) => s.includes("evil.example")), insecure.join(" "));
  const ownPrimary = await connectSrc({ NEXT_PUBLIC_HORIZON: "https://my-horizon.example" });
  ok(
    "a Horizon primary set on purpose brings no public fallback into the policy (the same rule lib/network.ts registers)",
    ownPrimary.includes("https://my-horizon.example") && !ownPrimary.some((s) => s.includes("stellar_testnet_horizon")),
  );

  /* ---------------------------------------------------------------------------------------- */
  console.log("\n[8] every Horizon and RPC client in the app goes through failover");
  const files = (["app", "lib", "components"] as const).flatMap((top) => walk(join(WEB_ROOT, top)));
  const rel = (f: string) => relative(WEB_ROOT, f).split(sep).join("/");
  const bareClients = files.filter((f) => rel(f) !== "lib/failover-clients.ts" && /new\s+(?:rpc|Horizon|SorobanRpc)\.Server\s*\(/.test(readFileSync(f, "utf8"))).map(rel);
  ok(`no bare new rpc.Server / new Horizon.Server in app/, lib/ or components/ (${files.length} files)`, bareClients.length === 0, bareClients.join(", "));
  const rawReads = files
    .filter((f) => /(?<![\w$.])fetch\(\s*`\$\{[^}`]*(?:horizon|rpcurl|soroban)[^}`]*\}/i.test(readFileSync(f, "utf8")))
    .map(rel);
  ok("no plain fetch of a Horizon or RPC url (every raw read is failoverFetch)", rawReads.length === 0, rawReads.join(", "));
  const src = (p: string) => readFileSync(join(WEB_ROOT, p), "utf8");
  const WIRED: [string, RegExp[]][] = [
    [
      "lib/horizon.ts",
      [
        /function server\(net: NetworkConfig = activeNetwork\(\)\): Horizon\.Server \{\s*return failoverHorizon\(net\.horizonUrl\);/,
        /fetchImpl = failoverFetch\b[\s\S]*fetchImpl = failoverFetch\b/,
        /failoverFetch\(input, init, \{ primaryOnly: true \}\)/,
        /fromPrimary\("\/ledgers\?order=desc&limit=1"\)[\s\S]*fromPrimary\(`\/accounts\//,
        /from === "primary" \? primaryHorizon\(net\.horizonUrl\) : server\(net\)/,
      ],
    ],
    ["lib/sponsor.ts", [/failoverHorizon\(HORIZON_URL\)[\s\S]*failoverHorizon\(HORIZON_URL\)/]],
    ["lib/claim.ts", [/failoverHorizon\(HORIZON_URL\)/]],
    ["lib/sweep.ts", [/failoverHorizon\(HORIZON_URL\)/]],
    ["lib/send.ts", [/failoverHorizon\(HORIZON_URL\)/]],
    ["lib/payout.ts", [/failoverFetch\(`\$\{HORIZON_URL\}\/accounts\//, /failoverHorizon\(HORIZON_URL\)/]],
    ["lib/swap.ts", [/opts\.fetchImpl \?\? failoverFetch[\s\S]*opts\.fetchImpl \?\? failoverFetch/, /failoverHorizon\(net\.horizonUrl\)/]],
    ["lib/receivable.ts", [/failoverFetch\(`\$\{net\.horizonUrl\}\/accounts\//]],
    ["lib/receive.ts", [/failoverFetch\(input, init\)/]],
    ["lib/stats.ts", [/await failoverFetch\(url,/, /linkOnPrimary\(next, HORIZON_URL\)/]],
    ["lib/lumendrop.ts", [/failoverRpc\(net\.rpcUrl\)/, /failoverHorizon\(net\.horizonUrl\)/, /await view\(primaryRpc\(net\.rpcUrl\)\)/]],
    ["app/spike/keys/SpikeHarness.tsx", [/failoverHorizon\(HORIZON\)/]],
    ["lib/base-landing-net.ts", [/fetch: \(\.\.\.a\) => failoverFetch\(\.\.\.a\),/, /rpc: \(net\) => failoverRpc\(net\.rpcUrl\),/]],
    ["lib/safety/read.ts", [/failoverFetch\([\s\S]*?\{ attemptTimeoutMs: CALL_TIMEOUT_MS \}[\s\S]*?failoverFetch\([\s\S]*?\{ attemptTimeoutMs: CALL_TIMEOUT_MS \}/]],
  ];
  const unwired = WIRED.filter(([p, res]) => !res.every((re) => re.test(src(p)))).map(([p]) => p);
  ok(`each module that reads Horizon or the RPC builds its client or fetch through lib/failover.ts or lib/failover-clients.ts (${WIRED.length} modules)`, unwired.length === 0, unwired.join(", "));
  const ext = readFileSync(join(WEB_ROOT, "..", "extension", "build.mjs"), "utf8");
  ok(
    'the browser extension builds with all four fallback variables "none" (its manifests allow exactly six hosts)',
    ["NEXT_PUBLIC_HORIZON_FALLBACK", "NEXT_PUBLIC_SOROBAN_RPC_FALLBACK", "NEXT_PUBLIC_HORIZON_FALLBACK_MAINNET", "NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_MAINNET"].every((k) =>
      new RegExp(`^\\s*${k}: "none",$`, "m").test(ext),
    ),
  );
  // The risk page's reader has to answer inside its own bound, so it may hold no fetch of its own at all:
  // every read it makes is failoverFetch under CALL_TIMEOUT_MS (the two calls pinned in WIRED above).
  const safetyRead = src("lib/safety/read.ts");
  ok("lib/safety/read.ts makes no fetch of its own and sets no timer of its own (AbortSignal.timeout)", !/(?<![\w$.])fetch\(/.test(safetyRead) && !/AbortSignal\.timeout/.test(safetyRead));
  ok("lib/safety/read.ts words a failover timeout as its own bound (FailoverTimeoutError in reasonOf)", /e instanceof FailoverTimeoutError[^\n]*no answer within/.test(safetyRead));

  for (const p of ALL) await p.close();
  console.log(`\n${failed === 0 ? "PASS" : "FAIL"} FAILOVER SELF-TEST ${passed}/${passed + failed}`);
  process.exit(failed > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
