/**
 * Who controls the escrow (lib/owner-watch.ts), offline: the owner out of an instance entry, an
 * account's signers and thresholds out of its entry, the one-line form and its strict parser, and
 * the differences between two readings in words. The vectors are the two live escrows' own ledger
 * entries, read with `getLedgerEntries` on 2026-12-11 (testnet ledger 6,201,534, mainnet ledger
 * 65,948,008), so the decoders are held to what the ledger really stores. The last section holds
 * the two pins wrangler.toml declares to the same parser the watchdog reads them with: a pin with
 * a typo would page CRITICAL on the first run after a deploy.
 */
import { Address, Keypair, StrKey, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { wranglerVar, wranglerVars } from "./cli/deployment.js";
import {
  accountLedgerKey,
  controlChanges,
  controlOfAccount,
  describeActing,
  describeControl,
  fewestKeysToAct,
  isAccountEntry,
  isAccountOwner,
  observeOwner,
  ownerOfInstance,
  parseControl,
  type OwnerControl,
} from "./lib/owner-watch.js";

let pass = 0;
let fail = 0;
function check(name: string, ok: boolean, detail = ""): void {
  console.log(`  ${ok ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (ok) pass += 1;
  else fail += 1;
}

/* ------------------------------ the live vectors ------------------------------ */

const TESTNET = {
  escrow: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3",
  owner: "GDASCEEDNNHMJPYPTWXG65NFDSJKSEUIWSEV7EKRIEL67F4XN3HMSSKI",
  instance:
    "AAAABgAAAAAAAAABGCR2r4rhRfj8gpefX+CS6iJgOLS+3cDfTVwNdOLGpt0AAAAUAAAAAQAAABMAAAAA6qcRO07nW4IoyvFhuLWympkyLUq04ptROxkcfb0SieEAAAABAAAABQAAABAAAAABAAAAAQAAAA8AAAAFT3duZXIAAAAAAAASAAAAAAAAAADBIRCDa07Evw+drm91pRySqRKItIlfkVFBF++Xl27OyQAAABAAAAABAAAAAQAAAA8AAAAGUGF1c2VkAAAAAAAAAAAAAAAAABAAAAABAAAAAQAAAA8AAAAOUGVuZGluZ1VwZ3JhZGUAAAAAABAAAAABAAAAAgAAAA8AAAACVjEAAAAAABEAAAABAAAAAwAAAA8AAAAKbm90X2JlZm9yZQAAAAAABQAAAABrJXbHAAAADwAAAAtwcm9wb3NlZF9hdAAAAAAFAAAAAGscPEcAAAAPAAAACXdhc21faGFzaAAAAAAAAA0AAAAgKYKHUeSjH9j2zXw9iOpI5OJvw+Bl6ReeR6RHZVLImwYAAAAQAAAAAQAAAAEAAAAPAAAADVNjaGVtYVZlcnNpb24AAAAAAAADAAAAAQAAABAAAAABAAAAAQAAAA8AAAAFVG9rZW4AAAAAAAASAAAAAVBFzV7Acpp2j9WtAlBYUt9PAo3Ogw5axSIJukhIOy8B",
  account:
    "AAAAAAAAAADBIRCDa07Evw+drm91pRySqRKItIlfkVFBF++Xl27OyQAAABdGYxSDADh5hwAAABkAAAACAAAAAAAAAAAAAAAAAQICAgAAAAIAAAAAMEpEpq7WZAbduUUyr0nu2c8gn83I+2uOQr2IvNFO5JoAAAABAAAAAMUEskGQBwMQKNAW9Kl8bO8gqqmqni96Du6BI64dT4foAAAAAQAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAwAAAAAAXpQYAAAAAGscRls=",
  line: "v1 owner=GDASCEEDNNHMJPYPTWXG65NFDSJKSEUIWSEV7EKRIEL67F4XN3HMSSKI master=1 thresholds=2/2/2 signers=GAYEURFGV3LGIBW5XFCTFL2J53M46IE7ZXEPW24OIK6YRPGRJ3SJUIN2:1,GDCQJMSBSADQGEBI2ALPJKL4NTXSBKVJVKPC66QO52ASHLQ5J6D6QCR4:1",
};
const MAINNET = {
  escrow: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4",
  owner: "GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2",
  instance:
    "AAAABgAAAAAAAAABBdTiGrkJVPeEuL6hG8yYIu6KVIas1UnM8UCxCp2kyIsAAAAUAAAAAQAAABMAAAAAOJQVOLlkryEQpv0vrkwcPeL/ZYXvDaXRpZ3izint7GoAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFT3duZXIAAAAAAAASAAAAAAAAAABOHbQY0Aed3AZLXeo3xrT0PbxcHckNSqEz0X830ZcfEAAAABAAAAABAAAAAQAAAA8AAAANU2NoZW1hVmVyc2lvbgAAAAAAAAMAAAABAAAAEAAAAAEAAAABAAAADwAAAAVUb2tlbgAAAAAAABIAAAABre/OWa7lKWj3YGHUlMJSW3Vln6QpamX0me8p5WR35JY=",
  account:
    "AAAAAAAAAABOHbQY0Aed3AZLXeo3xrT0PbxcHckNSqEz0X830ZcfEAAAAAALAE7yA85maAAAAAkAAAACAAAAAQAAAADEccZDcGLJUGqJNC5TihraQE0vQc8dOiVfQyH3xuDhdQAAAAAAAAAJbG9ic3RyLmNvAAAAAQICAgAAAAIAAAAAj2bdUG9cflnOE7z3KU0XMCO8ZcoUELtmXuvO/ROzDyIAAAABAAAAANGSeunfiDdw2je/wYjsbGCzug3aT/JkYUQI1yQBfLC+AAAAAQAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAgAAAAAAAAAAAAAAAwAAAAAD1+qsAAAAAGqslm4=",
  line: "v1 owner=GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2 master=1 thresholds=2/2/2 signers=GCHWNXKQN5OH4WOOCO6POKKNC4YCHPDFZIKBBO3GL3V457ITWMHSFFUE:1,GDIZE6XJ36EDO4G2G674DCHMNRQLHOQN3JH7EZDBIQENOJABPSYL44EQ:1",
};

/* ------------------------------ entries built here ------------------------------ */

const key = (seed: number): string => Keypair.fromRawEd25519Seed(Buffer.alloc(32, seed)).publicKey();
const OWNER = key(1);
const A = key(2);
const B = key(3);
const C = key(4);
const CONTRACT = StrKey.encodeContract(Buffer.alloc(32, 9));

/** An instance entry whose storage holds the given `[key] -> value` pairs. */
function instanceEntry(storage: Array<[xdr.ScVal, xdr.ScVal]> | null): string {
  return xdr.LedgerEntryData.contractData(
    new xdr.ContractDataEntry({
      ext: new xdr.ExtensionPoint(0),
      contract: Address.fromString(CONTRACT).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
      val: xdr.ScVal.scvContractInstance(
        new xdr.ScContractInstance({
          executable: xdr.ContractExecutable.contractExecutableWasm(Buffer.alloc(32, 5)),
          storage: storage === null ? null : storage.map(([k, v]) => new xdr.ScMapEntry({ key: k, val: v })),
        }),
      ),
    }),
  ).toXDR("base64");
}
const sym = (name: string): xdr.ScVal => xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(name)]);

/** An account entry with the given master weight, thresholds and signers. */
function accountEntry(accountId: string, master: number, levels: [number, number, number], signers: Array<[xdr.SignerKey, number]>): string {
  return xdr.LedgerEntryData.account(
    new xdr.AccountEntry({
      accountId: xdr.PublicKey.publicKeyTypeEd25519(StrKey.decodeEd25519PublicKey(accountId)),
      balance: xdr.Int64.fromString("1000000000"),
      seqNum: xdr.Int64.fromString("42"),
      numSubEntries: signers.length,
      inflationDest: null,
      flags: 0,
      homeDomain: "",
      thresholds: Buffer.from([master, ...levels]),
      signers: signers.map(([k, weight]) => new xdr.Signer({ key: k, weight })),
      ext: new xdr.AccountEntryExt(0),
    }),
  ).toXDR("base64");
}
const ed = (g: string): xdr.SignerKey => xdr.SignerKey.signerKeyTypeEd25519(StrKey.decodeEd25519PublicKey(g));

const account = (over: Partial<Extract<OwnerControl, { kind: "account" }>> = {}): OwnerControl => ({
  kind: "account",
  owner: OWNER,
  master: 1,
  low: 2,
  med: 2,
  high: 2,
  signers: [
    { key: A, weight: 1 },
    { key: B, weight: 1 },
  ],
  ...over,
});

function main(): void {
  console.log("[1] the owner an instance names");
  check("the live testnet instance (five storage entries, a pending upgrade among them) names its owner", ownerOfInstance(TESTNET.instance) === TESTNET.owner, String(ownerOfInstance(TESTNET.instance)));
  check("the live mainnet instance (LumenDrop 0.2.0, three storage entries) names its owner", ownerOfInstance(MAINNET.instance) === MAINNET.owner, String(ownerOfInstance(MAINNET.instance)));
  check("an instance with an Owner key among others", ownerOfInstance(instanceEntry([[sym("Paused"), xdr.ScVal.scvBool(false)], [sym("Owner"), Address.fromString(OWNER).toScVal()], [sym("Token"), Address.fromString(CONTRACT).toScVal()]])) === OWNER);
  check("an owner that is a contract is read the same way", ownerOfInstance(instanceEntry([[sym("Owner"), Address.fromString(CONTRACT).toScVal()]])) === CONTRACT);
  check("storage without an Owner key: null (ownership renounced), not undefined", ownerOfInstance(instanceEntry([[sym("Token"), Address.fromString(CONTRACT).toScVal()]])) === null);
  check("no storage at all: null", ownerOfInstance(instanceEntry(null)) === null);
  check("a PendingOwner key is not the owner", ownerOfInstance(instanceEntry([[sym("PendingOwner"), Address.fromString(A).toScVal()]])) === null);
  check("a bare symbol Owner (not the one-symbol vector) is not the key", ownerOfInstance(instanceEntry([[xdr.ScVal.scvSymbol("Owner"), Address.fromString(A).toScVal()]])) === null);
  check("an Owner key whose value is not an address: undefined (unread), never null", ownerOfInstance(instanceEntry([[sym("Owner"), nativeToScVal(7, { type: "u32" })]])) === undefined);
  check("an account entry is not an instance: undefined", ownerOfInstance(TESTNET.account) === undefined);
  check("text that is not XDR: undefined, never a throw", ownerOfInstance("not xdr") === undefined && ownerOfInstance("") === undefined);

  console.log("[2] what an account entry says about signing for it");
  const liveT = controlOfAccount(TESTNET.owner, TESTNET.account);
  const liveM = controlOfAccount(MAINNET.owner, MAINNET.account);
  check("the live testnet owner: master 1, thresholds 2/2/2, two signers of weight 1", liveT !== null && describeControl(liveT) === TESTNET.line, liveT ? describeControl(liveT) : "null");
  check("the live mainnet owner: master 1, thresholds 2/2/2, two signers of weight 1", liveM !== null && describeControl(liveM) === MAINNET.line, liveM ? describeControl(liveM) : "null");
  check("both are two-of-three: two keys together act as the owner", liveT !== null && liveM !== null && fewestKeysToAct(liveT) === 2 && fewestKeysToAct(liveM) === 2);
  check("the entry of ANOTHER account is refused: null", controlOfAccount(MAINNET.owner, TESTNET.account) === null);
  check("an instance entry is not an account: null", controlOfAccount(TESTNET.owner, TESTNET.instance) === null && controlOfAccount(TESTNET.owner, "junk") === null);
  check("isAccountEntry tells the two kinds apart", isAccountEntry(TESTNET.account) && !isAccountEntry(TESTNET.instance) && !isAccountEntry("junk"));
  check("isAccountOwner: a G address yes, a contract no", isAccountOwner(OWNER) && !isAccountOwner(CONTRACT) && !isAccountOwner("none"));
  const built = controlOfAccount(OWNER, accountEntry(OWNER, 0, [1, 3, 5], [[ed(B), 2], [ed(A), 1]]));
  check("signers come out sorted by key whatever order the entry holds them in", built?.kind === "account" && built.signers.map((s) => s.key).join() === [A, B].sort().join() && built.master === 0 && built.low === 1 && built.med === 3 && built.high === 5, built ? describeControl(built) : "null");
  const odd = controlOfAccount(OWNER, accountEntry(OWNER, 1, [1, 1, 1], [[xdr.SignerKey.signerKeyTypePreAuthTx(Buffer.alloc(32, 7)), 1], [xdr.SignerKey.signerKeyTypeHashX(Buffer.alloc(32, 8)), 3]]));
  check("a pre-authorized transaction and a hash signer keep their own address forms (T..., X...)", odd?.kind === "account" && odd.signers.some((s) => s.key.startsWith("T")) && odd.signers.some((s) => s.key.startsWith("X") && s.weight === 3), odd ? describeControl(odd) : "null");
  const keyBack = accountLedgerKey(OWNER);
  check("the ledger key of an account names that account", keyBack.switch().name === "account" && StrKey.encodeEd25519PublicKey(keyBack.account().accountId().ed25519()) === OWNER);

  console.log("[3] the one-line form and its parser");
  const line = describeControl(account());
  check("an account: version, owner, master, thresholds low/med/high, signers sorted", line === `v1 owner=${OWNER} master=1 thresholds=2/2/2 signers=${[A, B].sort().map((k) => `${k}:1`).join(",")}`, line);
  check("a contract owner", describeControl({ kind: "contract", owner: CONTRACT }) === `v1 owner=${CONTRACT} contract`);
  check("no owner", describeControl({ kind: "none" }) === "v1 owner=none");
  check("an account with no signers writes a dash", describeControl(account({ signers: [] })).endsWith("signers=-"));
  for (const c of [account(), account({ signers: [] }), account({ master: 0, low: 0, med: 255, high: 255 }), { kind: "contract", owner: CONTRACT } as OwnerControl, { kind: "none" } as OwnerControl, odd as OwnerControl]) {
    const text = describeControl(c);
    const back = parseControl(text);
    check(`round trip: ${text.slice(0, 60)}...`, back !== null && describeControl(back) === text);
  }
  check("the live lines parse back to themselves", [TESTNET.line, MAINNET.line].every((l) => { const c = parseControl(l); return c !== null && describeControl(c) === l; }));
  check("surrounding whitespace is forgiven", parseControl(`  ${line}\n`) !== null);
  const bad: Array<[string, string]> = [
    ["an empty pin", ""],
    ["another version", line.replace("v1", "v2")],
    ["a bare address", OWNER],
    ["an owner that is not an address", line.replace(OWNER, "GNOTANADDRESS")],
    ["a missing thresholds field", `v1 owner=${OWNER} master=1 signers=${A}:1`],
    ["two thresholds instead of three", line.replace("thresholds=2/2/2", "thresholds=2/2")],
    ["a weight over one byte", line.replace("master=1", "master=256")],
    ["a negative weight", line.replace("master=1", "master=-1")],
    ["a signer without a weight", `v1 owner=${OWNER} master=1 thresholds=2/2/2 signers=${A}`],
    ["a signer that is not a key", `v1 owner=${OWNER} master=1 thresholds=2/2/2 signers=GABC:1`],
    ["the same signer twice", `v1 owner=${OWNER} master=1 thresholds=2/2/2 signers=${A}:1,${A}:2`],
    ["a contract owner with account fields", `v1 owner=${CONTRACT} master=1 thresholds=2/2/2 signers=-`],
    ["an account owner marked contract", `v1 owner=${OWNER} contract`],
    ["owner=none with more after it", "v1 owner=none master=1"],
    ["a trailing extra field", `${line} extra=1`],
  ];
  for (const [what, text] of bad) check(`refused: ${what}`, parseControl(text) === null, text.slice(0, 70));

  console.log("[4] how many keys act as the owner (a contract call needs the MEDIUM threshold)");
  check("master 1 + two signers of 1, medium 2: two keys", fewestKeysToAct(account()) === 2);
  check("medium 3 with three keys of weight 1: all three", fewestKeysToAct(account({ med: 3 })) === 3);
  check("medium 1: one key alone", fewestKeysToAct(account({ med: 1 })) === 1);
  check("medium 0 is met by any one key that has weight", fewestKeysToAct(account({ med: 0 })) === 1);
  check("one signer of weight 2 reaches medium 2 alone", fewestKeysToAct(account({ signers: [{ key: A, weight: 2 }, { key: B, weight: 1 }] })) === 1);
  check("the master key at weight 0 does not count", fewestKeysToAct(account({ master: 0, med: 2 })) === 2 && fewestKeysToAct(account({ master: 0, med: 3 })) === null);
  check("a medium threshold no set of keys reaches: null (nobody can act)", fewestKeysToAct(account({ med: 4 })) === null);
  check("only Ed25519 keys count toward a contract call: a hash signer of weight 3 does not", fewestKeysToAct(odd as OwnerControl) === 1 && fewestKeysToAct({ ...(odd as Extract<OwnerControl, { kind: "account" }>), master: 0 }) === null);
  check("not an account: null", fewestKeysToAct({ kind: "contract", owner: CONTRACT }) === null && fewestKeysToAct({ kind: "none" }) === null);

  console.log("[5] what changed, in words");
  check("the same state: nothing", controlChanges(account(), account()).length === 0);
  check("the same state with its signers listed in another order: nothing", controlChanges(account(), account({ signers: [{ key: B, weight: 1 }, { key: A, weight: 1 }] })).length === 0);
  const added = controlChanges(account(), account({ signers: [{ key: A, weight: 1 }, { key: B, weight: 1 }, { key: C, weight: 1 }] }));
  check("a signer added", added.length === 1 && added[0] === `signer ${C} was ADDED with weight 1`, added.join(" | "));
  const takeover = controlChanges(account(), account({ signers: [{ key: A, weight: 1 }, { key: B, weight: 1 }, { key: C, weight: 2 }] }));
  check("a signer added with enough weight to act alone: the last line says ONE key alone", takeover.length === 2 && /ADDED with weight 2/.test(takeover[0]!) && /took 2 keys together and now takes ONE key alone/.test(takeover[1]!), takeover.join(" | "));
  const removed = controlChanges(account(), account({ signers: [{ key: A, weight: 1 }] }));
  check("a signer removed", removed.some((c) => c === `signer ${B} (weight 1) was REMOVED`), removed.join(" | "));
  const reweighed = controlChanges(account(), account({ signers: [{ key: A, weight: 3 }, { key: B, weight: 1 }] }));
  check("a weight raised", reweighed.some((c) => c === `signer ${A} went from weight 1 to 3`) && reweighed.some((c) => /now takes ONE key alone/.test(c)), reweighed.join(" | "));
  const lowered = controlChanges(account(), account({ med: 1 }));
  check("the medium threshold lowered: named as what a call on the escrow must meet", lowered.some((c) => c === "the medium threshold, which a call on the escrow must meet, went from 2 to 1") && lowered.some((c) => /took 2 keys together and now takes ONE key alone/.test(c)), lowered.join(" | "));
  const high = controlChanges(account(), account({ high: 1 }));
  check("the high threshold lowered: named as what changing the signers must meet, and no change in who acts", high.length === 1 && high[0] === "the high threshold, which changing the signers must meet, went from 2 to 1", high.join(" | "));
  check("the low threshold and the master weight are reported too", controlChanges(account(), account({ low: 0 })).join() === "the low threshold went from 2 to 0" && controlChanges(account(), account({ master: 2 })).some((c) => c === "the master key's weight went from 1 to 2"));
  const lockedOut = controlChanges(account(), account({ med: 9 }));
  check("a threshold nobody reaches: now takes no set of its keys", lockedOut.some((c) => /now takes no set of its keys/.test(c)), lockedOut.join(" | "));
  const moved = controlChanges(account(), account({ owner: C }));
  check("another owner: one line, the change of owner, and nothing about signers", moved.length === 1 && moved[0] === `the escrow's owner is now ${C}, expected ${OWNER}`, moved.join(" | "));
  const renounced = controlChanges(account(), { kind: "none" });
  check("ownership renounced: said in words, with what it means", renounced.length === 1 && /has NO owner any more \(it was G[A-Z2-7]{55}\): ownership was renounced/.test(renounced[0]!), renounced.join(" | "));
  check("an owner where none was expected", controlChanges({ kind: "none" }, account())[0] === `the escrow has an owner again, ${OWNER}, where none was expected`);
  check("an account owner replaced by a contract", controlChanges(account(), { kind: "contract", owner: CONTRACT })[0] === `the escrow's owner is now ${CONTRACT}, expected ${OWNER}`);
  check("no em-dash in any line", ![...added, ...takeover, ...removed, ...lowered, ...moved, ...renounced].some((c) => c.includes("—")));

  console.log("[6] one reading of the ledger, as the watchdog and the owner-pin tool both take it");
  for (const [name, live] of [
    ["testnet", TESTNET],
    ["mainnet", MAINNET],
  ] as const) {
    const seen = observeOwner(ownerOfInstance(live.instance), live.account);
    check(`the live ${name} escrow: read, and its line is the one recorded`, seen.state === "read" && describeControl(seen.control) === live.line, JSON.stringify(seen).slice(0, 120));
    check(`the live ${name} owner: two keys together act`, seen.state === "read" && describeActing(seen.control) === "2 keys together act as the owner");
    const noAccount = observeOwner(ownerOfInstance(live.instance), undefined);
    check(`the live ${name} owner with no account entry answered: account-missing, naming the owner`, noAccount.state === "account-missing" && noAccount.owner === live.owner);
  }
  {
    const crossed = observeOwner(TESTNET.owner, MAINNET.account);
    check("another account's entry answered for the owner: account-unread, never that account's signers", crossed.state === "account-unread" && crossed.owner === TESTNET.owner);
    check("an instance entry answered where the account should be: account-unread", observeOwner(TESTNET.owner, TESTNET.instance).state === "account-unread");
    check("an owner that could not be read from the instance: owner-unread, whatever else was fetched", observeOwner(undefined, TESTNET.account).state === "owner-unread" && observeOwner(undefined, undefined).state === "owner-unread");
    const none = observeOwner(null, undefined);
    check("no owner: read as none, and no account entry is needed", none.state === "read" && none.control.kind === "none" && describeControl(none.control) === "v1 owner=none");
    const contract = observeOwner(CONTRACT, undefined);
    check("a contract owner: read as a contract, and no account entry is needed", contract.state === "read" && contract.control.kind === "contract" && describeControl(contract.control) === `v1 owner=${CONTRACT} contract`);
    check("a contract owner is not confused by an account entry handed along", observeOwner(CONTRACT, TESTNET.account).state === "read");
    check("in words: one key alone", describeActing(account({ med: 1 })) === "ONE key alone can act as the owner");
    check("in words: nobody", describeActing(account({ med: 9 })) === "no set of its keys reaches the medium threshold, so nobody can act as the owner");
    check("in words: a contract's rules are not read here", describeActing({ kind: "contract", owner: CONTRACT }) === "the owner is a contract, whose own rules this check does not read");
    check("in words: a renounced escrow", describeActing({ kind: "none" }) === "nothing can pause or upgrade this escrow");
  }

  console.log("[7] the pins wrangler.toml declares");
  {
    const toml = [
      "[vars]",
      'LUMENDROP_CONTRACT = "CTESTNET"',
      '# LUMENDROP_OWNER_PIN = "commented out"',
      'LUMENDROP_OWNER_PIN = "v1 owner=none"',
      "",
      "[env.mainnet]",
      'name = "x"',
      "[env.mainnet.vars]",
      'LUMENDROP_CONTRACT = "CMAINNET"',
      'OTHER_LUMENDROP_OWNER_PIN = "not this one"',
      "",
    ].join("\n");
    check("a testnet var is read from the top-level block", wranglerVar("testnet", "LUMENDROP_CONTRACT", toml) === "CTESTNET" && wranglerVar("testnet", "LUMENDROP_OWNER_PIN", toml) === "v1 owner=none");
    check("a mainnet var is read from its own block, and never inherited from testnet", wranglerVar("mainnet", "LUMENDROP_CONTRACT", toml) === "CMAINNET" && wranglerVar("mainnet", "LUMENDROP_OWNER_PIN", toml) === undefined);
    check(
      "and all of a block's vars at once (watchdog-preflight): nothing of the other network's, nothing of a later table",
      JSON.stringify(wranglerVars("testnet", toml)) === JSON.stringify({ LUMENDROP_CONTRACT: "CTESTNET", LUMENDROP_OWNER_PIN: "v1 owner=none" }) &&
        JSON.stringify(wranglerVars("mainnet", toml)) === JSON.stringify({ LUMENDROP_CONTRACT: "CMAINNET", OTHER_LUMENDROP_OWNER_PIN: "not this one" }),
      JSON.stringify([wranglerVars("testnet", toml), wranglerVars("mainnet", toml)]),
    );
    check("a commented line and a longer name that ends the same are not the var", wranglerVar("testnet", "LUMENDROP_OWNER_PIN", toml.replace('LUMENDROP_OWNER_PIN = "v1 owner=none"\n', "")) === undefined);
    check("a name the file does not have: undefined", wranglerVar("testnet", "NOPE", toml) === undefined);

    for (const [name, live] of [
      ["testnet", TESTNET],
      ["mainnet", MAINNET],
    ] as const) {
      const contract = wranglerVar(name, "LUMENDROP_CONTRACT");
      const pin = wranglerVar(name, "LUMENDROP_OWNER_PIN");
      check(`the ${name} Worker names the escrow these vectors were read from`, contract === live.escrow, String(contract));
      check(`the ${name} Worker declares an owner pin`, typeof pin === "string" && pin.length > 0);
      const parsed = pin ? parseControl(pin) : null;
      check(`the ${name} pin parses with the parser the watchdog uses`, parsed !== null, String(pin).slice(0, 80));
      check(`the ${name} pin is written exactly as the tool prints it (no reordering, no stray space)`, parsed !== null && describeControl(parsed) === pin);
      check(`the ${name} pin names an account owner that needs more than one key`, parsed?.kind === "account" && (fewestKeysToAct(parsed) ?? 0) >= 2, parsed ? describeActing(parsed) : "");
    }
    check("the two networks do not share an owner or a pin", wranglerVar("testnet", "LUMENDROP_OWNER_PIN") !== wranglerVar("mainnet", "LUMENDROP_OWNER_PIN"));
  }

  console.log(fail === 0 ? `\n OWNER WATCH TESTS PASS (${pass}/${pass})` : `\n OWNER WATCH TESTS: ${fail} FAILED (${pass} passed)`);
  if (fail > 0) process.exit(1);
}

main();
