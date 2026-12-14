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
 *     settings: nobody but the wallet can touch its places, not even while the store is dying.
 *
 * RUN: pnpm --filter @lumenia/sponsor test:client-signed
 */
import { Buffer } from "node:buffer";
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
import { isPublicRefusal } from "./lib/caps.js";
import { NOT_SIGNED, TOO_LATE, refuseUnsigned, refuseUnsignedEnvelope, signedBy } from "./lib/client-signed.js";
import { makeConfig } from "./lib/config.js";
import { feebumpHandler } from "./lib/feebump.js";
import { resetHaltCache } from "./lib/kill-switch.js";
import { payoutHandler } from "./lib/payout.js";
import { approvePilot } from "./lib/pilot.js";
import { sendLinkHandler } from "./lib/send.js";
import { resetServiceCache } from "./lib/service.js";
import type { SponsorSigner } from "./lib/signer.js";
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

/** The store, in memory: every command is logged, and one named command can be made to fail. */
function installStore(failing: () => string | null = () => null) {
  const store = new Map<string, string>();
  const log: string[][] = [];
  process.env.KV_REST_API_URL = "https://store.test";
  process.env.KV_REST_API_TOKEN = "t";
  globalThis.fetch = (async (input: string | URL, init?: { body?: string }) => {
    if (!String(input).startsWith("https://store.test/pipeline")) throw new Error(`unexpected request to ${String(input)}`);
    const commands = JSON.parse(String(init?.body)) as string[][];
    log.push(...commands);
    if (commands.some((c) => c[0] === failing())) return new Response("down", { status: 500 });
    const rows = commands.map(([op, key, value]) => {
      const add = (by: number) => {
        const n = Number(store.get(key!) ?? "0") + by;
        store.set(key!, String(n));
        return n;
      };
      if (op === "GET") return { result: store.get(key!) ?? null };
      if (op === "SET") return store.set(key!, value!), { result: "OK" };
      if (op === "DEL") return { result: store.delete(key!) ? 1 : 0 };
      if (op === "INCR") return { result: add(1) };
      if (op === "DECR") return { result: add(-1) };
      if (op === "INCRBY") return { result: add(Number(value)) };
      if (op === "EXPIRE" || op === "PEXPIRE") return { result: 1 };
      throw new Error(`unexpected store command ${op}`);
    });
    return new Response(JSON.stringify(rows), { headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { store, log };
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
const depositOps = (contract = ESCROW) => [new Contract(contract).call("deposit", key(wallet), link(), i128(20_000_000n), nativeToScVal(BigInt(now() + 86_400), { type: "u64" }))];
const sendOps = () => [
  Operation.beginSponsoringFutureReserves({ sponsoredId: wallet.publicKey(), source: sponsor.publicKey() }),
  Operation.createClaimableBalance({
    asset: USDC,
    amount: "2",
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

async function pilotPlaces(): Promise<void> {
  console.log("[3] only the wallet itself can touch its pilot places");
  Object.assign(process.env, {
    STELLAR_NETWORK: "mainnet",
    PILOT_MODE: "1",
    SPONSOR_SECRET: sponsor.secret(),
    USDC_ISSUER: issuer.publicKey(),
    LUMENDROP_CONTRACT: ESCROW,
    RATE_CAP: "1000",
    ACCOUNT_RATE_CAP: "1000",
  });
  resetServiceCache();
  resetHaltCache();
  const placesKey = `pilot:mainnet:tx:${wallet.publicKey()}`;
  const post = async (path: string, tx: Transaction) => {
    const res = await worker.fetch(
      new Request(`https://sponsor.test${path}`, {
        method: "POST",
        headers: { "content-type": "application/json", "cf-connecting-ip": "203.0.113.9" },
        body: JSON.stringify({ xdr: tx.toXDR(), senderPublicKey: wallet.publicKey() }),
      }),
      {},
    );
    return { status: res.status, error: String(((await res.json()) as { error?: unknown }).error) };
  };
  /* What the wallet really signs here is refused by the relay after the place is taken (an amount
     over the cap, another contract), so a place that was taken shows as one INCR and one DECR. */
  const quiet = console.error;
  console.error = () => {};
  try {
    for (const [path, ops, fee] of [
      ["/send-link", () => [Operation.payment({ destination: exchange, asset: USDC, amount: "1", source: wallet.publicKey() })], undefined],
      ["/v2-deposit", () => depositOps("CDVZN53VEPNE4IFGOUBHOFDYF4N5XJXI5L7LWSN72HPB6ITJCHY4ST6S"), "1000000"],
    ] as const) {
      let failing: string | null = null;
      const { store, log } = installStore(() => failing);
      await approvePilot(wallet.publicKey());
      const tx = () => build([...ops()], { network: Networks.PUBLIC, fee });
      const onPlaces = () => log.filter((c) => c[1] === placesKey).map((c) => c[0]);
      log.length = 0;
      const answers = [await post(path, tx()), await post(path, signed(tx(), stranger)), await post(path, signed(build([...ops()], { network: Networks.PUBLIC, fee, maxTime: now() - 5 }), wallet))];
      check(
        `${path}: a stranger naming an approved wallet is told why, in words`,
        answers.every((a) => a.status === 400) && answers[0]!.error === NOT_SIGNED && answers[1]!.error === NOT_SIGNED && answers[2]!.error === TOO_LATE,
        answers.map((a) => `${a.status} ${a.error}`).join(" | "),
      );
      check(`${path}: and the wallet's places are not touched, not even for a moment`, onPlaces().length === 0, onPlaces().join(","));
      failing = "DECR";
      for (let i = 0; i < 6; i++) await post(path, tx());
      check(`${path}: nor while the store refuses to take a place back`, onPlaces().length === 0 && (store.get(placesKey) ?? "0") === "0", `${store.get(placesKey) ?? "0"} held`);
      failing = null;
      log.length = 0;
      const own = await post(path, signed(tx(), wallet));
      check(`${path}: the wallet's own transaction does take one, and a refusal gives it back`, own.status === 400 && onPlaces().join(",") === "INCR,DECR" && store.get(placesKey) === "0", onPlaces().join(","));
    }
  } finally {
    console.error = quiet;
  }
}

async function main(): Promise<void> {
  checkItself();
  await everyRelay();
  await pilotPlaces();
  console.log(fail === 0 ? `\n✅ CLIENT SIGNATURE TESTS ${pass}/${pass}` : `\n❌ ${fail} FAILURES (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main().catch((e) => {
  console.error("💥", e);
  process.exit(1);
});
