/**
 * Claim-lost self-test: a claim that paid, and a page that never saw it happen.
 *
 * The line dies while the claim runs, the page is reloaded, or the browser repeats the POST by itself
 * and hands the page only the second answer: a refusal, because the escrow had paid the first. The real
 * claim path (lib/lumendrop.ts claimV2ToSponsoredAccount) runs here over a small ledger, an RPC, a
 * Horizon and a relayer of this file's own, the relayer as it is today and as it was before it
 * remembered what it sent (apps/sponsor/src/lib/claim-lock.ts).
 *
 *   [a] the claim that just paid: whatever the last answer was, it is told as paid
 *   [b] what must stay a failure
 *   [c] the link opened or tapped again after a lost answer
 *   [d] which network the app reads: from the post on, whatever another tab does, and after a restore
 *   [e] a share /home has gathered in, and what is asked before this phone's keys are wiped
 *   [f] a link made moments ago, asked of an RPC server that has not seen its deposit
 *
 * RUN: pnpm --filter @lumenia/web test:claimlost   (offline, no keys, no network)
 */
import { readFileSync } from "node:fs";
import {
  Account, Asset, BASE_FEE, Horizon, Keypair, Operation, StrKey, TransactionBuilder, nativeToScVal, rpc, xdr,
  type FeeBumpTransaction, type Transaction,
} from "@stellar/stellar-sdk";

let passed = 0;
let failed = 0;
function ok(label: string, cond: boolean, detail: unknown = ""): void {
  if (cond) passed++;
  else failed++;
  console.log(`  ${cond ? "ok  " : "FAIL"} ${label}${cond ? "" : `  (${typeof detail === "string" ? detail : JSON.stringify(detail)})`}`);
}

/* A deployment that serves both networks, set before lib/network.ts reads it. */
const SPONSOR = "https://sponsor.claim-lost.test";
const HORIZON = { testnet: "https://horizon-practice.claim-lost.test", public: "https://horizon-real.claim-lost.test" };
process.env.NEXT_PUBLIC_HORIZON = HORIZON.testnet;
process.env.NEXT_PUBLIC_SPONSOR_URL = SPONSOR;
process.env.NEXT_PUBLIC_LUMENDROP_CONTRACT_MAINNET = StrKey.encodeContract(Buffer.alloc(32, 9));
process.env.NEXT_PUBLIC_SPONSOR_URL_MAINNET = SPONSOR;
process.env.NEXT_PUBLIC_HORIZON_MAINNET = HORIZON.public;

const storage = new Map<string, string>();
(globalThis as unknown as { localStorage: unknown }).localStorage = {
  getItem: (k: string) => storage.get(k) ?? null,
  setItem: (k: string, v: string) => void storage.set(k, String(v)),
  removeItem: (k: string) => void storage.delete(k),
  key: (i: number) => [...storage.keys()][i] ?? null,
  get length() {
    return storage.size;
  },
};

const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");
const TX = "ab".repeat(32);

/** One escrow, the accounts on one ledger, and what a relayer says to the claim posts. */
interface World {
  drop: { amount: bigint; claimed: boolean } | null;
  pool: { slots: number; claimed: number; share: bigint } | null;
  usd: Map<string, bigint>;
  /** Horizon answers nothing about accounts this many times more. */
  unread: number;
  /** Until this moment (ms) the RPC has not seen the link's deposit. */
  unseenUntil: number;
  /** The status of the one transaction a 202 names. */
  tx: "SUCCESS" | "FAILED" | "NOT_FOUND";
  opened: number;
  posts: string[];
  relay: (payout: string, pay: () => void) => Response | "dead";
}
let w: World;
const fresh = (over: Partial<World> = {}): World => ({ drop: { amount: 10_000_000n, claimed: false }, pool: null, usd: new Map(), unread: 0, unseenUntil: 0, tx: "SUCCESS", opened: 0, posts: [], relay: () => json(500, {}), ...over });
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

function pay(payout: string): void {
  if (w.pool) {
    w.pool.claimed++;
    w.usd.set(payout, (w.usd.get(payout) ?? 0n) + w.pool.share);
  } else if (w.drop) {
    w.drop.claimed = true;
    w.usd.set(payout, (w.usd.get(payout) ?? 0n) + w.drop.amount);
  }
}

async function main(): Promise<void> {
  const network = await import("./network");
  const ld = await import("./lumendrop");
  const { claimRuledOut, classifyClaimError } = await import("./claim-error");
  const { holdDollarsAnywhere } = await import("./horizon");
  const net = network.testnetConfig();
  const sponsor = Keypair.random();
  const sender = Keypair.random().publicKey();
  const usdc = new Asset("USDC", network.USDC_ISSUER.testnet);
  const expiry = BigInt(Math.floor(Date.now() / 1000) + 86_400);

  const simulated = (retval: xdr.ScVal) => ({ _parsed: true, id: "1", latestLedger: 1, events: [], minResourceFee: "100", result: { auth: [], retval } }) as unknown as rpc.Api.SimulateTransactionResponse;
  rpc.Server.prototype.getAccount = (async (a: string) => new Account(a, "1")) as typeof rpc.Server.prototype.getAccount;
  rpc.Server.prototype.getTransaction = (async () => ({ status: w.tx })) as unknown as typeof rpc.Server.prototype.getTransaction;
  rpc.Server.prototype.simulateTransaction = (async (tx: Transaction | FeeBumpTransaction) => {
    const op = ("innerTransaction" in tx ? tx.innerTransaction : tx).operations[0] as Operation.InvokeHostFunction;
    const fn = op.func.invokeContract().functionName().toString();
    if (Date.now() < w.unseenUntil) return simulated(xdr.ScVal.scvVoid());
    if (fn === "get_drop" && w.drop) return simulated(nativeToScVal({ sender, amount: w.drop.amount, expiry, claimed: w.drop.claimed }));
    if (fn === "get_pool" && w.pool)
      return simulated(nativeToScVal({ sender, amount_per: w.pool.share, remaining: BigInt(w.pool.slots - w.pool.claimed) * w.pool.share, slots: w.pool.slots, claimed: w.pool.claimed, expiry }));
    return simulated(xdr.ScVal.scvVoid());
  }) as typeof rpc.Server.prototype.simulateTransaction;
  const readAt: string[] = [];
  Horizon.Server.prototype.loadAccount = (async function (this: Horizon.Server, id: string) {
    const url = this.serverURL.toString();
    readAt.push(url);
    if (w.unread > 0) {
      w.unread--;
      throw new Error("429");
    }
    const held = url.startsWith(HORIZON.public) ? realMoney.get(id) : w.usd.get(id);
    const issuer = network.USDC_ISSUER[url.startsWith(HORIZON.public) ? "public" : "testnet"];
    return { balances: [{ asset_code: "USDC", asset_issuer: issuer, balance: `${(held ?? 0n) / 10_000_000n}.${String((held ?? 0n) % 10_000_000n).padStart(7, "0")}` }] };
  }) as unknown as typeof Horizon.Server.prototype.loadAccount;
  const realMoney = new Map<string, bigint>();
  Horizon.Server.prototype.submitTransaction = (async () => ({ hash: TX, successful: true })) as unknown as typeof Horizon.Server.prototype.submitTransaction;

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const body = JSON.parse(String(init?.body ?? "{}")) as { recipientPublicKey?: string; payout?: string };
    if (url === `${SPONSOR}/create-account`) {
      w.opened++;
      const me = body.recipientPublicKey!;
      const tx = new TransactionBuilder(new Account(sponsor.publicKey(), "5"), { fee: BASE_FEE, networkPassphrase: net.passphrase })
        .addOperation(Operation.beginSponsoringFutureReserves({ sponsoredId: me, source: sponsor.publicKey() }))
        .addOperation(Operation.createAccount({ destination: me, startingBalance: "0", source: sponsor.publicKey() }))
        .addOperation(Operation.changeTrust({ asset: usdc, source: me }))
        .addOperation(Operation.endSponsoringFutureReserves({ source: me }))
        .setTimeout(180)
        .build();
      return json(200, { xdr: tx.toXDR() });
    }
    if (url === `${SPONSOR}/v2-claim`) {
      w.posts.push(body.payout!);
      const said = w.relay(body.payout!, () => pay(body.payout!));
      if (said === "dead") throw new TypeError("Failed to fetch");
      return said;
    }
    throw new Error(`unexpected request to ${url}`);
  }) as typeof fetch;

  /** What the relayer answered before it remembered its claims, and answers now. */
  const refusedAsSpent = () => json(400, { error: "v2-claim simulation failed: HostError: Error(Contract, #3)" });
  const masked = () => json(400, { error: "request failed", ref: "k1" });
  const lastShareGone = () => json(400, { error: "group-claim-failed: drop-empty" });
  const remembered = () => json(202, { hash: TX, confirmed: false });

  /** What happened in which order, as far as the claim screen hears of it. */
  const heard: string[] = [];
  const tap = async (link: Keypair, group = false, kept: string[] = [], hasKeyFor: (pk: string) => Promise<boolean> = async () => true) => {
    heard.length = 0;
    const posts = w.posts.length;
    try {
      return await ld.claimV2ToSponsoredAccount({
        linkSecret: link.secret(), sponsorUrl: SPONSOR, net, group, hasKeyFor,
        onAccountReady: (pk) => void (kept.push(pk), heard.push("account")),
        onPosting: () => void heard.push(`posting after ${w.posts.length - posts}`),
      });
    } catch (e) {
      return { kind: "failed" as const, why: classifyClaimError(e).kind, message: (e as Error).message };
    }
  };
  const latchOf = (link: Keypair) => ld.readClaimLatch(hex(link.rawPublicKey()));

  console.log("\n[a] the claim that just paid, told as paid whatever the last answer was");
  for (const [name, world, answer, hash] of [
    ["the browser's repeat, refused as already claimed", {}, refusedAsSpent, ""],
    ["the same on real money's relayer, which gives no reason", {}, masked, ""],
    ["the repeat, answered with the claim's own transaction", {}, remembered, TX],
    ["a line that died before the answer", {}, () => "dead" as const, ""],
    ["a pot's last share, the repeat told that nothing is left", { drop: null, pool: { slots: 2, claimed: 1, share: 5_000_000n } }, lastShareGone, ""],
    ["the same, answered with the claim's own transaction", { drop: null, pool: { slots: 2, claimed: 1, share: 5_000_000n } }, remembered, TX],
  ] as [string, Partial<World>, () => Response | "dead", string][]) {
    w = fresh({ ...structuredClone(world), relay: (_payout, paid) => (paid(), answer()) });
    const link = Keypair.random();
    const kept: string[] = [];
    const r = await tap(link, w.pool !== null, kept);
    ok(`${name}: claimed`, r.kind === "claimed" && r.hash === hash && r.publicKey === kept[0] && w.opened === 1 && w.posts.length === 1, r);
    ok("  ...and this phone remembers it as money that landed", latchOf(link)?.state === "taken" && latchOf(link)?.payout === kept[0]);
  }

  console.log("\n[b] what must stay a failure");
  {
    w = fresh({ relay: refusedAsSpent });
    const refused = await tap(Keypair.random());
    ok("refused, and the account it was for is empty: the refusal stands", refused.kind === "failed" && refused.message.includes("#3"), refused);
    w = fresh({ relay: () => "dead" });
    const link = Keypair.random();
    const dead = await tap(link);
    ok("a dead line and an empty account: not claimed, and the attempt is kept for the next look", dead.kind === "failed" && dead.why === "offline" && latchOf(link)?.state === "attempted", dead);
    w = fresh({ drop: null, pool: { slots: 2, claimed: 1, share: 5_000_000n }, relay: () => "dead" });
    const pot = Keypair.random();
    await tap(pot, true);
    const payout = latchOf(pot)!.payout;
    w.usd.set(payout, 70_000_000n); // somebody paid this account meanwhile: it is this phone's home now
    w.relay = lastShareGone;
    const notMine = await tap(pot, true);
    ok("money in an account an EARLIER attempt made proves nothing: it may have been paid by somebody else", notMine.kind === "failed" && w.opened === 1, notMine);

    /* The account a claim opens is on the ledger for everybody to see, and to send a speck to. */
    for (const [name, dust, answer] of [
      ["refused", 1n, refusedAsSpent],
      ["refused with one speck too few", 9_999_999n, masked],
      ["answered with a transaction that failed", 1n, remembered],
    ] as [string, bigint, () => Response][]) {
      w = fresh({ tx: "FAILED", relay: (to) => (w.usd.set(to, dust), answer()) });
      const dusted = Keypair.random();
      const r = await tap(dusted);
      ok(`${name}, and somebody sent dust to the new account: it is not told as paid`, r.kind === "failed" && latchOf(dusted)?.state === "attempted", r);
    }
    w = fresh({ drop: null, pool: { slots: 2, claimed: 1, share: 5_000_000n }, relay: (to) => (w.usd.set(to, 5_000_000n), lastShareGone()) });
    ok("  ...one whole share is", (await tap(Keypair.random(), true)).kind === "claimed");

    /* The last share of a pot went to this phone, the repeat was refused, and nobody answers for the account. */
    w = fresh({ drop: null, pool: { slots: 1, claimed: 0, share: 5_000_000n }, unread: 3, relay: (_p, paid) => (paid(), lastShareGone()) });
    const unseen = Keypair.random();
    const unsure = await tap(unseen, true);
    ok("the escrow says spent and the account cannot be read: 'someone took the last share' is not said on that", unsure.kind === "failed" && unsure.why === "uncertain" && latchOf(unseen)?.state === "attempted", unsure);
    w = fresh({ drop: null, pool: { slots: 1, claimed: 0, share: 5_000_000n }, unread: 2, relay: (_p, paid) => (paid(), lastShareGone()) });
    ok("  ...it is asked three times before that", (await tap(Keypair.random(), true)).kind === "claimed");
  }

  console.log("\n[c] opened or tapped again after a lost answer");
  {
    /** A claim that paid and whose answer never came, and nothing to see on the account at that moment. */
    const lost = async (world: Partial<World> = {}) => {
      const link = Keypair.random();
      w = fresh({ ...world, relay: () => "dead" });
      await tap(link, w.pool !== null);
      pay(latchOf(link)!.payout);
      return link;
    };
    const one = await lost();
    w.relay = remembered;
    const again = await tap(one);
    ok("a spent link this phone had asked for: the relayer names the transaction, and it is this phone's money", again.kind === "claimed" && again.hash === TX && again.publicKey === latchOf(one)?.payout && latchOf(one)?.state === "taken", again);
    ok("  ...no second account was opened for that", w.opened === 1);

    const last = await lost({ drop: null, pool: { slots: 1, claimed: 0, share: 5_000_000n } });
    w.relay = remembered;
    const share = await tap(last, true);
    ok("the same for the last share of a pot", share.kind === "claimed" && share.hash === TX, share);

    const older = await lost();
    w.relay = refusedAsSpent;
    const unsaid = await tap(older);
    ok("a relayer that remembers nothing: the link is called used, as before, and nothing is claimed for sure", unsaid.kind === "already-claimed" && latchOf(older)?.state === "attempted", unsaid);

    const rival = Keypair.random();
    w = fresh({ relay: () => "dead" });
    await tap(rival);
    w.drop!.claimed = true; // somebody else took it; this phone's own transaction failed
    w.tx = "FAILED";
    w.relay = remembered;
    const beaten = await tap(rival);
    ok("its own transaction failed and somebody else has the money: the link is used, not this phone's", beaten.kind === "already-claimed" && latchOf(rival)?.state === "attempted", beaten);

    w = fresh({ drop: { amount: 10_000_000n, claimed: true } });
    const stranger = await tap(Keypair.random());
    ok("a spent link this phone never asked for: the relayer is not asked at all", stranger.kind === "already-claimed" && w.posts.length === 0, stranger);
  }

  console.log("\n[d] the network the app reads, and the keys about to be wiped");
  {
    const ruledOut = ["already-claimed", "pool-empty", "expired", "link-mismatch", "group-failed", "link-invalid", "refused"] as const;
    const open = ["uncertain", "offline", "unknown", "already-yours", "busy", "network-busy", "day-limit", "connection-limit", "paused"] as const;
    ok("a claim is ruled out by the escrow's word about the link, never by an answer about one post", ruledOut.every(claimRuledOut) && !open.some(claimRuledOut));
    const page = readFileSync(new URL("../app/v2/c/[linkHex]/V2ClaimButton.tsx", import.meta.url), "utf8");

    w = fresh({ relay: () => json(503, { error: "the network is busy with another claim of this link; try again shortly" }) });
    const twice = Keypair.random();
    await tap(twice);
    ok("the screen hears of the post after the key is kept and before anything is sent", heard.join() === "account,posting after 0", heard.join());
    await tap(twice);
    ok("  ...also on the second tap, which opens no account of its own", heard.join() === "posting after 0" && w.opened === 1 && w.posts.length === 2, heard.join());
    w = fresh({ drop: { amount: 10_000_000n, claimed: true } });
    await tap(Keypair.random());
    ok("  ...and not at all when nothing is posted", heard.length === 0);
    ok("the claim page follows real money from there, and waits with practice money", /onPosting: \(\) => \{\s*if \(net\.isMainnet\) followClaim\(linkHex\);/.test(page) && (page.match(/\bfollowClaim\(/g) ?? []).length === 1);
    ok("  ...and leaves it only for a claim that was ruled out", /if \(claimRuledOut\(info\.kind\)\) unfollowClaim\(linkHex\);/.test(page) && (page.match(/unfollowClaim\(/g) ?? []).length === 1);
    ok("a pot with nothing left, on a phone that had asked for a share: it is sent to its account, not away", /outcome\.kind === "already-claimed" && outcome\.link === "group" && keptAccount\.current\) \{\s*setResume\(\{ say: "over" \}\);/.test(page));
    {
      const g = globalThis as unknown as { window?: unknown; localStorage: unknown };
      g.window = { localStorage: g.localStorage };
      const onPublic = () => network.activeNetwork().id === "public";
      const { mainnetSwitchBlock } = await import("./pilot-access");
      const wayBack = () => mainnetSwitchBlock({ to: "public", mainnetApproved: false, pilotState: "none", account: { phase: 1 }, backedUp: false, beenThere: network.wasOnRealMoney() });
      const [A, B] = ["a".repeat(64), "b".repeat(64)];
      const before = wayBack();
      network.followClaim(A);
      const during = onPublic();
      network.unfollowClaim(A);
      ok("a real claim that came to nothing leaves the phone on practice money, with the way back open", before === "invite-only" && during && !onPublic() && wayBack() === null);

      /* Two links of one chat in two tabs: what one claim comes to is not undone by the other. */
      network.followClaim(A);
      network.followClaim(B);
      network.setActiveNetwork("public"); // A landed
      network.unfollowClaim(B);
      ok("two tabs, one paid and then the other refused: the app stays on real money", onPublic());
      for (const [first, second] of [[A, B], [B, A]] as const) {
        storage.clear();
        network.followClaim(A);
        network.followClaim(B);
        network.unfollowClaim(first);
        const one = onPublic();
        network.unfollowClaim(second);
        ok(`  ...one refused while the other is still out: stays; both refused: back as it was (${first === A ? "first" : "second"} one first)`, one && !onPublic());
      }
      network.unfollowClaim(A); // a practice link refused, or a claim that was never followed
      network.followClaim(A);
      network.setActiveNetwork("testnet"); // the person's own choice while the claim is out
      network.unfollowClaim(A);
      ok("a choice made meanwhile stands", !onPublic());
      network.setActiveNetwork("public");
      network.followClaim(A);
      network.unfollowClaim(A);
      ok("a phone that was on real money before the claim stays there", onPublic());
      storage.set("lumenia.network.claims", "{damaged");
      network.unfollowClaim(A);
      network.followClaim(B);
      ok("a damaged note changes nothing", onPublic());
      storage.clear();

      network.setActiveNetwork("public");
      network.setActiveNetwork("testnet"); // a practice claim that went fine, later
      ok("a phone that claimed real money and then practice money can still get back to the first", !onPublic() && network.wasOnRealMoney() && wayBack() === null);
      storage.clear();
      storage.set("lumenia.network", "public"); // a phone from before the mark existed
      network.setActiveNetwork("testnet");
      ok("  ...also one that was on real money before this version", wayBack() === null);
      storage.clear();

      /* Claimed in a chat app's own browser, backed up there, brought back in Safari: as the claim screen says. */
      const { openOnItsMoney } = await import("./restored-money");
      type Read = Parameters<typeof openOnItsMoney>[2];
      const holds = (usd: string | null) => (async (_a: string, _from: unknown, on: { id: string }) => (on.id === "public" && usd !== null ? { usd } : null)) as unknown as Read;
      ok("an account brought back with real dollars in it: the app opens on them", (await openOnItsMoney("G", true, holds("20.0000000"))) === true && onPublic());
      storage.clear();
      ok("  ...one put beside the account in use moves nothing, and the way there is open", (await openOnItsMoney("G", false, holds("20.0000000"))) === false && !onPublic() && wayBack() === null);
      storage.clear();
      ok("  ...one with none, or one the real ledger does not know: practice money, invite-only as before", (await openOnItsMoney("G", true, holds("0.0000000"))) === false && (await openOnItsMoney("G", true, holds(null))) === false && !onPublic() && wayBack() === "invite-only");
      const broken = (async () => Promise.reject(new Error("429"))) as unknown as Read;
      const never = (() => new Promise(() => {})) as unknown as Read;
      ok("  ...one nobody can say anything about: practice money, and the way there is open", (await openOnItsMoney("G", true, broken)) === false && !onPublic() && wayBack() === null);
      storage.clear();
      ok("  ...and a read that never ends keeps nobody waiting", (await openOnItsMoney("G", true, never, 20)) === false && wayBack() === null);
      const provider = readFileSync(new URL("./wallet.tsx", import.meta.url), "utf8");
      ok("every way of bringing an account here asks it: email and password, Face ID twice, and beside another one", (provider.match(/await adoptRestored\(pub\);/g) ?? []).length === 3 && /await openOnRealMoney\(pub, takesHome\);/.test(provider) && /await openOnRealMoney\(out\.address, /.test(provider));
      storage.clear();
      delete g.window;
    }
    ok("  ...'Check my account' opens on that network when this phone holds the account", /href="\/home"\s*onClick=\{openOnThisNetwork\}/.test(page) && /if \(net && keptAccount\.current\) setActiveNetwork\(net\.id\);/.test(page));
    ok("the receipt names the account when there is no transaction to name", /hash \? `tx\/\$\{hash\}` : `account\/\$\{account\}`/.test(page) && /explorer\(hash, paid,/.test(page));

  }

  console.log("\n[e] a share that was gathered in, and the keys about to be wiped");
  {
    const latches = await import("./claim-latch");
    const HOME = Keypair.random().publicKey();
    const shareLink = Keypair.random();
    w = fresh({ drop: null, pool: { slots: 3, claimed: 0, share: 5_000_000n }, relay: (_p, paid) => (paid(), json(200, { hash: TX })) });
    await tap(shareLink, true);
    const payout = latchOf(shareLink)!.payout;
    latches.claimGatheredInto(payout, HOME);
    const keys = async (pk: string) => pk === HOME; // the link's own account is closed and its key gone
    const reopened = await ld.readClaimProgress(hex(shareLink.rawPublicKey()), { net, group: true, hasKeyFor: keys });
    const tapped = await tap(shareLink, true, [], keys);
    ok("a share /home gathered in, the link opened again: it is in this phone's account, not in one that was removed", reopened.decision.say === "taken" && tapped.kind === "already-yours" && tapped.held === true, { reopened, tapped });
    ok("  ...and nothing is posted for it", w.posts.length === 1);
    const gone = await ld.readClaimProgress(hex(shareLink.rawPublicKey()), { net, group: true, hasKeyFor: async () => false });
    ok("  ...after this phone's own account is removed too, that is what it says", gone.decision.say === "unheld" && gone.decision.landed === true, gone);
    const lostShare = Keypair.random();
    w = fresh({ drop: null, pool: { slots: 3, claimed: 0, share: 5_000_000n }, relay: () => "dead" });
    await tap(lostShare, true);
    latches.claimGatheredInto(latchOf(lostShare)!.payout, HOME);
    ok("a claim whose answer was lost, and whose money was there to gather: it landed", latchOf(lostShare)?.state === "taken" && latches.holderOf(latchOf(lostShare)!) === HOME);
    const homePage = readFileSync(new URL("../app/(app)/home/page.tsx", import.meta.url), "utf8");
    ok("/home says so wherever it lets a gathered account go", (homePage.match(/claimGatheredInto\(other\.address, home\);\s*await removeAccount\(other\.address\);/g) ?? []).length === 2 && (homePage.match(/await removeAccount\(/g) ?? []).length === 2);

    const { whatLeavingTakes, stillAgreed } = await import("./leave-device");
    const bound = { email: "a@x.io", at: 1, bound: true };
    const mine = { pubkey: HOME, kind: "user" };
    const fromLink = { pubkey: payout, kind: "throwaway" };
    const look = (o: Partial<Parameters<typeof whatLeavingTakes>[0]> & { held: { pubkey: string; kind: string }[] }) =>
      whatLeavingTakes({ accounts: async () => o.held, holdDollars: async () => false, underWay: () => [], records: () => ({ [HOME]: bound }), ...o });
    const asked = await look({ held: [mine] });
    const later = await look({ held: [mine, fromLink], holdDollars: async () => true });
    ok("one backed-up account: one tap", asked.tier === "one-tap" && stillAgreed(asked, await look({ held: [mine] })));
    ok("a link claimed in another tab after the question was put: the last press removes nothing, and asks for the typed word", later.tier === "typed" && later.claimMoney && !stillAgreed(asked, later));
    ok("  ...also when that account is empty so far", !stillAgreed(asked, await look({ held: [mine, fromLink] })));
    ok("a claim asked for a moment ago counts as money, though its account is still empty", (await look({ held: [mine, fromLink], underWay: () => [payout] })).tier === "typed");
    ok("  ...so does an account nobody could read, and a keystore nobody could", (await look({ held: [mine, fromLink], holdDollars: async () => Promise.reject(new Error("429")) })).tier === "typed" && (await look({ held: [], accounts: async () => Promise.reject(new Error("blocked")) })).tier === "typed");
    const agreed = await look({ held: [mine, fromLink], holdDollars: async () => true });
    ok("a typed word covers what was listed, and no account added since", stillAgreed(agreed, agreed) && !stillAgreed(agreed, await look({ held: [mine, fromLink, { pubkey: "GNEW", kind: "user" }] })));
    storage.clear();
    const T = Date.now();
    const latch = (id: string, state: "attempted" | "taken", at: number) => latches.writeClaimLatch(id.repeat(64), { state, payout: `G${id}`, link: "single", at });
    latch("1", "attempted", T - 60_000);
    latch("2", "attempted", T - 11 * 60_000);
    latch("3", "taken", T);
    latch("4", "attempted", T + 3_600_000);
    storage.set("lumenia.v2claim.junk", "{damaged");
    ok("which claims are under way: asked for in the last ten minutes, or by a clock that was ahead", latches.claimsUnderWay(T).sort().join() === "G1,G4", latches.claimsUnderWay(T).join());

    w = fresh();
    const claimed = Keypair.random().publicKey();
    readAt.length = 0;
    realMoney.set(claimed, 10_000_000n);
    ok("real dollars in a link's account are found while the app reads practice money", (await holdDollarsAnywhere([claimed])) === true && new Set(readAt.map((u) => new URL(u).host)).size === 2, readAt);
    ok("  ...and an account that is empty on both is empty", (await holdDollarsAnywhere([Keypair.random().publicKey()])) === false);
    const button = readFileSync(new URL("../components/brand/DisconnectButton.tsx", import.meta.url), "utf8");
    const [arm, run] = [button.indexOf("async function arm("), button.indexOf("async function run(")];
    ok("'Remove this account from this browser' asks all that, of the keystore itself", /whatLeavingTakes\(\{ accounts: listAccounts, holdDollars: holdDollarsAnywhere, underWay: claimsUnderWay, records: backupRecords,/.test(button));
    ok("  ...when the question is put, and again before a key is touched", button.indexOf("await look(", arm) < run && button.indexOf("await look(", run) < button.indexOf("if (!stillAgreed(leaving, now))", run) && button.indexOf("if (!stillAgreed(leaving, now))", run) < button.indexOf("await clearKeystore();", run));
  }

  console.log("\n[f] a link made moments ago, and an RPC server that has not seen its deposit");
  {
    const paysAll = (_payout: string, paid: () => void) => (paid(), json(200, { hash: TX }));
    w = fresh({ unseenUntil: Date.now() + 1_000, relay: paysAll });
    const kept: string[] = [];
    const early = await tap(Keypair.random(), false, kept);
    ok("the first look finds nothing, a later one does: the claim goes on and is paid", early.kind === "claimed" && early.publicKey === kept[0] && w.opened === 1 && w.posts.length === 1, early);
    w = fresh({ drop: null, pool: { slots: 2, claimed: 0, share: 5_000_000n }, unseenUntil: Date.now() + 1_000, relay: paysAll });
    ok("  ...a share of a new pot likewise", (await tap(Keypair.random(), true)).kind === "claimed");
    w = fresh({ drop: null });
    const from = Date.now();
    const none = await tap(Keypair.random());
    const waited = Date.now() - from;
    ok("a link that is on no escrow is called empty after six seconds, and no account was opened for it", none.kind === "no-such-drop" && w.opened === 0 && w.posts.length === 0 && waited >= 5_900 && waited < 9_000, { none, waited });
  }

  console.log(`\n${failed === 0 ? "PASS" : "FAIL"} CLAIM LOST SELF-TEST ${passed}/${passed + failed}\n`);
  process.exit(failed > 0 ? 1 : 0);
}

void main();
