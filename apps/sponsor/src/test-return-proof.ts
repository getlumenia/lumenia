/**
 * test:return-proof: lib/return-proof.ts against a played escrow, RPC and Horizon (offline).
 *
 * The transactions are real ones, built and signed here the way the sponsor builds and signs a
 * return, so what the proof reads out of an envelope is what it will read out of the ledger's. Holds:
 * a good return passes with every check; each thing that would make the sentence "nobody opened it and
 * it came back without the sender's signature" untrue fails its own check; a link with no return to
 * check says why instead of passing; the sponsor is never asked about a link with money still on it.
 * At the end lib/events-in-steps.ts, with which the books tool (cli/escrow-books.ts) reads a week of ledgers.
 */
import { Account, Address, Asset, Contract, Keypair, Networks, Operation, SorobanDataBuilder, TransactionBuilder, nativeToScVal, xdr, type Transaction } from "@stellar/stellar-sdk";
import { USDC_ISSUERS } from "./lib/config.js";
import { AGAIN, FULL, LANES, STEP, eventsInSteps } from "./lib/events-in-steps.js";
import {
  authEntriesIn,
  formatReturnProof,
  linkEventOf,
  readReturnProof,
  recordOf,
  sharesTaken,
  signersOf,
  span,
  unitsOf,
  usdOf,
  type HorizonOperation,
  type HorizonTransaction,
  type LinkEvent,
  type LinkRecord,
  type ReturnProofDeps,
  type ReturnProofInput,
} from "./lib/return-proof.js";

let pass = 0;
let fail = 0;
const ok = (label: string, cond: boolean, found?: unknown) => {
  if (cond) pass++;
  else fail++;
  console.log(`  ${cond ? "ok  " : "FAIL"} ${label}${cond || found === undefined ? "" : ` (${typeof found === "string" ? found : JSON.stringify(found)})`}`);
};
async function rejectsWith(p: Promise<unknown>, re: RegExp): Promise<boolean> {
  try {
    await p;
    return false;
  } catch (e) {
    return re.test((e as Error).message);
  }
}
const throwsWith = (fn: () => unknown, re: RegExp): boolean => {
  try {
    fn();
    return false;
  } catch (e) {
    return re.test((e as Error).message);
  }
};

const sender = Keypair.random();
const sponsor = Keypair.random();
const channel = Keypair.random();
const stranger = Keypair.random();
/** A key added to an account that keeps its address: how a sponsor signs with AWS KMS. */
const added = Keypair.random();
const ESCROW = new Asset("ESCROW", stranger.publicKey()).contractId(Networks.TESTNET);
const OTHER = new Asset("OTHER", stranger.publicKey()).contractId(Networks.TESTNET);
const USDC = USDC_ISSUERS.testnet;
const LINK = "ab".repeat(32);
const EXPIRY = 1_797_000_000;
const iso = (s: number) => new Date(s * 1000).toISOString().replace(".000Z", "Z");
const MADE = "d1".repeat(32);
const HASH = "c4".repeat(32);

const idOf = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, "hex"));

/** A return the way lib/soroban-relay.ts `payAndSubmit` sends one: a channel sources the call, the sponsor pays through a fee bump. */
function envelope(o: { fn?: string; contract?: string; link?: string; signers?: Keypair[]; payer?: Keypair; source?: Keypair; payerSigners?: Keypair[]; plain?: boolean; auth?: xdr.SorobanAuthorizationEntry[]; passphrase?: string } = {}): string {
  const networkPassphrase = o.passphrase ?? Networks.TESTNET;
  const source = o.source ?? channel;
  const call = new Contract(o.contract ?? ESCROW).call(o.fn ?? "return_drop", idOf(o.link ?? LINK));
  if (o.auth) (call.body().value() as xdr.InvokeHostFunctionOp).auth(o.auth);
  const tx = new TransactionBuilder(new Account(source.publicKey(), "41"), { fee: "160000", networkPassphrase })
    .addOperation(call)
    .setSorobanData(new SorobanDataBuilder().setResourceFee(60_000).build())
    .setTimeout(60)
    .build();
  tx.sign(...(o.signers ?? [source]));
  if (o.plain) return tx.toXDR();
  const payer = o.payer ?? sponsor;
  const bump = TransactionBuilder.buildFeeBumpTransaction(payer, "200000", tx as Transaction, networkPassphrase);
  bump.sign(...(o.payerSigners ?? [payer]));
  return bump.toXDR();
}

const param = (v: xdr.ScVal) => ({ value: v.toXDR("base64") });
function operation(o: { fn?: string; contract?: string; link?: string; amount?: string; from?: string; to?: string; issuer?: string; extraArg?: boolean } = {}): HorizonOperation {
  return {
    type: "invoke_host_function",
    parameters: [param(Address.fromString(o.contract ?? ESCROW).toScVal()), param(xdr.ScVal.scvSymbol(o.fn ?? "return_drop")), param(idOf(o.link ?? LINK)), ...(o.extraArg ? [param(xdr.ScVal.scvU32(1))] : [])],
    asset_balance_changes: [{ type: "transfer", from: o.from ?? ESCROW, to: o.to ?? sender.publicKey(), amount: o.amount ?? "0.3000000", asset_code: "USDC", asset_issuer: o.issuer ?? USDC }],
  };
}

interface Play {
  kind?: "drop" | "pool";
  record?: LinkRecord | null;
  events?: LinkEvent[];
  receipt?: string | null;
  tx?: Partial<HorizonTransaction> | null;
  ops?: HorizonOperation[];
  input?: Partial<ReturnProofInput>;
  older?: { hash: string; at: string } | null;
  /** The signer lists Horizon would answer, by account. */
  signers?: Record<string, string[]>;
}
const DROP: LinkRecord = { sender: sender.publicKey(), amount: 3_000_000n, expiry: EXPIRY, settled: true };
const POOL: LinkRecord = { ...DROP, shares: { of: 3, each: 1_000_000n } };
const deposit: LinkEvent = { name: "deposit", hash: MADE, ledger: 100, at: iso(EXPIRY - 600), sender: sender.publicKey(), amount: 3_000_000n };
const cameBack: LinkEvent = { name: "returned", hash: HASH, ledger: 200, at: iso(EXPIRY + 48), sender: sender.publicKey(), amount: 3_000_000n };

function play(p: Play = {}) {
  const asked = { receipt: 0, older: 0, transactions: [] as string[] };
  const kind = p.kind ?? "drop";
  const input: ReturnProofInput = { network: "testnet", contract: ESCROW, link: { linkHex: LINK, kind }, sponsorAccount: sponsor.publicKey(), usdcIssuer: USDC, ...p.input };
  const tx: HorizonTransaction | null =
    p.tx === null
      ? null
      : { successful: true, source_account: channel.publicKey(), fee_account: sponsor.publicKey(), fee_charged: "8708", created_at: iso(EXPIRY + 48), ledger: 200, envelope_xdr: envelope(kind === "pool" ? { fn: "return_pool" } : {}), ...p.tx };
  const deps: ReturnProofDeps = {
    record: async () => (p.record === undefined ? (kind === "pool" ? POOL : DROP) : p.record),
    events: async () => p.events ?? [deposit, cameBack],
    receipt: async () => {
      asked.receipt++;
      return p.receipt ?? null;
    },
    olderDeposit: async () => {
      asked.older++;
      return p.older ?? null;
    },
    transaction: async (h) => {
      asked.transactions.push(h);
      return tx;
    },
    operations: async () => p.ops ?? [operation(kind === "pool" ? { fn: "return_pool" } : {})],
    ...(p.signers ? { signers: async (a: string) => p.signers![a] ?? [] } : {}),
  };
  return { asked, run: () => readReturnProof(input, deps) };
}
/** The one check that fails, by its first words; "" when none does, and all of them joined when several do. */
async function failing(p: Play): Promise<string[]> {
  const r = await play(p).run();
  return r.pass ? [] : r.checks.filter((c) => !c.ok).map((c) => c.what);
}
const only = (found: string[], re: RegExp) => found.length === 1 && re.test(found[0]!);

console.log("[1] a good return");
{
  const { run, asked } = play();
  const r = await run();
  ok("passes, every check on its own line", r.pass && r.checks.length === 9 && r.checks.every((c) => c.ok && c.found === undefined), r.checks);
  ok("its facts: who funded it, how much, when it was made, expired and returned", r.record.sender === sender.publicKey() && r.returned.amount === 3_000_000n && r.deposit?.hash === MADE && r.returned.after === 48 && r.returned.at === iso(EXPIRY + 48) && r.returned.to === sender.publicKey());
  ok("and who sent it: the channel sourced it, the sponsor paid, two signatures, none the sender's", r.returned.source === channel.publicKey() && r.returned.payer === sponsor.publicKey() && r.returned.bySponsor && r.returned.signatures === 2 && !r.returned.senderSigned);
  ok("the events name both transactions, so nothing else is asked", asked.receipt === 0 && asked.older === 0 && asked.transactions.join() === HASH);
  const md = formatReturnProof(r, new Date("2026-12-25T10:00:00Z"));
  ok(
    "the block carries the link, the escrow, both transactions, the wait and the signatures, in plain characters",
    md.startsWith("## testnet PASS, link abababab, read 2026-12-25 10:00:00 UTC\n") && [LINK, ESCROW, MADE, HASH, "48 s after the expiry", "0.30 USDC", "0.0008708 XLM", "(the sponsor)", `2, none of them the sender's: \`${sponsor.publicKey()}\`, \`${channel.publicKey()}\` |`].every((x) => md.includes(x)) && !md.includes("FAILED") && /^[\x20-\x7e\n]*$/.test(md),
    md,
  );
}
{
  const r = await play({ tx: { source_account: sponsor.publicKey(), envelope_xdr: envelope({ source: sponsor, plain: true }) } }).run();
  ok("the sponsor sending it itself, without a channel: passes, one signature", r.pass && r.returned.signatures === 1 && r.returned.source === r.returned.payer);
}
{
  const r = await play({ tx: { source_account: stranger.publicKey(), fee_account: stranger.publicKey(), envelope_xdr: envelope({ source: stranger, plain: true }) } }).run();
  ok("a stranger sending it: passes too (anyone may), and the block does not call them the sponsor", r.pass && !r.returned.bySponsor && !formatReturnProof(r).includes("(the sponsor)"));
}

{
  const byKms: Play = { signers: { [sponsor.publicKey()]: [sponsor.publicKey(), added.publicKey()] }, tx: { envelope_xdr: envelope({ payerSigners: [added] }) } };
  const r = await play(byKms).run();
  ok("the sponsor signing with a key added to its account (AWS KMS): passes, two signatures, none the sender's", r.pass && r.returned.signatures === 2 && !r.returned.senderSigned && r.returned.bySponsor, r.checks);
  ok("and the block names the key that signed, not the account it signed for", formatReturnProof(r).includes(`| Signatures | 2, none of them the sender's: \`${added.publicKey()}\`, \`${channel.publicKey()}\` |`));
  ok("the same signature, when the account's list does not name that key", only(await failing({ ...byKms, signers: {} }), /every signature/));
}

console.log("[2] a group link");
const pool = (events: LinkEvent[], amount: string, paid: bigint): Play => ({ kind: "pool", events: [{ ...deposit, name: "newpool" }, ...events, { ...cameBack, name: "pool_returned", amount: paid }], ops: [operation({ fn: "return_pool", amount })] });
const share = (n: number): LinkEvent => ({ name: "share", hash: String(n).repeat(64), ledger: 150 + n, at: iso(EXPIRY - 300 + n), payout: stranger.publicKey(), amount: 1_000_000n });
{
  const r = await play(pool([], "0.3000000", 3_000_000n)).run();
  ok("nobody took a share: the whole pot came back", r.pass && r.taken === 0 && r.shares.length === 0, r.checks);
  const one = await play(pool([share(1)], "0.2000000", 2_000_000n)).run();
  const md = formatReturnProof(one);
  ok("one share taken: the other two came back, and the claim is in the block", one.pass && one.taken === 1 && md.includes("3 shares of 0.10 USDC, 1 taken") && md.includes(`| Share taken | ${"2026"}`) && md.includes("1".repeat(64)), one.checks);
  ok("a claim the pot does not account for", only(await failing(pool([share(1)], "0.3000000", 3_000_000n)), /everything nobody had taken/));
  ok("a share missing without a claim", only(await failing(pool([], "0.2000000", 2_000_000n)), /everything nobody had taken/));
  const dusty = await play({ ...pool([share(1)], "0.0000007", 7n), record: { ...POOL, amount: 9n, shares: { of: 3, each: 3n } }, events: [{ ...deposit, name: "newpool", amount: 10n }, share(1), { ...cameBack, name: "pool_returned", amount: 7n }] }).run();
  ok("a pot that does not divide: the odd unit goes back with the rest", dusty.pass && dusty.taken === 1, dusty.checks);
  const old = await play({ kind: "pool", events: [], receipt: HASH, ops: [operation({ fn: "return_pool", amount: "0.1000000" })] }).run();
  ok("with no events left to count claims in, the taken shares are read from what came back", old.pass && old.taken === 2 && old.deposit === null);
}

console.log("[3] each thing that would make it untrue fails its own check");
ok("the transaction failed", only(await failing({ tx: { successful: false } }), /succeeded/));
ok("another function of the escrow", only(await failing({ ops: [operation({ fn: "reclaim" })] }), /one call, return_drop/));
ok("another contract", only(await failing({ ops: [operation({ contract: OTHER })] }), /one call/));
ok("another link", only(await failing({ ops: [operation({ link: "cd".repeat(32) })] }), /one call/));
ok("the group function for a one-to-one link", only(await failing({ ops: [operation({ fn: "return_pool" })] }), /one call/));
ok("an argument too many", only(await failing({ ops: [operation({ extraArg: true })] }), /one call/));
ok("a second operation beside it", (await failing({ ops: [operation(), operation()] })).some((w) => /one call/.test(w)));
ok("it closed before the expiry", only(await failing({ tx: { created_at: iso(EXPIRY - 1) } }), /after the expiry/));
ok("at the very second of the expiry is after it, as the contract counts", (await failing({ tx: { created_at: iso(EXPIRY) } })).length === 0);
ok("the money went to somebody else", only(await failing({ ops: [operation({ to: stranger.publicKey() })] }), /to the sender the escrow stored/));
ok("the money came from somewhere else", only(await failing({ ops: [operation({ from: OTHER })] }), /from the escrow/));
ok("another asset of the same name", only(await failing({ ops: [operation({ issuer: stranger.publicKey() })] }), /one payment/));
ok("part of the amount", (await failing({ ops: [operation({ amount: "0.1000000" })] })).some((w) => /whole amount/.test(w)));
ok("no payment at all", (await failing({ ops: [{ ...operation(), asset_balance_changes: [] }] })).length >= 2);
ok("an unreadable amount", (await failing({ ops: [operation({ amount: "lots" })] })).some((w) => /whole amount/.test(w)));
{
  const signed = await play({ tx: { source_account: sender.publicKey(), envelope_xdr: envelope({ source: sender }) } }).run();
  ok("the sender sourced it: it fails, and the block says whose signature is there", !signed.pass && signed.returned.senderSigned && formatReturnProof(signed).includes("THE SENDER'S AMONG THEM") && formatReturnProof(signed).startsWith("## testnet FAIL"));
}
ok("the sender paid for it", (await failing({ tx: { fee_account: sender.publicKey(), envelope_xdr: envelope({ payer: sender }) } })).some((w) => /sender signed nothing/.test(w)));
ok("the sender signed beside the source", (await failing({ tx: { envelope_xdr: envelope({ signers: [channel, sender] }) } })).some((w) => /sender signed nothing/.test(w)));
ok("a key added to the sender's account signed beside the source", (await failing({ signers: { [sender.publicKey()]: [added.publicKey()] }, tx: { envelope_xdr: envelope({ signers: [channel, added] }) } })).some((w) => /sender signed nothing/.test(w)));
ok("a signature nobody can place", only(await failing({ tx: { envelope_xdr: envelope({ signers: [channel, stranger] }) } }), /every signature/));
ok("signed for another network", (await failing({ tx: { envelope_xdr: envelope({ passphrase: Networks.PUBLIC }) } })).some((w) => /every signature/.test(w)));
ok("no signature at all", (await failing({ tx: { envelope_xdr: envelope({ signers: [], payerSigners: [] }) } })).length >= 1);
ok("an envelope that does not decode proves nothing", (await failing({ tx: { envelope_xdr: "AAAA" } })).length === 3);
{
  const entry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(new xdr.InvokeContractArgs({ contractAddress: Address.fromString(ESCROW).toScAddress(), functionName: "return_drop", args: [idOf(LINK)] })),
      subInvocations: [],
    }),
  });
  ok("an authorization attached to the call", only(await failing({ tx: { envelope_xdr: envelope({ auth: [entry] }) } }), /no authorization/));
}
ok("the escrow's event names another amount", only(await failing({ events: [deposit, { ...cameBack, amount: 2_000_000n }] }), /own event/));
ok("the escrow's event names another sender", only(await failing({ events: [deposit, { ...cameBack, sender: stranger.publicKey() }] }), /own event/));
ok("--tx names a transaction that is not the one in the event", only(await failing({ input: { hash: "ee".repeat(32) } }), /own event/));

console.log("[4] no return to check: it says why");
{
  const { run, asked } = play({ record: { ...DROP, settled: false }, events: [deposit] });
  ok("money still on the link: says how much and until when, and the sponsor is NOT asked (that question could send it home)", (await rejectsWith(run(), /still 0\.30 on this link; its expiry is 2026/)) && asked.receipt === 0 && asked.transactions.length === 0);
}
ok("no record of the link", await rejectsWith(play({ record: null }).run(), /no record of this link .*--group/));
ok("claimed", await rejectsWith(play({ events: [deposit, { name: "claim", hash: "77".repeat(32), ledger: 9, at: iso(EXPIRY - 5) }] }).run(), /did not come back by itself: it was claimed \(7777/));
ok("taken back by its sender", await rejectsWith(play({ events: [deposit, { name: "reclaim", hash: "88".repeat(32), ledger: 9, at: iso(EXPIRY + 5) }] }).run(), /its sender took it back/));
ok("settled, and nothing says how", await rejectsWith(play({ events: [], receipt: null }).run(), /neither its events nor the sponsor's receipts name a return; pass --tx/));
ok("a transaction Horizon does not know", await rejectsWith(play({ tx: null }).run(), /Horizon does not know/));

console.log("[5] older than the events the RPC keeps");
{
  const { run, asked } = play({ events: [], receipt: HASH, older: { hash: MADE, at: iso(EXPIRY - 600_000) } });
  const r = await run();
  ok("the sponsor's receipt names the return, the sponsor's history the deposit; there is no event to compare", r.pass && asked.receipt === 1 && asked.older === 1 && r.deposit?.hash === MADE && r.checks.length === 8);
}
{
  const { run, asked } = play({ events: [cameBack], input: { depositHash: MADE.toUpperCase() } });
  const r = await run();
  ok("--deposit is read on Horizon, and its history is not searched", r.deposit?.hash === MADE && asked.older === 0 && asked.transactions.join() === `${HASH},${MADE.toUpperCase()}`, asked);
  const none = await play({ events: [cameBack] }).run();
  ok("no deposit found: the block says so instead of naming one", none.pass && none.deposit === null && formatReturnProof(none).includes("its deposit is older than the events the RPC keeps"));
}

console.log("[6] the readers");
ok("amounts", unitsOf("0.3000000") === 3_000_000n && unitsOf("12") === 120_000_000n && unitsOf("1.5") === 15_000_000n && ["", "-1", "1.23456789", "1,5", "x"].every((x) => unitsOf(x) === null) && usdOf(3_000_000n) === "0.30" && usdOf(8_708n) === "0.0008708" && usdOf(50_000_000n) === "5.00" && usdOf(0n) === "0.00");
ok("waits", span(48) === "48 s" && span(60) === "1 min" && span(125) === "2 min 5 s" && span(3_600) === "1 h" && span(11_000) === "3 h 3 min" && span(86_400) === "1 d" && span(190_000) === "2 d 4 h" && span(-3) === "0 s");
ok("shares taken: 3 of 3 back, 1 of 3 back, nothing back, more than the pot, a piece of a share", sharesTaken({ of: 3, each: 10n }, 30n) === 0 && sharesTaken({ of: 3, each: 10n }, 12n) === 2 && sharesTaken({ of: 3, each: 10n }, 0n) === null && sharesTaken({ of: 3, each: 10n }, 40n) === null && sharesTaken({ of: 3, each: 10n }, 25n) === null);
ok("records: a drop, a pool (a return marks every share taken, so the count is not read from it), none", (() => {
  const d = recordOf("drop", { sender: sender.publicKey(), amount: 3_000_000n, expiry: BigInt(EXPIRY), claimed: true });
  const p = recordOf("pool", { sender: sender.publicKey(), amount_per: 1_000_000n, remaining: 0n, slots: 3, claimed: 3, expiry: BigInt(EXPIRY) });
  return d?.amount === 3_000_000n && d.settled && d.expiry === EXPIRY && p?.amount === 3_000_000n && p.settled && p.shares?.of === 3 && recordOf("drop", null) === null;
})());
ok("records: anything else is refused", throwsWith(() => recordOf("drop", { sender: sender.publicKey(), amount: "3", expiry: 1n, claimed: false }), /did not answer a record/) && throwsWith(() => recordOf("pool", { sender: sender.publicKey(), expiry: 1n }), /get_pool did not answer/));
{
  const raw = (name: string, link: string, data: Record<string, unknown>) => ({
    topic: [xdr.ScVal.scvSymbol(name), idOf(link)],
    value: nativeToScVal(data, { type: { amount: ["symbol", "i128"], sender: ["symbol", "address"] } }),
    txHash: HASH,
    ledger: 7,
    ledgerClosedAt: iso(EXPIRY),
  });
  const e = linkEventOf(raw("returned", LINK, { amount: 3_000_000n, sender: sender.publicKey() }), LINK.toUpperCase());
  ok("events: the contract's own shape, for this link only", e?.name === "returned" && e.amount === 3_000_000n && e.sender === sender.publicKey() && linkEventOf(raw("returned", "cd".repeat(32), {}), LINK) === null && linkEventOf({ ...raw("returned", LINK, {}), topic: [xdr.ScVal.scvSymbol("limits_lowered")] }, LINK) === null);
}
ok("signatures: the outer one first, then the inner ones, and null for a stranger's", signersOf(envelope({ signers: [channel, stranger] }), Networks.TESTNET, [sponsor.publicKey(), channel.publicKey()]).join() === [sponsor.publicKey(), channel.publicKey(), null].join());
ok("authorizations: none on a return; an operation that is no contract call has none", authEntriesIn(envelope(), Networks.TESTNET) === 0 && authEntriesIn((() => {
  const tx = new TransactionBuilder(new Account(channel.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET }).addOperation(Operation.bumpSequence({ bumpTo: "5" })).setTimeout(60).build();
  return tx.toXDR();
})(), Networks.TESTNET) === 0);

console.log("[7] a week of ledgers in steps a public RPC can answer");
{
  const refusal = { code: -32001, message: "[-32001] request exceeded processing limit threshold" }; // as the SDK throws it: no Error
  type Event = { id: string; ledger: number };
  const FROM = 1_000;
  const TO = FROM + 25_000;
  const every = (n: number): Event[] => Array.from({ length: Math.floor((TO - FROM) / n) + 1 }, (_, i) => ({ id: `e${FROM + i * n}`, ledger: FROM + i * n }));
  /** An RPC over `events` that refuses a look over more than `patience` ledgers. */
  const played = (events: Event[], { patience = Infinity, fails = (_n: number): unknown => null, latest = TO + 5, inclusive = false } = {}) => {
    const asked: Array<[number, number]> = [];
    const waits: number[] = [];
    let open = 0;
    let most = 0;
    const read = eventsInSteps<Event>(
      async (from, end, limit) => {
        const n = asked.push([from, end]);
        most = Math.max(most, ++open);
        await new Promise((next) => setImmediate(next));
        open -= 1;
        const failure = fails(n);
        if (failure) throw failure;
        if (end - from > patience) throw refusal;
        return { events: events.filter((e) => e.ledger >= from && (inclusive ? e.ledger <= end : e.ledger < end)).slice(0, limit), latestLedger: latest };
      },
      FROM,
      TO,
      async (ms) => void waits.push(ms),
    );
    return { read, asked, waits, most: () => most };
  };
  const ids = (events: Event[]) => events.map((e) => e.id).join();

  const week = every(50);
  const calm = played(week);
  const found = await calm.read;
  const steps = calm.asked.slice().sort((a, b) => a[0] - b[0]);
  ok("every event, in the ledger's order", ids(found) === ids(week) && found.length === 501, found.length);
  ok(
    "the steps follow each other without a gap, to the last ledger and not past it",
    steps[0]![0] === FROM && steps.at(-1)![1] === TO + 1 && steps.every(([from, end], n) => end - from <= STEP && (n === 0 || from === steps[n - 1]![1])),
    steps,
  );
  ok("no more questions at once than the lanes", calm.most() === LANES, calm.most());

  const busy = played(week, { patience: 700 });
  ok("a step the RPC refuses is cut in two until it answers, without waiting", ids(await busy.read) === ids(week) && busy.waits.length === 0 && busy.asked.length > calm.asked.length);
  const crowd = Array.from({ length: 2_600 }, (_, i) => ({ id: `c${i}`, ledger: FROM + 9_000 + Math.floor(i / 2) }));
  ok("so is one that comes back full, which may have left events out", ids(await played(crowd).read) === ids(crowd) && crowd.length > 2 * FULL);
  ok("an event two neighbours both name is counted once", ids(await played(week, { inclusive: true }).read) === ids(week));

  const lost = played(week, { fails: (n) => (n === 2 ? new Error("Request failed with status code 429") : null) });
  ok("a question that failed for another reason is put again after a wait", ids(await lost.read) === ids(week) && lost.waits.join() === "1000", lost.waits);
  const dead = played(week, { fails: () => new Error("fetch failed") });
  ok("one that keeps failing ends the read in the RPC's own words, and nothing is left out in silence", (await rejectsWith(dead.read, /^fetch failed$/)) && dead.waits.filter((ms) => ms === 1_000 * 2 ** (AGAIN - 1)).length >= 1);
  ok("a node that has not reached the last ledger ends it too", await rejectsWith(played(week, { latest: TO - 1 }).read, new RegExp(`has not reached ledger ${TO}$`)));
  ok("and so does one ledger the RPC refuses by itself", await rejectsWith(played(week, { patience: 0 }).read, /processing limit threshold/));
  const heap = Array.from({ length: FULL }, (_, i) => ({ id: `h${i}`, ledger: FROM + 3 }));
  ok("or one that alone fills an answer", await rejectsWith(played(heap).read, new RegExp(`ledger ${FROM + 3} alone holds more events than one answer`)));
}

console.log(`\n${fail === 0 ? "PASS" : "FAIL"} test-return-proof: ${pass}/${pass + fail}`);
if (fail) process.exit(1);
