/**
 * CANARY TESTS (offline): lib/canary.ts against a fake sponsor, a fake Horizon and a fake Soroban
 * RPC that share one fake ledger, plus the usage-number exclusion (CANARY_ACCOUNTS).
 *
 * The fake sponsor checks what the real routes check that matters here: the deposit is one
 * sender-sourced, sender-signed `deposit` call on the current escrow with the browser's argument
 * types; the claim's signature verifies against the link key over the escrow's claim message. It
 * then moves the cent on the fake ledger, so "the same cent circulates" is a balance assertion.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:canary
 */
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import {
  Account,
  Address,
  Keypair,
  Networks,
  SorobanDataBuilder,
  StrKey,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import {
  CANARY_NETWORKS,
  CANARY_STROOPS,
  chooseDirection,
  canaryExitCode,
  describeResult,
  runCanary,
  stroopsToUsdc,
  usdcToStroops,
  type CanaryDeps,
  type CanaryResult,
  type CanaryState,
} from "./lib/canary.js";
import { claimMessageBytes } from "./lib/claim-message.js";
import { aidOf, canaryAccounts, canaryAids, isCanaryAccount } from "./lib/canary-accounts.js";
import { eventsSummary, excludedAids, recordEvent } from "./lib/events.js";

let pass = 0,
  fail = 0;
const check = (n: string, ok: boolean, d = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${n}${d ? `  (${d})` : ""}`);
  ok ? pass++ : fail++;
};

const NET = CANARY_NETWORKS.testnet;
const ISSUER = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const A = Keypair.random();
const B = Keypair.random();

/* -- the fake ledger -------------------------------------------------------------------------- */

interface FakeDrop {
  sender: string;
  amount: bigint;
  expiry: bigint;
  claimed: boolean;
}

type DepositMode = "ok" | "refuse403" | "undecided-landed" | "undecided-never" | "drop-connection" | "page503-landed" | "busy503";
type ClaimMode = "ok" | "never-lands" | "refuse";
/** What the fake RPC says the escrow's claim_message is: the real bytes, other bytes, or no answer. */
type MessageMode = "ok" | "differs" | "unreadable";

class World {
  accounts = new Set<string>();
  trust = new Set<string>();
  usdc = new Map<string, bigint>();
  seq = new Map<string, bigint>();
  drops = new Map<string, FakeDrop>();
  txs = new Map<string, { status: "SUCCESS" | "FAILED"; ledger: number; createdAt: number }>();
  ledger = 5000;
  clock = Date.now();
  depositMode: DepositMode = "ok";
  claimMode: ClaimMode = "ok";
  messageMode: MessageMode = "ok";
  health: Record<string, unknown> = {
    network: "testnet",
    version: { id: "fake0001-0000", tag: "fakever" },
    halt: { halted: false, source: null, reason: null },
    contract: NET.contract,
    usdcCode: "USDC",
    usdcIssuer: ISSUER,
  };
  requests: { method: string; url: string; body: unknown }[] = [];
  /** How often the escrow's claim_message was asked for, and at which request count the first ask came. */
  messageReads = 0;
  stateAtDeposit: CanaryState | null = null;
  state: CanaryState | null = null;
  depositTx: Transaction | null = null;
  depositTxBuiltAt = 0;

  addAccount(k: string, usdc: bigint | null) {
    this.accounts.add(k);
    this.seq.set(k, 100n);
    if (usdc !== null) {
      this.trust.add(k);
      this.usdc.set(k, usdc);
    }
  }
  total(): bigint {
    let t = 0n;
    for (const v of this.usdc.values()) t += v;
    for (const d of this.drops.values()) if (!d.claimed) t += d.amount;
    return t;
  }
  close(hash: string, status: "SUCCESS" | "FAILED" = "SUCCESS") {
    this.ledger += 1;
    this.txs.set(hash, { status, ledger: this.ledger, createdAt: Math.floor(this.clock / 1000) });
  }
}

/**
 * LumenDrop's claim message, written out here a second time on purpose: the fake escrow and the fake
 * sponsor must hold the canary to the contract's layout, not to whatever lib/claim-message.ts builds.
 */
function claimMessage(contract: string, kind: number, linkHex: string, payout: string, passphrase: string = NET.passphrase): Buffer {
  return Buffer.concat([
    Buffer.from([kind === 2 ? 2 : 1]),
    createHash("sha256").update(passphrase).digest(),
    Address.fromString(contract).toScVal().toXDR(),
    Buffer.from(linkHex, "hex"),
    Address.fromString(payout).toScVal().toXDR(),
  ]);
}

function rawSimSuccess(w: World, retval: xdr.ScVal) {
  return rpc.parseRawSimulation({
    id: "1",
    latestLedger: w.ledger,
    minResourceFee: "100",
    transactionData: new SorobanDataBuilder().build().toXDR("base64"),
    results: [{ auth: [], xdr: retval.toXDR("base64") }],
    cost: { cpuInsns: "0", memBytes: "0" },
  } as unknown as rpc.Api.RawSimulateTransactionResponse);
}

function rawSimError(w: World, error: string) {
  return rpc.parseRawSimulation({ id: "1", latestLedger: w.ledger, error } as unknown as rpc.Api.RawSimulateTransactionResponse);
}

function dropScVal(d: FakeDrop): xdr.ScVal {
  return xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("amount"), val: nativeToScVal(d.amount, { type: "i128" }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("claimed"), val: xdr.ScVal.scvBool(d.claimed) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("expiry"), val: nativeToScVal(d.expiry, { type: "u64" }) }),
    new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("sender"), val: Address.fromString(d.sender).toScVal() }),
  ]);
}

function invoked(tx: Transaction): { contract: string; fn: string; args: xdr.ScVal[] } {
  if (tx.operations.length !== 1 || tx.operations[0]!.type !== "invokeHostFunction") throw new Error("not one invokeHostFunction");
  const op = tx.operations[0] as unknown as { func: xdr.HostFunction };
  const ic = op.func.invokeContract();
  return { contract: Address.fromScAddress(ic.contractAddress()).toString(), fn: ic.functionName().toString(), args: ic.args() };
}

function fakeRpc(w: World): CanaryDeps["rpc"] {
  return {
    async getAccount(address) {
      if (!w.accounts.has(address)) throw new Error(`Account not found: ${address}`);
      return new Account(address, w.seq.get(address)!.toString());
    },
    async simulateTransaction(tx) {
      const { contract, fn, args } = invoked(tx);
      if (contract !== NET.contract) return rawSimError(w, "HostError: no such contract");
      if (fn === "deposit") {
        const from = scValToNative(args[0]!) as string;
        const amount = scValToNative(args[2]!) as bigint;
        if ((w.usdc.get(from) ?? 0n) < amount) return rawSimError(w, "HostError: Error(Contract, #10) balance is not sufficient");
        return rawSimSuccess(w, xdr.ScVal.scvVoid());
      }
      if (fn === "claim_message") {
        const kind = Number(scValToNative(args[0]!));
        const link = Buffer.from(scValToNative(args[1]!) as Uint8Array).toString("hex");
        const payout = scValToNative(args[2]!) as string;
        w.messageReads += 1;
        if (w.messageMode === "unreadable") return rawSimError(w, "HostError: the escrow could not be read");
        // "differs": a message naming another payout, the bytes a dishonest RPC would want signed.
        return rawSimSuccess(w, xdr.ScVal.scvBytes(claimMessage(contract, kind, link, w.messageMode === "differs" ? Keypair.random().publicKey() : payout)));
      }
      if (fn === "get_drop") {
        const link = Buffer.from(scValToNative(args[0]!) as Uint8Array).toString("hex");
        const d = w.drops.get(link);
        return rawSimSuccess(w, d ? dropScVal(d) : xdr.ScVal.scvVoid());
      }
      return rawSimError(w, `no such function ${fn}`);
    },
    async getTransaction(hash) {
      const t = w.txs.get(hash);
      return t ? { status: t.status, ledger: t.ledger, createdAt: t.createdAt } : { status: "NOT_FOUND" };
    },
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function fakeFetch(w: World): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = init?.body ? JSON.parse(String(init.body)) : undefined;
    w.requests.push({ method, url, body });
    w.clock += 1500; // every request costs a second and a half of virtual time
    if (url === `${NET.sponsorUrl}/health`) return json(200, w.health);
    const acct = url.match(new RegExp(`^${NET.horizonUrl}/accounts/(G[A-Z2-7]{55})$`));
    if (acct) {
      const id = acct[1]!;
      if (!w.accounts.has(id)) return json(404, { status: 404 });
      const balances: unknown[] = [{ asset_type: "native", balance: "1.5000000" }];
      if (w.trust.has(id)) balances.push({ asset_type: "credit_alphanum4", asset_code: "USDC", asset_issuer: ISSUER, balance: stroopsToUsdc(w.usdc.get(id) ?? 0n) });
      return json(200, { id, balances });
    }
    if (method === "POST" && url === `${NET.sponsorUrl}/v2-deposit`) return deposit(w, body);
    if (method === "POST" && url === `${NET.sponsorUrl}/v2-claim`) return claim(w, body);
    return json(404, { error: "not found" });
  }) as typeof fetch;
}

function deposit(w: World, body: { xdr: string; senderPublicKey: string }): Response {
  w.stateAtDeposit = w.state ? (JSON.parse(JSON.stringify(w.state)) as CanaryState) : null;
  const tx = TransactionBuilder.fromXDR(body.xdr, Networks.TESTNET) as Transaction;
  w.depositTx = tx;
  if (tx.source !== body.senderPublicKey) return json(400, { error: "inner source is not the sender" });
  const sender = Keypair.fromPublicKey(body.senderPublicKey);
  if (!tx.signatures.some((s) => sender.verify(tx.hash(), s.signature()))) return json(400, { error: "not signed by the sender" });
  const { contract, fn, args } = invoked(tx);
  if (contract !== NET.contract || fn !== "deposit") return json(400, { error: "not a deposit on the current escrow" });
  const from = scValToNative(args[0]!) as string;
  const link = Buffer.from(scValToNative(args[1]!) as Uint8Array).toString("hex");
  const amount = scValToNative(args[2]!) as bigint;
  const expiry = scValToNative(args[3]!) as bigint;
  if (from !== body.senderPublicKey) return json(400, { error: "from is not the sender" });
  if (w.depositMode === "refuse403") return json(403, { error: "pilot: this wallet is not on the pilot allowlist" });
  if (w.depositMode === "busy503") return json(503, { error: "the network is busy; try again shortly" });
  const hash = createHash("sha256").update(`fb|${tx.hash().toString("hex")}`).digest("hex");
  const apply = () => {
    w.usdc.set(from, (w.usdc.get(from) ?? 0n) - amount);
    w.drops.set(link, { sender: from, amount, expiry, claimed: false });
    w.seq.set(from, w.seq.get(from)! + 1n);
    w.close(hash);
  };
  if (w.depositMode === "undecided-never") return json(202, { hash, confirmed: false });
  apply();
  if (w.depositMode === "undecided-landed") return json(202, { hash, confirmed: false });
  if (w.depositMode === "page503-landed") return new Response("<html><title>Worker exceeded resource limits | Cloudflare</title></html>", { status: 503 });
  if (w.depositMode === "drop-connection") throw new TypeError("fetch failed: socket hang up");
  return json(200, { hash, confirmed: true });
}

function claim(w: World, body: Record<string, string>): Response {
  const { method, linkHex, payout, sigHex, contract } = body as Record<string, string>;
  if (method !== "claim" || contract !== NET.contract) return json(400, { error: "bad claim request" });
  const d = w.drops.get(linkHex!);
  if (!d || d.claimed) return json(400, { error: "no such open drop" });
  const linkKey = Keypair.fromPublicKey(StrKey.encodeEd25519PublicKey(Buffer.from(linkHex!, "hex")));
  if (!linkKey.verify(claimMessage(contract!, 1, linkHex!, payout!), Buffer.from(sigHex!, "hex"))) return json(400, { error: "bad signature" });
  if (w.claimMode === "refuse") return json(400, { error: "relay refused: simulation failed" });
  const hash = createHash("sha256").update(`claim|${linkHex}|${payout}|${w.clock}`).digest("hex");
  if (w.claimMode === "never-lands") return json(202, { hash, confirmed: false });
  d.claimed = true;
  w.usdc.set(payout!, (w.usdc.get(payout!) ?? 0n) + d.amount);
  w.close(hash);
  return json(200, { hash, confirmed: true });
}

function deps(w: World, linkKeys: Keypair[] = []): CanaryDeps {
  return {
    rpc: fakeRpc(w),
    fetch: fakeFetch(w),
    now: () => w.clock,
    sleep: async (ms) => {
      w.clock += ms;
    },
    newLinkKey: () => {
      const k = Keypair.random();
      linkKeys.push(k);
      return k;
    },
    linkKeyFromSecret: (s) => Keypair.fromSecret(s),
    loadState: async () => (w.state ? (JSON.parse(JSON.stringify(w.state)) as CanaryState) : null),
    saveState: async (s) => {
      w.state = JSON.parse(JSON.stringify(s)) as CanaryState;
    },
  };
}

function freshWorld(aUsdc: bigint | null = CANARY_STROOPS, bUsdc: bigint | null = 0n): World {
  const w = new World();
  w.addAccount(A.publicKey(), aUsdc);
  w.addAccount(B.publicKey(), bUsdc);
  return w;
}

const cfg = { network: NET, a: A, b: B };
const posts = (w: World, path: string) => w.requests.filter((r) => r.method === "POST" && r.url.endsWith(path));

/* -- 1. happy path, both directions -------------------------------------------------------- */

console.log("\n[1] A -> B: one cent funded by link and claimed through the public routes");
{
  const w = freshWorld();
  const keys: Keypair[] = [];
  const accountsBefore = new Set(w.accounts);
  const r = await runCanary(cfg, deps(w, keys));
  check("passes", r.outcome === "ok", describeResult(r));
  check("direction A->B", r.direction === "A->B" && r.from === A.publicKey() && r.to === B.publicKey());
  check("the cent moved from A to B", w.usdc.get(A.publicKey()) === 0n && w.usdc.get(B.publicKey()) === CANARY_STROOPS);
  check("and nothing else moved (one cent in the whole world)", w.total() === CANARY_STROOPS);
  check("no account was created", w.accounts.size === accountsBefore.size && [...w.accounts].every((a) => accountsBefore.has(a)));
  check("one deposit and one claim were posted", posts(w, "/v2-deposit").length === 1 && posts(w, "/v2-claim").length === 1);
  check("deposit and claim hashes recorded", /^[0-9a-f]{64}$/.test(r.depositHash ?? "") && /^[0-9a-f]{64}$/.test(r.claimHash ?? ""));
  check("funding-to-claim seconds recorded", typeof r.fundToClaimSeconds === "number" && r.fundToClaimSeconds! > 0 && r.fundToClaimSeconds! >= r.claimSeconds!, `${r.fundToClaimSeconds} s`);
  check("ledger seconds recorded", typeof r.ledgerSeconds === "number" && r.depositLedger! < r.claimLedger!);
  check("balances after the run", r.balances?.a === "0.0000000" && r.balances?.b === "0.0100000", JSON.stringify(r.balances));
  check("state: nothing pending, A sent last", w.state?.pending === null && w.state?.lastSender === A.publicKey());
  check("the escrow's own claim_message was read once, after the claim, and equals the signed bytes", r.messageChecked === true && w.messageReads === 1);

  console.log("\n[2] wire parity with the browser (apps/web/lib/lumendrop.ts)");
  const dep = posts(w, "/v2-deposit")[0]!.body as Record<string, unknown>;
  check("/v2-deposit body keys are exactly {xdr, senderPublicKey}", JSON.stringify(Object.keys(dep)) === JSON.stringify(["xdr", "senderPublicKey"]));
  const clm = posts(w, "/v2-claim")[0]!.body as Record<string, unknown>;
  check("/v2-claim body keys are exactly {method, linkHex, payout, sigHex, contract}", JSON.stringify(Object.keys(clm)) === JSON.stringify(["method", "linkHex", "payout", "sigHex", "contract"]));
  check("claim method is 'claim' on the current escrow, payout B", clm.method === "claim" && clm.contract === NET.contract && clm.payout === B.publicKey());
  const tx = w.depositTx!;
  const { fn, args } = invoked(tx);
  check("the deposit is one deposit(from, link, amount, expiry) call", fn === "deposit" && args.length === 4);
  check("argument types: Address, Bytes(32), i128, u64", args[0]!.switch().name === "scvAddress" && args[1]!.switch().name === "scvBytes" && args[1]!.bytes().length === 32 && args[2]!.switch().name === "scvI128" && args[3]!.switch().name === "scvU64");
  check("amount is 0.01 USDC (100000 stroops)", scValToNative(args[2]!) === 100_000n);
  const expiry = Number(scValToNative(args[3]!) as bigint);
  const fundAt = Math.floor(new Date(r.at).getTime() / 1000);
  check("expiry is the browser's default, about 7 days out", expiry - fundAt > 7 * 24 * 3600 - 120 && expiry - fundAt <= 7 * 24 * 3600 + 60, `${expiry - fundAt} s`);
  check("inner fee bid is the browser's 2,000,000 stroops", tx.fee === "2000000", tx.fee);
  const maxTime = Number(tx.timeBounds?.maxTime ?? 0);
  check("time bound is the browser's 120 s", maxTime - Math.floor(Date.now() / 1000) <= 120 && maxTime - Math.floor(Date.now() / 1000) > 60);
  check("the link key in the deposit is the one the claim used", Buffer.from(scValToNative(args[1]!) as Uint8Array).toString("hex") === clm.linkHex && clm.linkHex === r.linkHex);
  check("the pending link was saved BEFORE /v2-deposit left", w.stateAtDeposit?.pending?.linkHex === r.linkHex && typeof w.stateAtDeposit?.pending?.linkSecret === "string");
  const secret = keys[0]!.secret();
  check("no link secret in the result, the log line or the description", !JSON.stringify(r).includes(secret) && !describeResult(r).includes(secret));

  const src = readFileSync(new URL("../../web/lib/lumendrop.ts", import.meta.url), "utf8");
  check("browser still bids fee \"2000000\" with a 120 s bound on deposit", src.includes('fee: "2000000"') && src.includes(".setTimeout(120)"));
  check("browser still posts {xdr, senderPublicKey} to /v2-deposit", src.includes("JSON.stringify({ xdr: prepared.toXDR(), senderPublicKey: sender })"));
  check("browser still posts {method, linkHex, payout, sigHex, contract} to /v2-claim", src.includes("JSON.stringify({ method, linkHex, payout: opts.payout, sigHex, contract })"));
  check(
    "the claim's signature is over the message built on this side, for payout B",
    keys[0]!.verify(claimMessage(NET.contract, 1, String(clm.linkHex), B.publicKey()), Buffer.from(String(clm.sigHex), "hex")),
  );
  check(
    "browser builds the same message itself and signs only that",
    src.includes("claimMessageBytes({ group: opts.group === true, passphrase: net.passphrase, contract, linkPublicKey: link.rawPublicKey(), payout: opts.payout })") &&
      src.includes("link.sign(message)") &&
      !src.includes('"claim_message",'),
  );
  const body = (text: string) => /export function claimMessageBytes\([^)]*\): Buffer \{[\s\S]*?\n\}/.exec(text)?.[0] ?? "";
  const mineSrc = readFileSync(new URL("./lib/claim-message.ts", import.meta.url), "utf8");
  check("the browser's claimMessageBytes and this copy are the same code", body(src).length > 200 && body(src) === body(mineSrc));
  // From the first function to the end of the file: the header of each says where the other one is.
  const rule = (path: string) => /export function isSponsorRefusal[\s\S]*/.exec(readFileSync(new URL(path, import.meta.url), "utf8"))?.[0] ?? "";
  check("the browser's rule for an answer that decides nothing and this copy are the same code", rule("./lib/sponsor-answer.ts").length > 400 && rule("./lib/sponsor-answer.ts") === rule("../../web/lib/sponsor-answer.ts") && src.includes("return decidesNothing(status, text) || (ok && depositHashOf(text) === \"\");"));
  check("browser's default expiry is still 7 days", src.includes("7 * 24 * 3600"));
  check("browser's claim settle window is still 60 s + 20 s", src.includes("CLAIM_SETTLE = { timeboundMs: 60_000, marginMs: 20_000, stepMs: 2_000 }"));

  console.log("\n[3] the next run sends the same cent back: B -> A");
  const r2 = await runCanary(cfg, deps(w));
  check("passes", r2.outcome === "ok", describeResult(r2));
  check("direction B->A", r2.direction === "B->A" && r2.from === B.publicKey() && r2.to === A.publicKey());
  check("the cent is back in A", w.usdc.get(A.publicKey()) === CANARY_STROOPS && w.usdc.get(B.publicKey()) === 0n);
  check("still one cent in the whole world", w.total() === CANARY_STROOPS);
  check("still no account created", w.accounts.size === 2);
  check("B sent last", w.state?.lastSender === B.publicKey());
}

/* -- 2. failures ----------------------------------------------------------------------------- */

console.log("\n[4] a refused deposit (the mainnet pilot gate's 403) fails, pages, and moves nothing");
{
  const w = freshWorld();
  w.depositMode = "refuse403";
  const r = await runCanary(cfg, deps(w));
  check("fails as deposit_refused", r.outcome === "failed" && r.failure === "deposit_refused", r.error);
  check("the error names the pilot gate and what to check", /pilot/.test(r.error ?? "") && /approved/.test(r.error ?? ""));
  check("no claim was attempted", posts(w, "/v2-claim").length === 0);
  check("nothing moved", w.usdc.get(A.publicKey()) === CANARY_STROOPS && w.drops.size === 0);
  check("nothing left pending (nothing was submitted)", w.state?.pending === null);
}

console.log("\n[5] an undecided deposit (202) is settled by reading the escrow");
{
  const w = freshWorld();
  w.depositMode = "undecided-landed";
  const r = await runCanary(cfg, deps(w));
  check("a 202 whose drop landed passes", r.outcome === "ok", describeResult(r));
  check("the cent moved", w.usdc.get(B.publicKey()) === CANARY_STROOPS);
}
{
  const w = freshWorld();
  w.depositMode = "drop-connection";
  const r = await runCanary(cfg, deps(w));
  check("a dropped connection after the sponsor submitted passes (the escrow says it landed)", r.outcome === "ok", describeResult(r));
}
{
  const w = freshWorld();
  w.depositMode = "page503-landed";
  const r = await runCanary(cfg, deps(w));
  check("a 503 page of the platform's over a deposit that landed passes: it is not the sponsor's refusal", r.outcome === "ok", describeResult(r));
  check("...and the cent moved, its link never forgotten", w.usdc.get(B.publicKey()) === CANARY_STROOPS && w.state?.pending === null);
}
{
  const w = freshWorld();
  w.depositMode = "busy503";
  const r = await runCanary(cfg, deps(w));
  check("the sponsor's own 503 is a refusal: fails as deposit_refused, nothing moved, nothing pending", r.outcome === "failed" && r.failure === "deposit_refused" && w.usdc.get(A.publicKey()) === CANARY_STROOPS && w.state?.pending === null, r.error);
}
{
  const w = freshWorld();
  w.depositMode = "undecided-never";
  const r = await runCanary(cfg, deps(w));
  check("a 202 whose deposit never lands fails as deposit_not_landed", r.outcome === "failed" && r.failure === "deposit_not_landed", r.error);
  check("...only after the signed deposit could no longer be included", w.clock >= Number(w.depositTx!.timeBounds!.maxTime) * 1000);
  check("...with nothing moved and nothing pending", w.usdc.get(A.publicKey()) === CANARY_STROOPS && w.state?.pending === null);
}

console.log("\n[6] a claim that never lands fails, keeps the link, and the next run finishes it");
{
  const w = freshWorld();
  w.claimMode = "never-lands";
  const r = await runCanary(cfg, deps(w));
  check("fails as claim_not_landed", r.outcome === "failed" && r.failure === "claim_not_landed", r.error);
  check("the deposit landed: the cent is in escrow", w.drops.get(r.linkHex!)?.claimed === false && w.usdc.get(A.publicKey()) === 0n);
  check("the link stays pending in the state file", w.state?.pending?.linkHex === r.linkHex && w.state?.pending?.to === B.publicKey());
  check("the settle waited out the claim's time bound plus margin", w.requests.length > 10);
  w.claimMode = "ok";
  const r2 = await runCanary(cfg, deps(w));
  check("the next run passes", r2.outcome === "ok", describeResult(r2));
  check("it finished the pending link into B first", r2.recovered?.result === "claimed" && r2.recovered.linkHex === r.linkHex);
  check("then sent the cent back B -> A with a fresh link", r2.direction === "B->A" && r2.linkHex !== r.linkHex);
  check("one cent in the whole world, back in A", w.total() === CANARY_STROOPS && w.usdc.get(A.publicKey()) === CANARY_STROOPS);
}

console.log("\n[7] a stuck cent (both accounts empty, nothing pending) fails loudly");
{
  const w = freshWorld(0n, 0n);
  const r = await runCanary(cfg, deps(w));
  check("fails as stuck", r.outcome === "failed" && r.failure === "stuck", r.error);
  check("the page says where to look", /stuck/.test(r.error ?? "") && (r.error ?? "").includes(NET.contract));
  check("nothing was posted", posts(w, "/v2-deposit").length === 0);
}

console.log("\n[8] the other ways a run can fail or stop");
{
  const w = freshWorld();
  w.claimMode = "refuse";
  const r = await runCanary(cfg, deps(w));
  check("a refused claim fails as claim_refused and keeps the link", r.failure === "claim_refused" && w.state?.pending?.linkHex === r.linkHex, r.error);
}
{
  const w = freshWorld();
  w.health = { ...w.health, halt: { halted: true, source: "kv", reason: "drill" } };
  const r = await runCanary(cfg, deps(w));
  check("a halted sponsor is a skip, not a page, and nothing is sent", r.outcome === "skipped" && posts(w, "/v2-deposit").length === 0, r.error);
}
{
  const w = freshWorld();
  w.health = { ...w.health, contract: "CDVZN53VQ4B2B33WMWKQXLZ6CHBSXDYVYK7TC5YFZDSHEZ5ZP5XUST6S" };
  const r = await runCanary(cfg, deps(w));
  check("a sponsor relaying to another escrow than the web app's fails as escrow_mismatch", r.failure === "escrow_mismatch" && posts(w, "/v2-deposit").length === 0);
}
{
  const w = freshWorld();
  w.health = { ...w.health, network: "mainnet" };
  check("a sponsor on the wrong network fails as wrong_network", (await runCanary(cfg, deps(w))).failure === "wrong_network");
}
{
  const w = freshWorld(CANARY_STROOPS, null);
  const r = await runCanary(cfg, deps(w));
  check("an account without a USDC trustline fails as setup (no account is ever created)", r.failure === "setup" && /trustline/.test(r.error ?? ""), r.error);
}
{
  const w = new World();
  w.addAccount(A.publicKey(), CANARY_STROOPS);
  const r = await runCanary(cfg, deps(w));
  check("a missing account fails as setup", r.failure === "setup" && /does not exist/.test(r.error ?? ""), r.error);
}
{
  const w = freshWorld();
  const d = deps(w);
  d.fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;
  check("an unreachable sponsor fails as health_unreachable", (await runCanary(cfg, d)).failure === "health_unreachable");
}

console.log("\n[8b] the claim message: built here, held to the deployed escrows' own bytes, and compared after each claim");
{
  /* What the deployed escrows returned from claim_message on 2026-12-11 for link key 01..20: the
     current testnet escrow and the mainnet one, a single link, a group share, a contract payout.
     The same vectors hold the browser's copy (apps/web/lib/lumendrop.selftest.ts). */
  const VECTORS: { net: "testnet" | "public"; contract: string; group: boolean; payout: string; hex: string }[] = [
    { net: "testnet", contract: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3", group: false, payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", hex: "01cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001182476af8ae145f8fc82979f5fe092ea226038b4beddc0df4d5c0d74e2c6a6dd0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f200000001200000000000000000000000000000000000000000000000000000000000000000000000000000000" },
    { net: "testnet", contract: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3", group: true, payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", hex: "02cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001182476af8ae145f8fc82979f5fe092ea226038b4beddc0df4d5c0d74e2c6a6dd0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f200000001200000000000000000000000000000000000000000000000000000000000000000000000000000000" },
    { net: "testnet", contract: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3", group: false, payout: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", hex: "01cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd4720000001200000001182476af8ae145f8fc82979f5fe092ea226038b4beddc0df4d5c0d74e2c6a6dd0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b" },
    { net: "public", contract: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", group: false, payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", hex: "017ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f200000001200000000000000000000000000000000000000000000000000000000000000000000000000000000" },
    { net: "public", contract: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", group: true, payout: "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF", hex: "027ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f200000001200000000000000000000000000000000000000000000000000000000000000000000000000000000" },
    { net: "public", contract: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", group: false, payout: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4", hex: "017ac33997544e3175d266bd022439b22cdb16508c01163f26e5cb2a3e1045a979000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20000000120000000105d4e21ab90954f784b8bea11bcc9822ee8a5486acd549ccf140b10a9da4c88b" },
  ];
  const LINK_01_20 = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  const passphraseOf = (net: "testnet" | "public") => (net === "public" ? CANARY_NETWORKS.mainnet.passphrase : CANARY_NETWORKS.testnet.passphrase);
  check(
    "lib/claim-message.ts gives the escrows' own bytes for all six vectors",
    VECTORS.every((v) => claimMessageBytes({ group: v.group, passphrase: passphraseOf(v.net), contract: v.contract, linkPublicKey: LINK_01_20, payout: v.payout }).toString("hex") === v.hex),
  );
  check(
    "...and so does this file's own second copy of the layout, the one the fake escrow answers with",
    VECTORS.every((v) => claimMessage(v.contract, v.group ? 2 : 1, Buffer.from(LINK_01_20).toString("hex"), v.payout, passphraseOf(v.net)).toString("hex") === v.hex),
  );
  check("the vectors name the escrows the canary runs against", VECTORS.some((v) => v.contract === CANARY_NETWORKS.testnet.contract) && VECTORS.some((v) => v.contract === CANARY_NETWORKS.mainnet.contract));
  let refusedShort = false;
  try {
    claimMessageBytes({ group: false, passphrase: NET.passphrase, contract: NET.contract, linkPublicKey: new Uint8Array(31), payout: A.publicKey() });
  } catch {
    refusedShort = true;
  }
  check("a link key that is not 32 bytes is refused", refusedShort);
}
{
  const w = freshWorld();
  w.messageMode = "differs";
  const r = await runCanary(cfg, deps(w));
  check(
    "an RPC that answers claim_message with other bytes: the canary never signed them, so its claim still lands",
    w.usdc.get(B.publicKey()) === CANARY_STROOPS && posts(w, "/v2-claim").length === 1 && /^[0-9a-f]{64}$/.test(r.claimHash ?? ""),
    describeResult(r),
  );
  check("...and the run fails as claim_message_mismatch, naming the first byte that differs (the payout's) and the RPC", r.outcome === "failed" && r.failure === "claim_message_mismatch" && Number(/from byte (\d+): the escrow's [0-9a-f]+ \(149 bytes in all\), the signed [0-9a-f]+ \(149 bytes in all\)/.exec(r.error ?? "")?.[1] ?? 0) >= 117 && /the RPC that answered/.test(r.error ?? ""), r.error);
  check("...with nothing left pending (the cent arrived)", w.state?.pending === null && w.state?.lastSender === A.publicKey());
}
{
  const w = freshWorld();
  w.messageMode = "differs";
  w.claimMode = "refuse";
  const r = await runCanary(cfg, deps(w));
  check(
    "a refused claim while the escrow's message differs is the mismatch's page, with the refusal in it, and the link is kept",
    r.failure === "claim_message_mismatch" && /the claim itself: .*relay refused/.test(r.error ?? "") && w.state?.pending?.linkHex === r.linkHex,
    r.error,
  );
}
{
  const w = freshWorld();
  w.messageMode = "unreadable";
  const r = await runCanary(cfg, deps(w));
  check("an escrow message that cannot be read decides nothing: the run passes and says the check was not made", r.outcome === "ok" && r.messageChecked === false && w.usdc.get(B.publicKey()) === CANARY_STROOPS, describeResult(r));
}
{
  const w = freshWorld();
  w.claimMode = "never-lands";
  const first = await runCanary(cfg, deps(w));
  w.claimMode = "ok";
  w.messageReads = 0;
  const second = await runCanary(cfg, deps(w));
  check(
    "a previous run's link is finished with the same locally built message (the fake sponsor checks the signature)",
    first.failure === "claim_not_landed" && second.recovered?.result === "claimed",
    `${first.failure} then ${JSON.stringify(second.recovered)}`,
  );
}

console.log("\n[9] direction rules");
{
  const a = A.publicKey(),
    b = B.publicKey();
  check("only A holds a cent: A->B", chooseDirection(CANARY_STROOPS, 0n, undefined, a, b) === "A->B");
  check("only B holds a cent: B->A", chooseDirection(0n, CANARY_STROOPS, a, a, b) === "B->A");
  check("neither: null (stuck)", chooseDirection(99_999n, 0n, undefined, a, b) === null);
  check("both (a top-up): alternate after A", chooseDirection(CANARY_STROOPS, CANARY_STROOPS, a, a, b) === "B->A");
  check("both: alternate after B", chooseDirection(CANARY_STROOPS, CANARY_STROOPS, b, a, b) === "A->B");
  check("both, no history: the larger balance", chooseDirection(CANARY_STROOPS, 2n * CANARY_STROOPS, undefined, a, b) === "B->A");
  check("amount parsing round-trips", usdcToStroops("0.0100000") === CANARY_STROOPS && stroopsToUsdc(CANARY_STROOPS) === "0.0100000" && usdcToStroops("12") === 120_000_000n);
}

/* -- 3. the usage-number exclusion -------------------------------------------------------------- */

console.log("\n[10] canary transfers are excluded from every usage number (CANARY_ACCOUNTS)");
{
  const a = A.publicKey(),
    b = B.publicKey();
  const nodeAid = (s: string) => createHash("sha256").update(s).digest("hex").slice(0, 16);
  check("the aid is the beacon's derivation (src/aid.ts)", aidOf(a) === nodeAid(a));
  const raw = ` ${a} ,not-an-address, ${b},${a}`;
  check("CANARY_ACCOUNTS keeps G addresses, drops junk and duplicates", JSON.stringify(canaryAccounts(raw)) === JSON.stringify([a, b]));
  check("canaryAids hashes them", JSON.stringify(canaryAids(raw)) === JSON.stringify([nodeAid(a), nodeAid(b)]));
  check("isCanaryAccount", isCanaryAccount(a, raw) && !isCanaryAccount(Keypair.random().publicKey(), raw));

  // a fake Upstash, as test-events.ts uses
  const nums = new Map<string, number>();
  const sets = new Map<string, Set<string>>();
  process.env.KV_REST_API_URL = "https://fake-kv.test";
  process.env.KV_REST_API_TOKEN = "t";
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (_u: string | URL, init?: { body?: string }) => {
    const cmds = JSON.parse(String(init?.body ?? "[]")) as string[][];
    const out = cmds.map(([op, k, ...args]) => {
      switch (op) {
        case "INCR": {
          const n = (nums.get(k!) ?? 0) + 1;
          nums.set(k!, n);
          return n;
        }
        case "GET":
          return nums.has(k!) ? String(nums.get(k!)) : null;
        case "SADD": {
          const s = sets.get(k!) ?? new Set<string>();
          const before = s.size;
          args.forEach((x) => s.add(x));
          sets.set(k!, s);
          return s.size - before;
        }
        case "SCARD":
          return sets.get(k!)?.size ?? 0;
        case "SMEMBERS":
          return [...(sets.get(k!) ?? [])];
        case "SISMEMBER":
          return sets.get(k!)?.has(args[0]!) ? 1 : 0;
        default:
          return 1;
      }
    });
    return new Response(JSON.stringify(out.map((result) => ({ result }))), { status: 200 });
  }) as typeof fetch;
  try {
    delete process.env.EVENTS_EXCLUDE_AIDS;
    process.env.CANARY_ACCOUNTS = `${a},${b}`;
    check("excludedAids() carries both canary accounts", excludedAids().has(nodeAid(a)) && excludedAids().has(nodeAid(b)) && excludedAids().size === 2);
    process.env.EVENTS_EXCLUDE_AIDS = "e2e2e2e2e2e2e2e2";
    check("...merged with EVENTS_EXCLUDE_AIDS, not replacing it", excludedAids().size === 3 && excludedAids().has("e2e2e2e2e2e2e2e2"));
    const keysBefore = nums.size;
    await recordEvent({ event: "send_link_created", cid: nodeAid(a), aid: nodeAid(a) });
    await recordEvent({ event: "claim_succeeded", cid: "canary01", aid: nodeAid(b), dur: 12 });
    check("a canary account's events touch no counter at all", nums.size === keysBefore && sets.size === 0, `${nums.size} counters`);
    const s = await eventsSummary();
    check("the funnel summary counts the canary accounts as excluded", s?.excludedAccounts === 3, `excludedAccounts ${s?.excludedAccounts}`);
    await recordEvent({ event: "send_link_created", cid: "stranger1", aid: "abababababababab" });
    check("a stranger still counts", (await eventsSummary())?.totals.send_link_created === 1);
    delete process.env.CANARY_ACCOUNTS;
    await recordEvent({ event: "send_link_created", cid: nodeAid(a), aid: nodeAid(a) });
    check("with CANARY_ACCOUNTS cleared the same account counts again", (await eventsSummary())?.totals.send_link_created === 2);
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.EVENTS_EXCLUDE_AIDS;
    delete process.env.CANARY_ACCOUNTS;
  }
  const stats = readFileSync(new URL("../../web/lib/stats.ts", import.meta.url), "utf8");
  check("/stats counts only create_account and create_claimable_balance (the canary makes neither)", stats.includes('op.type === "create_account"') && stats.includes('op.type === "create_claimable_balance"'));
}

console.log("\n[exit code] what the command-line tool tells its caller");
{
  check("a pass and a skip exit 0", canaryExitCode("ok", false) === 0 && canaryExitCode("skipped", false) === 0);
  check("a failed run exits 1", canaryExitCode("failed", false) === 1);
  check("a pass whose closing note could not leave exits 3", canaryExitCode("ok", true) === 3);
  check("a FAILED run whose page could not leave exits 3 too, never 1: nobody was told", canaryExitCode("failed", true) === 3);
  const tool = readFileSync(new URL("./cli/canary.ts", import.meta.url), "utf8");
  check("the tool takes every exit code from that rule (no outcome test of its own left)", (tool.match(/canaryExitCode\(result\.outcome, (?:true|false)\)/g) ?? []).length === 3 && !/outcome === "failed" \? 1/.test(tool));
  const units = ["lumenia-canary-testnet.service", "lumenia-canary-mainnet.service"].map((n) => readFileSync(new URL(`../../../ops/monitor/second-watcher/${n}`, import.meta.url), "utf8"));
  check("both systemd units describe 3 as the pager failing, whatever the run did", units.every((u) => u.includes("3 the pager failed (whatever the run did)")));
}

console.log(`\n${pass}/${pass + fail} passed`);
if (fail > 0) process.exit(1);
