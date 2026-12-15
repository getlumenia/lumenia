/**
 * WHO SIGNED IT (lib/client-signed.ts), offline.
 *
 * A relay reserves things in the name of the account a request names: a pilot place, a share of the
 * day's escrow, a bid from the fee budget, and then a signature by the sponsor's key. The name is a
 * body field anybody can write, so none of it may happen before that account's own signature on the
 * transaction has been verified.
 *
 * [1] the check itself: the account's own key, somebody else's, a signature lifted from another
 *     transaction, another network, a fee bump, the time window.
 * [2] all six relays: an unsigned, a stranger-signed and an expired transaction write nothing to the
 *     store and never reach the sponsor's key or the RPC; the same transaction, signed, does.
 * [3] the two routes that reserve a pilot place, through worker.fetch on the mainnet pilot's
 *     settings: only a send the wallet made can touch its places, not even while the store is dying.
 * [4] a COPY of a transaction the wallet did sign (lib/posted-once.ts): public once it is on the
 *     network, and it takes no second place, share of the day or signature, on any of the six.
 * [5] the mark that tells a copy from a first post: whose it is, how long it stays, when it goes.
 * [6] a late repeat, which a browser can send by itself: never a refusal, whatever the reason.
 * [7] the first post itself: what became of it here is its answer, whatever is left of its mark.
 * [8] a transaction the ledger included and FAILED: refused once, and no copy of it costs anything.
 * [9] somebody else's transaction, signed by a stranger who names themselves: no mark under its hash.
 * [10] the account that is paid, read for its memo before the post: a refusal, never "undecided".
 *
 * RUN: pnpm --filter @lumenia/sponsor test:client-signed
 */
import { Buffer } from "node:buffer";
import { createServer, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Claimant,
  Contract,
  Keypair,
  Networks,
  Operation,
  TransactionBuilder,
  nativeToScVal,
  xdr,
  type FeeBumpTransaction,
  type Horizon,
  type Transaction,
} from "@stellar/stellar-sdk";
import { answerEval, type Reply } from "./cli/fenced-script.js";
import { feeDayKey, isPublicRefusal } from "./lib/caps.js";
import { NOT_ITS_OWN, NOT_SIGNED, TOO_LATE, refuseUnsigned, refuseUnsignedEnvelope, signedBy } from "./lib/client-signed.js";
import { makeConfig } from "./lib/config.js";
import { feebumpHandler } from "./lib/feebump.js";
import { resetHaltCache } from "./lib/kill-switch.js";
import { payoutHandler } from "./lib/payout.js";
import { approvePilot } from "./lib/pilot.js";
import { REMEMBER_SECONDS, TOO_LONG, postedBefore, postedOnce } from "./lib/posted-once.js";
import { RESERVE_SCRIPT } from "./lib/reservation.js";
import { sendLinkHandler } from "./lib/send.js";
import { resetServiceCache } from "./lib/service.js";
import type { SponsorSigner } from "./lib/signer.js";
import { FailedOnLedgerError, PAYEE_UNREAD, SubmitUnconfirmedError, WANTS_MEMO } from "./lib/stellar.js";
import { relayDepositHandler, relayReclaimHandler, type RelayDeps } from "./lib/soroban-relay.js";
import { sweepHandler } from "./lib/sweep.js";
import worker from "./worker.js";

let pass = 0,
  fail = 0;
const check = (n: string, ok: boolean, d = "") => {
  console.log(`  ${ok ? "✔" : "✗"} ${n}${d ? `  (${d})` : ""}`);
  ok ? pass++ : fail++;
};
const messageOf = async (run: () => unknown): Promise<string> => {
  try {
    await run();
    return "no error";
  } catch (e) {
    return (e as Error).message;
  }
};

const realFetch = globalThis.fetch;

/** What a command is called here: its name, and for a script what it does. EVAL is a give-back of something counted. */
const named = (c: string[]): string => (c[1] === RESERVE_SCRIPT ? "RESERVE" : c[0] === "EVAL" && c[3]!.startsWith("posted:") ? "FORGET" : c[0]!);

/**
 * The store, in memory: every command is logged, and one named command can be made to fail before it
 * runs, or to run and lose its answer.
 */
function installStore(failing: () => string | null = () => null, losing: () => string | null = () => null) {
  const store = new Map<string, string>();
  const log: string[][] = [];
  process.env.KV_REST_API_URL = "https://store.test";
  process.env.KV_REST_API_TOKEN = "t";
  globalThis.fetch = (async (input: string | URL, init?: { body?: string }) => {
    if (String(input).startsWith("http://127.0.0.1:")) return realFetch(input, init);
    if (!String(input).startsWith("https://store.test/pipeline")) throw new Error(`unexpected request to ${String(input)}`);
    const commands = JSON.parse(String(init?.body)) as string[][];
    log.push(...commands);
    const meets = (one: string | null) => commands.some((c) => named(c) === one);
    if (meets(failing())) return new Response("down", { status: 500 });
    const rows = commands.map(run);
    if (meets(losing())) return new Response("lost", { status: 500 });
    return new Response(JSON.stringify(rows), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { store, log };

  /** One command, as Upstash answers it. */
  function run([op, key, value, ...flags]: string[]): Reply {
    const add = (by: number): Reply => {
      const n = Number(store.get(key!) ?? "0") + by;
      store.set(key!, String(n));
      return { result: n };
    };
    if (op === "EVAL") return answerEval([key!, value!, ...flags], { get: (k) => store.get(k) ?? null, run });
    if (op === "GET") return { result: store.get(key!) ?? null };
    if (op === "SET" && flags.includes("NX") && store.has(key!)) return { result: null };
    if (op === "SET") return store.set(key!, value!), { result: "OK" };
    if (op === "DEL") return { result: store.delete(key!) ? 1 : 0 };
    if (op === "INCR") return add(1);
    if (op === "INCRBY") return add(Number(value));
    if (op === "SADD" || op === "SREM" || op === "SCARD") {
      const names = new Set((store.get(key!) ?? "").split(" ").filter(Boolean));
      if (op === "SCARD") return { result: names.size };
      const moved = op === "SADD" ? !names.has(value!) && !!names.add(value!) : names.delete(value!);
      store.set(key!, [...names].join(" "));
      return { result: moved ? 1 : 0 };
    }
    if (op === "EXPIRE" || op === "PEXPIRE") return { result: 1 };
    throw new Error(`unexpected store command ${op}`);
  }
}

const sponsor = Keypair.random();
const issuer = Keypair.random();
const wallet = Keypair.random();
const stranger = Keypair.random();
const USDC = new Asset("USDC", issuer.publicKey());
const ESCROW = "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3";
const BALANCE_ID = "00000000" + "ab".repeat(32);
const now = () => Math.floor(Date.now() / 1000);

/** A transaction of `wallet`, not signed yet. `maxTime` 0 means it never expires. */
function build(ops: xdr.Operation[], opts: { maxTime?: number; network?: string; fee?: string; sequence?: string } = {}): Transaction {
  const b = new TransactionBuilder(new Account(wallet.publicKey(), opts.sequence ?? "41"), {
    fee: opts.fee ?? BASE_FEE,
    networkPassphrase: opts.network ?? Networks.TESTNET,
    timebounds: { minTime: 0, maxTime: opts.maxTime ?? now() + 180 },
  });
  for (const op of ops) b.addOperation(op);
  return b.build();
}
const signed = (tx: Transaction, ...by: Keypair[]): Transaction => {
  for (const k of by) tx.sign(k);
  return tx;
};
const merge = () => [Operation.accountMerge({ destination: stranger.publicKey() })];

function checkItself(): void {
  console.log("[1] the check itself");
  check("a transaction its account signed passes", signedBy(signed(build(merge()), wallet), wallet.publicKey()));
  check("one with no signature does not", !signedBy(build(merge()), wallet.publicKey()));
  check("one somebody else signed does not", !signedBy(signed(build(merge()), stranger), wallet.publicKey()));
  check("the account's signature beside another one is enough (the ledger judges the other)", signedBy(signed(build(merge()), stranger, wallet), wallet.publicKey()));

  const other = signed(build(merge(), { sequence: "999" }), wallet);
  const lifted = build(merge());
  lifted.addDecoratedSignature(other.signatures[0]!);
  check("the account's signature of ANOTHER transaction does not count", !signedBy(lifted, wallet.publicKey()));
  const hintOnly = build(merge());
  hintOnly.addDecoratedSignature(new xdr.DecoratedSignature({ hint: wallet.signatureHint(), signature: Buffer.alloc(64, 7) }));
  check("nor does a signature that only carries the account's hint", !signedBy(hintOnly, wallet.publicKey()));
  const onTestnet = signed(build(merge()), wallet).toXDR();
  const errorOf = (run: () => void) => {
    try {
      run();
      return null;
    } catch (e) {
      return e as Error;
    }
  };
  check(
    "a transaction signed for one network is unsigned on the other",
    errorOf(() => refuseUnsignedEnvelope(onTestnet, Networks.PUBLIC, wallet.publicKey()))?.message === NOT_SIGNED &&
      errorOf(() => refuseUnsignedEnvelope(onTestnet, Networks.TESTNET, wallet.publicKey())) === null,
  );
  const foreign = errorOf(() => refuseUnsignedEnvelope(signed(build(merge()), wallet, stranger).toXDR(), Networks.TESTNET, stranger.publicKey()));
  check("a transaction of one account is not another one's, whoever signed it as well", foreign?.message === NOT_ITS_OWN && isPublicRefusal(foreign), foreign?.message);
  const bump = TransactionBuilder.buildFeeBumpTransaction(sponsor, "200", signed(build(merge()), wallet), Networks.TESTNET);
  const refusedBump = errorOf(() => refuseUnsignedEnvelope(bump.toXDR(), Networks.TESTNET, wallet.publicKey()));
  check("a fee bump is refused in words that say what to send", refusedBump?.message === "send the signed transaction itself, not a fee bump" && isPublicRefusal(refusedBump));

  const until = 1_800_000_000;
  const dated = signed(build(merge(), { maxTime: until }), wallet);
  const at = (ms: number) => errorOf(() => refuseUnsigned(dated, wallet.publicKey(), ms));
  check("the last second of its time window still passes", at(until * 1000) === null);
  check("a transaction past its window is refused, whoever signed it", at(until * 1000 + 1)?.message === TOO_LATE);
  check("one without an end never expires here", errorOf(() => refuseUnsigned(signed(build(merge(), { maxTime: 0 }), wallet), wallet.publicKey())) === null);
  check("both sentences may be shown on mainnet", [errorOf(() => refuseUnsigned(build(merge()), wallet.publicKey())), at(until * 1000 + 1)].every(isPublicRefusal));
}

/** What each relay is sent, and how it is called. All six name `wallet` as the account that signs. */
const key = (k: Keypair) => Address.fromString(k.publicKey()).toScVal();
const link = () => xdr.ScVal.scvBytes(Buffer.from(Keypair.random().rawPublicKey()));
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const depositOps = () => [new Contract(ESCROW).call("deposit", key(wallet), link(), i128(20_000_000n), nativeToScVal(BigInt(now() + 86_400), { type: "u64" }))];
const sendOps = (amount = "2") => [
  Operation.beginSponsoringFutureReserves({ sponsoredId: wallet.publicKey(), source: sponsor.publicKey() }),
  Operation.createClaimableBalance({
    asset: USDC,
    amount,
    claimants: [
      new Claimant(stranger.publicKey(), Claimant.predicateUnconditional()),
      new Claimant(wallet.publicKey(), Claimant.predicateNot(Claimant.predicateBeforeRelativeTime("604800"))),
    ],
    source: wallet.publicKey(),
  }),
  Operation.endSponsoringFutureReserves({ source: wallet.publicKey() }),
];
const exchange = Keypair.random().publicKey();
const home = Keypair.random().publicKey();

async function everyRelay(): Promise<void> {
  console.log("[2] all six relays check it before they reserve or sign anything");
  const config = makeConfig({ network: "testnet", sponsorSecret: sponsor.secret(), usdcIssuer: issuer.publicKey(), lumendropContract: ESCROW });
  const SIGNED = "the sponsor's key was asked to sign";
  const SIMULATED = "the relay asked the RPC";
  const reached: string[] = [];
  const signer: SponsorSigner = {
    publicKey: () => sponsor.publicKey(),
    sign: (_tx: Transaction | FeeBumpTransaction) => {
      reached.push(SIGNED);
      throw new Error(SIGNED);
    },
  };
  const deps: RelayDeps = {
    rpc: () => {
      reached.push(SIMULATED);
      throw new Error(SIMULATED);
    },
  };
  const horizon = {} as unknown as Horizon.Server;
  const me = wallet.publicKey();
  const routes: Array<{ name: string; ops: () => xdr.Operation[]; fee?: string; run: (envelope: string) => Promise<unknown>; past: string }> = [
    {
      name: "/feebump",
      ops: () => [Operation.claimClaimableBalance({ balanceId: BALANCE_ID })],
      run: (x) => feebumpHandler(horizon, config, signer, { xdr: x, recipientPublicKey: me, balanceId: BALANCE_ID }),
      past: SIGNED,
    },
    { name: "/send-link", ops: sendOps, run: (x) => sendLinkHandler(horizon, config, signer, { xdr: x, senderPublicKey: me }), past: SIGNED },
    {
      name: "/payout",
      ops: () => [Operation.payment({ destination: exchange, asset: USDC, amount: "5", source: me })],
      run: (x) => payoutHandler(horizon, config, signer, { xdr: x, senderPublicKey: me, destination: exchange, amount: "5" }),
      past: SIGNED,
    },
    {
      name: "/sweep",
      ops: () => [
        Operation.payment({ destination: home, asset: USDC, amount: "3", source: me }),
        Operation.changeTrust({ asset: USDC, limit: "0", source: me }),
        Operation.accountMerge({ destination: home, source: me }),
      ],
      run: (x) => sweepHandler(horizon, config, signer, { xdr: x, throwawayPublicKey: me, homePublicKey: home, amount: "3" }),
      past: SIGNED,
    },
    { name: "/v2-deposit", ops: depositOps, fee: "1000000", run: (x) => relayDepositHandler(config, signer, { xdr: x, senderPublicKey: me }, deps), past: SIMULATED },
    {
      name: "/v2-reclaim",
      ops: () => [new Contract(ESCROW).call("reclaim", key(wallet), link())],
      fee: "1000000",
      run: (x) => relayReclaimHandler(config, signer, { xdr: x, senderPublicKey: me }, deps),
      past: SIMULATED,
    },
  ];
  for (const route of routes) {
    const { log } = installStore();
    const make = (maxTime?: number) => build(route.ops(), { fee: route.fee, maxTime });
    const refusedQuietly = async (tx: Transaction, sentence: string): Promise<[boolean, string]> => {
      log.length = reached.length = 0;
      const said = await messageOf(() => route.run(tx.toXDR()));
      return [said === sentence && log.length === 0 && reached.length === 0, `${said}; ${log.length} store commands, reached ${reached.join(",") || "nothing"}`];
    };
    const [unsigned, unsignedSaid] = await refusedQuietly(make(), NOT_SIGNED);
    check(`${route.name}: with no signature, nothing is reserved, simulated or signed`, unsigned, unsignedSaid);
    const [foreign, foreignSaid] = await refusedQuietly(signed(make(), stranger), NOT_SIGNED);
    check(`${route.name}: nor with a stranger's signature`, foreign, foreignSaid);
    const [expired, expiredSaid] = await refusedQuietly(signed(make(now() - 5), wallet), TOO_LATE);
    check(`${route.name}: nor with the account's own one after the transaction's time window`, expired, expiredSaid);
    log.length = reached.length = 0;
    const said = await messageOf(() => route.run(signed(make(), wallet).toXDR()));
    check(`${route.name}: the same transaction, signed by its account, goes on`, said === route.past && reached.includes(route.past), said);
  }
}

const placesKey = `pilot:mainnet:tx:${wallet.publicKey()}`;

/** The mainnet pilot's settings, on a service built afresh. */
function onMainnetPilot(extra: Record<string, string> = {}): void {
  Object.assign(process.env, {
    STELLAR_NETWORK: "mainnet",
    PILOT_MODE: "1",
    SPONSOR_SECRET: sponsor.secret(),
    USDC_ISSUER: issuer.publicKey(),
    LUMENDROP_CONTRACT: ESCROW,
    RATE_CAP: "1000",
    ACCOUNT_RATE_CAP: "1000",
    CCTP_BURN_ENABLED: "1",
    ...extra,
  });
  resetServiceCache();
  resetHaltCache();
}

type Answer = { status: number; body: Record<string, unknown>; error: string };

let callers = 0;
/** Every post comes from an address of its own, unless one is named. */
async function postBody(path: string, sent: string, from = `10.1.${(callers >> 8) & 255}.${callers++ & 255}`): Promise<Answer> {
  const res = await worker.fetch(
    new Request(`https://sponsor.test${path}`, { method: "POST", headers: { "content-type": "application/json", "cf-connecting-ip": from }, body: sent }),
    {},
  );
  const body = (await res.json()) as Record<string, unknown>;
  return { status: res.status, body, error: String(body.error) };
}

/** `tx` as each signed route is sent it, every field of every one of them, all naming `wallet`. */
async function post(path: string, tx: Transaction, from?: string): Promise<Answer> {
  const me = wallet.publicKey();
  const fields = { senderPublicKey: me, recipientPublicKey: me, sourcePublicKey: me, balanceId: BALANCE_ID, throwawayPublicKey: me, homePublicKey: home, destination: exchange, amount: "1" };
  return postBody(path, JSON.stringify({ xdr: tx.toXDR(), ...(path === "/sweep" ? { ...fields, balanceId: undefined } : fields) }), from);
}

async function pilotPlaces(): Promise<void> {
  console.log("[3] only a send the wallet itself made can touch its pilot places");
  const ledger = await localLedger();
  onMainnetPilot(ledger.settings);
  /* The wallet's own send is refused here after its place is taken (an amount over the cap, an escrow
     that says no), so a place that was taken shows as one that was also given back. */
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const [path, ops, fee] of [
      ["/send-link", () => sendOps("6"), undefined],
      ["/v2-deposit", () => depositOps(), "1000000"],
    ] as const) {
      let failing: string | null = null;
      const { store, log } = installStore(() => failing);
      await approvePilot(wallet.publicKey());
      const tx = (maxTime?: number, what: xdr.Operation[] = ops()) => build(what, { network: Networks.PUBLIC, fee, maxTime });
      const onPlaces = () => log.filter((c) => c.includes(placesKey)).map(named);
      log.length = 0;
      const answers = [await post(path, tx()), await post(path, signed(tx(), stranger)), await post(path, signed(tx(now() - 5), wallet))];
      check(
        `${path}: a stranger naming an approved wallet is told why, in words`,
        answers.every((a) => a.status === 400) && answers[0]!.error === NOT_SIGNED && answers[1]!.error === NOT_SIGNED && answers[2]!.error === TOO_LATE,
        answers.map((a) => `${a.status} ${a.error}`).join(" | "),
      );
      check(`${path}: and the wallet's places are not touched, not even for a moment`, onPlaces().length === 0, onPlaces().join(","));

      // What else the wallet signed once is as public as a send, and was never one: a cash-out, a payment made from another app.
      const elsewhere = [[Operation.payment({ destination: exchange, asset: USDC, amount: "1", source: wallet.publicKey() })], merge()];
      const answered = [];
      for (const what of elsewhere) answered.push(await post(path, signed(tx(undefined, what), wallet)));
      check(`${path}: another transaction the wallet signed takes none either`, answered.every((a) => a.status === 400) && onPlaces().length === 0, `${answered.map((a) => a.status).join(",")}, ${onPlaces().join(",") || "no place"}`);

      const endless = [await post(path, signed(tx(0), wallet)), await post(path, signed(tx(now() + REMEMBER_SECONDS), wallet))];
      check(`${path}: nor does a send that outlives its mark, and the reason names the clock`, endless.every((a) => a.status === 400 && a.error === TOO_LONG) && onPlaces().length === 0, endless.map((a) => `${a.status} ${a.error}`).join(" | "));

      failing = "EVAL";
      for (let i = 0; i < 6; i++) await post(path, tx());
      check(`${path}: nor while the store refuses to take a place back`, onPlaces().length === 0 && (store.get(placesKey) ?? "0") === "0", `${store.get(placesKey) ?? "0"} held`);
      failing = null;
      log.length = 0;
      const own = await post(path, signed(tx(now() + REMEMBER_SECONDS - 120), wallet));
      check(`${path}: the wallet's own send does take one, and a refusal gives it back`, own.status === 400 && onPlaces().join(",") === "RESERVE,EVAL" && store.get(placesKey) === "0", `${own.status} ${own.error}, ${onPlaces().join(",")}`);
    }
  } finally {
    console.error = quiet;
    ledger.close();
  }
}

/** Horizon and the RPC, on this machine: what each was asked, and what it answers. */
async function localLedger() {
  const posts: string[] = [];
  /** The account that is paid, as /accounts/ answers about it: not there, not readable, or asking for a memo. */
  const payee: { is: "absent" | "unreadable" | "wants-memo" } = { is: "absent" };
  /** Included and failed: what every submission is answered while `on`, and what the ledger then says of its hash. */
  const fails = { on: false, result: "" };
  const rpc: { waiting: Array<() => void>; hold: boolean } = { waiting: [], hold: false };
  const hashOf = new Map<string, string>();
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += String(d)));
    req.on("end", () => void answer(req.url ?? "", body, res));
  });
  async function answer(url: string, body: string, res: ServerResponse): Promise<void> {
    const send = (value: unknown) => res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(value));
    const refuse = (status: number, value: unknown) => res.writeHead(status, { "content-type": "application/problem+json" }).end(JSON.stringify(value));
    if (url.startsWith("/transactions/")) return void send({ hash: url.split("/")[2], successful: false, fee_charged: "200" });
    if (url.startsWith("/transactions")) {
      const envelope = new URLSearchParams(body).get("tx")!;
      posts.push(envelope);
      if (fails.on) return void refuse(400, { status: 400, title: "Transaction Failed", extras: { result_xdr: fails.result, result_codes: { transaction: "tx_failed", operations: ["op_underfunded"] } } });
      // As Horizon answered on 2026-12-14: the same envelope again is the first one's success.
      if (!hashOf.has(envelope)) hashOf.set(envelope, TransactionBuilder.fromXDR(envelope, Networks.PUBLIC).hash().toString("hex"));
      return void send({ hash: hashOf.get(envelope), ledger: 7, successful: true });
    }
    if (url.startsWith("/claimable_balances")) return void send({ _links: {}, _embedded: { records: [{ id: BALANCE_ID }] } });
    // The SDK asks whether an account that is paid wants a memo.
    if (url.startsWith("/accounts/")) {
      const id = url.split(/[/?]/)[2];
      if (payee.is === "wants-memo") return void send({ id, account_id: id, sequence: "1", _links: { data: { href: "/data/{key}", templated: true } }, data: { "config.memo_required": "MQ==" } });
      return void (payee.is === "unreadable" ? refuse(503, { status: 503, title: "Over Capacity" }) : refuse(404, { status: 404, title: "Resource Missing" }));
    }
    const { id, method } = JSON.parse(body) as { id: number; method: string };
    if (method !== "simulateTransaction") throw new Error(`unexpected RPC call ${method}`);
    if (rpc.hold) await new Promise<void>((go) => rpc.waiting.push(go));
    send({ jsonrpc: "2.0", id, result: { error: "HostError: the escrow says no", events: [], latestLedger: 7 } });
  }
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const settings = { HORIZON_URL: url, SOROBAN_RPC_URL: url, HORIZON_FALLBACK_URL: "none", SOROBAN_RPC_FALLBACK_URL: "none" };
  return { settings, posts, rpc, fails, payee, close: () => server.close() };
}

async function copies(): Promise<void> {
  console.log("[4] a copy of the wallet's own transaction takes nothing");
  const ledger = await localLedger();
  const quiet = { error: console.error, warn: console.warn };
  console.error = console.warn = () => {};
  try {
    const { store, log } = installStore();
    onMainnetPilot(ledger.settings);
    await approvePilot(wallet.publicKey());
    const onMain = (ops: xdr.Operation[], opts: { fee?: string; sequence?: string; maxTime?: number } = {}) => signed(build(ops, { network: Networks.PUBLIC, ...opts }), wallet);
    /** Everything counted in somebody's name: the pilot's places, the day's budgets and fees, the ways out. */
    const counted = () => JSON.stringify([...store].filter(([k]) => /^(pilot:mainnet:tx|caps|sends|exits):/.test(k)).sort());
    const undecided = (a: Answer, tx: Transaction) => a.status === 202 && a.error === "submit unconfirmed" && a.body.hash === tx.hash().toString("hex");

    const send = onMain(sendOps());
    const first = await post("/send-link", send);
    const before = counted();
    check("/send-link: the wallet's own send lands and takes one place", first.status === 200 && store.get(placesKey) === "1" && ledger.posts.length === 1, `${first.status} ${JSON.stringify(first.body)}`);
    // What anybody reads from the ledger afterwards: with the sponsor's signature on it, and without.
    const sponsorSigned = signed(TransactionBuilder.fromXDR(send.toXDR(), Networks.PUBLIC) as Transaction, sponsor);
    const again = [];
    for (const tx of [send, sponsorSigned, send, sponsorSigned, send, send]) again.push(await post("/send-link", tx));
    check(
      "/send-link: six copies are answered undecided, with the hash to ask the ledger about",
      again.every((a) => undecided(a, send)),
      [...new Set(again.map((a) => `${a.status} ${JSON.stringify(a.body)}`))].join(" | "),
    );
    check("/send-link: and take no place, no share of the day and no submission", counted() === before && ledger.posts.length === 1, `${ledger.posts.length} submitted`);
    check("/send-link: the wallet's next send is a new one and goes through", (await post("/send-link", onMain(sendOps(), { sequence: "42" }))).status === 200 && store.get(placesKey) === "2");

    // /v2-deposit reads the escrow before it reserves the day, so a landed deposit's copy dies there. One
    // posted while the first is still on its way used to pass.
    const deposit = onMain(depositOps(), { fee: "1000000", sequence: "43" });
    ledger.rpc.hold = true;
    const onItsWay = post("/v2-deposit", deposit);
    for (let i = 0; i < 1_000 && ledger.rpc.waiting.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const during = counted();
    const copy = await post("/v2-deposit", deposit);
    check("/v2-deposit: a copy posted while the first is on its way is undecided too, and takes no place", undecided(copy, deposit) && counted() === during && store.get(placesKey) === "3", `${copy.status} ${JSON.stringify(copy.body)}, ${store.get(placesKey)} places`);
    ledger.rpc.hold = false;
    ledger.rpc.waiting.forEach((go) => go());
    const refused = await onItsWay;
    check("/v2-deposit: the first is refused, and its place comes back", refused.status === 400 && store.get(placesKey) === "2", `${refused.status}`);
    log.length = 0;
    const retried = await post("/v2-deposit", deposit);
    check("/v2-deposit: one that did not happen may be posted again: its mark came back with the place", retried.status === 400 && log.some((c) => named(c) === "RESERVE" && c.includes(placesKey)), `${retried.status}`);

    // The ways out need no place, and each copy of one was a bid from the day's fees, a signature and a submission.
    const me = wallet.publicKey();
    const usdcHome = Operation.payment({ destination: home, asset: USDC, amount: "1", source: me });
    const waysOut: Array<[path: string, ops: xdr.Operation[]]> = [
      ["/feebump", [Operation.claimClaimableBalance({ balanceId: BALANCE_ID })]],
      ["/payout", [Operation.payment({ destination: exchange, asset: USDC, amount: "1", source: me })]],
      ["/sweep", [usdcHome, Operation.changeTrust({ asset: USDC, limit: "0", source: me }), Operation.accountMerge({ destination: home, source: me })]],
    ];
    for (const [i, [path, ops]] of waysOut.entries()) {
      const tx = onMain(ops, { sequence: String(50 + i), maxTime: 0 }); // with no end: nothing but the mark stops a copy
      const landed = await post(path, tx);
      const [spent, submitted] = [counted(), ledger.posts.length];
      const repeats = [await post(path, tx), await post(path, tx), await post(path, tx)];
      check(
        `${path}: lands once, and its copies are undecided, with no bid, count, signature or submission`,
        landed.status === 200 && repeats.every((a) => undecided(a, tx)) && counted() === spent && ledger.posts.length === submitted,
        `${landed.status}, then ${repeats.map((a) => a.status).join(",")}, ${ledger.posts.length - submitted} submitted again`,
      );
    }
    const takeBack = onMain([new Contract(ESCROW).call("reclaim", key(wallet), link())], { fee: "1000000", sequence: "60" });
    ledger.rpc.waiting.length = 0;
    ledger.rpc.hold = true;
    const going = post("/v2-reclaim", takeBack);
    for (let i = 0; i < 1_000 && ledger.rpc.waiting.length === 0; i++) await new Promise((r) => setTimeout(r, 5));
    const second = await post("/v2-reclaim", takeBack);
    check("/v2-reclaim: a copy posted while the first is on its way is undecided, and asks the RPC nothing", undecided(second, takeBack) && ledger.rpc.waiting.length === 1, `${second.status}, ${ledger.rpc.waiting.length} asked`);
    ledger.rpc.hold = false;
    ledger.rpc.waiting.forEach((go) => go());
    const ended = await going;
    const next = await post("/v2-reclaim", takeBack);
    check("/v2-reclaim: one that was refused may be posted again", ended.status === 400 && next.status === 400, `${ended.status}, ${next.status}`);
  } finally {
    Object.assign(console, quiet);
    ledger.close();
  }
}

/** Every reason a signed route has for refusing, met by a transaction it already took. */
async function lateRepeats(): Promise<void> {
  console.log("[6] a browser's own repeat is never refused, however late it comes");
  const quiet = { error: console.error, warn: console.warn };
  console.error = console.warn = () => {};
  let failing: string | null = null;
  const { store, log } = installStore(() => failing);
  onMainnetPilot();
  await approvePilot(wallet.publicKey());
  let sequence = 500;
  const fresh = () => signed(build(merge(), { network: Networks.PUBLIC, sequence: String(sequence++) }), wallet);
  const marked = () => {
    const tx = fresh();
    store.set(`posted:mainnet:${tx.hash().toString("hex")}`, "its first post");
    return tx;
  };
  const signedRoutes = ["/feebump", "/send-link", "/payout", "/sweep", "/v2-deposit", "/v2-reclaim", "/cctp-burn"];
  const reasons: Array<{ when: string; settings: Record<string, string>; says: (a: Answer) => boolean }> = [
    { when: "while the sponsor is halted", settings: { SPONSOR_HALT: "1" }, says: (a) => a.status === 503 && a.error === "sponsor temporarily halted" },
    { when: "over the limiter", settings: { RATE_CAP: "0" }, says: (a) => a.status === 429 },
    {
      when: "while the key cannot sign",
      settings: { KMS_KEY_ID: "a-key", KMS_REGION: "eu-central-1", AWS_ACCESS_KEY_ID: "id", AWS_SECRET_ACCESS_KEY: "secret", SPONSOR_ACCOUNT_ID: sponsor.publicKey() },
      says: (a) => a.status === 503 && a.body.code === "signer-unavailable",
    },
    { when: "for its shape", settings: {}, says: (a) => a.status === 400 && a.error === "request failed" },
  ];
  try {
    for (const { when, settings, says } of reasons) {
      onMainnetPilot(settings);
      const wrong: string[] = [];
      for (const path of signedRoutes) {
        const tx = marked();
        const repeat = await post(path, tx);
        // A transfer to Base is known to Circle by another hash than the one its sender signed: none is named.
        const named = path === "/cctp-burn" ? undefined : tx.hash().toString("hex");
        if (!(repeat.status === 202 && repeat.error === "submit unconfirmed" && repeat.body.hash === named)) wrong.push(`${path} repeat: ${repeat.status} ${repeat.error}`);
        const first = await post(path, fresh());
        if (!says(first)) wrong.push(`${path} first post: ${first.status} ${first.error}`);
      }
      check(`${when}: on all seven routes a repeat is undecided, with its hash, and a first post is refused`, wrong.length === 0, wrong.join(" | "));
      for (const name of Object.keys(settings)) delete process.env[name];
    }

    onMainnetPilot();
    const late: string[] = [];
    for (const path of ["/send-link", "/v2-deposit"]) {
      const ops = path === "/send-link" ? sendOps : depositOps;
      const old = () => signed(build(ops(), { network: Networks.PUBLIC, fee: path === "/send-link" ? undefined : "1000000", maxTime: now() - 30, sequence: String(sequence++) }), wallet);
      const tx = old();
      store.set(`posted:mainnet:${tx.hash().toString("hex")}`, "its first post");
      const repeat = await post(path, tx);
      if (repeat.status !== 202 || repeat.body.hash !== tx.hash().toString("hex")) late.push(`${path} repeat: ${repeat.status} ${repeat.error}`);
      const first = await post(path, old());
      if (first.status !== 400 || first.error !== TOO_LATE) late.push(`${path} first post: ${first.status} ${first.error}`);
    }
    check("after its time window: the same, and one that never came before is told it is too late", late.length === 0, late.join(" | "));

    onMainnetPilot({ SPONSOR_HALT: "1" });
    const junk = [await postBody("/send-link", "not json"), await postBody("/send-link", "{}"), await postBody("/send-link", JSON.stringify({ xdr: 7 })), await postBody("/v2-deposit", JSON.stringify({ xdr: "AAAA" }))];
    check("a halted route still answers the halt to a body with no transaction in it", junk.every((a) => a.status === 503), junk.map((a) => a.status).join(","));
    log.length = 0;
    const looks = () => log.filter((c) => c[0] === "GET" && c[1]!.startsWith("posted:")).length;
    for (let i = 0; i < 100; i++) await postBody("/feebump", i % 2 ? "{}" : JSON.stringify({ xdr: "AAAA" }), "203.0.113.9");
    const neighbour = marked();
    const recognised = await post("/feebump", neighbour, "203.0.113.9");
    check("junk from one address uses up nobody's looks: a repeat from the same address is still recognised", looks() === 1 && recognised.status === 202, `${looks()} looks, ${recognised.status}`);
    log.length = 0;
    for (let i = 0; i < 100; i++) await post("/feebump", fresh(), "203.0.113.8");
    check("a hundred refused posts from one address make the store answer thirty looks, not a hundred", looks() === 30, `${looks()} looks`);
    const tx = marked();
    check("  ...while the late repeat of somebody else is still recognised", (await post("/feebump", tx)).status === 202 && looks() === 31);
    const elsewhere = await post("/create-account", tx);
    check("a route that takes no signed transaction is refused as before", elsewhere.status === 503, String(elsewhere.status));
    failing = "GET";
    const blind = await post("/send-link", tx);
    check("and with a store that does not say, the refusal stands", blind.status === 503 && blind.error === "sponsor temporarily halted", `${blind.status} ${blind.error}`);
  } finally {
    Object.assign(console, quiet);
    delete process.env.SPONSOR_HALT;
    resetServiceCache();
    resetHaltCache();
  }
}

/** The ways out a wallet can be refused on, each with a transaction of its own shape. */
async function firstPosts(): Promise<void> {
  console.log("[7] what became of a first post is its own answer");
  const ledger = await localLedger();
  const quiet = { error: console.error, warn: console.warn };
  console.error = console.warn = () => {};
  try {
    let failing: string | null = null;
    const { store } = installStore(() => failing);
    onMainnetPilot(ledger.settings);
    await approvePilot(wallet.publicKey());
    let sequence = 900;
    const mine = (ops: xdr.Operation[], fee?: string) => signed(build(ops, { network: Networks.PUBLIC, fee, sequence: String(sequence++) }), wallet);
    const held = (tx: Transaction) => store.has(`posted:mainnet:${tx.hash().toString("hex")}`);

    // Refused by what runs behind the mark: the amount, the escrow's own simulation, or the shape.
    const refusedHere: Array<[path: string, tx: Transaction]> = [
      ["/send-link", mine(sendOps("6"))],
      ["/v2-deposit", mine(depositOps(), "1000000")],
      ["/v2-reclaim", mine([new Contract(ESCROW).call("reclaim", key(wallet), link())], "1000000")],
      ["/payout", mine(merge())],
      ["/sweep", mine(merge())],
      ["/feebump", mine(merge())],
    ];
    failing = "FORGET";
    const told: string[] = [];
    const copied: string[] = [];
    for (const [path, tx] of refusedHere) {
      const first = await post(path, tx);
      if (first.status !== 400 || !held(tx)) told.push(`${path}: ${first.status} ${first.error}, mark ${held(tx)}`);
      const copy = await post(path, tx);
      if (copy.status !== 202 || copy.body.hash !== tx.hash().toString("hex")) copied.push(`${path}: ${copy.status} ${copy.error}`);
    }
    check("refused on all six routes, and its mark could not be taken back: it still hears the refusal", told.length === 0 && ledger.posts.length === 0, told.join(" | "));
    check("and a copy, which cannot know that nothing came of the first, is undecided", copied.length === 0, copied.join(" | "));
  } finally {
    Object.assign(console, quiet);
    ledger.close();
  }
}

/** A failed transaction is public like any other, and Horizon answers it again with its stored failure. */
async function failedOnLedger(): Promise<void> {
  console.log("[8] what the ledger included and failed is refused once, and its copies cost nothing");
  const ledger = await localLedger();
  const quiet = { error: console.error, warn: console.warn };
  console.error = console.warn = () => {};
  try {
    const { store } = installStore();
    onMainnetPilot(ledger.settings);
    await approvePilot(wallet.publicKey());
    ledger.fails.on = true;
    ledger.fails.result = new xdr.TransactionResult({ feeCharged: xdr.Int64.fromString("200"), result: xdr.TransactionResultResult.txFailed([]), ext: new xdr.TransactionResultExt(0) }).toXDR("base64");
    const me = wallet.publicKey();
    const pay = (destination: string) => Operation.payment({ destination, asset: USDC, amount: "1", source: me });
    const each: Array<[path: string, ops: xdr.Operation[]]> = [
      ["/send-link", sendOps()],
      ["/feebump", [Operation.claimClaimableBalance({ balanceId: BALANCE_ID })]],
      ["/payout", [pay(exchange)]],
      ["/sweep", [pay(home), Operation.changeTrust({ asset: USDC, limit: "0", source: me }), Operation.accountMerge({ destination: home, source: me })]],
    ];
    const feeDay = feeDayKey(Date.now(), "mainnet");
    for (const [i, [path, ops]] of each.entries()) {
      const tx = signed(build(ops, { network: Networks.PUBLIC, sequence: String(700 + i) }), wallet);
      const [feesBefore, submittedBefore] = [Number(store.get(feeDay) ?? 0), ledger.posts.length];
      const first = await post(path, tx);
      const fees = Number(store.get(feeDay) ?? 0);
      const places = store.get(placesKey) ?? "0";
      const copies = [];
      for (let n = 0; n < 5; n++) copies.push(await post(path, tx));
      check(
        `${path}: the first post hears the refusal, pays what the ledger charged and holds no place`,
        first.status === 400 && fees - feesBefore === 200 && places === "0" && ledger.posts.length === submittedBefore + 1,
        `${first.status} ${first.error}, ${fees - feesBefore} stroops, ${places} places, ${ledger.posts.length - submittedBefore} submitted`,
      );
      check(
        `${path}: five copies are undecided, with the hash, and cost no fee, no place and no submission`,
        copies.every((a) => a.status === 202 && a.body.hash === tx.hash().toString("hex")) && Number(store.get(feeDay) ?? 0) === fees && (store.get(placesKey) ?? "0") === "0" && ledger.posts.length === submittedBefore + 1,
        `${copies.map((a) => a.status).join(",")}, ${Number(store.get(feeDay) ?? 0) - fees} stroops, ${ledger.posts.length - submittedBefore} submitted`,
      );
    }
  } finally {
    Object.assign(console, quiet);
    ledger.close();
  }
}

/** A hash covers no signature, so a transaction somebody is about to send can be signed and posted before them. */
async function strangersMark(): Promise<void> {
  console.log("[9] a stranger cannot leave a mark under somebody else's transaction");
  const ledger = await localLedger();
  const quiet = { error: console.error, warn: console.warn };
  console.error = console.warn = () => {};
  try {
    const { store } = installStore();
    onMainnetPilot(ledger.settings);
    const me = wallet.publicKey();
    const pay = (destination: string) => Operation.payment({ destination, asset: USDC, amount: "1", source: me });
    const each: Array<[path: string, ops: xdr.Operation[], fee?: string]> = [
      ["/feebump", [Operation.claimClaimableBalance({ balanceId: BALANCE_ID })]],
      ["/payout", [pay(exchange)]],
      ["/sweep", [pay(home), Operation.changeTrust({ asset: USDC, limit: "0", source: me }), Operation.accountMerge({ destination: home, source: me })]],
      ["/v2-reclaim", [new Contract(ESCROW).call("reclaim", key(wallet), link())], "1000000"],
    ];
    const wrong: string[] = [];
    const turnedAway: string[] = [];
    for (const [i, [path, ops, fee]] of each.entries()) {
      const tx = () => build(ops, { network: Networks.PUBLIC, sequence: String(800 + i), fee, maxTime: now() + 170 });
      const guessed = tx();
      const s = stranger.publicKey();
      const theirs = { senderPublicKey: s, recipientPublicKey: s, balanceId: BALANCE_ID, throwawayPublicKey: s, homePublicKey: home, destination: exchange, amount: "1" };
      const early = await postBody(path, JSON.stringify({ xdr: signed(guessed, stranger).toXDR(), ...(path === "/sweep" ? { ...theirs, balanceId: undefined } : theirs) }));
      const left = store.has(`posted:mainnet:${guessed.hash().toString("hex")}`);
      if (early.status !== 400 || early.error !== NOT_ITS_OWN || left) wrong.push(`${path}: ${early.status} ${early.error}, mark ${left}`);
      const own = await post(path, signed(TransactionBuilder.fromXDR(build(ops, { network: Networks.PUBLIC, sequence: String(800 + i), fee, maxTime: Number(guessed.timeBounds!.maxTime) }).toXDR(), Networks.PUBLIC) as Transaction, wallet));
      // The escrow's simulation says no here, so a take-back ends as a refusal of its own: what it must not be is a copy.
      if (own.status !== (path === "/v2-reclaim" ? 400 : 200)) turnedAway.push(`${path}: ${own.status} ${own.error}`);
    }
    check("on all four ways out, a stranger who signed it is told whose it is, and leaves nothing", wrong.length === 0, wrong.join(" | "));
    check("and the account's own first post of the very same bytes is a first post", turnedAway.length === 0, turnedAway.join(" | "));
  } finally {
    Object.assign(console, quiet);
    ledger.close();
  }
}

/** The SDK reads the account that is paid before it posts, and that read can fail like any other. */
async function paidAccount(): Promise<void> {
  console.log("[10] a payment whose payee cannot be read, or wants a memo, is refused and leaves nothing");
  const ledger = await localLedger();
  const quiet = { error: console.error, warn: console.warn };
  console.error = console.warn = () => {};
  try {
    const { store } = installStore();
    onMainnetPilot(ledger.settings);
    const me = wallet.publicKey();
    const pay = (destination: string) => Operation.payment({ destination, asset: USDC, amount: "1", source: me });
    const each: Array<[path: string, ops: xdr.Operation[]]> = [
      ["/payout", [pay(exchange)]],
      ["/sweep", [pay(home), Operation.changeTrust({ asset: USDC, limit: "0", source: me }), Operation.accountMerge({ destination: home, source: me })]],
    ];
    const fees = () => Number(store.get(feeDayKey(Date.now(), "mainnet")) ?? 0);
    for (const [i, [path, ops]] of each.entries()) {
      for (const [n, [is, sentence]] of ([["unreadable", PAYEE_UNREAD], ["wants-memo", WANTS_MEMO]] as const).entries()) {
        const tx = signed(build(ops, { network: Networks.PUBLIC, sequence: String(850 + 10 * i + n) }), wallet);
        const [spent, submitted] = [fees(), ledger.posts.length];
        ledger.payee.is = is;
        const said = await post(path, tx);
        check(
          `${path}, ${is}: refused in words, nothing posted, no bid kept and no mark`,
          said.status === 400 && said.error === sentence && ledger.posts.length === submitted && fees() === spent && !store.has(`posted:mainnet:${tx.hash().toString("hex")}`),
          `${said.status} ${said.error}, ${ledger.posts.length - submitted} posted, ${fees() - spent} stroops`,
        );
        ledger.payee.is = "absent";
        const again = await post(path, tx);
        check(`${path}, ${is}: the same transaction goes through once it can be`, again.status === 200 && ledger.posts.length === submitted + 1, `${again.status} ${again.error}`);
      }
    }
  } finally {
    Object.assign(console, quiet);
    ledger.close();
  }
}

/** The mark by itself, for the outcomes the routes above do not reach. */
async function theMark(): Promise<void> {
  console.log("[5] the mark belongs to the post that left it");
  let failing: string | null = null;
  let losing: string | null = null;
  // "the first SET" stands for one request only.
  const { store, log } = installStore(
    () => (failing === "the first SET" ? ((failing = null), "SET") : failing),
    () => (losing === "the first SET" ? ((losing = null), "SET") : losing),
  );
  const warn = console.warn;
  console.warn = () => {};
  try {
    const tx = signed(build(merge()), wallet);
    const hash = tx.hash().toString("hex");
    const markKey = `posted:testnet:${hash}`;
    const run = async (work: () => Promise<unknown>) => {
      store.clear();
      log.length = 0;
      const said = await messageOf(() => postedOnce(tx, "testnet", work));
      return { said, kept: store.has(markKey) };
    };
    const landed = async () => ({ hash: "ab" });
    check("a send that ended is remembered", (await run(landed)).kept);
    check("one the network never ruled on is remembered: it may still land", (await run(async () => ({ hash: "ab", confirmed: false }))).kept && (await run(() => Promise.reject(new SubmitUnconfirmedError("no answer")))).kept);
    const spent = await run(() => Promise.reject(new FailedOnLedgerError("the ledger refused it")));
    check("one the ledger included and failed is too: the same bytes can never land", spent.kept && spent.said === "the ledger refused it");
    check("one the pilot refused in words is not", !(await run(async () => ({ error: "not admitted to the pilot" }))).kept);
    const busy = await run(() => Promise.reject(new Error("busy")));
    check("nor one that failed before the network had it, and its error is passed on", !busy.kept && busy.said === "busy");

    for (const maxTime of [now() + 120, now() - 5, 0]) {
      log.length = 0;
      await postedOnce(signed(build(merge(), { maxTime }), wallet), "testnet", landed);
      const set = log.find((c) => c[0] === "SET");
      check(`every mark is kept two days, whatever the transaction's end (${maxTime === 0 ? "none" : maxTime > now() ? "to come" : "past"})`, set?.at(-2) === "EX" && set.at(-1) === String(REMEMBER_SECONDS) && REMEMBER_SECONDS === 172_800, set?.join(" "));
    }

    failing = "SET";
    check("a store that does not take the mark lets the transaction through: its places refuse where they must", (await postedOnce(tx, "testnet", async () => "ran")) === "ran");
    /* The same store with the first post's mark in it: reads are served and writes refused (a replica before
       its promotion, a database over its size). One refused write used to hide the read beside it. */
    store.clear();
    store.set(markKey, "the first post's");
    const behindWrites = await messageOf(() => postedOnce(tx, "testnet", () => Promise.reject(new Error("counter unavailable"))));
    check("a store that serves reads and refuses writes still tells a copy", /posted here before/.test(behindWrites) && store.get(markKey) === "the first post's", behindWrites);
    failing = null;

    /* Away for the two questions about the mark, back by the time the copy is refused. */
    let away = 3;
    const answering = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL, init?: { body?: string }) => (away-- > 0 ? new Response("down", { status: 500 }) : answering(input, init as RequestInit))) as typeof fetch;
    const lateAnswer = await messageOf(() => postedOnce(tx, "testnet", () => Promise.reject(new Error("the escrow says no"))));
    away = 3;
    const inWords = await messageOf(() => postedOnce(tx, "testnet", async () => ({ error: "not admitted to the pilot" })));
    check("a post nobody could place is refused only after the store has been asked again: it was a copy", /posted here before/.test(lateAnswer) && /posted here before/.test(inWords), `${lateAnswer} | ${inWords}`);
    store.clear();
    away = 3;
    const firstAfterAll = await messageOf(() => postedOnce(tx, "testnet", () => Promise.reject(new Error("the escrow says no"))));
    check("  ...and the refusal stands when no other post left a mark", firstAfterAll === "the escrow says no", firstAfterAll);
    globalThis.fetch = answering;

    losing = "SET";
    check("a mark whose answer was lost is still this post's: the transaction goes on, once", (await run(landed)).kept);
    const refused = await run(() => Promise.reject(new Error("the pilot's list could not be read")));
    check("and a refusal takes it back, so the same bytes may be posted again", !refused.kept && refused.said === "the pilot's list could not be read");
    losing = "the first SET";
    const lostOnce = await run(landed);
    check("lost once, it is asked about once: two requests, and the mark is there", lostOnce.kept && lostOnce.said === "no error" && log.map((c) => c[0]).join() === "SET,SET,GET", log.map((c) => c[0]).join());
    store.clear();
    store.set(markKey, "somebody else's");
    losing = "the first SET";
    const copied = await messageOf(() => postedOnce(tx, "testnet", landed));
    check("with another post's mark there, the lost answer reads as what it is: a copy", /posted here before/.test(copied) && store.get(markKey) === "somebody else's", copied);
    losing = null;

    // The first SET never ran: a send that went on without a mark was a new send again for whoever posted it next.
    failing = "the first SET";
    const unmarked = await run(landed);
    const again = await messageOf(() => postedOnce(tx, "testnet", landed));
    check("a mark the store did not take the first time is left the second time, and a copy meets it", unmarked.kept && unmarked.said === "no error" && /posted here before/.test(again), `${unmarked.said}, ${again}`);
    failing = null;

    let evals = 0;
    store.clear();
    failing = null;
    const inner = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL, init?: { body?: string }) => {
      if (/"EVAL"/.test(String(init?.body)) && ++evals === 1) return new Response("down", { status: 500 });
      return inner(input, init as RequestInit);
    }) as typeof fetch;
    await messageOf(() => postedOnce(tx, "testnet", () => Promise.reject(new Error("refused"))));
    globalThis.fetch = inner;
    check("a take-back the store did not answer is sent once more", evals === 2 && !store.has(markKey), `${evals} tries`);

    store.clear();
    await messageOf(() =>
      postedOnce(tx, "testnet", async () => {
        store.set(markKey, "a later post's"); // this one's mark lapsed and somebody posted the same bytes again
        throw new Error("refused");
      }),
    );
    check("a post never takes back a mark that is not its own", store.get(markKey) === "a later post's");

    const asked = async (envelope: unknown) => postedBefore(envelope, Networks.TESTNET, "testnet");
    log.length = 0;
    check("asked about a posted transaction, it answers with the hash", (await asked(tx.toXDR())) === hash);
    check("about one nobody posted, or no transaction at all, it answers nothing", (await asked(signed(build(merge(), { sequence: "77" }), wallet).toXDR())) === null && (await asked("AAAA")) === null && (await asked(undefined)) === null && (await asked({})) === null);
    check("and it only ever reads", log.length === 2 && log.every((c) => c[0] === "GET"), log.map((c) => c[0]).join(","));
    failing = "GET";
    check("a store that does not say is not a yes", (await asked(tx.toXDR())) === null);
  } finally {
    console.warn = warn;
  }
}

async function main(): Promise<void> {
  checkItself();
  await everyRelay();
  await pilotPlaces();
  await copies();
  await theMark();
  await lateRepeats();
  await firstPosts();
  await failedOnLedger();
  await strangersMark();
  await paidAccount();
  console.log(fail === 0 ? `\n✅ CLIENT SIGNATURE TESTS ${pass}/${pass}` : `\n❌ ${fail} FAILURES (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error("💥", e);
  process.exit(1);
});
