/**
 * A VISITOR WHO LEAVES MID-REQUEST, in the real Workers runtime (workerd), offline.
 *
 * Cloudflare cancels a request when its visitor goes away, and everything that request had in flight
 * dies with it. Until 2026-12-14 that could take a whole isolate down: the kill switch shared its
 * store read between requests, the visitor who had started the read left, and every later request of
 * that isolate failed on the dead promise (lib/shared-read.ts tells the story). The other suites run
 * in Node, which has no such rule, so this one runs the Worker itself:
 *
 *   world   a server on this machine that plays every other machine: the store, AWS KMS, anything
 *           else the Worker calls (`globalOutbound`), so nothing leaves here. It can HOLD an answer,
 *           which is how a request is caught in the middle of a read, without a timer or a guess.
 *   front   a Worker that stands where Cloudflare's edge stands: it passes a request on, and cancels
 *           it when the world says so.
 *   sponsor src/worker.ts, bundled with the project's own esbuild the way a deploy bundles it.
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
import { Keypair } from "@stellar/stellar-sdk";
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

type Kind = "store" | "kms" | "other";
interface Held {
  kind: Kind;
  answer: () => void;
}
const kmsKey = Keypair.random();
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

class World {
  /** Every request the Worker made, by kind. */
  readonly seen: Kind[] = [];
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
    const kind: Kind = target ? "kms" : req.url === "/pipeline" || /^\/(get|set|del|incr)\//.test(req.url ?? "") ? "store" : "other";
    const answer = () => {
      res.setHeader("content-type", "application/json");
      if (kind === "kms") {
        const spki = Buffer.concat([ED25519_SPKI_PREFIX, kmsKey.rawPublicKey()]).toString("base64");
        res.end(JSON.stringify(target.endsWith("GetPublicKey") ? { PublicKey: spki, KeySpec: "ECC_NIST_EDWARDS25519", KeyUsage: "SIGN_VERIFY" } : {}));
      } else if (kind === "store") {
        const commands: unknown = JSON.parse(body || "[]");
        res.end(JSON.stringify(Array.isArray(commands) && Array.isArray(commands[0]) ? commands.map(() => ({ result: null })) : { result: null }));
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

const FRONT = `export default { async fetch(req, env) {
  const url = new URL(req.url);
  if (url.pathname === "/__ready") return new Response("ready");
  const to = req.headers.get("x-to") === "naive" ? env.NAIVE : env.SPONSOR;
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
  post(path: string, headers?: Record<string, string>): Promise<Answer>;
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
    (name = "front", worker = .front), (name = "sponsor", worker = .sponsor), (name = "naive", worker = .naive),
    (name = "world", external = (address = "127.0.0.1:${world.port}", http = ()))
  ],
  sockets = [ (name = "http", address = "127.0.0.1:${port}", http = (), service = "front") ]
);
const front :Workerd.Worker = (
  modules = [ (name = "front.js", esModule = embed "front.js") ], ${COMPAT}, globalOutbound = "world",
  bindings = [ (name = "SPONSOR", service = "sponsor"), (name = "NAIVE", service = "naive"), (name = "WORLD", service = "world") ]
);
const naive :Workerd.Worker = (
  modules = [ (name = "naive.js", esModule = embed "naive.js") ], ${COMPAT}, globalOutbound = "world", bindings = [ (name = "STORE", text = "http://store.invalid") ]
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
    post: (path, headers = {}) => ask(path, { method: "POST", headers: { "content-type": "application/json", ...headers }, body: "{}" }),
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

  console.log("\n[1] /health: the visitor who started the store reads leaves");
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

  console.log("\n[2] a claim: the visitor leaves while the kill switch is being read");
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("store");
    const leaver = i.post("/v2-claim", { "x-leaves": "b" });
    await i.world.until("the halt read", () => i.world.count("store") === 1);
    await i.world.leave("b");
    check("the visitor left", (await leaver).status === 499);
    i.world.release();
    const claims = await Promise.all([i.post("/v2-claim"), i.post("/v2-claim"), i.post("/feebump")]);
    check("the next claims are judged on their own", claims.every(judged), claims.map(brief).join(" | "));
    check("/health too", healthy(await i.get("/health")));
    await i.stop();
  }

  console.log("\n[3] others are already waiting for that read when its visitor leaves");
  {
    const i = await freshIsolate(dir, binary);
    i.world.hold("store");
    const leaver = i.post("/v2-claim", { "x-leaves": "c" });
    await i.world.until("the halt read", () => i.world.count("store") === 1);
    const waiting = Array.from({ length: 12 }, () => i.post("/v2-claim"));
    await wait(400);
    check("twelve more claims wait for the same read", i.world.count("store") === 1, `${i.world.count("store")} store requests`);
    await i.world.leave("c");
    check("the visitor left", (await leaver).status === 499);
    await i.world.until("a read to replace it", () => i.world.count("store") > 1);
    await wait(400);
    check("exactly one of them reads again", i.world.count("store") === 2, `${i.world.count("store")} store requests`);
    const t0 = Date.now();
    i.world.release();
    const answers = await Promise.all(waiting);
    check("and all twelve are answered", answers.every(judged), `${answers.filter(judged).length} of 12, ${Date.now() - t0} ms after the store answered`);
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
    await i.world.until("a GetPublicKey to replace it", () => i.world.count("kms") > 1);
    i.world.release();
    const [health, ...claims] = await Promise.all(waiting);
    const signer = health!.json.signer as { kind?: string; publicKey?: string; available?: boolean } | undefined;
    check("the isolate starts all the same, with the KMS key", healthy(health!) && signer?.kind === "kms" && signer.publicKey === kmsKey.publicKey() && signer.available === true, JSON.stringify(signer));
    check("and the claims that waited are judged", claims.every(judged), claims.map(brief).join(" | "));
    check("on two GetPublicKey calls in all", i.world.count("kms") === 2, `${i.world.count("kms")}`);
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
