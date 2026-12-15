/**
 * Claim-home self-test: a v1 link's key (also the key of the account its money lands in, and for a
 * practice link one our server made) never becomes this device's home account (lib/claim-home.ts,
 * lib/keystore.ts adoptsHome).
 *
 *   [a] a device that already has a home: the link's account is kept as a throwaway, nothing else
 *   [b] a device with no home: a home is made from a FRESH key, the money is moved into it, and the
 *       link's account is closed and dropped
 *   [c] every failure after the claim leaves the money in the link's account, kept as a throwaway,
 *       and the link's key is never saved as anything else
 *   [d] the keystore rule: a throwaway is never adopted as home
 *   [e] bringing ANOTHER account here (lib/account-add.ts, W4): stored beside the one in use as a
 *       deliberate account, the pointer unmoved, both records "user"
 *   [f] the active account is never demoted: a record with no kind is pinned "user" before anything
 *       else becomes active, so /home's sweep can never select it and close it
 *   [g] the per-device limit refuses
 * [e] to [g] run the REAL keystore (lib/keystore.ts) over a small in-memory IndexedDB.
 *
 * The 2026-11 review fixes on the same route, same fakes:
 *   [h] P0-7: a v2 claim whose key cannot be kept is REFUSED before the relay (lib/claim-key.ts)
 *   [i] P0-8: a latch is a resume only while the keystore still holds its key; "Leave this device"
 *       drops the attempted latches (lib/lumendrop.ts, lib/keystore.ts hasAccountKey)
 *   [j] W3: an app's built-in browser is recognised, named, and the backup put first (lib/webview.ts)
 *   [k] W4: the Argon KEK and the claim's bearer refs are dropped on every path
 *   [l] /home's sweep never closes an account a link was sent from: matched on the account that
 *       funded the send, never on the name typed, and nothing is closed while an older record's
 *       funding account is still unknown (lib/sent-links.ts sentFrom, lib/sent-senders.ts)
 *
 *   [m] 2026-12-14: a claim that landed while no home could be opened. /home names the money, opens
 *       the missing home and lets its own gathering move the money in (lib/claimed-money.ts)
 *   [n] 2026-12-14: an account whose opening was refused before anything was sent leaves no record
 *       behind; once the opening transaction is out, its key stays (lib/new-account.ts)
 *   [o] 2026-12-14: "Leave this device" takes every sent link with it and leaves the keyless list
 *       (P1-5), and a link this browser could not keep is never counted as kept (P2-1, lib/sent-links.ts)
 *
 * RUN: pnpm --filter @lumenia/web test:claimhome   (offline, no keys, no network)
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Keypair } from "@stellar/stellar-sdk";
import { settleLinkAccount, type SettleDeps } from "./claim-home";
import { adoptsHome, type AccountKind } from "./keystore";
import { netKey } from "./scoped-store";
import { sendersUnknown, sentFrom, setSender, type SentRecord } from "./sent-links";
import { LANDING_MARGIN_MS, MAX_SENDERS_PER_VISIT, askSender, classicSenderOf, settleSenders } from "./sent-senders";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (cond) passed++;
  else failed++;
}
const hex = (b: Uint8Array) => Buffer.from(b).toString("hex");

interface Calls {
  saved: { pubkey: string; kind: AccountKind; seed: string }[];
  opened: string[];
  swept: { seed: string; home: string; amount: string }[];
  removed: string[];
  sleeps: number;
}

function fakes(o: { home?: boolean; openFails?: boolean; balances?: (string | null)[]; sweepFails?: boolean; fresh: Keypair }): { deps: SettleDeps; calls: Calls } {
  const calls: Calls = { saved: [], opened: [], swept: [], removed: [], sleeps: 0 };
  let home: { pubkey: string } | null = o.home ? { pubkey: Keypair.random().publicKey() } : null;
  const balances = [...(o.balances ?? ["0.5000000"])];
  const deps: SettleDeps = {
    getHome: async () => home,
    saveAccount: async (pubkey, seed, kind) => {
      calls.saved.push({ pubkey, kind, seed: hex(seed) });
      // The keystore's own rule: the first non-throwaway account kept becomes home.
      if (!home && adoptsHome(kind)) home = { pubkey };
    },
    removeAccount: async (pubkey) => {
      calls.removed.push(pubkey);
    },
    openAccount: async (seed) => {
      calls.opened.push(Keypair.fromRawEd25519Seed(Buffer.from(seed)).publicKey());
      if (o.openFails) throw new Error("sponsor down");
    },
    balanceOf: async () => (balances.length > 1 ? balances.shift()! : balances[0] ?? null),
    sweep: async (seed, homePublicKey, amount) => {
      calls.swept.push({ seed: hex(seed), home: homePublicKey, amount });
      if (o.sweepFails) throw new Error("sweep refused");
    },
    newKeypair: () => o.fresh,
    sleep: async () => {
      calls.sleeps++;
    },
  };
  return { deps, calls };
}

async function main(): Promise<void> {
  console.log("============================================================");
  console.log(" SELF-TEST - claim home (a link's key never becomes the home account)");
  console.log("============================================================\n");

  {
    console.log("[a] a device that already has a home");
    const link = Keypair.random();
    const { deps, calls } = fakes({ home: true, fresh: Keypair.random() });
    const out = await settleLinkAccount(link, deps);
    ok("the outcome is kept-throwaway", out === "kept-throwaway", out);
    ok("the link's account is kept, as a throwaway", calls.saved.length === 1 && calls.saved[0]!.pubkey === link.publicKey() && calls.saved[0]!.kind === "throwaway");
    ok("  ...with the link's own key", calls.saved[0]?.seed === hex(link.rawSecretKey()));
    ok("no account is opened and nothing is moved (/home gathers it, as it always has)", calls.opened.length === 0 && calls.swept.length === 0 && calls.removed.length === 0);
  }

  {
    console.log("\n[b] a device with no home yet");
    const link = Keypair.random();
    const fresh = Keypair.random();
    const { deps, calls } = fakes({ fresh, balances: [null, "0", "0.5000000"] });
    const out = await settleLinkAccount(link, deps);
    ok("the outcome is moved-home", out === "moved-home", out);
    ok("the link's account is saved first, as a throwaway", calls.saved[0]?.pubkey === link.publicKey() && calls.saved[0]?.kind === "throwaway");
    ok("the account opened is the FRESH key, never the link's", calls.opened.length === 1 && calls.opened[0] === fresh.publicKey() && calls.opened[0] !== link.publicKey());
    ok("the fresh account is kept as a user account, so it becomes home", calls.saved[1]?.pubkey === fresh.publicKey() && calls.saved[1]?.kind === "user");
    ok("the link's key is never saved as anything but a throwaway", calls.saved.filter((x) => x.pubkey === link.publicKey()).every((x) => x.kind === "throwaway"));
    ok("the move waits for the ledger to show the money (two empty looks, then the balance)", calls.sleeps === 2);
    ok("the money moves from the link's account into the fresh home", calls.swept.length === 1 && calls.swept[0]!.home === fresh.publicKey() && calls.swept[0]!.amount === "0.5000000");
    ok("  ...signed with the link's key (the account that holds it)", calls.swept[0]?.seed === hex(link.rawSecretKey()));
    ok("the link's closed account is dropped from this device", calls.removed.length === 1 && calls.removed[0] === link.publicKey());
  }

  {
    console.log("\n[c] every failure after the claim leaves the money safe in the link's account");
    const link = Keypair.random();
    const a = fakes({ openFails: true, fresh: Keypair.random() });
    const outA = await settleLinkAccount(link, a.deps);
    ok("the sponsor cannot open a home: no-home, nothing moved", outA === "no-home" && a.calls.swept.length === 0 && a.calls.removed.length === 0, outA);
    ok("  ...and the only thing kept is the link's account, as a throwaway (it does not become home)", a.calls.saved.length === 1 && a.calls.saved[0]!.kind === "throwaway");

    const b = fakes({ balances: [null], fresh: Keypair.random() });
    const outB = await settleLinkAccount(link, b.deps);
    ok("the ledger never shows the money: home-made-money-waiting, nothing moved", outB === "home-made-money-waiting" && b.calls.swept.length === 0 && b.calls.removed.length === 0, outB);
    ok("  ...after eight looks", b.calls.sleeps === 7);

    const c = fakes({ sweepFails: true, fresh: Keypair.random() });
    const outC = await settleLinkAccount(link, c.deps);
    ok("the move is refused: home-made-money-waiting, the link's account is NOT dropped", outC === "home-made-money-waiting" && c.calls.removed.length === 0, outC);

    const d = fakes({ fresh: Keypair.random() });
    d.deps.balanceOf = async () => {
      throw new Error("horizon 503");
    };
    const outD = await settleLinkAccount(link, d.deps);
    ok("a balance read that throws counts as not shown yet, never as an answer", outD === "home-made-money-waiting" && d.calls.swept.length === 0, outD);
  }

  console.log("\n[d] the keystore rule");
  ok("a throwaway is never adopted as home", adoptsHome("throwaway") === false);
  ok("a user account is", adoptsHome("user") === true);
  ok("a record written before kinds existed is, as before", adoptsHome(undefined) === true);

  await accountsOnOneDevice();
}

/* ---------------------------------------------------------------------------
 * A minimal IndexedDB: one database, object stores keyed by "id", the calls lib/keystore.ts makes
 * (open with an upgrade, put, get, getAll, delete, clear). A request answers on a later tick and a
 * transaction completes after its requests, which is the order the keystore relies on.
 * ------------------------------------------------------------------------- */
type Handler = ((this: unknown) => void) | null;
interface FakeRequest {
  result?: unknown;
  error: unknown;
  onsuccess: Handler;
  onerror: Handler;
  onupgradeneeded?: Handler;
  transaction?: unknown;
}
function installFakeIndexedDB(): void {
  const dbs = new Map<string, { version: number; stores: Map<string, Map<string, unknown>> }>();
  const later = (fn: () => void) => setTimeout(fn, 0);
  const afterRequests = (fn: () => void) => later(() => later(fn));
  const request = (run: () => unknown): FakeRequest => {
    const req: FakeRequest = { error: null, onsuccess: null, onerror: null };
    try {
      req.result = run();
      later(() => req.onsuccess?.call(req));
    } catch (e) {
      req.error = e;
      later(() => req.onerror?.call(req));
    }
    return req;
  };
  const storeOf = (stores: Map<string, Map<string, unknown>>, name: string) => {
    const m = stores.get(name);
    if (!m) throw new Error(`no object store ${name}`);
    return {
      put: (rec: { id: string }) => request(() => (m.set(rec.id, rec), rec.id)),
      get: (id: string) => request(() => m.get(id)),
      getAll: () => request(() => [...m.values()]),
      delete: (id: string) => request(() => void m.delete(id)),
      clear: () => request(() => void m.clear()),
    };
  };
  const transaction = (stores: Map<string, Map<string, unknown>>) => {
    const tx = { error: null, oncomplete: null as Handler, onerror: null as Handler, objectStore: (n: string) => storeOf(stores, n) };
    afterRequests(() => tx.oncomplete?.call(tx));
    return tx;
  };
  (globalThis as unknown as { indexedDB: unknown }).indexedDB = {
    open(name: string, version: number) {
      const req: FakeRequest = { error: null, onsuccess: null, onerror: null };
      later(() => {
        let db = dbs.get(name);
        const upgrade = !db || db.version < version;
        if (!db) dbs.set(name, (db = { version, stores: new Map() }));
        const stores = db.stores;
        req.result = {
          objectStoreNames: { contains: (n: string) => stores.has(n) },
          createObjectStore: (n: string) => void stores.set(n, new Map()),
          transaction: () => transaction(stores),
          close: () => undefined,
        };
        if (upgrade) {
          db.version = version;
          req.transaction = transaction(stores);
          req.onupgradeneeded?.call(req);
        }
        afterRequests(() => req.onsuccess?.call(req));
      });
      return req;
    },
    deleteDatabase(name: string) {
      return request(() => void dbs.delete(name));
    },
  };
}

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const source = (...parts: string[]): string => readFileSync(join(WEB_ROOT, ...parts), "utf8");
async function throwsWith(fn: () => Promise<unknown>): Promise<Error | null> {
  try {
    await fn();
    return null;
  } catch (e) {
    return e as Error;
  }
}

async function accountsOnOneDevice(): Promise<void> {
  installFakeIndexedDB();
  const ks = await import("./keystore");
  const add = await import("./account-add");
  const { MAX_USER_ACCOUNTS } = await import("./new-account");
  const { wrapWithPassword, emptyBox, putCopy } = await import("./recovery");
  const FAST = { memMiB: 19, time: 2, parallelism: 1 }; // the Argon2id bounds' minimums, as test:recovery
  const seedOf = (k: Keypair) => Uint8Array.from(k.rawSecretKey());
  const boxFor = async (k: Keypair, pw: string) => putCopy(emptyBox(), await wrapWithPassword(seedOf(k), pw, FAST));
  const PW = "another strong one 42";

  console.log("\n[e] bringing another account here, while a published home exists (W4)");
  {
    const home = Keypair.random();
    // A home with NO kind: a v2 claim's account on a fresh device, or any record older than kinds.
    await ks.savePhase1(home.publicKey(), seedOf(home));
    await ks.markPublished(home.publicKey());
    ok("the setup: a kindless, published home is the active account", (await ks.getActive())?.pubkey === home.publicKey() && (await ks.isPublished(home.publicKey())));
    const other = Keypair.random();
    let tiedWith: string | null = null;
    const out = await add.addRestoredAccount(await boxFor(other, PW), PW, async (signer) => {
      tiedWith = signer.publicKey();
    }, FAST);
    const list = await ks.listAccounts();
    ok("the restored account is stored beside it", out.address === other.publicKey() && !out.alreadyHere && list.length === 2);
    ok("  ...both records are 'user'", list.every((a) => a.kind === "user"));
    ok("  ...and the pointer has not moved", (await ks.getActive())?.pubkey === home.publicKey());
    ok("afterSave ran with the restored account's own signer (to tie its backup row)", tiedWith === other.publicKey());
    const unlocked = await ks.unlockPhase2(PW, other.publicKey());
    ok("it is locked with the backup's own password, and opens to the restored key", Keypair.fromRawEd25519Seed(Buffer.from(unlocked.seed)).publicKey() === other.publicKey());
    await ks.setActive(other.publicKey());
    const after = await ks.listAccounts();
    ok("the old home was PINNED 'user', so it stays one once the other is active", after.find((a) => a.pubkey === home.publicKey())?.kind === "user");
    const swept = after.filter((a) => a.pubkey !== other.publicKey() && a.kind !== "user");
    ok("  ...and /home's sweep filter (a.address !== home && a.kind !== 'user') never selects it", swept.length === 0);
    const strangerBox = await boxFor(Keypair.random(), PW);
    const wrong = await throwsWith(() => add.addRestoredAccount(strangerBox, "not the password", undefined, FAST));
    ok("a wrong password: the contract's sentence, and nothing stored", wrong?.message === "That password doesn't open this backup." && (await ks.listAccounts()).length === 2);
    const again = await add.addRestoredAccount(await boxFor(other, PW), PW, undefined, FAST);
    ok("an account that is already here is left as it is", again.alreadyHere && (await ks.listAccounts()).length === 2);
  }

  console.log("\n[f] the active account is never demoted (W4, pinActiveAsUser)");
  {
    await ks.clearKeystore();
    const home = Keypair.random();
    const second = Keypair.random();
    await ks.savePhase1(home.publicKey(), seedOf(home)); // kindless home
    await ks.savePhase1(second.publicKey(), seedOf(second), "user");
    await ks.setActive(second.publicKey());
    ok("CONTROL: without the pin, a kindless home reads as a throwaway once another account is active", (await ks.listAccounts()).find((a) => a.pubkey === home.publicKey())?.kind === "throwaway");
    await ks.setActive(home.publicKey());
    ok("pinActiveAsUser writes 'user' onto the kindless active record", (await add.pinActiveAsUser()) === true);
    ok("  ...once: a record with a kind is left alone", (await add.pinActiveAsUser()) === false);
    await ks.setActive(second.publicKey());
    const list = await ks.listAccounts();
    ok("now it stays 'user' after the pointer moves", list.find((a) => a.pubkey === home.publicKey())?.kind === "user");
    ok("  ...so the sweep filter never selects it", list.filter((a) => a.pubkey !== second.publicKey() && a.kind !== "user").length === 0);

    const wallet = source("lib", "wallet.tsx");
    ok("the wallet pins before a new account becomes active", /await pinActiveAsUser\(\);\s*const \{ address \} = await createUserAccount\(/.test(wallet));
    ok("  ...before a switch moves the pointer", /await pinActiveAsUser\(\);[\s\S]{0,200}await setActive\(address\);/.test(wallet));
    ok("  ...before a restore is adopted", /const adoptRestored = useCallback\(async \(pub: string\): Promise<void> => \{[\s\S]{0,400}await pinActiveAsUser\(\)/.test(wallet));
    ok("  ...and once after the first read of the keystore", /refresh\(\)\.then\(\(\) => pinActiveAsUser\(\)/.test(wallet));
    const claim = source("app", "v2", "c", "[linkHex]", "V2ClaimButton.tsx");
    ok(
      "a v2 claim keeps its account through keepClaimKey, with the device's home lookup and savePhase1",
      /await keepClaimKey\(publicKey, seed, \{\s*save: savePhase1,\s*hasHome: async \(\) => \(await getHome\(\)\) !== null,?\s*\}\)/.test(claim),
    );
  }

  console.log("\n[f2] an account Face ID opens keeps the lock it has here (keepFaceIdAccount)");
  {
    const { keepFaceIdAccount } = await import("./user-accounts");
    await ks.clearKeystore();
    const back = Keypair.random();
    const fresh = await keepFaceIdAccount(back.publicKey(), seedOf(back));
    ok("new to this device: kept as a deliberate account, with no password yet, so the lock is offered", !fresh.alreadyHere && !fresh.locked && (await ks.listAccounts())[0]?.phase === 1 && (await ks.listAccounts())[0]?.kind === "user");
    await ks.savePhase2(back.publicKey(), seedOf(back), PW, FAST);
    const again = await keepFaceIdAccount(back.publicKey(), seedOf(back));
    const rec = (await ks.listAccounts())[0];
    ok("already here behind a password: the password stays on it", again.alreadyHere && again.locked && rec?.phase === 2 && rec.kind === "user");
    ok("  ...and is still the one that opens it", Keypair.fromRawEd25519Seed(Buffer.from((await ks.unlockPhase2(PW, back.publicKey())).seed)).publicKey() === back.publicKey());
    const wallet = source("lib", "wallet.tsx");
    ok("both ways back with Face ID go through it, and the wallet writes no unlocked record itself", (wallet.match(/await keepFaceIdAccount\(pub, seed\)/g) ?? []).length === 2 && !/savePhase1/.test(wallet));
    ok("a find records that a backup exists, with the email unknown", /markBackedUp\(pub, null, null\)/.test(wallet));
  }

  console.log("\n[g] the per-device limit");
  {
    await ks.clearKeystore();
    for (let i = 0; i < MAX_USER_ACCOUNTS; i++) {
      const k = Keypair.random();
      await ks.savePhase1(k.publicKey(), seedOf(k), "user");
    }
    const e = await throwsWith(async () => add.addRestoredAccount(await boxFor(Keypair.random(), PW), PW, undefined, FAST));
    ok(`a ${MAX_USER_ACCOUNTS + 1}th account is refused`, e?.message === `You already have ${MAX_USER_ACCOUNTS} accounts on this phone.`);
    ok("  ...and nothing was stored", (await ks.listAccounts()).length === MAX_USER_ACCOUNTS);
  }

  await claimKeyRefusal();
  await latchNeedsKey(ks);
  await inAppBrowser();
  await secretsDropped(ks);
  await claimedWithNoHome(ks);
  await refusedOpening(ks);
  await linksOnThisDevice();
}

type Keystore = typeof import("./keystore");

/** [n] "Get started" on a phone whose account the sponsor would not open, then a second try. */
async function refusedOpening(ks: Keystore): Promise<void> {
  console.log("\n[n] an account that could not be opened");
  const { createUserAccount } = await import("./new-account");
  const sponsorUrl = "https://sponsor.invalid";
  const refused = new Error("/create-account → 400: new accounts from this connection are paused for today");
  const lost = new Error("Network Error");

  await ks.clearKeystore();
  const first = await throwsWith(() => createUserAccount({ sponsorUrl, open: async () => Promise.reject(refused) }));
  ok("refused before anything was sent: the caller hears why, and no record and no home are left", first === refused && (await ks.listAccounts()).length === 0 && (await ks.getHome()) === null);

  const opened = await createUserAccount({
    sponsorUrl,
    open: async ({ signer, onSubmitting }) => {
      ok("the key is on the device before the opening transaction is sent", await ks.hasAccountKey(signer.publicKey()));
      onSubmitting?.();
      return { hash: "ab".repeat(32) };
    },
  });
  const one = await ks.listAccounts();
  ok("the next try leaves ONE account, and it is the home", one.length === 1 && one[0]!.pubkey === opened.address && (await ks.getHome())?.pubkey === opened.address);

  const second = await throwsWith(() => createUserAccount({ sponsorUrl, open: async () => Promise.reject(refused) }));
  ok("a refused second account leaves the one in use exactly as it was", second === refused && (await ks.listAccounts()).length === 1 && (await ks.getHome())?.pubkey === opened.address);

  await ks.clearKeystore();
  let sentFor = "";
  const unanswered = () =>
    createUserAccount({
      sponsorUrl,
      open: async ({ signer, onSubmitting }) => {
        sentFor = signer.publicKey();
        onSubmitting?.();
        throw lost;
      },
    });
  const third = await unanswered();
  const held = await ks.listAccounts();
  ok("an answer lost AFTER it was sent keeps the key: that account may be on the ledger", held.length === 1 && held[0]!.pubkey === sentFor && (await ks.getHome())?.pubkey === sentFor);
  ok("  ...and is no failure to the person, who would press again and open a second one", third.address === sentFor && third.hash === undefined);
  const beside = await unanswered();
  ok("  ...the same for an account added beside another: it becomes the one in use", beside.address === sentFor && (await ks.listAccounts()).length === 2 && (await ks.getHome())?.pubkey === sentFor);

  /* The only key of an account nobody has backed up yet lives in this storage. */
  const asked: string[] = [];
  const browser = (userAgent: string, kept: boolean, answer: () => Promise<boolean> = async () => true) => ({
    userAgent,
    storage: { persisted: async () => (asked.push("persisted"), kept), persist: async () => (asked.push("persist"), answer()) },
  });
  const settle = () => new Promise((r) => setTimeout(r, 0));
  const CHROME = "Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36";
  ks.askToKeepStorage(browser(CHROME, false));
  await settle();
  ok("the browser is asked to keep the storage a key was saved in", asked.join(" ") === "persisted persist", asked.join(" "));
  asked.length = 0;
  ks.askToKeepStorage(browser(CHROME, true));
  await settle();
  ok("...once: storage it already keeps is not asked for again", asked.join(" ") === "persisted", asked.join(" "));
  asked.length = 0;
  ks.askToKeepStorage(browser("Mozilla/5.0 (X11; Linux x86_64; rv:145.0) Gecko/20100101 Firefox/145.0", false));
  await settle();
  ok("not in Firefox, which would put a permission question over a claim", asked.length === 0);
  ks.askToKeepStorage(browser(CHROME, false, async () => Promise.reject(new Error("no"))));
  ks.askToKeepStorage({ userAgent: CHROME });
  ks.askToKeepStorage(undefined);
  await settle();
  ok("a refusal, or a browser without the call, changes nothing and throws nowhere", true);
  const store = source("lib", "keystore.ts");
  ok("both ways of saving a key ask", (store.match(/^  askToKeepStorage\(\);$/gm) ?? []).length === 2);

  const sponsor = source("lib", "sponsor.ts");
  ok("prepareAccount says so just before it sends, after its checks and the signature",
    /const signed = await signer\.sign\(sandwich\);\s*onSubmitting\?\.\(\);\s*const \{ hash \} = await submitOrConfirm\(server, signed, net\);/.test(sponsor));
  const shell = source("components", "brand", "AppShell.tsx");
  ok("the app shell opens an account that is not there on practice money too",
    /function KeepAccountReceivable\(\) \{[\s\S]{0,160}if \(!account\) return;\s*\/\/[^\n]*\n\s*void ensureCanReceive\(account\.address,/.test(shell));
}

/**
 * [m] The whole story on the REAL keystore: the claim settles with no home, the next visit of /home
 * opens one, and what its gathering loop then selects is the link's account and nothing else.
 */
async function claimedWithNoHome(ks: Keystore): Promise<void> {
  console.log("\n[m] money claimed while no home account could be opened");
  const { openHomeForClaimedMoney, readClaimedMoney } = await import("./claimed-money");
  const refusal = new Error('/create-account → 400: {"error":"new accounts from this connection are paused for today - its limit of 120 is reached; try again tomorrow"}');

  await ks.clearKeystore();
  const link = Keypair.random();
  let refuse = true;
  const asked: string[] = [];
  const fresh: Keypair[] = [];
  const deps: SettleDeps = {
    getHome: ks.getHome,
    saveAccount: (pubkey, seed, kind) => ks.savePhase1(pubkey, seed, kind),
    removeAccount: (pubkey) => ks.removeAccount(pubkey),
    openAccount: async (seed) => {
      asked.push(Keypair.fromRawEd25519Seed(Buffer.from(seed)).publicKey());
      await new Promise((r) => setTimeout(r, 1));
      if (refuse) throw refusal;
    },
    balanceOf: async () => "0.5000000",
    sweep: async () => undefined,
    newKeypair: () => {
      const k = Keypair.random();
      fresh.push(k);
      return k;
    },
    sleep: async () => undefined,
  };

  const out = await settleLinkAccount(link, deps);
  const kept = await ks.listAccounts();
  ok("the claim settles with no home: the link's account is kept, and the device has no home", out === "no-home" && (await ks.getHome()) === null && kept.length === 1 && kept[0]!.pubkey === link.publicKey() && kept[0]!.kind === "throwaway", out);

  const reads: string[][] = [];
  const total = (usd: string) => async (addresses: string[]) => {
    reads.push(addresses);
    return { usd };
  };
  ok("/home's read names the money in it", (await readClaimedMoney([link.publicKey()], total("0.5000000"))) === "0.5000000" && reads[0]?.[0] === link.publicKey());
  ok("  ...an emptied account is no money", (await readClaimedMoney([link.publicKey()], total("0.0000000"))) === null);
  ok("  ...no kept account is no money, and no read", (await readClaimedMoney([], total("9"))) === null && reads.length === 2);
  const unread = await throwsWith(() => readClaimedMoney([link.publicKey()], async () => {
    throw new Error("horizon 503");
  }));
  ok("  ...and a ledger that could not be read throws, so it is never shown as no money", unread?.message === "horizon 503");

  const first = await openHomeForClaimedMoney(deps);
  ok("a refused try says which refusal it was (this connection's share), and keeps nothing", !first.opened && first.why.kind === "connection-limit" && (await ks.getHome()) === null && (await ks.listAccounts()).length === 1, JSON.stringify(first));

  refuse = false;
  const before = asked.length;
  const [a, b] = await Promise.all([openHomeForClaimedMoney(deps), openHomeForClaimedMoney(deps)]);
  const home = await ks.getHome();
  ok("the next try opens it, and two at once open ONE account", a.opened && b.opened && asked.length === before + 1);
  ok("  ...from a key made here, never the link's, kept as a user account and the home", home !== null && home.kind === "user" && home.pubkey === fresh.at(-1)!.publicKey() && home.pubkey !== link.publicKey());
  const gathered = (await ks.listAccounts()).filter((x) => x.pubkey !== home?.pubkey && x.kind !== "user");
  ok("  ...so /home's gathering now selects the link's account, and only it", gathered.length === 1 && gathered[0]!.pubkey === link.publicKey());
  const held = Keypair.fromRawEd25519Seed(Buffer.from(await ks.unlockPhase1(link.publicKey()))).publicKey();
  ok("  ...whose key is still on this device", held === link.publicKey());
  const after = asked.length;
  ok("with a home there is nothing to open", (await openHomeForClaimedMoney(deps)).opened && asked.length === after);

  /* A claim still settling and /home at the same moment: both open an account, one becomes the home,
     and the claim's money moves into THAT one. */
  await ks.clearKeystore();
  let sweptInto = "";
  let letGo: () => void = () => undefined;
  const held2 = new Promise<void>((r) => (letGo = r));
  const slowClaim = settleLinkAccount(link, {
    ...deps,
    openAccount: () => held2,
    sweep: async (_seed, homePublicKey) => {
      sweptInto = homePublicKey;
    },
  });
  await new Promise((r) => setTimeout(r, 20));
  await openHomeForClaimedMoney(deps);
  const winner = (await ks.getHome())?.pubkey;
  letGo();
  const late = await slowClaim;
  ok("a claim that was still settling moves its money into the home /home opened, not a second one", late === "moved-home" && winner !== undefined && sweptInto === winner && (await ks.getHome())?.pubkey === winner, late);
  ok("  ...and leaves one user account on the device", (await ks.listAccounts()).filter((x) => x.kind === "user").length === 1);

  const page = source("app", "(app)", "home", "page.tsx");
  ok("/home shows the empty screen only when no link's account is kept (or on real money), else the money",
    /const kept = accounts\.filter\(\(a\) => a\.kind !== "user"\)\.map\(\(a\) => a\.address\);\s*if \(kept\.length === 0 \|\| activeNetwork\(\)\.isMainnet\) return empty;\s*return <ClaimedMoney addresses=\{kept\}>\{empty\}<\/ClaimedMoney>;/.test(page));
}

/** A minimal localStorage for the latch tests: the calls lib/lumendrop.ts makes, over a Map. */
function installFakeLocalStorage(): Map<string, string> {
  const m = new Map<string, string>();
  (globalThis as unknown as { localStorage: unknown }).localStorage = {
    getItem: (k: string) => m.get(k) ?? null,
    setItem: (k: string, v: string) => void m.set(k, String(v)),
    removeItem: (k: string) => void m.delete(k),
    key: (i: number) => [...m.keys()][i] ?? null,
    clear: () => m.clear(),
    get length() {
      return m.size;
    },
  };
  return m;
}

/* [h] P0-7. The claim mints a sponsored account, hands this device the key, and only then relays the
   money. The old onAccountReady swallowed a failed save and let the relay run: with storage blocked
   the money landed in an account nobody held a key for. Now the save failing ends the claim. */
async function claimKeyRefusal(): Promise<void> {
  console.log("\n[h] a claim whose key cannot be kept is refused before the relay (P0-7)");
  const { keepClaimKey, isStorageBlocked, StorageBlockedError, STORAGE_BLOCKED } = await import("./claim-key");
  const saved: { pubkey: string; kind: AccountKind | undefined; seed: string }[] = [];
  const save = async (pubkey: string, seed: Uint8Array, kind?: AccountKind) => {
    saved.push({ pubkey, kind, seed: hex(seed) });
  };
  {
    const k = Keypair.random();
    const seed = Uint8Array.from(k.rawSecretKey());
    const expected = hex(seed);
    await keepClaimKey(k.publicKey(), seed, { save, hasHome: async () => false });
    ok("no home on the device: the claim's account is kept as 'user' (it becomes home), with the seed it was given", saved[0]?.pubkey === k.publicKey() && saved[0]?.kind === "user" && saved[0]?.seed === expected);
    ok("  ...and the seed buffer is zeroed after the save", seed.every((b) => b === 0));
  }
  {
    const k = Keypair.random();
    await keepClaimKey(k.publicKey(), Uint8Array.from(k.rawSecretKey()), { save, hasHome: async () => true });
    ok("a home exists: the claim's account is kept kindless, for /home to gather in", saved[1]?.pubkey === k.publicKey() && saved[1]?.kind === undefined);
  }
  {
    const k = Keypair.random();
    const seed = Uint8Array.from(k.rawSecretKey());
    const blocked = new Error("InvalidStateError: A mutation operation was attempted on a database that did not allow mutations.");
    const e = await throwsWith(() =>
      keepClaimKey(k.publicKey(), seed, {
        save: async () => {
          throw blocked;
        },
        hasHome: async () => false,
      }),
    );
    ok("a save the browser refuses is a StorageBlockedError, not a swallowed failure", e instanceof StorageBlockedError && isStorageBlocked(e));
    ok("  ...carrying the plain sentence and the cause", e?.message === STORAGE_BLOCKED && (e as Error & { cause?: unknown })?.cause === blocked);
    ok("  ...with the seed zeroed on that path too", seed.every((b) => b === 0));
    ok("  ...and nothing stored", saved.length === 2);
  }
  {
    const k = Keypair.random();
    const e = await throwsWith(() =>
      keepClaimKey(k.publicKey(), Uint8Array.from(k.rawSecretKey()), {
        save,
        hasHome: async () => {
          throw new Error("indexedDB is not available");
        },
      }),
    );
    ok("a home lookup the browser refuses is the same refusal", isStorageBlocked(e) && saved.length === 2);
  }
  ok("isStorageBlocked names the class, never the wording", !isStorageBlocked(new Error(STORAGE_BLOCKED)) && isStorageBlocked({ name: "StorageBlockedError" }));

  /* The seams, read from the source: the refusal is only a refusal if nothing runs after it. */
  const claim = source("app", "v2", "c", "[linkHex]", "V2ClaimButton.tsx");
  const start = claim.indexOf("onAccountReady: async (publicKey, seed) => {");
  const ready = start < 0 ? "" : claim.slice(start, claim.indexOf("\n      });", start));
  ok("the claim screen's onAccountReady keeps the key through keepClaimKey and catches nothing", ready.includes("await keepClaimKey(publicKey, seed, {") && !/\bcatch\b/.test(ready));
  ok("  ...and names a refused save by class, with no retry button", /isStorageBlocked\(e\)/.test(claim) && /detail: "this browser blocks saving", retryable: false/.test(claim));
  const iReady = claim.indexOf("await keystoreReady()");
  const iClaim = claim.indexOf("await claimV2ToSponsoredAccount(");
  ok("  ...and asks whether the keystore opens at all BEFORE anything is minted", iReady > 0 && iReady < iClaim);
  const drop = source("lib", "lumendrop.ts");
  const iCall = drop.indexOf("await opts.onAccountReady?.(");
  const iLatch = drop.indexOf('writeClaimLatch(linkHex, { state: "attempted"');
  const iRelay = drop.indexOf("await claimV2({");
  ok("lumendrop awaits onAccountReady BEFORE the attempted latch and BEFORE the relay, so a throw there relays nothing", iCall > 0 && iCall < iLatch && iLatch < iRelay);
  ok("  ...and the claimed outcome carries no second copy of the seed", !/kind: "claimed";[\s\S]{0,400}seed: Uint8Array/.test(drop));
}

/* [i] P0-8. The latch (localStorage) outlives the keystore (IndexedDB): "Leave this device" clears
   the second, and a resume into the account the latch names paid the drop into a keyless account. */
async function latchNeedsKey(ks: Keystore): Promise<void> {
  console.log("\n[i] a latch is a resume only while this phone still holds its key (P0-8)");
  const store = installFakeLocalStorage();
  const ld = await import("./lumendrop");
  const latch = { state: "attempted" as const, payout: Keypair.random().publicKey(), link: "group" as const, at: 1 };
  const taken = { ...latch, state: "taken" as const };

  console.log("  the pure decision (resumeDecision), with the key gone:");
  ok("a taken latch: the money landed in an account this phone no longer holds", JSON.stringify(ld.resumeDecision({ latch: taken, payoutUsd: null, claimable: null, held: false })) === JSON.stringify({ say: "unheld", landed: true }));
  ok("an attempted latch whose old account holds money: the same", JSON.stringify(ld.resumeDecision({ latch, payoutUsd: "0.5000000", claimable: null, held: false })) === JSON.stringify({ say: "unheld", landed: true }));
  ok("  ...even dust", ld.resumeDecision({ latch, payoutUsd: "0.0000001", claimable: true, held: false }).say === "unheld");
  ok("an attempted latch whose old account could not be read: unheld, undecided, nothing offered", JSON.stringify(ld.resumeDecision({ latch, payoutUsd: null, claimable: true, held: false })) === JSON.stringify({ say: "unheld", landed: null }));
  ok("  ...and the same when the link could not be read", JSON.stringify(ld.resumeDecision({ latch, payoutUsd: "0", claimable: null, held: false })) === JSON.stringify({ say: "unheld", landed: null }));
  ok("an empty old account and a link that can still pay: a FRESH claim, said honestly", JSON.stringify(ld.resumeDecision({ latch, payoutUsd: "0", claimable: true, held: false })) === JSON.stringify({ say: "unheld", landed: false }));
  ok("an empty old account and a link that cannot pay: missed, as before", ld.resumeDecision({ latch, payoutUsd: "0", claimable: false, held: false }).say === "missed");
  ok("with the key held (or `held` left out) every old answer stands", ld.resumeDecision({ latch, payoutUsd: "0", claimable: true, held: true }).say === "resume" && ld.resumeDecision({ latch, payoutUsd: "0", claimable: true }).say === "resume" && ld.resumeDecision({ latch: taken, payoutUsd: "0", claimable: true }).say === "taken" && ld.resumeDecision({ latch, payoutUsd: null, claimable: null }).say === "unsure");
  ok("no latch says nothing, key or no key", ld.resumeDecision({ latch: null, payoutUsd: "0", claimable: true, held: false }).say === "nothing");

  console.log("  the keystore's answer (hasAccountKey, keystoreReady):");
  await ks.clearKeystore();
  const k = Keypair.random();
  ok("an account this phone never kept: no key", (await ks.hasAccountKey(k.publicKey())) === false);
  await ks.savePhase1(k.publicKey(), Uint8Array.from(k.rawSecretKey()), "user");
  ok("after savePhase1: held", (await ks.hasAccountKey(k.publicKey())) === true);
  await ks.clearKeystore();
  ok("after Leave this device (clearKeystore): gone", (await ks.hasAccountKey(k.publicKey())) === false);
  ok("the keystore opens here", (await ks.keystoreReady()) === true);
  {
    const g = globalThis as unknown as { indexedDB: unknown };
    const real = g.indexedDB;
    g.indexedDB = {
      open() {
        throw new Error("InvalidStateError: blocked");
      },
    };
    ok("a browser that refuses to open it answers false (the claim then stops before minting)", (await ks.keystoreReady()) === false);
    ok("  ...and hasAccountKey answers false rather than throwing", (await ks.hasAccountKey(k.publicKey())) === false);
    g.indexedDB = real;
  }

  console.log("  forgetAttemptedClaims, over the latches on this phone:");
  const hexId = () => Buffer.from(Keypair.random().rawPublicKey()).toString("hex");
  const a1 = `lumenia.v2claim.${hexId()}`;
  const a2 = `lumenia.v2claim.${hexId()}`;
  const t1 = `lumenia.v2claim.${hexId()}`;
  const junk = `lumenia.v2claim.${hexId()}`;
  store.set(a1, JSON.stringify(latch));
  store.set(a2, JSON.stringify({ ...latch, link: "single" }));
  store.set(t1, JSON.stringify(taken));
  store.set(junk, "{not json");
  store.set("lumenia.sent.testnet", JSON.stringify({ abc: { balanceId: "00".repeat(32) } }));
  store.set("lumenia.net", "public");
  const dropped = ld.forgetAttemptedClaims();
  ok("every attempted latch goes, and an unreadable one with it", dropped === 3 && !store.has(a1) && !store.has(a2) && !store.has(junk));
  ok("a taken latch stays: money LANDED in that account, and a reopen must say so rather than pay a second share", store.has(t1) && ld.readClaimLatch(t1.slice("lumenia.v2claim.".length))?.state === "taken");
  ok("the sent-links list and every other key are untouched", store.has("lumenia.sent.testnet") && store.has("lumenia.net"));
  ok("a second pass has nothing to drop", ld.forgetAttemptedClaims() === 0);

  console.log("  the seams, read from the source:");
  const leave = source("components", "brand", "DisconnectButton.tsx");
  const iClear = leave.indexOf("await clearKeystore();");
  const iForget = leave.indexOf("forgetAttemptedClaims();");
  ok("Leave this device drops the attempted latches right after the keystore", iClear > 0 && iForget > iClear);
  const claim = source("app", "v2", "c", "[linkHex]", "V2ClaimButton.tsx");
  ok("the claim screen hands its keystore to BOTH the mount-time read and the tap", /readClaimProgress\(linkHex, \{[^}]*hasKeyFor: hasAccountKey/.test(claim) && /hasKeyFor: hasAccountKey,\s*\n/.test(claim.slice(claim.indexOf("await claimV2ToSponsoredAccount("))));
  const drop = source("lib", "lumendrop.ts");
  const fn = drop.slice(drop.indexOf("export async function claimV2ToSponsoredAccount("));
  ok("the tap asks the keystore before it reuses the latched payout", fn.indexOf("opts.hasKeyFor") > 0 && fn.indexOf("opts.hasKeyFor") < fn.indexOf("payoutPublic = latch.payout") && /if \(latch && held\) \{\s*payoutPublic = latch\.payout;/.test(fn));
  ok("  ...reads the old account on a pool before minting a fresh payout, and stops when it cannot", /else if \(latch && kind === "group"\) \{[\s\S]*?if \(usd === null\) throw new PriorAttemptUnreadError\(\);[\s\S]*?held: false/.test(fn));
  ok("  ...and a taken group latch answers with whether the key is still held", /return \{ kind: "already-yours", publicKey: latch\.payout, link: latch\.link, held \};/.test(fn));
  const words = await import("./claim-words");
  const unheldWords = words.settledCopy({ kind: "already-yours", link: "group", held: false }, null);
  ok("the screen never says 'on this phone' about an account it no longer holds", /removed from this phone/.test(unheldWords.body) && !/account on this phone/.test(unheldWords.body) && unheldWords.restore === true && !unheldWords.home);
  ok("  ...and the answer's 'held' reaches those words", /held: outcome\.kind === "already-yours" \? outcome\.held : undefined/.test(claim) && /settledCopy\(settled, name\)/.test(claim) && /settledCopy\(\{ kind: "already-yours", link: "group", held: false \}, name\)/.test(claim));
}

/* [j] W3. The key goes into the IndexedDB of whatever context runs the page, and an app's built-in
   browser has its own. The screen must say which browser holds it, and put the backup first. */
async function inAppBrowser(): Promise<void> {
  console.log("\n[j] an app's built-in browser is recognised, named, and the backup put first (W3)");
  const wv = await import("./webview");
  const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
  const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8 Build/AP1A.240405.002";
  const cases: [string, string, { app: string; os: string } | null][] = [
    ["iOS Safari", `${IOS} Version/17.5 Mobile/15E148 Safari/604.1`, null],
    ["iOS Chrome", `${IOS} CriOS/125.0.6422.80 Mobile/15E148 Safari/604.1`, null],
    ["iOS Firefox", `${IOS} FxiOS/125.0 Mobile/15E148 Safari/605.1.15`, null],
    ["an iPhone WKWebView with no app token (WhatsApp's shape)", `${IOS} Mobile/15E148`, { app: "an app", os: "ios" }],
    ["Instagram on iOS", `${IOS} Mobile/15E148 Instagram 334.0.4.32.98 (iPhone15,2; iOS 17_5; en_US; en; scale=3.00; 1179x2556; 603876290)`, { app: "Instagram", os: "ios" }],
    ["Facebook on iOS", `${IOS} Mobile/15E148 [FBAN/FBIOS;FBAV/467.0.0.36.107;FBBV/621093385;FBDV/iPhone15,2;FBMD/iPhone;FBSN/iOS;FBSV/17.5;FBSS/3;FBID/phone;FBLC/en_US;FBOP/5]`, { app: "Facebook", os: "ios" }],
    ["X on iOS", `${IOS} Mobile/15E148 Twitter for iPhone/10.37`, { app: "X", os: "ios" }],
    ["LinkedIn on iOS", `${IOS} Mobile/15E148 LinkedInApp`, { app: "LinkedIn", os: "ios" }],
    ["Android Chrome, also what WhatsApp's custom tab sends (Chrome's own storage)", `${ANDROID}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.6367.82 Mobile Safari/537.36`, null],
    ["an Android WebView with no app token", `${ANDROID}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36`, { app: "an app", os: "android" }],
    ["Instagram on Android", `${ANDROID}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.6367.82 Mobile Safari/537.36 Instagram 334.0.0.42.95 Android (34/14; 420dpi; 1080x2268; Google/google; Pixel 8; shiba; shiba; en_US; 603955208)`, { app: "Instagram", os: "android" }],
    ["Facebook on Android", `${ANDROID}; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/124.0.0.0 Mobile Safari/537.36 [FB_IAB/FB4A;FBAV/462.0.0.33.74;]`, { app: "Facebook", os: "android" }],
    ["Samsung Internet", "Mozilla/5.0 (Linux; Android 14; SAMSUNG SM-S918B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0.0.0 Mobile Safari/537.36", null],
    ["Firefox on Android", "Mozilla/5.0 (Android 14; Mobile; rv:125.0) Gecko/125.0 Firefox/125.0", null],
    ["desktop Chrome (what the e2e suite runs as)", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36", null],
    ["iPad Safari asking for the desktop site", "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15", null],
    ["an empty user agent", "", null],
  ];
  for (const [name, ua, want] of cases) {
    const got = wv.detectInAppBrowser(ua);
    ok(`${name}: ${want ? `${want.app} on ${want.os}` : "a real browser"}`, JSON.stringify(got) === JSON.stringify(want), got ? `${got.app}/${got.os}` : "null");
  }
  ok("a home-screen web app on iOS has the WKWebView shape and is told apart by standalone", wv.detectInAppBrowser(`${IOS} Mobile/15E148`, { standalone: true }) === null);

  console.log("  what the screen then says:");
  const whatsapp = wv.doneScreenPlan(wv.detectInAppBrowser(`${IOS} Mobile/15E148 WhatsApp/24.10.78`));
  ok("WhatsApp on iOS: the key holder is named, Safari is where to look, and the way there is copying the address", JSON.stringify(whatsapp) === JSON.stringify({ inApp: true, holder: "WhatsApp's built-in browser", browser: "Safari", escape: "copy" }));
  const notice = wv.keyHolderNotice(whatsapp) ?? "";
  ok("  ...the notice names both, and says to back up", notice.includes("WhatsApp's built-in browser") && notice.includes("not in Safari") && /back it up/i.test(notice));
  const insta = wv.doneScreenPlan(wv.detectInAppBrowser(cases[10]![1]));
  ok("Instagram on Android: Chrome, by intent", JSON.stringify(insta) === JSON.stringify({ inApp: true, holder: "Instagram's built-in browser", browser: "Chrome", escape: "intent" }));
  ok("an unnamed WebView is 'this app's built-in browser'", (wv.doneScreenPlan(wv.detectInAppBrowser(cases[9]![1])) as { holder?: string }).holder === "this app's built-in browser");
  ok("a real browser: the screen is exactly what it was", JSON.stringify(wv.doneScreenPlan(null)) === JSON.stringify({ inApp: false }) && wv.keyHolderNotice({ inApp: false }) === null && wv.escapeOffer(null) === null);
  ok("the pre-claim offer exists on Android only; iOS completes the claim where it is", (wv.escapeOffer(wv.detectInAppBrowser(cases[9]![1])) ?? "").includes("Open this link in Chrome") && wv.escapeOffer(wv.detectInAppBrowser(`${IOS} Mobile/15E148`)) === null);

  console.log("  the Android intent:");
  const link = "https://getlumenia.com/v2/c/3f9a8c2b?n=public&g=6#SB4KEYSECRET&s=Meri%C3%A7&p=1";
  const href = wv.androidIntentHref(link);
  ok("the page, with its fragment, then the Intent block last", href.startsWith("intent://getlumenia.com/v2/c/3f9a8c2b?n=public&g=6#SB4KEYSECRET&s=Meri%C3%A7&p=1#Intent;scheme=https;package=com.android.chrome;") && href.endsWith(";end"));
  ok("the key never moves into the path or the query", href.slice(0, href.indexOf("#")).includes("SB4KEYSECRET") === false);
  ok("the fallback is the same link, encoded", href.includes(`S.browser_fallback_url=${encodeURIComponent(link)};`));

  console.log("  the screen's order, read from the source:");
  const claim = source("app", "v2", "c", "[linkHex]", "V2ClaimButton.tsx");
  const done = claim.slice(claim.indexOf('if (state === "done") {'), claim.indexOf('if (state === "settled" && settled)'));
  const iBackup = done.indexOf('href="/account#backup"');
  // The JSX text sits on a line of its own; the comments above it mention the words too.
  const seeMoney = [...done.matchAll(/^\s*See my money$/gm)].map((m) => m.index ?? -1);
  ok("in an app's browser the backup link comes BEFORE 'See my money'", iBackup > 0 && seeMoney.length > 0 && iBackup < seeMoney[0]! && /plan\.inApp \? \(/.test(done));
  ok("  ...the notice is rendered, and the open-in-browser step offers the intent on Android and the address on iOS", done.includes("{notice}") && done.includes("androidIntentHref(`${site}/start`)") && done.includes("copyAddress()"));
  ok("  ...and the real-browser branch is the single 'See my money' it always was", seeMoney.length === 2 && !/plan\.inApp \? \([\s\S]*\) : \([\s\S]*Back up my money/.test(done));
  ok("the pre-claim offer on Android hands Chrome the link WITH its key (fullLink), never a stripped one", /androidIntentHref\(fullLink\(\)\)/.test(claim) && /fragmentRef\.current = frag;/.test(claim));
}

/* [k] W4. Secrets were zeroed only on success paths. */
async function secretsDropped(ks: Keystore): Promise<void> {
  console.log("\n[k] the KEK and the claim's bearer refs are dropped on every path (W4)");
  const FAST = { memMiB: 19, time: 2, parallelism: 1 };
  await ks.clearKeystore();
  const k = Keypair.random();
  await ks.savePhase2(k.publicKey(), Uint8Array.from(k.rawSecretKey()), "right one", FAST, "user");
  const wrong = await throwsWith(() => ks.unlockPhase2("wrong one", k.publicKey()));
  ok("a wrong password still throws out of unlockPhase2 (the finally does not swallow it)", wrong !== null);
  const right = await ks.unlockPhase2("right one", k.publicKey());
  ok("  ...and the right one still opens the key", Keypair.fromRawEd25519Seed(Buffer.from(right.seed)).publicKey() === k.publicKey());
  const keystore = source("lib", "keystore.ts");
  const save2 = keystore.slice(keystore.indexOf("export async function savePhase2("), keystore.indexOf("export async function unlockPhase2("));
  const unlock2 = keystore.slice(keystore.indexOf("export async function unlockPhase2("));
  ok("savePhase2 zeroes the KEK in a finally", /try \{[\s\S]*?encrypt\([\s\S]*?\} finally \{[\s\S]*?kekBytes\.fill\(0\);/.test(save2));
  ok("unlockPhase2 zeroes the KEK in a finally, so a wrong password zeroes it too", /try \{[\s\S]*?decrypt\([\s\S]*?\} finally \{[\s\S]*?kekBytes\.fill\(0\);/.test(unlock2));
  const drop = source("lib", "lumendrop.ts");
  ok("the claim wipes the payout Keypair in a finally around the mint", /\} finally \{[\s\S]{0,400}wipeKeypair\(payout\);/.test(drop) && /k\.rawSecretKey\(\)\.fill\(0\)/.test(drop));
  const claim = source("app", "v2", "c", "[linkHex]", "V2ClaimButton.tsx");
  ok("the claim screen drops its refs when the claim lands or settles, on a refusal with no retry, and on unmount", (claim.match(/dropKey\(\);/g) ?? []).length >= 5 && /if \(!info\.retryable\) dropKey\(\);/.test(claim) && /if \(gone\.current\) dropKey\(\);/.test(claim));
  ok("  ...but keeps them for a retry (a locked link re-enters the password against the half-key)", !/setFailure\(info\);\s*setState\("error"\);\s*dropKey\(\);/.test(claim));

  console.log("\n[l] /home's sweep never closes an account a link was sent from (sentFrom, lib/sent-senders.ts)");
  {
    const throwaway = Keypair.random().publicKey();
    const home = Keypair.random().publicKey();
    const other = Keypair.random().publicKey();
    /** A record as the product writes it: `from` is the NAME the sender typed, `fromAddress` the account that funded it. */
    const rec = (fromAddress: string | undefined, balanceId: string, extra: Partial<SentRecord> = {}): SentRecord => ({
      balanceId, hasLink: true, amount: "1.00", from: "Ayse", ...(fromAddress === undefined ? {} : { fromAddress }), at: "2026-09-19T15:51:22.000Z", ...extra,
    });
    const V2 = "2ec39dd281e4f392d06563a1e10206dd92402a1fc1fb36473458621490f145d0";
    const CLASSIC = "00000000" + "cd".repeat(32);
    const records: Record<string, SentRecord> = {
      "f145d0": rec(throwaway, V2, { expiry: 1790437878 }),
      "aa11bb22": rec(home, "00".repeat(28) + "aa11bb22"),
      "cc33dd44": rec(throwaway, "00".repeat(32) + "cc33dd44", { hasLink: false, from: "", toAddress: other }),
    };
    ok("a throwaway that funded a v2 link and a classic pay is listed with both sends", sentFrom(throwaway, records).length === 2);
    ok("an account that sent nothing is not listed", sentFrom(other, records).length === 0);
    ok("the home account lists only its own send", sentFrom(home, records).length === 1 && sentFrom(home, records)[0].balanceId.endsWith("aa11bb22"));
    ok("settled or not is not asked: a confirmed, claimed send still keeps its account open",
      sentFrom(throwaway, { x: rec(throwaway, "11".repeat(32), { phase: "confirmed" }) }).length === 1);
    ok("an empty store lists nothing", sentFrom(throwaway, {}).length === 0);
    const junk = { a: null, b: "text", c: rec(throwaway, "22".repeat(32)) } as unknown as Record<string, SentRecord>;
    ok("a malformed record is skipped, a good one beside it still counts", sentFrom(throwaway, junk).length === 1);

    // The 2026-12 finding: the product wrote the typed NAME into `from`, and the guard compared it with an address.
    const asShipped: Record<string, SentRecord> = { old1: rec(undefined, V2), old2: rec(undefined, CLASSIC, { hasLink: false, from: "", toAddress: other }) };
    ok("the name the sender typed is never matched as an account, even when it happens to be an address",
      sentFrom(throwaway, { x: rec(undefined, V2, { from: throwaway }) }).length === 0 && sentFrom("Ayse", asShipped).length === 0);
    ok("a record with no funding account is listed as unknown, not as nobody's", sendersUnknown(asShipped).length === 2 && sendersUnknown(records).length === 0);
    ok('a record the ledger settled as "nothing can come back" ("") is neither unknown nor anybody\'s',
      sendersUnknown({ x: rec("", V2) }).length === 0 && sentFrom("", { x: rec("", V2) }).length === 0);
    ok("a malformed entry is not counted as an unknown sender", sendersUnknown(junk).length === 0);

    // What the ledger says about one record (askSender), with the two readers stubbed.
    const T = 1_800_000_000_000;
    const never = async (): Promise<string | null | "unknown"> => {
      throw new Error("must not be asked");
    };
    const deps = (v2: string | null | "unknown", classic: string | null | "unknown" = "unknown", now = T) => ({ v2Sender: async () => v2, classicSender: async () => classic, now: () => now });
    const asked: [string, boolean][] = [];
    const a1 = await askSender(rec(undefined, V2), { ...deps(throwaway), v2Sender: async (id, group) => (asked.push([id, group]), throwaway) });
    ok("a link the escrow holds: its stored sender, asked by the link id as a one-to-one link", typeof a1 === "object" && a1.sender === throwaway && asked[0][0] === V2 && asked[0][1] === false);
    asked.length = 0;
    await askSender(rec(undefined, V2.toUpperCase(), { slots: 3 }), { ...deps(throwaway), v2Sender: async (id, group) => (asked.push([id, group]), throwaway) });
    ok("a group link is asked as a pool, by the lower-case id", asked[0][0] === V2 && asked[0][1] === true);
    ok("a link no escrow holds, confirmed: nothing of it can come back", (await askSender(rec(undefined, V2, { phase: "confirmed" }), deps(null))) === "nothing");
    ok("a record from before phases existed is a confirmed one: nothing", (await askSender(rec(undefined, V2), deps(null))) === "nothing");
    ok("a signed deposit that may still land is never settled as nothing: unknown until its deadline and a margin have passed",
      (await askSender(rec(undefined, V2, { phase: "submitted", retrySafeAfter: T }), deps(null, "unknown", T + LANDING_MARGIN_MS))) === "unknown" &&
      (await askSender(rec(undefined, V2, { phase: "submitted", retrySafeAfter: T }), deps(null, "unknown", T + LANDING_MARGIN_MS + 1))) === "nothing");
    ok("...and one with no deadline at all stays unknown", (await askSender(rec(undefined, V2, { phase: "submitted" }), deps(null))) === "unknown");
    ok("an escrow that could not be read: unknown", (await askSender(rec(undefined, V2), deps("unknown"))) === "unknown");
    const a2 = await askSender(rec(undefined, CLASSIC, { hasLink: false, toAddress: other }), { ...deps("unknown", throwaway), v2Sender: never });
    ok("a classic balance that is still there: its reclaim claimant, and the escrow is not asked", typeof a2 === "object" && a2.sender === throwaway);
    ok("a classic balance that is gone: nothing; one that could not be read: unknown",
      (await askSender(rec(undefined, CLASSIC, { hasLink: false }), { ...deps("unknown", null), v2Sender: never })) === "nothing" &&
      (await askSender(rec(undefined, CLASSIC, { hasLink: false }), { ...deps("unknown", "unknown"), v2Sender: never })) === "unknown");
    ok("an id of no known shape cannot be asked about: unknown, with no request", (await askSender(rec(undefined, "not-an-id"), { v2Sender: never, classicSender: never, now: () => T })) === "unknown");

    // settleSenders: every unknown record asked once, each answer written, the rest counted.
    const store: Record<string, SentRecord> = {
      known: rec(home, "33".repeat(32)),
      link: rec(undefined, V2),
      gone: rec(undefined, "44".repeat(32)),
      classic: rec(undefined, CLASSIC, { hasLink: false, toAddress: other }),
      dark: rec(undefined, "55".repeat(32)),
    };
    const calls: string[] = [];
    const wired = {
      records: () => store,
      save: (id: string, fromAddress: string) => {
        store[id] = { ...store[id], fromAddress };
      },
      now: () => T,
      v2Sender: async (id: string) => {
        calls.push(id);
        return id === V2 ? throwaway : id === "44".repeat(32) ? null : ("unknown" as const);
      },
      classicSender: async (id: string) => {
        calls.push(id);
        return throwaway;
      },
    };
    const first = await settleSenders(wired);
    ok("settleSenders: three records settled, the one that could not be read left unknown, the known one not asked about",
      first.settled === 3 && first.unknown === 1 && calls.length === 4 && !calls.includes("33".repeat(32)), JSON.stringify(first));
    ok("  ...each answer is on its record: the sender, the classic claimant, and \"\" for the link nothing holds",
      store.link.fromAddress === throwaway && store.classic.fromAddress === throwaway && store.gone.fromAddress === "" && store.dark.fromAddress === undefined);
    ok("  ...so the throwaway is now kept, and the sweep is still told to close nothing (one unknown)", sentFrom(throwaway, store).length === 2 && first.unknown > 0);
    calls.length = 0;
    const second = await settleSenders({ ...wired, v2Sender: async (id: string) => (calls.push(id), other) });
    ok("a later visit asks only about what is still unknown, and then nothing is", second.settled === 1 && second.unknown === 0 && calls.length === 1 && store.dark.fromAddress === other);
    calls.length = 0;
    const third = await settleSenders(wired);
    ok("a device with nothing unknown makes no request", third.settled === 0 && third.unknown === 0 && calls.length === 0);
    const refused: Record<string, SentRecord> = { link: rec(undefined, V2) };
    const blocked = await settleSenders({ ...wired, records: () => refused, save: () => {} });
    ok("a store that refuses the write leaves the record unknown: what was written is what counts", blocked.unknown === 1);
    const thrower = await settleSenders({ ...wired, records: () => ({ link: rec(undefined, V2) }), v2Sender: async () => { throw new Error("rpc down"); } });
    ok("a reader that throws counts as unknown, and settleSenders never throws", thrower.settled === 0 && thrower.unknown === 1);
    const many: Record<string, SentRecord> = {};
    for (let i = 0; i < MAX_SENDERS_PER_VISIT + 5; i += 1) many[`r${i}`] = rec(undefined, i.toString(16).padStart(64, "0"));
    calls.length = 0;
    const capped = await settleSenders({ ...wired, records: () => many, save: (id, fromAddress) => { many[id] = { ...many[id], fromAddress }; }, v2Sender: async (id: string) => (calls.push(id), throwaway) });
    ok(`one visit asks about at most ${MAX_SENDERS_PER_VISIT} records and reports the rest as unknown`, calls.length === MAX_SENDERS_PER_VISIT && capped.settled === MAX_SENDERS_PER_VISIT && capped.unknown === 5, JSON.stringify(capped));

    // setSender over the real record store (the minimal localStorage of the latch tests).
    installFakeLocalStorage();
    const KEY = netKey("lumenia.sent");
    localStorage.setItem(KEY, JSON.stringify({ a: rec(undefined, V2), b: rec(home, "66".repeat(32)) }));
    setSender("a", throwaway);
    setSender("b", throwaway);
    setSender("missing", throwaway);
    const after = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Record<string, SentRecord>;
    ok("setSender writes the funding account onto a record that lacks one, and never changes one that has it",
      after.a.fromAddress === throwaway && after.a.balanceId === V2 && after.b.fromAddress === home && Object.keys(after).length === 2);

    // classicSenderOf against a stubbed Horizon.
    const NET = { id: "testnet", horizonUrl: "https://horizon.selftest.invalid" } as unknown as Parameters<typeof classicSenderOf>[2];
    const realFetch = globalThis.fetch;
    const answer = (status: number, body: unknown) => {
      globalThis.fetch = (async () => new Response(typeof body === "string" ? body : JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;
    };
    try {
      const reclaim = { not: { rel_before: "604800" } };
      answer(200, { id: CLASSIC, claimants: [{ destination: other, predicate: { unconditional: true } }, { destination: throwaway, predicate: reclaim }] });
      ok("classicSenderOf: the claimant that may claim only later is the sender", (await classicSenderOf(CLASSIC, other, NET)) === throwaway);
      answer(200, { id: CLASSIC, claimants: [{ destination: other, predicate: { unconditional: true } }, { destination: throwaway, predicate: { unconditional: true } }] });
      ok("  ...and with no such claimant, the one that is not the recipient", (await classicSenderOf(CLASSIC, other, NET)) === throwaway);
      ok("  ...which without a recipient to exclude cannot be told: unknown", (await classicSenderOf(CLASSIC, undefined, NET)) === "unknown");
      answer(404, { status: 404, title: "Resource Missing" });
      ok("classicSenderOf: a balance that is gone is null (nothing can come back)", (await classicSenderOf(CLASSIC, other, NET)) === null);
      answer(503, "upstream unavailable");
      ok("classicSenderOf: a failing Horizon, an answer that is not JSON and a claimant that is not an account are all unknown",
        (await classicSenderOf(CLASSIC, other, NET)) === "unknown" &&
          (answer(200, "<html>"), (await classicSenderOf(CLASSIC, other, NET)) === "unknown") &&
          (answer(200, { claimants: [{ destination: "nobody", predicate: reclaim }] }), (await classicSenderOf(CLASSIC, other, NET)) === "unknown"));
      globalThis.fetch = (async () => {
        throw new TypeError("fetch failed");
      }) as typeof fetch;
      ok("classicSenderOf: no answer at all is unknown, never a throw", (await classicSenderOf(CLASSIC, other, NET)) === "unknown");
    } finally {
      globalThis.fetch = realFetch;
    }

    const page = source("app", "(app)", "home", "page.tsx");
    const loop = page.slice(page.indexOf("for (const other of sendersSettled ? others : [])"), page.lastIndexOf("await removeAccount(other.address);"));
    const guardAt = loop.indexOf("if (sentFrom(other.address).length > 0) continue;");
    ok("/home skips a sender before anything in its sweep loop can close it",
      guardAt > 0 && guardAt < loop.indexOf("settlePendingSweep(") && guardAt < loop.indexOf("sweepIntoHome("));
    ok("/home settles the old records first and enters the loop only when none is unknown",
      /const sendersSettled = \(await settleSenders\(\)\)\.unknown === 0;\s*for \(const other of sendersSettled \? others : \[\]\) \{/.test(page));
    const links = source("lib", "sent-links.ts");
    const sendPage = source("app", "(app)", "send", "page.tsx");
    ok("every record is written with its funding account: a link's from the signed deposit, a direct pay's from the signer or the signed source",
      /from: ctx\.from,\s*fromAddress: p\.sender,/.test(links) && /fromAddress: signer\.publicKey\(\),/.test(sendPage) && /fromAddress: p\.signed\.source,/.test(sendPage));
    ok("both link creators hand the signer's own account to onPrepared as the sender",
      (drop.match(/await opts\.onPrepared\?\.\(\{\s*link: url,\s*linkHex,\s*sender,/g) ?? []).length === 2 && (drop.match(/const sender = opts\.signer\.publicKey\(\);/g) ?? []).length >= 2);
  }
}

/* [o] Review P1-5 and P2-1, over the REAL link store (lib/sent-links.ts) and the in-memory IndexedDB.
   A sent link is cash to whoever opens it: leaving the device used to leave every one of them for the
   next person, and a link the browser refused to keep used to be recorded, and migrated, as kept. */
async function linksOnThisDevice(): Promise<void> {
  console.log("\n[o] the links a device keeps: gone when it is left, and never called kept when they are not");
  const store = installFakeLocalStorage();
  const { rememberLink, recallLink, forgetAllLinks, migrateLegacySentLinks, pendingSentRecord } = await import("./sent-links");
  const KEY = netKey("lumenia.sent");
  const URL_A = "https://getlumenia.com/v2/c/aa#SAAA";
  const URL_B = "https://getlumenia.com/v2/c/bb#SBBB";
  ok("a link the browser kept answers true, and comes back word for word", (await rememberLink("aaaaaaaa", URL_A)) === true && (await recallLink("aaaaaaaa")) === URL_A);
  await rememberLink("bbbbbbbb", URL_B);
  store.set(KEY, JSON.stringify({ aaaaaaaa: { balanceId: "aa".repeat(32), hasLink: true, amount: "1", from: "", at: "" } }));
  await forgetAllLinks();
  ok("after Leave this device no link can be recalled", (await recallLink("aaaaaaaa")) === null && (await recallLink("bbbbbbbb")) === null);
  ok("  ...and the list that finds money to take back is still there", JSON.parse(store.get(KEY) ?? "{}").aaaaaaaa?.balanceId === "aa".repeat(32));
  ok("  ...and the store works again for the next account", (await rememberLink("cccccccc", URL_A)) === true && (await recallLink("cccccccc")) === URL_A);

  const legacy = { dddddddd: { balanceId: "dd".repeat(32), link: URL_A, amount: "1", from: "", at: "" }, eeeeeeee: { balanceId: "ee".repeat(32), link: "", amount: "2", from: "", at: "" } };
  const g = globalThis as unknown as { indexedDB: unknown };
  const real = g.indexedDB;
  g.indexedDB = {
    open() {
      throw new Error("InvalidStateError: blocked");
    },
  };
  ok("a browser that refuses the store answers false, and throws nothing", (await rememberLink("ffffffff", URL_B)) === false);
  store.set(KEY, JSON.stringify(legacy));
  await migrateLegacySentLinks();
  const refused = JSON.parse(store.get(KEY) ?? "{}");
  ok("the move out of plain text keeps a link it could not store: it is the only copy there is", refused.dddddddd?.link === URL_A);
  ok("  ...and still marks a payment that never had a link", !("link" in refused.eeeeeeee) && refused.eeeeeeee.hasLink === false);
  g.indexedDB = real;
  await migrateLegacySentLinks();
  const moved = JSON.parse(store.get(KEY) ?? "{}");
  ok("the next visit moves it: encrypted, recallable, and out of plain text", !("link" in moved.dddddddd) && moved.dddddddd.hasLink === true && (await recallLink("dddddddd")) === URL_A);

  const prepared = { link: URL_A, linkHex: "ab".repeat(32), sender: "G", retrySafeAfter: 1, innerHash: "", sequence: "1", expiry: 1, group: false, amount: "1" } as Parameters<typeof pendingSentRecord>[0];
  ok("a record says whether its link was kept", pendingSentRecord(prepared, { from: "", locked: false, now: 0, stored: false }).hasLink === false && pendingSentRecord(prepared, { from: "", locked: false, now: 0, stored: true }).hasLink === true);

  const leave = source("components", "brand", "DisconnectButton.tsx");
  const iClear = leave.indexOf("await clearKeystore();");
  ok("Leave this device drops the links right after the keystore, before the page is left", iClear > 0 && leave.indexOf("await forgetAllLinks();") > iClear && leave.indexOf("await forgetAllLinks();") < leave.indexOf('window.location.href = "/"'));
  ok("  ...and says so before anything is removed", /will not show the links themselves again, so first copy any you still have to share/.test(leave.replace(/\s+/g, " ")));
  const card = source("components", "brand", "LinkReadyCard.tsx");
  const senders = [source("app", "(app)", "send", "page.tsx"), source("app", "(app)", "group", "page.tsx")];
  ok("both link creators hand the answer to the record and to the card, and the card says it", senders.every((p) => /kept\.stored = await rememberLink\(/.test(p) && /stored: kept\.stored/.test(p) && /onlyHere: !kept\.stored/.test(p) && /onlyHere=\{ready\.onlyHere\}/.test(p)) && /so it shows only here/.test(card));
}

void main().then(
  () => {
    console.log(`\n${failed === 0 ? "PASS" : "FAIL"} CLAIM HOME SELF-TEST ${passed}/${passed + failed}`);
    if (failed > 0) process.exit(1);
  },
  (e) => {
    console.error(e);
    process.exit(1);
  },
);
