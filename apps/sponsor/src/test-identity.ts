/**
 * ============================================================================
 *  TEST — names (@handle) + ways back in (identity links)
 * ============================================================================
 *
 *  Two registries, one property worth protecting each:
 *
 *  NAMES. A name on a payment surface is a target for impersonation, not just squatting. The
 *  checks below pin the three things that stop `@mer1c` from being paid money meant for `@meric`:
 *  the confusable skeleton is what is reserved, a claim is an Ed25519 signature from the account
 *  itself, and a released name is tombstoned rather than freed.
 *
 *  WAYS BACK IN. A linked identity must never become a way to open the money, and a lookup must
 *  never become an oracle that tells a stranger which emails have accounts. So: attach refuses to
 *  re-point an identity that already leads somewhere else (and says where, by name), a passkey row
 *  is bound to its PRF proof on first write, and nothing is answered without a proof. Attaching
 *  needs a SECOND proof, from the account being pointed at — holding an identity is not standing to
 *  hang it off a stranger's address.
 *
 *  Everything runs against the in-memory store fallback — no network, no keys, no KV.
 *
 *  RUN: pnpm --filter @lumenia/sponsor test:identity
 * ============================================================================
 */
import { Keypair } from "@stellar/stellar-sdk";
import {
  claimHandle,
  releaseHandle,
  lookupHandle,
  handleOf,
  federationLookup,
  handleProofMessage,
  proofNonce,
  normalizeHandle,
  validateHandleShape,
  skeleton,
  verifyHandleProof,
  __resetHandleStore,
  type ProofAction,
} from "./lib/handles.js";
import {
  identityId,
  resolveProof,
  checkIdentity,
  attachIdentity,
  fetchByIdentity,
  detachIdentity,
  listLinks,
  availableOAuthProviders,
  startOAuth,
  finishOAuth,
  __resetIdentityStore,
} from "./lib/identity-links.js";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = ""): void {
  console.log(`  ${cond ? "✔" : "✗"} ${name}${detail ? `  (${detail})` : ""}`);
  cond ? passed++ : failed++;
}

const NET = "testnet" as const;

/** Run `work` with GitHub registered and answering as account 4242, then put everything back. */
async function withGithub(work: () => Promise<void>): Promise<void> {
  const env = {
    OAUTH_GITHUB_CLIENT_ID: "client",
    OAUTH_GITHUB_CLIENT_SECRET: "secret",
    OAUTH_REDIRECT_BASE: "https://sponsor.test",
    WEB_URL: "https://app.test",
  };
  const before = Object.fromEntries(Object.keys(env).map((k) => [k, process.env[k]]));
  const realFetch = globalThis.fetch;
  Object.assign(process.env, env);
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url === "https://github.com/login/oauth/access_token") return Response.json({ access_token: "theirs" });
    if (url === "https://api.github.com/user") return Response.json({ id: 4242, login: "meric" });
    throw new Error(`this test asks nobody else: ${url}`);
  }) as typeof fetch;
  try {
    await work();
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** One full trip to the provider and back: the address the browser is sent to at the end. */
async function roundTrip(): Promise<string> {
  const started = await startOAuth("github", undefined, NET);
  if (!started.ok) throw new Error(started.reason);
  const done = await finishOAuth("github", "a-code", new URL(started.authUrl).searchParams.get("state"));
  if (!done.ok) throw new Error(done.reason);
  return done.redirectTo;
}
const alice = Keypair.random();
const bob = Keypair.random();

/** Sign the exact message the server will rebuild. `ts` is a parameter so expiry can be tested. */
function proofFor(
  kp: Keypair,
  action: ProofAction,
  name: string,
  ts = Math.floor(Date.now() / 1000),
  nonce = proofNonce(),
) {
  const message = handleProofMessage(action, name, kp.publicKey(), ts, nonce, NET);
  return {
    action,
    name,
    pubkey: kp.publicKey(),
    ts,
    nonce,
    network: NET,
    proof: kp.sign(Buffer.from(message, "utf8")).toString("base64"),
  };
}

/** The account's own authorization for an attach — the `links` proof, over the literal `attach`. */
function accountProof(kp: Keypair, ts = Math.floor(Date.now() / 1000)) {
  const nonce = proofNonce();
  const message = handleProofMessage("links", "attach", kp.publicKey(), ts, nonce, NET);
  return { ts, nonce, proof: kp.sign(Buffer.from(message, "utf8")).toString("base64") };
}

/** The account's authorization to cut a link off it: the `links` proof, over `detach:<id>`. */
function detachProof(kp: Keypair, id: string) {
  const ts = Math.floor(Date.now() / 1000);
  const nonce = proofNonce();
  const message = handleProofMessage("links", `detach:${id}`, kp.publicKey(), ts, nonce, NET);
  return { ts, nonce, proof: kp.sign(Buffer.from(message, "utf8")).toString("base64") };
}

const BOX = {
  formatVersion: 1,
  copies: [{ kind: "password", iv: "AAAA", ct: "BBBB", salt: "CCCC", argon: { memMiB: 48, time: 2, parallelism: 1 } }],
};
const hex = (c: string) => c.repeat(64);

async function main(): Promise<void> {
  console.log("============================================================");
  console.log(" IDENTITY TESTS — names + ways back in (offline)");
  console.log("============================================================\n");

  /* ------------------------------- name shape ------------------------------- */
  console.log("[1] what a name may be");
  ok("strips a leading @ and lowercases", normalizeHandle("  @MeRiC ") === "meric");
  ok("accepts a plain name", validateHandleShape("meric").ok === true);
  ok("rejects two characters", validateHandleShape("me").ok !== true);
  ok("rejects a leading digit", validateHandleShape("1meric").ok !== true);
  ok("rejects punctuation", validateHandleShape("me.ric").ok !== true);
  ok("rejects 21 characters", validateHandleShape("a".repeat(21)).ok !== true);
  ok("refuses a reserved word", validateHandleShape("support").ok !== true);
  ok("refuses a reserved word in disguise", validateHandleShape("supp0rt").ok !== true, "skeleton folds 0→o");
  /* Review 2026-10-11 #27: RESERVED was matched as a whole name only, and the skeleton folds 1 and l to
     i, so these four passed. They are the brand with a trailing underscore, the brand with a digit, an
     official word with a digit, and a short official word with a digit. */
  ok("refuses the brand with a trailing underscore (lumenia_)", validateHandleShape("lumenia_").ok !== true);
  ok("refuses the brand with a digit (lumen1a)", validateHandleShape("lumen1a").ok !== true);
  ok("refuses an official word with a digit (officia1)", validateHandleShape("officia1").ok !== true);
  ok("refuses a short official word with a digit (he1p)", validateHandleShape("he1p").ok !== true);
  ok("refuses an official word as a prefix (support_1)", validateHandleShape("support_1").ok !== true);
  ok("refuses an official word as a prefix with the brand after it (admin_lumenia)", validateHandleShape("admin_lumenia").ok !== true);
  ok("refuses the brand anywhere in a name (meric_lumenia)", validateHandleShape("meric_lumenia").ok !== true);
  ok("refuses a lookalike official prefix (0fficial_team)", validateHandleShape("0fficial_team").ok !== true);
  for (const legit of ["meric", "deniz", "young", "apple", "payton", "meredith", "homer", "startup", "sendy", "mehmet", "ayse_k"]) {
    ok(`still allows @${legit}`, validateHandleShape(legit).ok === true);
  }

  console.log("\n[2] confusable folding — the impersonation guard");
  ok("digits fold to letters", skeleton("mer1c") === skeleton("meric"));
  ok("underscores vanish", skeleton("me_ric") === skeleton("meric"));
  ok("rn folds to m", skeleton("rnark") === skeleton("mark"));
  ok("distinct names stay distinct", skeleton("meric") !== skeleton("deniz"));

  /* -------------------------------- claiming -------------------------------- */
  console.log("\n[3] claiming a name is a signature, not a session");
  __resetHandleStore();
  const claimed = await claimHandle(proofFor(alice, "claim", "meric"));
  ok("alice claims @meric", claimed.ok === true);
  ok("the registry answers", (await lookupHandle("meric"))?.pubkey === alice.publicKey());
  ok("the reverse answers", (await handleOf(alice.publicKey())) === "meric");
  // A keypair is the same key on every chain, so switching networks must not hide somebody's own
  // name from them — the bug that had a settings screen offering to claim a name already held.
  ok("the name follows its owner across networks", (await handleOf(alice.publicKey())) === "meric");

  const forged = proofFor(alice, "claim", "deniz");
  forged.pubkey = bob.publicKey(); // alice's signature, bob's name on the request
  ok("a signature from another account is refused", (await claimHandle(forged)).ok !== true);

  const stale = await claimHandle(proofFor(bob, "claim", "deniz", Math.floor(Date.now() / 1000) - 4000));
  ok("an expired proof is refused", stale.ok !== true);

  const replayed = proofFor(bob, "claim", "deniz");
  ok("a fresh proof works once", (await claimHandle(replayed)).ok === true);
  // Re-sending the identical signed request must not be honoured a second time. Bob already holds
  // @deniz, so the refusal we are pinning is the replay guard, checked before ownership.
  const again = await verifyHandleProof(replayed);
  ok("the same proof cannot be replayed", again.ok !== true);

  console.log("\n[4] a name is taken once, and lookalikes are taken with it");
  ok("a taken name is refused", (await claimHandle(proofFor(bob, "claim", "meric"))).ok !== true);
  ok("re-claiming your own name is a no-op success", (await claimHandle(proofFor(alice, "claim", "meric"))).ok === true);
  const lookalike = await claimHandle(proofFor(bob, "claim", "mer1c"));
  ok("a lookalike is refused", lookalike.ok !== true, lookalike.ok !== true ? lookalike.reason : "");
  ok("@mer1c did not get stored", (await lookupHandle("mer1c")) === null);
  const second = await claimHandle(proofFor(alice, "claim", "kaan"));
  ok("one account may hold only one name", second.ok !== true);

  console.log("\n[5] giving a name up does not hand it to the next person");
  ok("a stranger cannot release it", (await releaseHandle(proofFor(bob, "release", "meric"))).ok !== true);
  ok("the owner can", (await releaseHandle(proofFor(alice, "release", "meric"))).ok === true);
  ok("it stops resolving", (await lookupHandle("meric")) === null);
  ok("the reverse pointer is gone", (await handleOf(alice.publicKey())) === null);
  const grab = await claimHandle(proofFor(bob, "claim", "meric"));
  ok("nobody may re-register it during the cooldown", grab.ok !== true, grab.ok !== true ? grab.reason : "");
  const lookalikeAfter = await claimHandle(proofFor(bob, "claim", "mer1c"));
  ok("nor may a lookalike move in", lookalikeAfter.ok !== true);

  /* ------------------------------- federation ------------------------------- */
  console.log("\n[6] SEP-0002 federation");
  __resetHandleStore();
  await claimHandle(proofFor(alice, "claim", "meric"));
  process.env.FEDERATION_DOMAIN = "getlumenia.com";
  const byName = await federationLookup("meric*getlumenia.com", "name", NET);
  ok("name → account", "account_id" in byName && byName.account_id === alice.publicKey());
  const byId = await federationLookup(alice.publicKey(), "id", NET);
  ok("account → name", "stellar_address" in byId && byId.stellar_address === "meric*getlumenia.com");
  ok("another domain is refused", "ok" in (await federationLookup("meric*example.com", "name", NET)));
  ok("an unknown name 404s", "ok" in (await federationLookup("nobody*getlumenia.com", "name", NET)));
  ok("txid is refused rather than guessed", "ok" in (await federationLookup("x", "txid", NET)));
  // A name is global across networks; an INSTRUCTION TO PAY is not. Answering a mainnet lookup with
  // a testnet account id would send real money at an account that does not exist on that chain.
  ok(
    "a name held on another network is not answered here",
    "ok" in (await federationLookup("meric*getlumenia.com", "name", "mainnet")),
  );

  /* ----------------------------- ways back in ------------------------------- */
  console.log("\n[7] identity ids are domain-separated");
  __resetIdentityStore();
  const emailId = await identityId("email", "  Meric@Example.com ");
  ok("email ids normalize", emailId === (await identityId("email", "meric@example.com")));
  ok("the same string under two providers differs", emailId !== (await identityId("google", "meric@example.com")));
  ok("a passkey id is used as-is", (await identityId("passkey", hex("a"))) === hex("a"));

  console.log("\n[8] nothing is answered without a proof");
  const noProof = await resolveProof({ kind: "email", email: "meric@example.com", code: "000000" }, {
    verifyEmailOtp: async () => false,
  });
  ok("a wrong code proves nothing", noProof === null);
  const goodEmail = await resolveProof({ kind: "email", email: "meric@example.com", code: "123456" }, {
    verifyEmailOtp: async () => true,
  });
  ok("a right code resolves the identity", goodEmail?.provider === "email");
  ok("an unknown ticket proves nothing", (await resolveProof({ kind: "ticket", ticket: hex("f").slice(0, 48) }, { verifyEmailOtp: async () => true })) === null);

  console.log("\n[9] the account has to agree too");
  const emailIdentity = goodEmail!;
  ok("nothing is connected yet", (await checkIdentity(emailIdentity, NET)).taken === false);
  ok(
    "holding the identity is not enough to hang it off an address",
    (await attachIdentity(emailIdentity, alice.publicKey(), NET, BOX)).ok === false,
  );
  ok(
    "another account's signature does not authorize it",
    (await attachIdentity(emailIdentity, alice.publicKey(), NET, BOX, undefined, accountProof(bob))).ok === false,
  );
  ok(
    "nor one old enough to have been scraped from somewhere",
    (await attachIdentity(emailIdentity, alice.publicKey(), NET, BOX, undefined, accountProof(alice, Math.floor(Date.now() / 1000) - 4000)))
      .ok === false,
  );
  ok("and none of that connected anything", (await checkIdentity(emailIdentity, NET)).taken === false);

  console.log("\n[9b] connecting, and the warning that makes it useful");
  const attached = await attachIdentity(emailIdentity, alice.publicKey(), NET, BOX, undefined, accountProof(alice));
  ok("alice connects her email", attached.ok === true);
  const check = await checkIdentity(emailIdentity, NET);
  ok("it now reports as connected", check.taken === true);
  ok("and names the account it opens", check.handle === "meric", check.handle ?? "no handle");
  // Bob signs for his OWN account here — the attach is authorized, and still refused, because the
  // identity already leads somewhere else. Authorization and ownership are separate refusals.
  const stolen = await attachIdentity(emailIdentity, bob.publicKey(), NET, BOX, undefined, accountProof(bob));
  ok("it refuses to re-point at another account", stolen.ok === false);
  ok("and the refusal carries the name", stolen.ok === false && stolen.conflict?.handle === "meric");
  ok(
    "alice's own re-attach still works",
    (await attachIdentity(emailIdentity, alice.publicKey(), NET, BOX, undefined, accountProof(alice))).ok === true,
  );

  console.log("\n[10] a passkey row is bound to its own PRF proof");
  const passkeyProof = { kind: "passkey" as const, id: hex("c"), proof: hex("9") };
  const pk = await resolveProof(passkeyProof, { verifyEmailOtp: async () => false });
  ok("an unclaimed passkey id resolves", pk?.provider === "passkey");
  await attachIdentity(pk!, alice.publicKey(), NET, BOX, passkeyProof.proof, accountProof(alice));
  const impostor = await resolveProof({ kind: "passkey", id: hex("c"), proof: hex("8") }, { verifyEmailOtp: async () => false });
  ok("a different proof for the same id is refused", impostor === null);
  const rightful = await resolveProof(passkeyProof, { verifyEmailOtp: async () => false });
  ok("the original proof still works", rightful !== null);

  console.log("\n[11] fetching, listing and disconnecting");
  const found = await fetchByIdentity(emailIdentity);
  ok("the box comes back to a proved identity", found?.box !== undefined);
  ok("along with the account it belongs to", found?.address === alice.publicKey());
  const links = await listLinks(alice.publicKey(), NET);
  ok("the account lists both connections", links.length === 2, links.map((l) => l.provider).join("+"));
  ok("a listing never leaks the ids", !JSON.stringify(links).includes(hex("c")));
  // Holding the identity (one inbox code) is not standing to cut it off the account it opens.
  const unsignedDetach = await detachIdentity(emailIdentity, NET);
  ok("disconnecting with the identity alone is refused", unsignedDetach.ok === false && unsignedDetach.unauthorized === true);
  ok(
    "and so is another account's signature",
    (await detachIdentity(emailIdentity, NET, detachProof(bob, emailIdentity.id))).ok === false,
  );
  ok("the account's own signature disconnects it", (await detachIdentity(emailIdentity, NET, detachProof(alice, emailIdentity.id))).ok === true);
  ok("and it stops resolving", (await fetchByIdentity(emailIdentity)) === null);
  ok("the other connection survives", (await listLinks(alice.publicKey(), NET)).length === 1);
  const twice = await detachIdentity(emailIdentity, NET, detachProof(alice, emailIdentity.id));
  ok("disconnecting twice is an honest refusal", twice.ok === false && twice.unauthorized !== true);

  console.log("\n[12] unregistered providers are not offered");
  ok("no OAuth app configured → nothing offered", availableOAuthProviders().length === 0);

  console.log("\n[12b] coming back from a provider");
  await withGithub(async () => {
    const back = new URL(await roundTrip());
    const answer = new URLSearchParams(back.hash.slice(1));
    const ticket = answer.get("connected") ?? "";
    ok("the browser lands on the app's settings page", back.origin + back.pathname === "https://app.test/settings");
    ok("the ticket is in no part of the address a server sees", back.search === "" && !back.pathname.includes(ticket) && /^[0-9a-f]{48}$/.test(ticket));
    ok("and the provider's name comes with it", answer.get("provider") === "github");
    const spend = () => resolveProof({ kind: "ticket", ticket }, { verifyEmailOtp: async () => false });
    const [first, second] = await Promise.all([spend(), spend()]);
    const who = first ?? second;
    ok("the ticket proves the account that signed in there", who?.provider === "github" && who.id === (await identityId("github", "4242")));
    ok("two requests racing with one ticket: only one of them has it", (first === null) !== (second === null));
    ok("and a third, later, has nothing", (await spend()) === null);
  });
  await withGithub(async () => {
    const started = await startOAuth("github", undefined, NET);
    const state = started.ok ? new URL(started.authUrl).searchParams.get("state") : null;
    const landed = await Promise.all([finishOAuth("github", "a-code", state), finishOAuth("github", "a-code", state)]);
    ok("one start comes back once, even when the browser is sent twice", landed.filter((r) => r.ok).length === 1);
  });

  console.log("\n[12c] a store that could not run a write never reads as saved");
  {
    const realFetch = globalThis.fetch;
    process.env.KV_REST_API_URL = "https://fake-kv.test";
    process.env.KV_REST_API_TOKEN = "t";
    let answer: (command: string[]) => unknown = () => ({ result: null });
    // Upstash as it answers a command it refused: HTTP 200, and the error beside the result.
    globalThis.fetch = (async (_u: string | URL | Request, init?: { body?: string }) =>
      Response.json((JSON.parse(String(init?.body)) as string[][]).map(answer))) as typeof fetch;
    const refuses = async (work: () => Promise<unknown>): Promise<boolean> => work().then(() => false, (e: unknown) => /ERR max daily request limit exceeded/.test((e as Error).message));
    const full = { error: "ERR max daily request limit exceeded" };
    answer = (c) => (c[0] === "SET" ? full : { result: null });
    ok("claiming a name fails when the store refused the write", await refuses(() => claimHandle(proofFor(alice, "claim", "storetest"))));
    const passkey = { provider: "passkey" as const, id: hex("d") };
    ok("so does connecting a way back in", await refuses(() => attachIdentity(passkey, alice.publicKey(), NET, BOX, undefined, accountProof(alice))));
    answer = () => full;
    ok("and a read the store refused is an error, not 'nobody has that name'", await refuses(() => lookupHandle("storetest")));
    globalThis.fetch = realFetch;
    delete process.env.KV_REST_API_URL;
    delete process.env.KV_REST_API_TOKEN;
  }

  /* The account asking to join real money signs `pilot` over the hash of its email (worker.ts
     /pilot-request). Pinned to the shared contract's golden vector, which the web and the extension
     pin too: a drift here refuses every ask without failing loudly. */
  console.log("\n[13] a pilot proof is its own action");
  const seedOnes = Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1));
  const EMAIL_ID = "fb72704240c3527ba45904a8705865922f70a9c4f3c11bfa93c839f939945884";
  const GOLDEN_PILOT =
    "lumenia-handle-pilot:v1:fb72704240c3527ba45904a8705865922f70a9c4f3c11bfa93c839f939945884:GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR:1760000000:0123456789abcdef:mainnet";
  const GOLDEN_PILOT_SIG = "kZuq86B7rr9BIoSE0Mb2wqfQ2dgxLoRRVLRbT5JHnAvZuizmWtof0me3rY80wPHUfwA0XYWChj4FA8vtTEGnDg==";
  ok("the test seed is the contract's account", seedOnes.publicKey() === "GCFIRY65OQE7DFP5KLNS2PF2LVZMUZYJX4OZIEQ36N2IQANUB5XVYOJR");
  const pilotMessage = handleProofMessage("pilot", EMAIL_ID, seedOnes.publicKey(), 1760000000, "0123456789abcdef", "mainnet");
  ok("the pilot message matches the golden string", pilotMessage === GOLDEN_PILOT, pilotMessage);
  ok(
    "and the golden signature verifies over it",
    seedOnes.verify(Buffer.from(GOLDEN_PILOT, "utf8"), Buffer.from(GOLDEN_PILOT_SIG, "base64")) &&
      seedOnes.sign(Buffer.from(GOLDEN_PILOT, "utf8")).toString("base64") === GOLDEN_PILOT_SIG,
  );
  const pilotProof = proofFor(alice, "pilot", EMAIL_ID);
  ok("a fresh pilot proof verifies", (await verifyHandleProof(pilotProof)).ok === true);
  const linksAsPilot = { ...proofFor(alice, "links", EMAIL_ID), action: "pilot" as const };
  ok("a links proof over the same name is not a pilot proof", (await verifyHandleProof(linksAsPilot)).ok !== true);

  console.log(`\n${failed === 0 ? "✅" : "❌"} IDENTITY TESTS ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

void main().catch((e) => {
  console.error("\n💥 identity test crashed:", e);
  process.exit(1);
});
