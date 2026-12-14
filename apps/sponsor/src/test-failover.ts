/**
 * Failover to a second Horizon and Soroban RPC (lib/failover.ts), and to the endpoints behind Base's
 * own for the mint there, offline: the test that takes the primary away (SOW 3). Every provider is a local HTTP server on 127.0.0.1: a primary that is down
 * (a closed port), answers 503 or 429, resets the connection or never answers, and a secondary that
 * answers. It proves that reads succeed through the secondary, that the primary is skipped for the
 * sticky period and tried first again after it, that a send which may have reached the network is
 * never sent twice (payAndSubmit and submit keep it undecided), that a refused send moves on once,
 * and that the Worker's subrequest budget holds. Since the 2026-12-12 review it also proves what a
 * second provider may NOT do: its 404 or 410 is never an answer, a list of history is asked of the
 * primary alone, a caller can ask the primary alone, a 429 cools an endpoint for ten seconds, a read
 * with no answer asks a cooling primary once, and a body that stalls is read past like a hang.
 */
import http from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { readFileSync } from "node:fs";
import { Account, Keypair, NetworkError, Networks, NotFoundError, Operation, TransactionBuilder, type Transaction } from "@stellar/stellar-sdk";
import {
  ATTEMPT_TIMEOUT_MS,
  BASE_FALLBACKS,
  DEFAULT_FALLBACKS,
  FAILOVER_RESERVE,
  PRIMARY_ONLY_TIMEOUT_MS,
  RATE_LIMIT_COOL_MS,
  READ_METHODS,
  STICKY_MS,
  __resetFailoverForTests,
  __setFailoverForTests,
  coolingEndpoints,
  endpointsFor,
  failoverFetch,
  failoverHorizon,
  failoverRpc,
  fallbacksFor,
  isHistoryList,
  primaryHorizon,
  primaryRpc,
  registerEndpoints,
} from "./lib/failover.js";
import { defaultHorizon, defaultSorobanRpc, loadConfig, makeConfig } from "./lib/config.js";
import { horizon, isSubmitUnconfirmed, submit } from "./lib/stellar.js";
import { payAndSubmit } from "./lib/soroban-relay.js";
import { signerFromSecret } from "./lib/signer.js";
import { subrequestsUsed, withSubrequestMeter } from "./lib/subrequests.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass += 1;
  else fail += 1;
}

/* ---------------------------------------------------------------- local providers ----------- */

type Mode = "ok" | "503" | "502" | "504" | "429" | "404" | "410" | "403" | "reset" | "hang" | "stall" | "rpc-error";
const PREFIX = "/http/stellar_testnet_horizon"; // a path-prefixed provider, the way Ankr serves Horizon

interface Provider {
  name: string;
  /** This provider's ledger number, which is also the sequence of every account it serves. */
  ledger: number;
  url: string;
  port: number;
  mode: Mode;
  /** One mode for one JSON-RPC method ("rpc:sendTransaction") or one route ("POST /transactions"). */
  modes: Map<string, Mode>;
  hits: string[];
  count(prefix: string): number;
  close(): Promise<void>;
}

const HASH = "ab".repeat(32);
const sponsor = Keypair.random();

async function provider(name: string, ledger: number): Promise<Provider> {
  const sockets = new Set<Socket>();
  const p = { name, ledger, url: "", port: 0, mode: "ok" as Mode, modes: new Map<string, Mode>(), hits: [] as string[] } as Provider;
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
      const key = rpcMethod ? `rpc:${rpcMethod}` : `${req.method} ${path}`;
      p.hits.push(key);
      const mode = p.modes.get(rpcMethod ? `rpc:${rpcMethod}` : `${req.method} ${route.split("?")[0]}`) ?? p.mode;
      const send = (status: number, payload: unknown) => {
        res.writeHead(status, { "content-type": typeof payload === "string" ? "text/plain" : "application/json" });
        res.end(typeof payload === "string" ? payload : JSON.stringify(payload));
      };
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
      if (mode === "404") return send(404, { type: "https://stellar.org/horizon-errors/not_found", title: "Resource Missing", status: 404 });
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
        case "":
          break;
        default:
          return send(200, { jsonrpc: "2.0", id: 1, error: { code: -32601, message: "method not found" } });
      }
      if (req.method === "POST" && route.startsWith("/transactions")) return send(200, { hash: `${name}-tx`, ledger, successful: true });
      if (req.method === "GET" && route.startsWith("/ledgers")) {
        // Like Ankr's Horizon: the links name the bare origin over http, without the path prefix.
        return send(200, {
          _links: { next: { href: `http://127.0.0.1:${p.port}/ledgers?cursor=${ledger}&limit=1&order=desc` }, self: { href: "" }, prev: { href: "" } },
          _embedded: { records: [{ id: `${name}-ledger`, sequence: ledger, paging_token: String(ledger) }] },
        });
      }
      if (req.method === "GET" && /^\/accounts\/[^/]+\/operations$/.test(route.split("?")[0])) {
        return send(200, { _links: { next: { href: "" }, self: { href: "" }, prev: { href: "" } }, _embedded: { records: [{ id: `${name}-op`, paging_token: "1", type: "create_account" }] } });
      }
      if (req.method === "GET" && route.split("?")[0] === "/claimable_balances") {
        // A list of what is there now (state, not history), with Ankr's kind of next link.
        return send(200, {
          _links: { next: { href: `http://127.0.0.1:${p.port}/claimable_balances?claimant=${sponsor.publicKey()}&cursor=${ledger}&limit=1&order=asc` }, self: { href: "" }, prev: { href: "" } },
          _embedded: { records: [{ id: `${name}-balance`, paging_token: String(ledger), asset: "native", amount: "5.0000000", claimants: [] }] },
        });
      }
      if (req.method === "GET" && route.startsWith("/accounts/")) {
        return send(200, { id: sponsor.publicKey(), account_id: sponsor.publicKey(), sequence: String(ledger), balances: [], name });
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

let clock = 1_000_000;
const logs: string[] = [];
function fresh(...providers: Provider[]): void {
  __resetFailoverForTests();
  __setFailoverForTests({ attemptTimeoutMs: 300, now: () => clock, log: (line) => logs.push(line) });
  for (const p of providers) {
    p.mode = "ok";
    p.modes.clear();
    p.hits.length = 0;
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

const signer = signerFromSecret(sponsor.secret());
let seq = 1;
function tx(): Transaction {
  seq += 1;
  return new TransactionBuilder(new Account(sponsor.publicKey(), String(seq)), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "999999" }))
    .setTimeout(60)
    .build();
}

async function main(): Promise<void> {
  const primary = await provider("primary", 100);
  const secondary = await provider("secondary", 200);
  const third = await provider("third", 300);
  const down = await closedPort();
  const all = [primary, secondary, third];

  console.log("[1] the endpoint lists");
  fresh(...all);
  check(
    "each default primary has the researched second provider behind it",
    fallbacksFor(defaultHorizon("testnet"))[0] === "https://rpc.ankr.com/http/stellar_testnet_horizon" &&
      fallbacksFor(defaultHorizon("mainnet"))[0] === "https://horizon.stellar.lobstr.co" &&
      fallbacksFor(defaultSorobanRpc("testnet"))[0] === "https://rpc.ankr.com/stellar_testnet_soroban" &&
      fallbacksFor(defaultSorobanRpc("mainnet"))[0] === "https://soroban-rpc.mainnet.stellar.gateway.fm",
  );
  check("the table covers exactly the four default primaries", Object.keys(DEFAULT_FALLBACKS).sort().join() === [defaultHorizon("testnet"), defaultHorizon("mainnet"), defaultSorobanRpc("testnet"), defaultSorobanRpc("mainnet")].sort().join());
  check("a primary set on purpose gets no public fallback behind it", fallbacksFor("https://rpc.fake").length === 0 && fallbacksFor(primary.url).length === 0);
  check('"none" turns failover off even behind a default primary', fallbacksFor(defaultHorizon("testnet"), "none").length === 0 && fallbacksFor(defaultHorizon("testnet"), " NONE ").length === 0);
  const listed = fallbacksFor("https://rpc.fake", "https://a.example, https://b.example/path/");
  check("a configured list is kept in order", listed.length === 2 && listed[0] === "https://a.example/" && listed[1] === "https://b.example/path/", listed.join(" "));
  logs.length = 0;
  const dropped = fallbacksFor("https://rpc.fake", "http://evil.example/KEYINPATH, https://q.example/?key=1, http://127.0.0.1:9");
  check("plain http off loopback and a query string are dropped; http on loopback is kept", dropped.length === 1 && dropped[0] === "http://127.0.0.1:9/", dropped.join(" "));
  check("the log names the host of a dropped entry, never its path", logs.some((l) => l.includes("evil.example")) && !logs.some((l) => l.includes("KEYINPATH")) && !logs.some((l) => l.includes("key=1")));
  check("an unregistered default primary lists itself, then its fallback", endpointsFor("https://soroban-testnet.stellar.org/").join() === "https://soroban-testnet.stellar.org/,https://rpc.ankr.com/stellar_testnet_soroban");
  const cfg = makeConfig({ network: "testnet", sponsorSecret: sponsor.secret(), usdcIssuer: sponsor.publicKey() });
  check("makeConfig fills both fallback lists for the default primaries", cfg.horizonFallbackUrls?.[0] === "https://rpc.ankr.com/http/stellar_testnet_horizon" && cfg.sorobanRpcFallbackUrls?.[0] === "https://rpc.ankr.com/stellar_testnet_soroban");
  const off = makeConfig({ network: "mainnet", sponsorSecret: sponsor.secret(), usdcIssuer: sponsor.publicKey(), horizonFallback: "none", sorobanRpcFallback: "none" });
  check('makeConfig with "none" registers a list of one', off.horizonFallbackUrls?.length === 0 && endpointsFor(defaultHorizon("mainnet")).length === 1 && endpointsFor(defaultSorobanRpc("mainnet")).length === 1);
  const saved = { ...process.env };
  process.env.SPONSOR_SECRET = sponsor.secret();
  process.env.USDC_ISSUER = sponsor.publicKey();
  process.env.STELLAR_NETWORK = "testnet";
  delete process.env.KMS_KEY_ID;
  delete process.env.HORIZON_URL;
  delete process.env.SOROBAN_RPC_URL;
  process.env.HORIZON_FALLBACK_URL = "https://h2.example";
  process.env.SOROBAN_RPC_FALLBACK_URL = "none";
  const fromEnv = loadConfig();
  process.env = saved;
  check("loadConfig reads HORIZON_FALLBACK_URL and SOROBAN_RPC_FALLBACK_URL", fromEnv.horizonFallbackUrls?.join() === "https://h2.example/" && fromEnv.sorobanRpcFallbackUrls?.length === 0);
  const web = readFileSync(new URL("../../web/lib/failover.ts", import.meta.url), "utf8");
  check(
    "the web client's failover module carries the same four pairs",
    Object.entries(DEFAULT_FALLBACKS).every(([p, [f]]) => new RegExp(`"${p.replace(/[.]/g, "\\.")}":\\s*\\["${f.replace(/[.]/g, "\\.")}"\\]`).test(web)),
  );
  check(
    "the constants are the documented ones",
    STICKY_MS === 60_000 &&
      ATTEMPT_TIMEOUT_MS === 6_000 &&
      RATE_LIMIT_COOL_MS === 10_000 &&
      PRIMARY_ONLY_TIMEOUT_MS === 15_000 &&
      FAILOVER_RESERVE === 5 &&
      READ_METHODS.has("simulateTransaction") &&
      !READ_METHODS.has("sendTransaction"),
  );
  const webConst = (name: string) => new RegExp(`export const ${name} = ([0-9_]+);`).exec(web)?.[1]?.replace(/_/g, "");
  check(
    "the web client's copy carries the same four timings",
    webConst("STICKY_MS") === String(STICKY_MS) &&
      webConst("ATTEMPT_TIMEOUT_MS") === String(ATTEMPT_TIMEOUT_MS) &&
      webConst("RATE_LIMIT_COOL_MS") === String(RATE_LIMIT_COOL_MS) &&
      webConst("PRIMARY_ONLY_TIMEOUT_MS") === String(PRIMARY_ONLY_TIMEOUT_MS),
    `${webConst("STICKY_MS")} ${webConst("ATTEMPT_TIMEOUT_MS")} ${webConst("RATE_LIMIT_COOL_MS")} ${webConst("PRIMARY_ONLY_TIMEOUT_MS")}`,
  );

  console.log("[2] RPC reads with the primary taken away");
  fresh(...all);
  registerEndpoints(down, [secondary.url]);
  const viaDown = failoverRpc(down);
  check("primary down (nothing listening): the read is answered by the secondary", (await viaDown.getNetwork()).passphrase === "secondary");
  check("and the primary is now cooling down", coolingEndpoints().includes(new URL(down).host));
  check("the log names the hosts involved", logs.some((l) => l.includes(new URL(down).host) && l.includes(secondary.url.slice(7))));

  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  const rpcA = failoverRpc(primary.url);
  primary.mode = "503";
  check("primary answers 503: the read is answered by the secondary", (await rpcA.getNetwork()).passphrase === "secondary" && primary.count("rpc:") === 1 && secondary.count("rpc:") === 1);
  await rpcA.getHealth();
  check("within the sticky period the next read skips the primary", primary.count("rpc:") === 1 && secondary.count("rpc:") === 2);
  clock += STICKY_MS - 1;
  await rpcA.getHealth();
  check("one millisecond before it ends, still skipped", primary.count("rpc:") === 1 && secondary.count("rpc:") === 3);
  clock += 2;
  primary.mode = "ok";
  check("after the sticky period the primary is tried first again, and answers", (await rpcA.getNetwork()).passphrase === "primary" && primary.count("rpc:") === 2 && secondary.count("rpc:") === 3);
  check("an answer ends the primary's cooldown", !coolingEndpoints().includes(new URL(primary.url).host));

  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "429";
  check("primary answers 429: the read moves on", (await failoverRpc(primary.url).getNetwork()).passphrase === "secondary");
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "reset";
  check("primary resets the connection: the read moves on", (await failoverRpc(primary.url).getNetwork()).passphrase === "secondary");
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const t0 = Date.now();
  const slow = await failoverRpc(primary.url).getNetwork();
  const waited = Date.now() - t0;
  check("primary never answers: the read moves on after the attempt timeout", slow.passphrase === "secondary" && waited >= 250 && waited < 3_000, `${waited} ms`);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "404";
  const e404 = await thrown(() => failoverRpc(primary.url).getNetwork());
  check("a 404 is an answer: thrown as it is, nothing moves on, nothing cools down", statusOf(e404) === 404 && secondary.hits.length === 0 && coolingEndpoints().length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "rpc-error";
  const eRpc = await thrown(() => failoverRpc(primary.url).getNetwork());
  check("a JSON-RPC error inside a 200 is an answer too", (eRpc as { code?: number })?.code === -32602 && secondary.hits.length === 0 && coolingEndpoints().length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "503";
  const eAll = await thrown(() => failoverRpc(primary.url).getNetwork());
  check("both down: one attempt at each, and the last failure is thrown", statusOf(eAll) === 503 && primary.hits.length === 1 && secondary.hits.length === 1);
  await thrown(() => failoverRpc(primary.url).getNetwork());
  check("both cooling: exactly one attempt, at the one whose cooldown ends first", primary.hits.length === 2 && secondary.hits.length === 1);
  fresh(...all);
  registerEndpoints(primary.url, []);
  primary.mode = "503";
  await thrown(() => failoverRpc(primary.url).getNetwork());
  check("a list of one leaves the client as it was: one attempt, no secondary", primary.hits.length === 1 && secondary.hits.length === 0);

  console.log("[3] sends are never sent twice");
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const eSend = await thrown(() => failoverRpc(primary.url).sendTransaction(tx()));
  check("sendTransaction answered 503: rethrown, not resent", statusOf(eSend) === 503 && secondary.count("rpc:sendTransaction") === 0);
  check("but the primary cools down, so the polls that settle it go elsewhere", coolingEndpoints().includes(new URL(primary.url).host));
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("rpc:sendTransaction", "503");
  let t = tx();
  const ePay503 = await thrown(() => payAndSubmit(failoverRpc(primary.url), signer, t, "failover", { pollMs: 1, maxPolls: 2 }, { pollMs: 1, maxPolls: 2 }));
  check(
    "payAndSubmit after a 503 on the send: undecided, with the hash, and sent once",
    isSubmitUnconfirmed(ePay503) && (ePay503 as { hash?: string }).hash === t.hash().toString("hex") && primary.count("rpc:sendTransaction") === 1 && secondary.count("rpc:sendTransaction") === 0,
    (ePay503 as Error)?.message,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("rpc:sendTransaction", "reset");
  t = tx();
  const ePayReset = await thrown(() => payAndSubmit(failoverRpc(primary.url), signer, t, "failover", { pollMs: 1, maxPolls: 2 }, { pollMs: 1, maxPolls: 2 }));
  check(
    "payAndSubmit when the connection drops on the send (it may have reached the network): undecided, sent once",
    isSubmitUnconfirmed(ePayReset) && (ePayReset as { hash?: string }).hash === t.hash().toString("hex") && secondary.count("rpc:sendTransaction") === 0,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("rpc:sendTransaction", "429");
  const paid = await payAndSubmit(failoverRpc(primary.url), signer, tx(), "failover", { pollMs: 1, maxPolls: 2 }, { pollMs: 1, maxPolls: 2 });
  check(
    "a 429 on the send is a refusal: it moves on once, and the polls follow it",
    paid.hash === HASH && primary.count("rpc:sendTransaction") === 1 && secondary.count("rpc:sendTransaction") === 1 && primary.count("rpc:getTransaction") === 0 && secondary.count("rpc:getTransaction") === 3,
    `${primary.hits.join(",")} | ${secondary.hits.join(",")}`,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const relayRpc = failoverRpc(primary.url);
  await relayRpc.getNetwork();
  await payAndSubmit(relayRpc, signer, tx(), "failover", { pollMs: 1, maxPolls: 1 }, { pollMs: 1, maxPolls: 1 });
  check("after a read found the primary down, the send goes straight to the secondary", primary.hits.length === 1 && secondary.count("rpc:sendTransaction") === 1);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("POST /transactions", "504");
  t = tx();
  const eSubmit = await thrown(() => submit(failoverHorizon(primary.url), t));
  check(
    "Horizon submit answered 504: SubmitUnconfirmedError with the hash, not resent",
    isSubmitUnconfirmed(eSubmit) && (eSubmit as { hash?: string }).hash === t.hash().toString("hex") && secondary.hits.length === 0,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.modes.set("POST /transactions", "429");
  const submitted = await submit(failoverHorizon(primary.url), tx());
  check("Horizon submit answered 429: sent once more, to the secondary, which answers", submitted.hash === "secondary-tx" && primary.hits.length === 1 && secondary.hits.length === 1);

  console.log("[4] Horizon reads with the primary taken away");
  fresh(...all);
  const prefixed = `${secondary.url}${PREFIX}`;
  registerEndpoints(down, [prefixed]);
  const hz = failoverHorizon(down);
  const page = await hz.ledgers().order("desc").limit(1).call();
  check("primary down: /ledgers is answered by a path-prefixed secondary", page.records[0]?.sequence === 200 && secondary.hits[0] === `GET ${PREFIX}/ledgers?order=desc&limit=1`, secondary.hits[0]);
  const eOlder = await thrown(() => page.next());
  check(
    "...but older ledgers, read from a cursor, are history: asked of the primary alone, never of the secondary",
    eOlder !== undefined && secondary.hits.length === 1,
    String((eOlder as Error | undefined)?.message),
  );
  fresh(...all);
  registerEndpoints(down, [prefixed]);
  const held = await failoverHorizon(down).claimableBalances().claimant(sponsor.publicKey()).limit(1).call();
  await held.next();
  check(
    "a list of what is there now is paged through the secondary: the next page follows a link that names its bare origin over http (Ankr's), under the prefix",
    held.records[0]?.id === "secondary-balance" && (secondary.hits[1] ?? "").startsWith(`GET ${PREFIX}/claimable_balances?claimant=${sponsor.publicKey()}&cursor=200`),
    secondary.hits[1],
  );
  check("the log names hosts, never the provider's path", logs.length > 0 && !logs.some((l) => l.includes(PREFIX)));
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "404";
  const eAccount = await thrown(() => failoverHorizon(primary.url).loadAccount(sponsor.publicKey()));
  check("an account Horizon does not know is an answer (NotFoundError), not a failover", eAccount instanceof NotFoundError && secondary.hits.length === 0);
  fresh(...all);
  const wired = makeConfig({ network: "testnet", sponsorSecret: sponsor.secret(), usdcIssuer: sponsor.publicKey(), horizonUrl: down, horizonFallback: secondary.url });
  const acc = await horizon(wired).loadAccount(sponsor.publicKey());
  check("lib/stellar.ts horizon(config) fails over through the config's list", acc.sequence === "200" && secondary.count("GET /accounts/") === 1);

  console.log("[4b] a second provider says what is there, never what is not");
  const known = sponsor.publicKey();
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "404";
  const eNotHere = await thrown(() => failoverHorizon(primary.url).loadAccount(known));
  check(
    "primary 503, secondary 404: the primary's failure comes back, never a NotFoundError on the secondary's word",
    horizonDown(eNotHere) && primary.hits.length === 1 && secondary.hits.length === 1,
    String((eNotHere as Error | undefined)?.message),
  );
  check("...and the secondary is not cooling down for it (it answered)", coolingEndpoints().length === 1 && logs.some((l) => /HTTP 404 from a second provider is not an answer/.test(l)), coolingEndpoints().join(","));
  primary.mode = "ok";
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const viaLastResort = await failoverHorizon(primary.url).loadAccount(known);
  check(
    "the primary cooling down, the secondary answering 404: the primary is asked after all, and its answer is the answer",
    viaLastResort.sequenceNumber() === String(primary.ledger) && secondary.hits.length === 1 && primary.hits.length === 1,
    `sequence ${viaLastResort.sequenceNumber()} | secondary ${secondary.hits.length}, primary ${primary.hits.length}`,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  await thrown(() => failoverHorizon(primary.url).feeStats());
  primary.mode = "404";
  secondary.mode = "410";
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const eGone = await thrown(() => failoverHorizon(primary.url).loadAccount(known));
  check("...a 410 the same way, and a 404 from the PRIMARY is the answer (NotFoundError)", eGone instanceof NotFoundError && secondary.hits.length === 1 && primary.hits.length === 1);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "404";
  const rawNotHere = await failoverFetch(`${primary.url}/claimable_balances/00000000${"cd".repeat(32)}`);
  check("failoverFetch: primary 503, secondary 404 comes back as the primary's 503, never as 404", rawNotHere.status === 503 && secondary.hits.length === 1);
  fresh(...all);
  registerEndpoints(down, [secondary.url]);
  secondary.mode = "404";
  const eNobody = await thrown(() => failoverFetch(`${down}/accounts/${known}`));
  check(
    "the primary not answering at all, the secondary answering 404: the primary's own failure is thrown (the watchdog reads it as a busy source, never as a missing account)",
    eNobody !== undefined && (eNobody as Error).name !== "FailoverUnansweredError" && secondary.hits.length === 1,
    String((eNobody as Error | undefined)?.name),
  );
  const eUnanswered = await thrown(() => failoverFetch(`${down}/accounts/${known}`));
  check(
    "...and once the primary is cooling down and cannot be reached either, the read still ends in the primary's failure, not in a 404",
    eUnanswered !== undefined && secondary.hits.length === 2,
    String((eUnanswered as Error | undefined)?.name),
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "403";
  const refused = await failoverFetch(`${primary.url}/accounts/${known}`);
  check(
    "a second provider that asks for a key (403) is not answering: the primary's failure comes back and the secondary cools down",
    refused.status === 503 && coolingEndpoints().length === 2,
    `${refused.status} | ${coolingEndpoints().length} cooling`,
  );

  console.log("[4c] a list of history comes from the primary alone");
  const HISTORY: [string, boolean][] = [
    ["/accounts/GA/operations?limit=200&order=desc", true],
    ["/accounts/GA/operations?order=asc&limit=200&cursor=12", true],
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
  check(`isHistoryList: ${HISTORY.length} paths, an account's past and the network-wide lists yes, one record and what is there now no`, wrong.length === 0, wrong.join(", "));
  const webHistory = /const HISTORY_LISTS[\s\S]*?\]\);/.exec(web)?.[0];
  const ownHistory = /const HISTORY_LISTS[\s\S]*?\]\);/.exec(readFileSync(new URL("./lib/failover.ts", import.meta.url), "utf8"))?.[0];
  check("the web client's copy names the same history lists", webHistory !== undefined && webHistory === ownHistory, `${webHistory?.length} vs ${ownHistory?.length}`);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const eHistory = await thrown(() => failoverHorizon(primary.url).operations().forAccount(known).limit(200).order("desc").call());
  const rawHistory = await failoverFetch(`${primary.url}/accounts/${known}/operations?limit=200&order=desc`);
  check(
    "the primary failing: an account's operations are not read from the secondary (the SDK call fails, the raw read is the primary's 503)",
    horizonDown(eHistory) && rawHistory.status === 503 && secondary.hits.length === 0 && primary.hits.length === 2,
    `${(eHistory as Error | undefined)?.message} ${rawHistory.status} | secondary ${secondary.hits.length}`,
  );
  primary.mode = "ok";
  primary.hits.length = 0;
  const whileCooling = await failoverFetch(`${primary.url}/accounts/${known}/operations?order=asc&limit=200&cursor=1`);
  check(
    "...and it is asked of the primary even while the primary is cooling down (the watchdog's scan of the sponsor's operations)",
    whileCooling.status === 200 && primary.hits.length === 1 && secondary.hits.length === 0 && coolingEndpoints().length === 0,
  );
  fresh(...all);
  __setFailoverForTests({ primaryOnlyTimeoutMs: 150 });
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const tH = Date.now();
  const eHistoryHang = await thrown(() => failoverFetch(`${primary.url}/accounts/${known}/effects`));
  check(
    "...within its own bound: a primary that never answers ends the read in FailoverTimeoutError",
    (eHistoryHang as Error | undefined)?.name === "FailoverTimeoutError" && Date.now() - tH < 2_000 && secondary.hits.length === 0,
    `${Date.now() - tH} ms`,
  );

  console.log("[5] fetch with failover (the watchdog's reads)");
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const got = await failoverFetch(`${primary.url}/accounts/G1`);
  check("a GET under the primary is answered by the secondary", got.status === 200 && ((await got.json()) as { name?: string }).name === "secondary" && secondary.hits[0] === "GET /accounts/G1");
  third.mode = "503";
  const other = await failoverFetch(`${third.url}/anything`);
  check("a url under no primary goes straight through, once, 503 and all", other.status === 503 && third.hits.length === 1 && secondary.hits.length === 1);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const rpcBody = (method: string) => ({ method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method }) });
  const health = await failoverFetch(primary.url, rpcBody("getHealth"));
  check("a JSON-RPC read POST moves on", health.status === 200 && secondary.count("rpc:getHealth") === 1);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const send503 = await failoverFetch(primary.url, rpcBody("sendTransaction"));
  check("a sendTransaction POST answered 503 comes back as it is, not resent", send503.status === 503 && secondary.hits.length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "429";
  const send429 = await failoverFetch(primary.url, rpcBody("sendTransaction"));
  check("a sendTransaction POST answered 429 moves on once", send429.status === 200 && secondary.count("rpc:sendTransaction") === 1);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "502";
  const lastOne = await failoverFetch(`${primary.url}/fee_stats`);
  check(
    "after the last endpoint a read gets the PRIMARY's Response back (503), not the second provider's (502): the caller's own handling",
    lastOne.status === 503 && primary.hits.length === 1 && secondary.hits.length === 1,
    String(lastOne.status),
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const aborted = new AbortController();
  aborted.abort();
  const eAbort = await thrown(() => failoverFetch(`${primary.url}/fee_stats`, { signal: aborted.signal }));
  check("the caller's own abort is rethrown, moves nothing, cools nothing", eAbort !== undefined && secondary.hits.length === 0 && coolingEndpoints().length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const bytes = await failoverFetch(primary.url, { method: "POST", body: new TextEncoder().encode('{"method":"getHealth"}') });
  check("a body that cannot be sent twice gets one attempt", bytes.status === 503 && secondary.hits.length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const t1 = Date.now();
  const late = await failoverFetch(`${primary.url}/fee_stats`);
  check("a GET the primary never answers moves on after the attempt timeout", late.status === 200 && Date.now() - t1 < 3_000 && secondary.hits.length === 1);

  console.log("[5b] cooldowns, the last resort, a body that stalls, the primary alone");
  fresh(...all);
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
  check(
    `a 429 cools the primary for ${RATE_LIMIT_COOL_MS / 1000} s, not ${STICKY_MS / 1000}: it is up, it only said "slow down"`,
    RATE_LIMIT_COOL_MS < STICKY_MS && stillSkipped && primary.hits.length === 1 && logs.some((l) => /HTTP 429; trying .*skipped for 10 s/.test(l)),
    logs[0],
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  await failoverFetch(`${primary.url}/fee_stats`);
  primary.mode = "ok";
  secondary.mode = "503";
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const lastResort = await failoverFetch(`${primary.url}/accounts/${known}`);
  check(
    "the primary cooling down and the secondary failing: a read asks the primary once before giving up, and is answered",
    lastResort.status === 200 && ((await lastResort.json()) as { name?: string }).name === "primary" && secondary.hits.length === 1 && primary.hits.length === 1,
  );
  check("...which ends the primary's cooldown (it answered) and starts the secondary's", coolingEndpoints().length === 1 && coolingEndpoints()[0] === new URL(secondary.url).host);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "503";
  await failoverFetch(`${primary.url}/fee_stats`);
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const outage = await failoverFetch(`${primary.url}/fee_stats`);
  check(
    "every endpoint cooling down and still failing: one attempt, an outage of everything never doubles the calls",
    outage.status === 503 && primary.hits.length + secondary.hits.length === 1,
    `${primary.hits.length} + ${secondary.hits.length}`,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  await failoverFetch(`${primary.url}/fee_stats`);
  primary.hits.length = 0;
  secondary.hits.length = 0;
  primary.modes.set("POST /transactions", "ok");
  const sendWhileCooling = await failoverFetch(`${primary.url}/transactions`, { method: "POST", body: "tx=AAAA" });
  check("a SEND has no last resort: with the primary cooling down it goes to the secondary, once", sendWhileCooling.status === 200 && secondary.hits.length === 1 && primary.hits.length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "stall";
  const tS = Date.now();
  const pastStall = await failoverFetch(`${primary.url}/accounts/${known}`);
  check(
    "a primary that sends its headers and then stalls on the body is read past like one that never answered",
    pastStall.status === 200 && ((await pastStall.json()) as { name?: string }).name === "secondary" && Date.now() - tS < 3_000 && coolingEndpoints().length === 1,
    `${Date.now() - tS} ms`,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "stall";
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 80);
  const tA = Date.now();
  const eStalled = await thrown(() => failoverFetch(`${primary.url}/accounts/${known}`, { signal: stop.signal }));
  check(
    "the caller's abort still reaches a body that stalls: rethrown at once, the secondary not asked, nothing cooling",
    eStalled !== undefined && Date.now() - tA < 250 && secondary.hits.length === 0 && coolingEndpoints().length === 0,
    `${Date.now() - tA} ms`,
  );
  fresh(...all);
  third.mode = "stall";
  const tB = Date.now();
  const eBody = await thrown(() => failoverFetch(`${third.url}/anything`, undefined, { attemptTimeoutMs: 150 }));
  check(
    "a caller's attemptTimeoutMs covers the body too: a stalled one ends in FailoverTimeoutError",
    (eBody as Error | undefined)?.name === "FailoverTimeoutError" && Date.now() - tB < 1_500,
    `${Date.now() - tB} ms`,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  const whole = await failoverFetch(`${primary.url}/accounts/${known}`);
  check(
    "an answer read inside the attempt keeps its status, its content type and its url, and reads as JSON once",
    whole.status === 200 && (whole.headers.get("content-type") ?? "").includes("application/json") && whole.url === `${primary.url}/accounts/${known}` && ((await whole.json()) as { name?: string }).name === "primary",
    whole.url,
  );
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const alone = await failoverFetch(`${primary.url}/accounts/${known}`, undefined, { primaryOnly: true });
  const aloneAgain = await failoverFetch(`${primary.url}/accounts/${known}`, undefined, { primaryOnly: true });
  check(
    "primaryOnly: the primary's 503 comes back, the secondary is never asked, and the primary is asked again while cooling down",
    alone.status === 503 && aloneAgain.status === 503 && primary.hits.length === 2 && secondary.hits.length === 0,
  );
  const eRpcAlone = await thrown(() => primaryRpc(primary.url).getHealth());
  const eHorizonAlone = await thrown(() => primaryHorizon(primary.url).loadAccount(known));
  check(
    "primaryRpc and primaryHorizon: the same for the SDK's clients",
    statusOf(eRpcAlone) === 503 && horizonDown(eHorizonAlone) && secondary.hits.length === 0,
    `${statusOf(eRpcAlone)} ${(eHorizonAlone as Error | undefined)?.message}`,
  );
  fresh(...all);
  __setFailoverForTests({ primaryOnlyTimeoutMs: 150 });
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "hang";
  const tP = Date.now();
  const eAloneHang = await thrown(() => primaryRpc(primary.url).getHealth());
  check(
    `...bounded: PRIMARY_ONLY_TIMEOUT_MS is ${PRIMARY_ONLY_TIMEOUT_MS / 1000} s, and a primary that never answers ends the call there`,
    eAloneHang !== undefined && Date.now() - tP < 2_000 && secondary.hits.length === 0,
    `${Date.now() - tP} ms`,
  );

  console.log("[6] the Worker's subrequest budget");
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  let used = -1;
  const eTight = await thrown(() =>
    withSubrequestMeter(async () => {
      try {
        await failoverRpc(primary.url).getNetwork();
      } finally {
        used = subrequestsUsed();
      }
    }, FAILOVER_RESERVE + 1),
  );
  check(`no failover once only ${FAILOVER_RESERVE} subrequests would be left: the primary's failure stands`, statusOf(eTight) === 503 && used === 1 && secondary.hits.length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const roomy = await withSubrequestMeter(async () => {
    const answer = await failoverRpc(primary.url).getNetwork();
    return { answer, used: subrequestsUsed() };
  }, FAILOVER_RESERVE + 2);
  check("one more subrequest of room and it fails over, two subrequests in all", roomy.answer.passphrase === "secondary" && roomy.used === 2);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const ten = await withSubrequestMeter(async () => {
    const server = failoverRpc(primary.url);
    for (let i = 0; i < 10; i += 1) await server.getHealth();
    return subrequestsUsed();
  });
  check("ten reads with the primary down cost eleven subrequests, not twenty", ten === 11 && primary.hits.length === 1 && secondary.hits.length === 10, `${ten}`);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  secondary.mode = "503";
  const allDown = await withSubrequestMeter(async () => {
    const server = failoverRpc(primary.url);
    for (let i = 0; i < 10; i += 1) await thrown(() => server.getHealth());
    return subrequestsUsed();
  });
  check("ten reads with everything down cost eleven: one probe per read once both cool down", allDown === 11 && primary.hits.length + secondary.hits.length === 11, `${allDown}`);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const LIMIT = 12;
  const windowRun = await withSubrequestMeter(async () => {
    const server = failoverRpc(primary.url);
    await server.getNetwork(); // finds the primary down: two subrequests
    const before = primary.hits.length;
    const r = await payAndSubmit(server, signer, tx(), "failover", { pollMs: 1, maxPolls: 40 }, { pollMs: 1, maxPolls: 40 });
    return { r, used: subrequestsUsed(), primaryDuring: primary.hits.length - before };
  }, LIMIT);
  check(
    "a relay's poll window with the primary down stays inside the budget and is cut, not doubled",
    windowRun.used <= LIMIT && windowRun.r.cut === true && windowRun.primaryDuring === 0,
    `used ${windowRun.used} of ${LIMIT}, cut ${windowRun.r.cut}`,
  );

  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  await failoverFetch(`${primary.url}/fee_stats`); // the primary is cooling down from here on
  primary.mode = "ok";
  secondary.mode = "503";
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const tightLast = await withSubrequestMeter(async () => {
    const r = await failoverFetch(`${primary.url}/accounts/${known}`);
    return { status: r.status, used: subrequestsUsed() };
  }, FAILOVER_RESERVE + 1);
  check(
    `the last resort is a further endpoint too: not taken once only ${FAILOVER_RESERVE} subrequests would be left`,
    tightLast.status === 503 && tightLast.used === 1 && primary.hits.length === 0 && secondary.hits.length === 1,
    `status ${tightLast.status}, used ${tightLast.used}, primary ${primary.hits.length}`,
  );
  clock += STICKY_MS + 1;
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  await failoverFetch(`${primary.url}/fee_stats`);
  primary.mode = "ok";
  secondary.mode = "503";
  primary.hits.length = 0;
  secondary.hits.length = 0;
  const roomyLast = await withSubrequestMeter(async () => {
    const r = await failoverFetch(`${primary.url}/accounts/${known}`);
    return { status: r.status, used: subrequestsUsed() };
  }, FAILOVER_RESERVE + 2);
  check("...and taken with one more subrequest of room, two in all", roomyLast.status === 200 && roomyLast.used === 2 && primary.hits.length === 1, `status ${roomyLast.status}, used ${roomyLast.used}`);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  const realFetch = globalThis.fetch;
  let eLocal: unknown;
  globalThis.fetch = (async () => {
    throw new Error("Too many subrequests.");
  }) as typeof fetch;
  try {
    eLocal = await thrown(() => failoverFetch(`${primary.url}/fee_stats`));
  } finally {
    globalThis.fetch = realFetch;
  }
  check(
    "the runtime refusing to make the call (Too many subrequests) says nothing about the endpoint: rethrown, the secondary not asked, nothing cooling",
    (eLocal as Error | undefined)?.message === "Too many subrequests." && primary.hits.length === 0 && secondary.hits.length === 0 && coolingEndpoints().length === 0,
    String((eLocal as Error | undefined)?.message),
  );
  const afterLocal = await failoverFetch(`${primary.url}/accounts/${known}`);
  check("...so the next call still asks the primary first", afterLocal.status === 200 && ((await afterLocal.json()) as { name?: string }).name === "primary" && primary.hits.length === 1);

  console.log("[7] Base: the endpoints behind its own public ones, and its JSON-RPC methods");
  fresh(...all);
  check(
    "each of Base's own public endpoints has two others behind it, https and of other operators",
    Object.entries(BASE_FALLBACKS).length === 2 &&
      Object.entries(BASE_FALLBACKS).every(([p, f]) => f.length === 2 && fallbacksFor(p).length === 2 && [p, ...f].every((u) => u.startsWith("https://")) && new Set([p, ...f].map((u) => new URL(u).host.split(".").slice(-2).join("."))).size === 3),
  );
  check('"none" turns Base\'s failover off too', Object.keys(BASE_FALLBACKS).every((p) => fallbacksFor(p, "none").length === 0));
  check("Base is the Worker's alone: the web client's module names no endpoint of it", !Object.entries(BASE_FALLBACKS).flat(2).some((u) => web.includes(new URL(u).host)));
  const BASE_READS = ["eth_chainId", "eth_getBlockByNumber", "eth_maxPriorityFeePerGas", "eth_getTransactionCount", "eth_getBalance", "eth_call", "eth_estimateGas", "eth_getTransactionReceipt"];
  check("the eight methods the mint reads Base with are reads; eth_sendRawTransaction is not", BASE_READS.every((m) => READ_METHODS.has(m)) && !READ_METHODS.has("eth_sendRawTransaction"));
  const batchOf = (...methods: string[]): RequestInit => ({
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(methods.map((method, i) => ({ jsonrpc: "2.0", id: i + 1, method, params: [] }))),
  });
  registerEndpoints(primary.url, [secondary.url, third.url]);
  primary.mode = "429";
  const batched = await failoverFetch(primary.url, batchOf(...BASE_READS));
  check("a batch of the eight, turned away (429): asked whole of the next endpoint, once", batched.status === 200 && primary.hits.length === 1 && secondary.hits.length === 1 && third.hits.length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url, third.url]);
  primary.mode = "429";
  secondary.mode = "429";
  const onThird = await failoverFetch(primary.url, batchOf(...BASE_READS));
  check("the second turning it away as well: the third answers", onThird.status === 200 && third.hits.length === 1);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url, third.url]);
  primary.modes.set("rpc:eth_sendRawTransaction", "429");
  const rawTx = await failoverFetch(primary.url, rpcBody("eth_sendRawTransaction"));
  check("eth_sendRawTransaction turned away (429) goes on to the next endpoint, once", rawTx.status === 200 && primary.hits.length === 1 && secondary.count("rpc:eth_sendRawTransaction") === 1 && third.hits.length === 0);
  for (const mode of ["503", "reset"] as const) {
    fresh(...all);
    registerEndpoints(primary.url, [secondary.url, third.url]);
    primary.modes.set("rpc:eth_sendRawTransaction", mode);
    const out = await failoverFetch(primary.url, rpcBody("eth_sendRawTransaction")).then((r) => r.status, () => 0);
    check(`eth_sendRawTransaction that ended in ${mode === "503" ? "HTTP 503" : "a dropped connection"} may have reached the chain: never resent`, out === (mode === "503" ? 503 : 0) && secondary.hits.length + third.hits.length === 0, `${out}`);
  }
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  primary.mode = "503";
  const mixedBase = await failoverFetch(primary.url, batchOf("eth_chainId", "eth_sendRawTransaction"));
  check("a batch with a send in it is a send", mixedBase.status === 503 && secondary.hits.length === 0);

  // A refusal inside a 200 (`turnedAway`): the fake providers name themselves in every answer.
  const nameOf = async (r: Response): Promise<string | undefined> => JSON.stringify(await r.json()).match(/"name":"(\w+)"/)?.[1];
  const primarySaysNo = { attemptTimeoutMs: 1_000, turnedAway: (body: string) => body.includes('"name":"primary"') };
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  __setFailoverForTests({ stickyMs: 10_000, rateLimitCoolMs: 60 });
  const inside = await failoverFetch(`${primary.url}/accounts/${known}`, undefined, primarySaysNo);
  check("a 200 its caller reads as a refusal: the next endpoint's answer is the one returned", inside.status === 200 && (await nameOf(inside)) === "secondary" && primary.hits.length === 1 && secondary.hits.length === 1);
  const skipped = coolingEndpoints().length === 1;
  clock += 61;
  check("...the endpoint is skipped for a rate limit's time, not for an outage's", skipped && coolingEndpoints().length === 0);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  const allRefuse = await failoverFetch(`${primary.url}/accounts/${known}`, undefined, { attemptTimeoutMs: 1_000, turnedAway: () => true });
  check("every endpoint refusing like that: the primary's own answer comes back, its body unread", allRefuse.status === 200 && (await nameOf(allRefuse)) === "primary" && secondary.hits.length === 1);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  const unbounded = await failoverFetch(primary.url, rpcBody("eth_sendRawTransaction"), { turnedAway: () => true });
  check("a send with no bound of its own is asked about as well: refused in there, it moves on once", unbounded.status === 200 && (await unbounded.text()).length > 0 && primary.hits.length === 1 && secondary.count("rpc:eth_sendRawTransaction") === 1);
  fresh(...all);
  registerEndpoints(primary.url, [secondary.url]);
  const served = await failoverFetch(primary.url, rpcBody("eth_sendRawTransaction"), { turnedAway: () => false });
  check("...and one its caller reads as served stays where it was", served.status === 200 && primary.hits.length === 1 && secondary.hits.length === 0);

  console.log("[8] every runtime client goes through failover");
  const src = (rel: string) => readFileSync(new URL(rel, import.meta.url), "utf8");
  const libFiles = ["stellar", "soroban-relay", "v2-return", "expiry-keeper", "cctp-relay", "cctp-outbound", "watchdog", "service", "channels"];
  const bare = libFiles.filter((f) => /new (rpc|Horizon)\.Server\(/.test(src(`./lib/${f}.ts`)));
  check("no bare new rpc.Server / new Horizon.Server left in the runtime modules", bare.length === 0, bare.join(","));
  check(
    "the relays, the return sweep, the keeper and CCTP default to failoverRpc",
    ["soroban-relay", "v2-return", "expiry-keeper", "cctp-outbound"].every((f) => /const defaultRpc = \(url: string\): \w+ => failoverRpc\(url\);/.test(src(`./lib/${f}.ts`))) &&
      /: failoverRpc\(config\.sorobanRpcUrl\)/.test(src("./lib/cctp-relay.ts")),
  );
  check("lib/stellar.ts horizon() is failoverHorizon", /return failoverHorizon\(config\.horizonUrl\);/.test(src("./lib/stellar.ts")));
  const wd = src("./lib/watchdog.ts");
  const baseMint = src("./lib/cctp-base-mint.ts");
  const outbound = src("./lib/cctp-outbound.ts");
  check(
    "every request to Base goes through failoverFetch: the mint's one door to it, and the status reader's",
    !/[^.\w]fetch\(/.test(baseMint.replace(/^\s*(?:\*|\/\/|\/\*).*$/gm, "")) && /res = await failoverFetch\(\s*url,/.test(baseMint) && /fetchImpl: typeof fetch = readBase\)/.test(outbound) && /readBase = [^\n]*failoverFetch\(input, init, \{ attemptTimeoutMs: BASE_READ_TIMEOUT_MS \}\)/.test(outbound),
  );
  check("the watchdog's Horizon and RPC reads use failoverFetch", /await failoverFetch\(url\);/.test(wd) && /await failoverFetch\(url, \{\s*method: "POST"/.test(wd));
  check(
    "the watchdog's scan of the sponsor's and the channels' operations is a history list, so it is the primary's alone (a second provider's shorter list can never hide an operation)",
    /const opsUrl = `\$\{base\}\/accounts\/\$\{account\}\/operations`;/.test(wd) &&
      isHistoryList(`/accounts/${known}/operations?order=desc&limit=200`) &&
      isHistoryList(`/accounts/${known}/operations?order=asc&limit=200&cursor=1`),
  );
  check("config.ts reads the two fallback variables", /process\.env\.HORIZON_FALLBACK_URL/.test(src("./lib/config.ts")) && /process\.env\.SOROBAN_RPC_FALLBACK_URL/.test(src("./lib/config.ts")));

  for (const p of all) await p.close();
  console.log(fail === 0 ? `\n FAILOVER TESTS PASS (${pass}/${pass})` : `\n FAILOVER TESTS: ${fail} FAILED (${pass} passed)`);
  process.exit(fail > 0 ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
