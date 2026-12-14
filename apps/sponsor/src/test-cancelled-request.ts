/**
 * A VISITOR WHO LEAVES MID-REQUEST, in the real Workers runtime (workerd), offline.
 *
 * Cloudflare cancels a request when its visitor goes away, and everything that request had in flight
 * dies with it. Two things went wrong that way, both found on the testnet Worker on 2026-12-14:
 *
 *   - the kill switch shared its store read between requests, so the visitor who had started the read
 *     and left took the whole isolate down: every later request failed on the dead promise
 *     (lib/shared-read.ts tells the story);
 *   - the work itself stopped half way: a deposit that had reached the network left its link off the
 *     return list, an attested burn was not minted on Base. worker.ts now hands each request's work
 *     to `waitUntil`, and a deposit's link is listed when the deposit is sent.
 *
 * The other suites run in Node, which has no such rule, so this one runs the Worker itself:
 *
 *   world   a server on this machine that plays every other machine: the store, AWS KMS, the Soroban
 *           RPC, anything else the Worker calls (`globalOutbound`), so nothing leaves here. It can
 *           HOLD an answer, which is how a request is caught in the middle, without a timer or a guess.
 *   front   a Worker that stands where Cloudflare's edge stands: it passes a request on, and cancels
 *           it when the world says so.
 *   sponsor src/worker.ts, bundled with the project's own esbuild the way a deploy bundles it.
 *   shared  a Worker that shares a read through lib/shared-read.ts and does NOT outlive its visitor:
 *           the sponsor now does for 30 seconds, and what lies beyond them still has to be survived.
 *   naive   a Worker that shares a read the old way. If the old way ever stops failing here, this
 *           suite has lost its teeth and says so.
 *
 * Every scenario gets a fresh isolate (a fresh workerd).
 *
 * RUN: pnpm --filter @lumenia/sponsor test:cancelled-request
 * It needs the workerd binary: WORKERD_BIN, or the pinned version through npx (about 40 MB, once).
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { builtinModules } from "node:module";
import { createServer as createSocketServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Account, Address, Contract, Keypair, Networks, SorobanDataBuilder, StrKey, TransactionBuilder, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { build, type Plugin } from "esbuild";

/** The runtime `wrangler` 4.173.1 ships; newer ones keep the rule this suite is about. */
const WORKERD_VERSION = "1.20261208.1";

let pass = 0,
  fail = 0;
const check = (n: string, ok: boolean, d = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${n}${d ? `  (${d})` : ""}`);
  ok ? pass++ : fail++;
};
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const here = dirname(fileURLToPath(import.meta.url));

/* ------------------------------------------ the world ---------------------------------------- */

type Kind = "store" | "kms" | "simulate" | "send" | "look" | "other";
interface Held {
  kind: Kind;
  answer: () => void;
}
const kmsKey = Keypair.random();
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const RPC_KINDS: Record<string, Kind> = { simulateTransaction: "simulate", sendTransaction: "send", getTransaction: "look" };

/** The store's answers as far as these scenarios need them: counters count, everything else is absent or accepted. */
function storeAnswer(counters: Map<string, number>, [op, key = "", by]: string[]): unknown {
  const verb = (op ?? "").toUpperCase();
  if (verb === "INCR" || verb === "INCRBY" || verb === "DECRBY") {
    const n = (counters.get(key) ?? 0) + (verb === "INCR" ? 1 : Number(by) * (verb === "DECRBY" ? -1 : 1));
    counters.set(key, n);
    return n;
  }
  if (verb === "SET") return "OK";
  return verb === "GET" || verb === "EVAL" ? null : 1;
}

/** What a Soroban RPC says to the three calls a relayed deposit makes. */
function rpcAnswer(method: string, params: { transaction?: string; hash?: string }): unknown {
  const ledger = { latestLedger: 100, latestLedgerCloseTime: "1", oldestLedger: 1, oldestLedgerCloseTime: "0" };
  if (method === "simulateTransaction") {
    return {
      latestLedger: 100,
      events: [],
      minResourceFee: "500000",
      transactionData: new SorobanDataBuilder().setResourceFee(500_000).build().toXDR("base64"),
      results: [{ auth: [], xdr: xdr.ScVal.scvVoid().toXDR("base64") }],
    };
  }
  if (method === "sendTransaction") {
    return { status: "PENDING", hash: TransactionBuilder.fromXDR(params.transaction!, Networks.TESTNET).hash().toString("hex"), latestLedger: 100, latestLedgerCloseTime: "1" };
  }
  return {
    ...ledger,
    status: "SUCCESS",
    txHash: params.hash,
    ledger: 100,
    createdAt: "1",
    applicationOrder: 1,
    feeBump: true,
    envelopeXdr: deposit.toEnvelope().toXDR("base64"),
    resultXdr: new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString("31000"), result: xdr.TransactionResultResult.txSuccess([]), ext: new xdr.TransactionResultExt(0) }).toXDR("base64"),
    resultMetaXdr: new xdr.TransactionMeta(0, []).toXDR("base64"),
  };
}

/** A sender's deposit of 1 USDC into the escrow, signed, as the web app posts it to /v2-deposit. */
const ESCROW = StrKey.encodeContract(Keypair.random().rawPublicKey());
const sender = Keypair.random();
const linkHex = Keypair.random().rawPublicKey().toString("hex");
const deposit = new TransactionBuilder(new Account(sender.publicKey(), "1"), { fee: "1000000", networkPassphrase: Networks.TESTNET })
  .addOperation(
    new Contract(ESCROW).call(
      "deposit",
      Address.fromString(sender.publicKey()).toScVal(),
      xdr.ScVal.scvBytes(Buffer.from(linkHex, "hex")),
      nativeToScVal(10_000_000n, { type: "i128" }),
      nativeToScVal(BigInt(Math.floor(Date.now() / 1000) + 86_400), { type: "u64" }),
    ),
  )
  .setTimeout(180)
  .build();
deposit.sign(sender);

class World {
  /** Every request the Worker made, by kind. */
  readonly seen: Kind[] = [];
  /** Every command the store was given, in order. */
  readonly commands: string[][] = [];
  private readonly counters = new Map<string, number>();
  private holding = new Set<Kind>();
  private held: Held[] = [];
  private leavers = new Map<string, () => void>();
  private arrivals: Array<() => void> = [];
  readonly server = createServer((req, res) => void this.serve(req, res));
  port = 0;

  async listen(): Promise<void> {
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.port = (this.server.address() as AddressInfo).port;
  }

  private async serve(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let body = "";
    for await (const chunk of req) body += String(chunk);
    // The front asks here when to cancel a request; the answer is the moment.
    if (req.url?.startsWith("/__leave/")) {
      this.leavers.set(req.url.slice("/__leave/".length), () => res.end("now"));
      this.arrived();
      return;
    }
    const target = String(req.headers["x-amz-target"] ?? "");
    const call = body.startsWith('{"jsonrpc"') ? (JSON.parse(body) as { id: unknown; method: string; params?: { transaction?: string; hash?: string } }) : null;
    const kind: Kind = target
      ? "kms"
      : req.url === "/pipeline" || /^\/(get|set|del|incr)\//.test(req.url ?? "")
        ? "store"
        : ((call && RPC_KINDS[call.method]) ?? "other");
    const answer = () => {
      res.setHeader("content-type", "application/json");
      if (call && kind !== "other") {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: call.id, result: rpcAnswer(call.method, call.params ?? {}) }));
      } else if (kind === "kms") {
        const spki = Buffer.concat([ED25519_SPKI_PREFIX, kmsKey.rawPublicKey()]).toString("base64");
        res.end(JSON.stringify(target.endsWith("GetPublicKey") ? { PublicKey: spki, KeySpec: "ECC_NIST_EDWARDS25519", KeyUsage: "SIGN_VERIFY" } : {}));
      } else if (kind === "store") {
        const commands = JSON.parse(body || "[]") as string[][];
        this.commands.push(...commands);
        res.end(JSON.stringify(req.url === "/pipeline" ? commands.map((c) => ({ result: storeAnswer(this.counters, c) })) : { result: null }));
      } else {
        res.statusCode = 503;
        res.end("{}");
      }
    };
    this.seen.push(kind);
    if (this.holding.has(kind)) this.held.push({ kind, answer });
    else answer();
    this.arrived();
  }
  private arrived(): void {
    for (const a of this.arrivals.splice(0)) a();
  }
  hold(kind: Kind): void {
    this.holding.add(kind);
  }
  /** Answers everything that was held, and holds no more. */
  release(): void {
    this.holding.clear();
    for (const h of this.held.splice(0)) h.answer();
  }
  count(kind: Kind): number {
    return this.seen.filter((k) => k === kind).length;
  }
  /** The links the Worker listed for their return: the members of every ZADD on the escrow's due set. */
  listed(): string[] {
    return this.commands.filter((c) => c[0] === "ZADD" && c[1] === `v2ret:testnet:${ESCROW}:due`).map((c) => c[4] ?? "");
  }
  /** True once the day's fee count was settled: the one negative step the relay takes after the ledger's answer. */
  feeSettled(): boolean {
    return this.commands.some((c) => c[0] === "INCRBY" && Number(c[2]) < 0);
  }
  /** Waits until `done()` holds, looking again at every request that arrives. */
  async until(what: string, done: () => boolean): Promise<void> {
    const deadline = Date.now() + 15_000;
    while (!done()) {
      if (Date.now() > deadline) throw new Error(`waited 15 s for: ${what}`);
      await Promise.race([new Promise<void>((r) => this.arrivals.push(r)), wait(200)]);
    }
  }
  /** The visitor with this id leaves now. */
  async leave(id: string): Promise<void> {
    await this.until(`the front to be ready to cancel ${id}`, () => this.leavers.has(id));
    this.leavers.get(id)!();
  }
}

/* ------------------------------------------ the bundle --------------------------------------- */

const nodeNames = new Set(builtinModules.filter((m) => !m.startsWith("_")));
/** Node's own modules come from the runtime (nodejs_compat); a CommonJS `require` of one becomes an import. */
const nodeBuiltins: Plugin = {
  name: "node-builtins",
  setup(b) {
    b.onResolve({ filter: /.*/ }, (a) => {
      const name = a.path.replace(/^node:/, "");
      if (!nodeNames.has(name)) return undefined;
      return a.kind === "require-call" ? { path: `node:${name}`, namespace: "node-cjs" } : { path: `node:${name}`, external: true };
    });
    b.onLoad({ filter: /.*/, namespace: "node-cjs" }, (a) => ({ contents: `import d from ${JSON.stringify(a.path)}; module.exports = d;`, loader: "js" }));
  },
};

const NAIVE = `let pending = null;
export default { async fetch(req, env) {
  try {
    pending ??= fetch(env.STORE + "/get/naive").then((r) => r.text()).finally(() => { pending = null; });
    await pending;
    return new Response("answered");
  } catch (e) { return new Response(String(e && e.message), { status: 500 }); }
} };`;

const SHARED = `import { SharedRead } from "./lib/shared-read.ts";
const shared = new SharedRead(0);
export default { async fetch(_req: Request, env: { STORE: string }) {
  try {
    await shared.get(() => fetch(env.STORE + "/get/shared").then((r) => r.text()));
    return new Response("answered");
  } catch (e) { return new Response(String((e as Error).message), { status: 500 }); }
} };`;

const FRONT = `export default { async fetch(req, env) {
  const url = new URL(req.url);
  if (url.pathname === "/__ready") return new Response("ready");
  const to = { naive: env.NAIVE, shared: env.SHARED }[req.headers.get("x-to")] ?? env.SPONSOR;
  const id = req.headers.get("x-leaves");
  if (!id) return to.fetch(req);
  const c = new AbortController();
  env.WORLD.fetch("http://world/__leave/" + id).then((r) => r.text()).then(() => c.abort());
  try { return await to.fetch(req, { signal: c.signal }); } catch (e) { return new Response("left", { status: 499 }); }
} };`;

/* ------------------------------------------ one isolate --------------------------------------- */

function workerdBinary(): string {
  if (process.env.WORKERD_BIN) return process.env.WORKERD_BIN;
  return execFileSync("npx", ["--yes", "--package", `workerd@${WORKERD_VERSION}`, "--", "which", "workerd"], { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] }).trim();
}
async function freePort(): Promise<number> {
  const s = createSocketServer();
  await new Promise<void>((r) => s.listen(0, "127.0.0.1", r));
  const { port } = s.address() as AddressInfo;
  await new Promise<void>((r) => s.close(() => r()));
  return port;
}

interface Answer {
  status: number;
  text: string;
  json: Record<string, unknown>;
}
interface Isolate {
  world: World;
  get(path: string, headers?: Record<string, string>): Promise<Answer>;
  post(path: string, headers?: Record<string, string>, body?: unknown): Promise<Answer>;
  stop(): Promise<void>;
}

const COMPAT = `compatibilityDate = "2025-05-01", compatibilityFlags = ["nodejs_compat"]`;
const SPONSOR_KEY = Keypair.random();

async function freshIsolate(dir: string, binary: string, extra: Record<string, string> = {}): Promise<Isolate> {
  const world = new World();
  await world.listen();
  const port = await freePort();
  const vars: Record<string, string> = {
    STELLAR_NETWORK: "testnet",
    ALLOWED_ORIGIN: "*",
    USDC_ISSUER: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    KV_REST_API_URL: "http://store.invalid",
    KV_REST_API_TOKEN: "local",
    SPONSOR_SECRET: SPONSOR_KEY.secret(),
    LUMENDROP_CONTRACT: ESCROW,
    ...extra,
  };
  const bindings = Object.entries(vars)
    .map(([k, v]) => `(name = ${JSON.stringify(k)}, text = ${JSON.stringify(v)})`)
    .join(", ");
  const config = join(dir, `config-${port}.capnp`);
  writeFileSync(
    config,
    `using Workerd = import "/workerd/workerd.capnp";
const config :Workerd.Config = (
  services = [
    (name = "front", worker = .front), (name = "sponsor", worker = .sponsor), (name = "naive", worker = .naive), (name = "shared", worker = .shared),
    (name = "world", external = (address = "127.0.0.1:${world.port}", http = ()))
  ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "front") ]
);
const front :Workerd.Worker = (
  modules = [ (name = "front.js", esModule = embed "front.js") ], ${COMPAT}, globalOutbound = "world",
  bindings = [ (name = "SPONSOR", service = "sponsor"), (name = "NAIVE", service = "naive"), (name = "SHARED", service = "shared"), (name = "WORLD", service = "world") ]
);
const naive :Workerd.Worker = (
  modules = [ (name = "naive.js", esModule = embed "naive.js") ], ${COMPAT}, globalOutbound = "world", bindings = [ (name = "STORE", text = "http://store.invalid") ]
);
const shared :Workerd.Worker = (
  modules = [ (name = "shared.js", esModule = embed "shared.js") ], ${COMPAT}, globalOutbound = "world", bindings = [ (name = "STORE", text = "http://store.invalid") ]
);
const sponsor :Workerd.Worker = (
  modules = [ (name = "worker.js", esModule = embed "worker.js") ], ${COMPAT}, globalOutbound = "world", bindings = [ ${bindings} ]
);
`,
  );
  let log = "";
  const child: ChildProcess = spawn(binary, ["serve", config], { stdio: ["ignore", "pipe", "pipe"] });
  child.stdout!.on("data", (d) => (log += String(d)));
  child.stderr!.on("data", (d) => (log += String(d)));
  const gone = new Promise<void>((r) => child.once("exit", () => r()));
  const base = `http://127.0.0.1:${port}`;
  for (let i = 0; ; i++) {
    if (await fetch(`${base}/__ready`).then((r) => r.ok, () => false)) break;
    if (i > 100 || child.exitCode !== null) throw new Error(`workerd did not start: ${log.slice(-2_000)}`);
    await wait(100);
  }
  const ask = async (path: string, init: RequestInit): Promise<Answer> => {
    const r = await fetch(base + path, { ...init, signal: AbortSignal.timeout(20_000) });
    const text = await r.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {
      /* a page or a sentence */
    }
    return { status: r.status, text, json };
  };
  return {
    world,
    get: (path, headers = {}) => ask(path, { headers }),
    post: (path, headers = {}, body = {}) => ask(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }),
    async stop() {
      world.release();
      child.kill("SIGTERM");
      await Promise.race([gone, wait(3_000).then(() => child.kill("SIGKILL"))]);
      world.server.closeAllConnections();
      world.server.close();
    },
  };
}

/* ------------------------------------------ the scenarios -------------------------------------- */

const DEAD = /request that has since ended/;
const healthy = (a: Answer) => a.status === 200 && a.json.service === "lumenia-sponsor" && !DEAD.test(a.text);
/** /v2-claim with an empty body, answered by its own validation: the request got past the kill switch. */
const judged = (a: Answer) => a.status === 400 && /required/.test(String(a.json.error)) && !DEAD.test(a.text);
const brief = (a: Answer) => `${a.status} ${a.text.slice(0, 90)}`;

const dir = mkdtempSync(join(tmpdir(), "lumenia-cancelled-"));
let failedToRun = "";
try {
  const binary = workerdBinary();
  await build({
    entryPoints: [resolve(here, "worker.ts")],
    outfile: join(dir, "worker.js"),
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2024",
    mainFields: ["browser", "module", "main"],
    conditions: ["workerd", "worker", "browser"],
    external: ["cloudflare:*", "workerd:*"],
    plugins: [nodeBuiltins],
    define: { "process.env.NODE_ENV": '"production"' },
    legalComments: "none",
    logLevel: "error",
  });
  await build({ stdin: { contents: SHARED, resolveDir: here, loader: "ts" }, outfile: join(dir, "shared.js"), bundle: true, format: "esm", target: "es2024", logLevel: "error" });
  writeFileSync(join(dir, "front.js"), FRONT);
  writeFileSync(join(dir, "naive.js"), NAIVE);
  console.log(`workerd ${WORKERD_VERSION}${process.env.WORKERD_BIN ? " (WORKERD_BIN)" : ""}, the Worker is ${Math.round(readFileSync(join(dir, "worker.js")).length / 1024)} KB`);

  console.log("\n[0] the trap is real in this runtime: a Worker that shares a promise the old way");
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("store");
    const leaver = i.get("/", { "x-to": "naive", "x-leaves": "n1" });
    await i.world.until("the naive read", () => i.world.count("store") === 1);
    await i.world.leave("n1");
    check("its visitor left", (await leaver).status === 499);
    i.world.release();
    const next = await i.get("/", { "x-to": "naive" });
    check("and the next visitor gets the runtime's refusal", next.status === 500 && DEAD.test(next.text), brief(next));
    await i.stop();
  }

  console.log("\n[1] lib/shared-read.ts: the request whose read others are waiting for is gone");
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("store");
    const leaver = i.get("/", { "x-to": "shared", "x-leaves": "s1" });
    await i.world.until("the shared read", () => i.world.count("store") === 1);
    const waiting = Array.from({ length: 12 }, () => i.get("/", { "x-to": "shared" }));
    await wait(400);
    check("twelve more wait for the same read", i.world.count("store") === 1, `${i.world.count("store")} store requests`);
    await i.world.leave("s1");
    check("the visitor left", (await leaver).status === 499);
    await i.world.until("a read to replace it", () => i.world.count("store") > 1);
    await wait(400);
    check("exactly one of them reads again", i.world.count("store") === 2, `${i.world.count("store")} store requests`);
    i.world.release();
    const answers = await Promise.all(waiting);
    check("and all twelve are answered", answers.every((a) => a.status === 200), answers.map(brief).join(" | ").slice(0, 200));
    const next = await i.get("/", { "x-to": "shared" });
    check("the next visitor too", next.status === 200, brief(next));
    await i.stop();
  }

  console.log("\n[2] /health: the visitor who started the store reads leaves");
  let readsOfOneHealth = 0;
  {
    const i = await freshIsolate(dir, binary);
    const first = await i.get("/health");
    readsOfOneHealth = i.world.count("store");
    check("a first look works and reads the store", healthy(first) && readsOfOneHealth > 0, `${readsOfOneHealth} store requests`);
    await i.stop();
  }
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("store");
    const leaver = i.get("/health", { "x-leaves": "a" });
    await i.world.until("the first store reads", () => i.world.count("store") > 0);
    await i.world.leave("a");
    check("the visitor left", (await leaver).status === 499);
    i.world.release();
    const health = await i.get("/health");
    check("the next /health is answered", healthy(health), brief(health));
    const claim = await i.post("/v2-claim");
    check("and so is the next claim", judged(claim), brief(claim));
    const name = await i.get("/handle?name=meric");
    check("and a name lookup", !DEAD.test(name.text) && name.status !== 500, brief(name));
    await i.stop();
  }

  console.log("\n[3] a claim: the visitor leaves while the kill switch is being read, and others wait for that read");
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("store");
    const leaver = i.post("/v2-claim", { "x-leaves": "c" });
    await i.world.until("the halt read", () => i.world.count("store") === 1);
    const waiting = Array.from({ length: 12 }, () => i.post("/v2-claim"));
    await wait(400);
    await i.world.leave("c");
    check("the visitor left", (await leaver).status === 499);
    await wait(400);
    check("their read is carried on: nobody has to read again", i.world.count("store") === 1, `${i.world.count("store")} store requests`);
    i.world.release();
    const answers = await Promise.all(waiting);
    check("and all twelve are answered by it", answers.every(judged) && i.world.count("store") === 1, `${answers.filter(judged).length} of 12, ${i.world.count("store")} store requests`);
    const claims = await Promise.all([i.post("/v2-claim"), i.post("/v2-claim"), i.post("/feebump")]);
    check("the next claims are judged on their own", claims.every(judged), claims.map(brief).join(" | "));
    check("/health too", healthy(await i.get("/health")));
    await i.stop();
  }

  console.log("\n[4] a burst on a cold isolate still costs one refresh");
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("store");
    const burst = Array.from({ length: 40 }, () => i.get("/health"));
    await i.world.until("the refresh", () => i.world.count("store") > 0);
    await wait(600);
    i.world.release();
    const answers = await Promise.all(burst);
    check("40 looks at /health make the store requests of one", answers.every(healthy) && i.world.count("store") === readsOfOneHealth, `${i.world.count("store")} store requests, one look makes ${readsOfOneHealth}`);
    await i.stop();
  }

  console.log("\n[5] KMS signing: the first visitor of a fresh isolate leaves before KMS answers");
  {
    const account = Keypair.random().publicKey();
    const i = await freshIsolate(dir, binary, { KMS_KEY_ID: "00000000-0000-0000-0000-000000000000", KMS_REGION: "eu-central-1", AWS_ACCESS_KEY_ID: "AKIATEST", AWS_SECRET_ACCESS_KEY: "test", SPONSOR_ACCOUNT_ID: account, SPONSOR_SECRET: "" });
    i.world.hold("kms");
    const leaver = i.post("/v2-claim", { "x-leaves": "d" });
    await i.world.until("the first GetPublicKey", () => i.world.count("kms") === 1);
    const waiting = [i.get("/health"), i.post("/v2-claim"), i.post("/v2-claim")];
    await wait(400);
    check("others wait for the same GetPublicKey", i.world.count("kms") === 1, `${i.world.count("kms")} KMS requests`);
    await i.world.leave("d");
    check("the visitor left", (await leaver).status === 499);
    await wait(400);
    i.world.release();
    const [health, ...claims] = await Promise.all(waiting);
    const signer = health!.json.signer as { kind?: string; publicKey?: string; available?: boolean } | undefined;
    check("the isolate starts all the same, with the KMS key", healthy(health!) && signer?.kind === "kms" && signer.publicKey === kmsKey.publicKey() && signer.available === true, JSON.stringify(signer));
    check("and the claims that waited are judged", claims.every(judged), claims.map(brief).join(" | "));
    check("on the one GetPublicKey call the visitor started", i.world.count("kms") === 1, `${i.world.count("kms")}`);
    await i.stop();
  }

  console.log("\n[6] a deposit: the sender closes the app before the answer comes");
  const body = { xdr: deposit.toXDR(), senderPublicKey: sender.publicKey() };
  {
    const i = await freshIsolate(dir, binary);
    const stayed = await i.post("/v2-deposit", {}, body);
    check("a sender who stays: confirmed, the link listed for its return, the fee settled", stayed.status === 200 && stayed.json.confirmed === true && i.world.listed().join() === `d:${linkHex}` && i.world.feeSettled(), `${brief(stayed)} ${i.world.listed().join()}`);
    await i.stop();
  }
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("send");
    const leaver = i.post("/v2-deposit", { "x-leaves": "e" }, body);
    await i.world.until("the deposit to be sent", () => i.world.count("send") === 1);
    await i.world.leave("e");
    check("one who leaves while the deposit is being sent", (await leaver).status === 499 && i.world.listed().length === 0);
    i.world.release();
    await i.world.until("the link to be listed", () => i.world.listed().length > 0).catch(() => undefined);
    check("...has the link listed for its return all the same", i.world.listed().join() === `d:${linkHex}`, i.world.listed().join());
    await i.world.until("the fee to be settled", () => i.world.feeSettled()).catch(() => undefined);
    check("...and the rest of the work done", i.world.count("look") === 1 && i.world.feeSettled(), `${i.world.count("look")} looks`);
    await i.stop();
  }
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("look");
    const leaver = i.post("/v2-deposit", { "x-leaves": "f" }, body);
    await i.world.until("the first look at the ledger", () => i.world.count("look") === 1);
    check("the link is on the list before the first look at the ledger", i.world.listed().join() === `d:${linkHex}`);
    await i.world.leave("f");
    check("one who leaves while the ledger is awaited", (await leaver).status === 499);
    i.world.release();
    await i.world.until("the fee to be settled", () => i.world.feeSettled()).catch(() => undefined);
    check("...has the fee settled with what the ledger charged", i.world.feeSettled() && i.world.listed().length === 1);
    await i.stop();
  }
} catch (e) {
  failedToRun = (e as Error).stack ?? String(e);
} finally {
  rmSync(dir, { recursive: true, force: true });
}
if (failedToRun) {
  console.error(`\nthe suite could not run to its end: ${failedToRun}`);
  fail++;
}
console.log(`\n${fail === 0 ? "✅" : "❌"} CANCELLED REQUEST SELF-TEST ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
