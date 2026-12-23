/**
 * /safety self-test: every rule the public risk page and its Atom feed use to turn a raw answer
 * into what they say (lib/safety/parse.ts, ledger.ts, events.ts, feed.ts, json.ts). The page shows no
 * number it did not read, so these rules are what stands between a malformed or missing answer and
 * a page that states something false about other people's money.
 *
 *   [a] the sponsor's /health, in the two shapes the live Workers send today (mainnet's older build
 *       has no `returns`), and garbage
 *   [b] the owner account: who must sign, in words; the issuer's freeze and clawback flags
 *   [c] contract views: a missing function is "this version cannot", never "could not ask"
 *   [d] ledger keys and entries, against keys and entries the live RPCs returned on 2026-12-11
 *   [e] amounts, ledgers and time
 *   [f] the wasm's own metadata (SEP-46/55): version and source repository
 *   [g] GitHub build attestations, read but never trusted when they do not match
 *   [h] governance events, from the seven the testnet escrow emitted on 2026-12-11
 *   [i] the getEvents scan: complete, partial, and the failures that must not read as "nothing happened"
 *   [j] the Atom feed: escaping, folding a proposal with the event that made it, ids, order
 *   [k] the last canary, from the escrow's own deposit and claim events: passed, failed, under way,
 *       somebody else's link, and a scan that stopped short
 *   [l] /safety/data.json: the page's own reads as JSON, untouched, with a failed read's reason kept,
 *       an unread network listed, and no endpoint beyond its host
 *   [m] the landing, the guides, how it works, the terms and the extension's store text, held to what
 *       this page says about who can change the escrow (P1-6, P1-44, P1-72 in the remediation log)
 *   [n] the copy a visitor is handed: when it is too old to stand as the present, and how the page
 *       asks for a newer one (PK-87)
 *
 * The fixtures in [a], [d], [h] and [k] are copies of real answers (captured 2026-12-11), not invented
 * values. RUN: pnpm --filter @lumenia/web test:safety   (offline, no keys, no network)
 */
import { readFileSync } from "node:fs";
import { Address, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import {
  ANSWER_MAX_AGE_S,
  HISTORY_MAX_AGE_S,
  answeredAt,
  bundleUrlOf,
  checkAttestation,
  contractMeta,
  customSections,
  dayWords,
  firstAttestation,
  fullness,
  groupDecimal,
  isoSeconds,
  issuerPowers,
  knownUpgradeDelay,
  ledgerClock,
  ledgerTime,
  metaValue,
  momentWords,
  moneyWords,
  ownerRules,
  parseHealth,
  parseLimits,
  parseOwner,
  parsePaused,
  parsePendingLimits,
  parsePendingUpgrade,
  signaturesWords,
  signerWords,
  sourceRepo,
  spanWords,
  tooOld,
  unitsToDecimal,
  viewErrorKind,
} from "./parse";
import { codeKey, entriesByKey, instanceKey, readBalance, readCode, readInstance, sacBalanceKey } from "./ledger";
import {
  GOVERNANCE_NAMES,
  cursorLedger,
  decodeGovernanceEvent,
  eventWords,
  governanceFilters,
  scanGovernance,
  type GovernanceEvent,
  type RpcCaller,
} from "./events";
import { atomFeed, escapeXml, networkEntries, sortEntries, type FeedNetwork } from "./feed";
import { CANARY_GRACE_S, CANARY_LATE_S, CANARY_WINDOW_LEDGERS, decodeLinkEvent, lastCanaryRun, linkEventFilters, scanCanary } from "./canary";
import { ASK_AFTER_MS, COPY_OLD_S, DATA_PATH, FEED_PATH, afterAsking, copyIsOld, readAtOf } from "./copy-age";
import { SAFETY_JSON_ABOUT, SAFETY_JSON_SCHEMA, SAFETY_JSON_UNREAD, hostOf, jsonSafe, safetyJson } from "./json";
// Types only: read.ts itself needs Next's cache and the network, and this suite has neither.
import type { NetworkSafety, SafetyNet } from "./read";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (cond) passed++;
  else failed++;
}
function throws(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch {
    return true;
  }
}
async function rejects(p: Promise<unknown>): Promise<boolean> {
  try {
    await p;
    return false;
  } catch {
    return true;
  }
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
/** Printable ASCII and newlines only: no em-dash, no curly quote, nothing the page's copy rules forbid. */
const plainAscii = (s: string) => /^[\x20-\x7E\n]*$/.test(s);

/* ------------------------------------ fixtures (live, 2026-12-11) ------------------------------------ */

const TESTNET_ESCROW = "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3";
const MAINNET_ESCROW = "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4";
const TESTNET_USDC_SAC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const MAINNET_USDC_SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const TESTNET_WASM = "eaa7113b4ee75b8228caf161b8b5b29a99322d4ab4e29b513b191c7dbd1289e1";
const MAINNET_WASM = "38941538b964af2110a6fd2fae4c1c3de2ff6585ef0da5d1a59de2ce29edec6a";
const PROPOSED_WASM = "29828751e4a31fd8f6cd7c3d88ea48e4e26fc3e065e9179e47a4476552c89b06";

/** The keys exactly as the RPCs echoed them back with each entry. */
const RPC_KEYS = {
  testnetInstance: "AAAABgAAAAEYJHaviuFF+PyCl59f4JLqImA4tL7dwN9NXA104sam3QAAABQAAAAB",
  mainnetInstance: "AAAABgAAAAEF1OIauQlU94S4vqEbzJgi7opUhqzVSczxQLEKnaTIiwAAABQAAAAB",
  testnetBalance:
    "AAAABgAAAAFQRc1ewHKado/VrQJQWFLfTwKNzoMOWsUiCbpISDsvAQAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAARgkdq+K4UX4/IKXn1/gkuoiYDi0vt3A301cDXTixqbdAAAAAQ==",
  mainnetBalance:
    "AAAABgAAAAGt785ZruUpaPdgYdSUwlJbdWWfpClqZfSZ7ynlZHfklgAAABAAAAABAAAAAgAAAA8AAAAHQmFsYW5jZQAAAAASAAAAAQXU4hq5CVT3hLi+oRvMmCLuilSGrNVJzPFAsQqdpMiLAAAAAQ==",
  testnetCode: "AAAAB+qnETtO51uCKMrxYbi1spqZMi1KtOKbUTsZHH29Eonh",
  mainnetCode: "AAAABziUFTi5ZK8hEKb9L65MHD3i/2WF7w2l0aWd4s4p7exq",
};
const TESTNET_INSTANCE_XDR =
  "AAAABgAAAAAAAAABGCR2r4rhRfj8gpefX+CS6iJgOLS+3cDfTVwNdOLGpt0AAAAUAAAAAQAAABMAAAAA6qcRO07nW4IoyvFhuLWympkyLUq04ptROxkcfb0SieEAAAABAAAABQAAABAAAAABAAAAAQAAAA8AAAAFT3duZXIAAAAAAAASAAAAAAAAAADBIRCDa07Evw+drm91pRySqRKItIlfkVFBF++Xl27OyQAAABAAAAABAAAAAQAAAA8AAAAGUGF1c2VkAAAAAAAAAAAAAAAAABAAAAABAAAAAQAAAA8AAAAOUGVuZGluZ1VwZ3JhZGUAAAAAABAAAAABAAAAAgAAAA8AAAACVjEAAAAAABEAAAABAAAAAwAAAA8AAAAKbm90X2JlZm9yZQAAAAAABQAAAABrJXbHAAAADwAAAAtwcm9wb3NlZF9hdAAAAAAFAAAAAGscPEcAAAAPAAAACXdhc21faGFzaAAAAAAAAA0AAAAgKYKHUeSjH9j2zXw9iOpI5OJvw+Bl6ReeR6RHZVLImwYAAAAQAAAAAQAAAAEAAAAPAAAADVNjaGVtYVZlcnNpb24AAAAAAAADAAAAAQAAABAAAAABAAAAAQAAAA8AAAAFVG9rZW4AAAAAAAASAAAAAVBFzV7Acpp2j9WtAlBYUt9PAo3Ogw5axSIJukhIOy8B";
const MAINNET_INSTANCE_XDR =
  "AAAABgAAAAAAAAABBdTiGrkJVPeEuL6hG8yYIu6KVIas1UnM8UCxCp2kyIsAAAAUAAAAAQAAABMAAAAAOJQVOLlkryEQpv0vrkwcPeL/ZYXvDaXRpZ3izint7GoAAAABAAAAAwAAABAAAAABAAAAAQAAAA8AAAAFT3duZXIAAAAAAAASAAAAAAAAAABOHbQY0Aed3AZLXeo3xrT0PbxcHckNSqEz0X830ZcfEAAAABAAAAABAAAAAQAAAA8AAAANU2NoZW1hVmVyc2lvbgAAAAAAAAMAAAABAAAAEAAAAAEAAAABAAAADwAAAAVUb2tlbgAAAAAAABIAAAABre/OWa7lKWj3YGHUlMJSW3Vln6QpamX0me8p5WR35JY=";
const TESTNET_BALANCE_XDR =
  "AAAABgAAAAAAAAABUEXNXsBymnaP1a0CUFhS308Cjc6DDlrFIgm6SEg7LwEAAAAQAAAAAQAAAAIAAAAPAAAAB0JhbGFuY2UAAAAAEgAAAAEYJHaviuFF+PyCl59f4JLqImA4tL7dwN9NXA104sam3QAAAAEAAAARAAAAAQAAAAMAAAAPAAAABmFtb3VudAAAAAAACgAAAAAAAAAAAAAAAAdU1MAAAAAPAAAACmF1dGhvcml6ZWQAAAAAAAAAAAABAAAADwAAAAhjbGF3YmFjawAAAAAAAAAA";
const MAINNET_BALANCE_XDR =
  "AAAABgAAAAAAAAABre/OWa7lKWj3YGHUlMJSW3Vln6QpamX0me8p5WR35JYAAAAQAAAAAQAAAAIAAAAPAAAAB0JhbGFuY2UAAAAAEgAAAAEF1OIauQlU94S4vqEbzJgi7opUhqzVSczxQLEKnaTIiwAAAAEAAAARAAAAAQAAAAMAAAAPAAAABmFtb3VudAAAAAAACgAAAAAAAAAAAAAAAADk4cAAAAAPAAAACmF1dGhvcml6ZWQAAAAAAAAAAAABAAAADwAAAAhjbGF3YmFjawAAAAAAAAAA";

const MAINNET_HEALTH = {
  ok: true,
  service: "lumenia-sponsor",
  network: "mainnet",
  version: { id: "dd9408b4-685c-43fe-b3bf-0bae3ad064a3", tag: "c961c69", timestamp: "2026-10-10T13:16:32.553982Z" },
  sponsorPublicKey: "GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2",
  account: "GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2",
  accountSource: "SPONSOR_ACCOUNT_ID",
  signer: { kind: "env", publicKey: "GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2", available: true },
  pilotMode: true,
  usdcCode: "USDC",
  usdcIssuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
  contract: MAINNET_ESCROW,
  halt: { halted: false, source: null, reason: null },
  watchdog: { lastRun: "2026-12-11T19:30:16.925Z", ageSeconds: 615, lastFullRun: "2026-12-11T19:30:16.925Z", fullAgeSeconds: 615 },
  alerting: { configured: true, missing: [] },
  fees: { day: "2026-12-11", spentXlm: "0", grossXlm: "0", maxXlm: "15", used: 0 },
  counters: { day: "2026-12-11", maxDayUsdc: "50", maxDayAccounts: 60, escrowUsdc: "0", accounts: 0, maxDaySourceAccounts: 8 },
};
const TESTNET_HEALTH = {
  ok: true,
  service: "lumenia-sponsor",
  network: "testnet",
  version: { id: "e9990d9f-5110-4044-8281-2928cdb57254", tag: null, timestamp: "2026-12-11T18:43:52.6788Z" },
  sponsorPublicKey: "GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL",
  account: "GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL",
  signer: { kind: "env", publicKey: "GDQFGINJ4PMEX4GN53OHFFO657P5APN5BYEEDKRTNYC74FXUBCQTXDLL", available: true },
  pilotMode: false,
  contract: TESTNET_ESCROW,
  halt: { halted: false, source: null, reason: null },
  watchdog: { lastRun: "2026-12-11T19:30:21.419Z", ageSeconds: 611, lastFullRun: "2026-12-11T19:30:21.419Z", fullAgeSeconds: 611 },
  alerting: { configured: true, missing: [] },
  fees: { day: "2026-12-11", spentXlm: "0.0200293", grossXlm: "1.2264368", maxXlm: "2000", used: 0 },
  counters: { day: "2026-12-11", maxDropUsdc: "100", maxDaySenderUsdc: "1000", maxDayUsdc: "1000", maxDayAccounts: 600, escrowUsdc: "0.4", accounts: 11, maxDaySourceAccounts: 120 },
  returns: {
    waiting: 1,
    due: 0,
    parked: 0,
    lastSweep: { at: "2026-12-11T19:33:28.966Z", looked: 0, returned: 0, unconfirmed: 0, settled: 0, waiting: 0, parked: 0 },
    maxDayReturns: 500,
  },
};
const MAINNET_OWNER_ACCOUNT = {
  thresholds: { low_threshold: 2, med_threshold: 2, high_threshold: 2 },
  signers: [
    { weight: 1, key: "GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2", type: "ed25519_public_key" },
    { weight: 1, key: "GCHWNXKQN5OH4WOOCO6POKKNC4YCHPDFZIKBBO3GL3V457ITWMHSFFUE", type: "ed25519_public_key" },
    { weight: 1, key: "GDIZE6XJ36EDO4G2G674DCHMNRQLHOQN3JH7EZDBIQENOJABPSYL44EQ", type: "ed25519_public_key" },
  ],
};
const CIRCLE_ISSUER = { flags: { auth_required: false, auth_revocable: true, auth_immutable: false, auth_clawback_enabled: false }, home_domain: "circle.com" };
const TESTNET_RPC_HEALTH = {
  status: "healthy",
  latestLedger: 6198873,
  latestLedgerCloseTime: "1797018016",
  oldestLedger: 6077914,
  oldestLedgerCloseTime: "1796413217",
  ledgerRetentionWindow: 120960,
};
/** The seven governance events the testnet escrow emitted on 2026-12-11, as getEvents returned them. */
const TESTNET_EVENTS = [
  { id: "0026618270270386176-0000000000", ledger: 6197549, ledgerClosedAt: "2026-12-11T17:49:56Z", txHash: "f796bc2239e089bc70d603eb3a8b4f3a04cf00e06f22e4dce2881c94de2cc4e4", topic: ["AAAADwAAAAZwYXVzZWQAAA=="], value: "AAAAEQAAAAEAAAAA" },
  { id: "0026618274565369856-0000000000", ledger: 6197550, ledgerClosedAt: "2026-12-11T17:50:01Z", txHash: "cb93f83e4a1f70ad5a4ab8f36937760d727e55d982f943b4612f590287487114", topic: ["AAAADwAAAAh1bnBhdXNlZA=="], value: "AAAAEQAAAAEAAAAA" },
  { id: "0026618287450263552-0000000000", ledger: 6197553, ledgerClosedAt: "2026-12-11T17:50:16Z", txHash: "b3e4d6dbc2858c3ddb67108480fea40f6d4fdccf5670fa3771c3c32ed5c399e6", topic: ["AAAADwAAABB1cGdyYWRlX3Byb3Bvc2Vk", "AAAADQAAACAE0E5n0eDU+8x6PfK4+Ye+5OxDW4F2cF0tDZ8//gxneQ=="], value: "AAAAEQAAAAEAAAABAAAADwAAAApub3RfYmVmb3JlAAAAAAAFAAAAAGslclg=" },
  { id: "0026619253817950208-0000000000", ledger: 6197778, ledgerClosedAt: "2026-12-11T18:09:01Z", txHash: "6e9757269acdcb9339c79b47522e9fc801aa8c3f1cb2a3694c169e538ce39f3a", topic: ["AAAADwAAABF1cGdyYWRlX2NhbmNlbGxlZAAAAA==", "AAAADQAAACAE0E5n0eDU+8x6PfK4+Ye+5OxDW4F2cF0tDZ8//gxneQ=="], value: "AAAAEQAAAAEAAAAA" },
  { id: "0026619262407905280-0000000000", ledger: 6197780, ledgerClosedAt: "2026-12-11T18:09:11Z", txHash: "d1cf18837a5747527fc6bb1261086891d7f162242e078cc163cf7b059a20cb20", topic: ["AAAADwAAABB1cGdyYWRlX3Byb3Bvc2Vk", "AAAADQAAACApgodR5KMf2PbNfD2I6kjk4m/D4GXpF55HpEdlUsibBg=="], value: "AAAAEQAAAAEAAAABAAAADwAAAApub3RfYmVmb3JlAAAAAAAFAAAAAGsldsc=" },
  { id: "0026621470021083136-0000000000", ledger: 6198294, ledgerClosedAt: "2026-12-11T18:52:01Z", txHash: "a0524e76933c0a76e4189b32f449a68faaa2f227d6affc5b19859875aa9133a4", topic: ["AAAADwAAAAZwYXVzZWQAAA=="], value: "AAAAEQAAAAEAAAAA" },
  { id: "0026621478611017728-0000000000", ledger: 6198296, ledgerClosedAt: "2026-12-11T18:52:11Z", txHash: "c57ae826f9de1556a86a23e1bd9f98926cbf649bcb10cdbe9f00ce3ad698509a", topic: ["AAAADwAAAAh1bnBhdXNlZA=="], value: "AAAAEQAAAAEAAAAA" },
];
const NOT_BEFORE = 1797617351; // 2026-12-18 18:09:11 UTC, the live 0.4.0 proposal
const PROPOSED_AT = 1797012551;

console.log("============================================================");
console.log(" SELF-TEST - /safety (what the public risk page and its feed may say)");
console.log("============================================================\n");

/* ------------------------------------ [a] ------------------------------------ */
console.log("[a] the sponsor's /health");
const mh = parseHealth(MAINNET_HEALTH);
ok("the mainnet shape reads: env signer, pilot mode, not halted", mh?.signer?.kind === "env" && mh.pilotMode === true && mh.halt?.halted === false);
ok("...its build is named (tag and deploy time, normalized)", mh?.version?.tag === "c961c69" && mh.version.timestamp === "2026-10-10T13:16:32.553Z");
ok("...today's caps and usage keep their exact strings", same(mh?.counters, { day: "2026-12-11", maxDropUsdc: null, maxDaySenderUsdc: null, maxDayUsdc: "50", escrowUsdc: "0", accounts: 0, maxDayAccounts: 60, maxDaySourceAccounts: 8 }));
ok("...and the field its older build does not send is null, never a zero", mh?.returns === null);
const th = parseHealth(TESTNET_HEALTH);
const CANARY_A = "GC5ISZLTYZWWVJVBAIWF6NOQRRDS3HC3X2DGK27AATLSZUGCLBSVGSXY";
const CANARY_B = "GBBZDBSMCVCQ5JHDVBKA4JEL47OAO554AYS47SB4HKM5RPWHETF452AP";
ok("a build that does not name canary accounts: null, not an empty list", mh !== null && mh.canary === null && th !== null && th.canary === null);
ok(
  "the canary's accounts: G addresses only, each once",
  same(parseHealth({ canary: { accounts: [CANARY_A, CANARY_B, CANARY_A, "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3", "G123", 7, null] } })?.canary?.accounts, [CANARY_A, CANARY_B]),
);
ok("...a canary block without a list names nobody", same(parseHealth({ canary: {} })?.canary?.accounts, []) && same(parseHealth({ canary: { accounts: "x" } })?.canary?.accounts, []));
ok("the testnet shape reads its returns and last sweep", th?.returns?.waiting === 1 && th.returns.maxDayReturns === 500 && th.returns.lastSweep?.at === "2026-12-11T19:33:28.966Z");
ok("the cap for one link and for one sender's day are read where the build reports them", th?.counters?.maxDropUsdc === "100" && th.counters.maxDaySenderUsdc === "1000");
ok("...a null version tag stays null", th?.version?.tag === null && th.version.id === "e9990d9f-5110-4044-8281-2928cdb57254");
ok("...seven-decimal fee amounts survive as written", th?.fees?.spentXlm === "0.0200293" && th.fees.grossXlm === "1.2264368");
ok("the watchdog stamps are read as instants", mh?.watchdog?.lastRun === "2026-12-11T19:30:16.925Z" && th?.watchdog?.lastFullRun === "2026-12-11T19:30:21.419Z");
ok("not an object at all: null (the page says it could not be read)", parseHealth(null) === null && parseHealth([1]) === null && parseHealth("ok") === null);
const junk = parseHealth({
  signer: { kind: 7, publicKey: "not-a-key" },
  counters: { accounts: -1, maxDayAccounts: 1.5, maxDropUsdc: 5, maxDaySenderUsdc: "-25", maxDayUsdc: "1e5", escrowUsdc: "12.123456789" },
  watchdog: { lastRun: "yesterday" },
  account: "GBAD",
});
ok("malformed fields become null one by one, the rest of the report still reads", junk !== null && junk.signer?.kind === null && junk.signer.publicKey === null && junk.account === null);
ok("...negative or fractional counts and non-decimal amounts are refused", junk?.counters?.accounts === null && junk.counters.maxDayAccounts === null && junk.counters.maxDayUsdc === null && junk.counters.escrowUsdc === null && junk.counters.maxDropUsdc === null && junk.counters.maxDaySenderUsdc === null);
ok("...an unreadable timestamp is not a timestamp", junk?.watchdog?.lastRun === null);
ok("signer words: env names the hosting secret, kms the key service", signerWords("env").includes("Cloudflare") && signerWords("kms").includes("AWS Key Management Service"));
ok("...an unknown kind is quoted, a missing one is said to be missing", signerWords("hsm").includes('"hsm"') && signerWords(null).includes("did not describe"));

/* ------------------------------------ [b] ------------------------------------ */
console.log("\n[b] the owner account and the issuer");
const mainOwner = ownerRules(MAINNET_OWNER_ACCOUNT);
ok("the live mainnet owner: 3 keys of weight 1, medium threshold 2 -> any 2 of 3", mainOwner?.needed === 2 && mainOwner.equalWeights && signaturesWords(mainOwner) === "Any 2 of 3 keys");
const single = ownerRules({ thresholds: { low_threshold: 0, med_threshold: 0, high_threshold: 0 }, signers: [{ key: "GA", weight: 1, type: "ed25519_public_key" }] });
ok("a plain account (thresholds 0) still takes one signature: 'One key'", single?.needed === 1 && signaturesWords(single) === "One key");
const all3 = ownerRules({ thresholds: { low_threshold: 3, med_threshold: 3, high_threshold: 3 }, signers: [1, 1, 1].map((w, i) => ({ key: `K${i}`, weight: w })) });
ok("medium 3 over three weight-1 keys: 'All 3 keys'", all3 !== null && signaturesWords(all3) === "All 3 keys");
const heavy = ownerRules({ thresholds: { low_threshold: 1, med_threshold: 2, high_threshold: 3 }, signers: [{ key: "A", weight: 1 }, { key: "B", weight: 2 }, { key: "C", weight: 1 }] });
ok("unequal weights: the heavy key alone reaches medium, so one key is enough", heavy?.needed === 1 && !heavy.equalWeights && heavy.signers[0]!.key === "B");
const locked = ownerRules({ thresholds: { low_threshold: 5, med_threshold: 5, high_threshold: 5 }, signers: [{ key: "A", weight: 1 }, { key: "B", weight: 1 }] });
ok("keys that cannot reach the threshold: nobody can sign", locked?.needed === null && signaturesWords(locked) === "No combination of its 2 keys");
const zeroed = ownerRules({ thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 }, signers: [{ key: "A", weight: 0 }, { key: "B", weight: 1 }] });
ok("a weight-0 signer does not count", zeroed?.signers.length === 1 && zeroed.signers[0]!.key === "B");
ok("a record without thresholds or signers is unreadable, never guessed", ownerRules({}) === null && ownerRules({ thresholds: {}, signers: [] }) === null && ownerRules({ thresholds: { low_threshold: 1, med_threshold: 1, high_threshold: 1 }, signers: [{ key: "A", weight: -1 }] }) === null);
ok("Circle's live flags: can freeze (auth_revocable), cannot claw back", same(issuerPowers(CIRCLE_ISSUER), { canFreeze: true, canClawBack: false }));
ok("...missing flags are unreadable", issuerPowers({}) === null && issuerPowers({ flags: { auth_revocable: true } }) === null);

/* ------------------------------------ [c] ------------------------------------ */
console.log("\n[c] contract views");
ok(
  "the VM's missing-function error means this version has no such view",
  viewErrorKind("HostError: Error(WasmVm, MissingValue)\n\nEvent log (newest first):\n   0: [Diagnostic Event] ... trying to invoke non-existent contract function") === "absent",
);
ok("any other failure is a failure to ask", viewErrorKind("HostError: Error(Contract, #3)") === "error" && viewErrorKind("timeout") === "error");
const hashBytes = Buffer.from(PROPOSED_WASM, "hex");
const pending = parsePendingUpgrade({ wasm_hash: hashBytes, not_before: BigInt(NOT_BEFORE), proposed_at: BigInt(PROPOSED_AT) });
ok("pending_upgrade: the live proposal reads (hash, not before, proposed at)", same(pending, { wasmHash: PROPOSED_WASM, notBefore: NOT_BEFORE, proposedAt: PROPOSED_AT }));
ok("...None is a definite 'nothing pending'", parsePendingUpgrade(null) === null && parsePendingUpgrade(undefined) === null);
ok("...a shape it does not know throws (the page then says it could not read it)", throws(() => parsePendingUpgrade({ wasm_hash: "29", not_before: 1n })) && throws(() => parsePendingUpgrade({ wasm_hash: hashBytes.subarray(0, 31), not_before: 1n, proposed_at: 1n })));
ok("...a not_before past the year 9999 is refused", throws(() => parsePendingUpgrade({ wasm_hash: hashBytes, not_before: 10n ** 15n, proposed_at: 1n })));
ok("limits: per link and total in stroops, as strings", same(parseLimits({ per_link: 50_000_000n, total: 500_000_000n }), { perLink: "50000000", total: "500000000" }));
ok("...None means none set; a negative or missing limit throws", parseLimits(null) === null && throws(() => parseLimits({ per_link: -1n, total: 1n })) && throws(() => parseLimits({ total: 1n })));
ok("pending_limits carries its window", same(parsePendingLimits({ per_link: 1n, total: 2n, not_before: 10n, proposed_at: 5n }), { perLink: "1", total: "2", notBefore: 10, proposedAt: 5 }));
ok("...and refuses a proposal without one", throws(() => parsePendingLimits({ per_link: 1n, total: 2n })));
ok("get_owner: an account, a contract, or None (renounced)", parseOwner(MAINNET_OWNER_ACCOUNT.signers[0]!.key) === "GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2" && parseOwner(MAINNET_ESCROW) === MAINNET_ESCROW && parseOwner(null) === null);
ok("...anything else throws", throws(() => parseOwner("owner")) && throws(() => parseOwner(42)));
ok("paused: a bool or a failure", parsePaused(false) === false && parsePaused(true) === true && throws(() => parsePaused("false")));
ok("the known upgrade delays: 7 days from 0.3.0, unknown before", knownUpgradeDelay("0.3.0") === 604_800 && knownUpgradeDelay("0.4.0") === 604_800 && knownUpgradeDelay("0.2.0") === null && knownUpgradeDelay(null) === null);

/* ------------------------------------ [d] ------------------------------------ */
console.log("\n[d] ledger keys and entries (live)");
ok("instance keys equal what both RPCs echoed back", instanceKey(TESTNET_ESCROW).toXDR("base64") === RPC_KEYS.testnetInstance && instanceKey(MAINNET_ESCROW).toXDR("base64") === RPC_KEYS.mainnetInstance);
ok("USDC balance keys (SAC `Balance(escrow)`) equal the echoed ones", sacBalanceKey(TESTNET_USDC_SAC, TESTNET_ESCROW).toXDR("base64") === RPC_KEYS.testnetBalance && sacBalanceKey(MAINNET_USDC_SAC, MAINNET_ESCROW).toXDR("base64") === RPC_KEYS.mainnetBalance);
ok("code keys equal the echoed ones", codeKey(TESTNET_WASM).toXDR("base64") === RPC_KEYS.testnetCode && codeKey(MAINNET_WASM).toXDR("base64") === RPC_KEYS.mainnetCode);
ok("a code key refuses anything but 64 hex characters", throws(() => codeKey("abc")) && throws(() => codeKey(`${TESTNET_WASM}00`)));
const found = entriesByKey({
  entries: [
    { key: RPC_KEYS.testnetInstance, xdr: TESTNET_INSTANCE_XDR, liveUntilLedgerSeq: 7539961 },
    { key: RPC_KEYS.testnetBalance, xdr: TESTNET_BALANCE_XDR, liveUntilLedgerSeq: 6700986 },
    { key: "not base64 xdr", xdr: "garbage" },
    { key: 5, xdr: null },
  ],
  latestLedger: 6198873,
});
ok("entriesByKey keeps the decodable records and skips the rest", found.size === 2);
const inst = found.get(instanceKey(TESTNET_ESCROW).toXDR("base64"));
const instRead = inst ? readInstance(inst) : null;
ok("the live testnet instance: runs 0.3.0's wasm and pins Circle's testnet USDC", instRead?.wasmHash === TESTNET_WASM && instRead.token === TESTNET_USDC_SAC && instRead.liveUntil === 7539961);
const mainInst = readInstance({ data: xdr.LedgerEntryData.fromXDR(MAINNET_INSTANCE_XDR, "base64"), liveUntil: 67352276 });
ok("the live mainnet instance: runs the 0.2.0 pin and Circle's USDC", mainInst.wasmHash === MAINNET_WASM && mainInst.token === MAINNET_USDC_SAC);
const bal = found.get(sacBalanceKey(TESTNET_USDC_SAC, TESTNET_ESCROW).toXDR("base64"));
ok("the live testnet balance record: 12.3 USDC, authorized, no clawback", bal !== undefined && same(readBalance(bal), { amount: "123000000", authorized: true, clawback: false }) && bal.liveUntil === 6700986);
const mainBal = readBalance({ data: xdr.LedgerEntryData.fromXDR(MAINNET_BALANCE_XDR, "base64"), liveUntil: 68409016 });
ok("the live mainnet balance record: 1.5 USDC", mainBal?.amount === "15000000" && mainBal.authorized === true);
ok("a balance reader handed another kind of entry says null", inst !== undefined && readBalance(inst) === null);
ok("a code entry that is not there: no bytes, no expiry, no metadata", same(readCode(TESTNET_WASM, undefined), { wasmHash: TESTNET_WASM, bytes: null, liveUntil: null, meta: [], metaError: null }));

/* ------------------------------------ [e] ------------------------------------ */
console.log("\n[e] amounts, ledgers and time");
ok("stroops to decimals", unitsToDecimal("15000000") === "1.5" && unitsToDecimal("123000000") === "12.3" && unitsToDecimal("1") === "0.0000001" && unitsToDecimal("0") === "0" && unitsToDecimal(-25_000_000n) === "-2.5");
ok("...and nothing else", unitsToDecimal("1.5") === null && unitsToDecimal("abc") === null);
ok("grouped for people, two decimals at least, never rounded away", groupDecimal("1000") === "1,000.00" && groupDecimal("1.5") === "1.50" && groupDecimal("0.002") === "0.002" && groupDecimal("1234567.1") === "1,234,567.10");
ok("dollars on real money, practice dollars on practice", moneyWords("1.5", true) === "$1.50" && moneyWords("12.3", false) === "12.30 practice dollars");
ok("how full: tenths of a percent, rounded down", fullness("15000000", "500000000") === "3.0%" && fullness("1", "3") === "33.3%" && fullness("0", "10") === "0.0%");
ok("...no total, no percentage", fullness("1", "0") === null && fullness("x", "10") === null);
const clock = ledgerClock(TESTNET_RPC_HEALTH);
ok("the live testnet clock: measured over the retention window, 5.00 s a ledger", clock !== null && clock.measured && Math.abs(clock.secondsPerLedger - 5) < 0.01 && clock.latest === 6198873 && clock.latestClose === 1797018016);
ok("...a narrow window falls back to 5 s and says so", ledgerClock({ latestLedger: 100, latestLedgerCloseTime: 500, oldestLedger: 90, oldestLedgerCloseTime: 450 })?.measured === false);
ok("...a pace outside 1 to 30 s is not believed", ledgerClock({ latestLedger: 5000, latestLedgerCloseTime: 10_000_000, oldestLedger: 1000, oldestLedgerCloseTime: 10 })?.measured === false);
ok("...no latest ledger, no clock", ledgerClock({}) === null && ledgerClock({ latestLedger: 0 }) === null && ledgerClock(null) === null);
ok("a future ledger's time at the measured pace", clock !== null && ledgerTime(clock, clock.latest + 120_960, 0) === Math.round(1797018016 + 120_960 * clock.secondsPerLedger));
ok("...a clock without a close time counts from 'now'", ledgerTime({ latest: 10, latestClose: null, secondsPerLedger: 5, measured: false }, 12, 1000) === 1010);
ok("spans in words", spanWords(30) === "about a minute" && spanWords(240) === "4 minutes" && spanWords(7 * 3600) === "7 hours" && spanWords(604_800) === "7 days" && spanWords(120 * 86_400) === "about 4 months" && spanWords(-3 * 86_400) === "3 days");
ok("the live proposal's moment: 18 Dec 2026, 18:09 UTC", momentWords(NOT_BEFORE) === "18 Dec 2026, 18:09 UTC" && dayWords(NOT_BEFORE) === "18 Dec 2026");
ok("ISO without milliseconds", isoSeconds(NOT_BEFORE) === "2026-12-18T18:09:11Z");
ok("every date and span word is plain ASCII", [momentWords(NOT_BEFORE), dayWords(1), spanWords(1e9), groupDecimal("1"), moneyWords("1", true)].every(plainAscii));
// An answer's own clock. The page read on 2026-12-11 19:57 UTC showed a /health stored on 11 Nov under "Read just now".
const PAGE_READ_MS = Date.parse("2026-12-11T19:57:00Z");
const HEALTH_DATE = "Fri, 11 Dec 2026 19:45:21 GMT"; // the shape of the Date header both Workers and Horizon send
ok("an answer's own time: its Date header", answeredAt(HEALTH_DATE, PAGE_READ_MS) === Date.parse("2026-12-11T19:45:21Z"));
ok("...no header, an empty one or one that is not a date: no time", answeredAt(null, PAGE_READ_MS) === null && answeredAt(undefined, PAGE_READ_MS) === null && answeredAt("  ", PAGE_READ_MS) === null && answeredAt("soon", PAGE_READ_MS) === null);
ok("...a server clock a few seconds ahead is still a time, one far ahead is not counted from", answeredAt("Fri, 11 Dec 2026 19:57:30 GMT", PAGE_READ_MS) === PAGE_READ_MS + 30_000 && answeredAt("Fri, 11 Dec 2026 20:57:00 GMT", PAGE_READ_MS) === null);
ok("an answer inside the bound stands for this read", tooOld(PAGE_READ_MS, PAGE_READ_MS - 59_000, ANSWER_MAX_AGE_S, "report") === null && tooOld(PAGE_READ_MS, PAGE_READ_MS - ANSWER_MAX_AGE_S * 1000, ANSWER_MAX_AGE_S, "report") === null);
ok("...an answer from the future of this read too", tooOld(PAGE_READ_MS, PAGE_READ_MS + 30_000, ANSWER_MAX_AGE_S, "report") === null);
ok("...one second past the bound does not", tooOld(PAGE_READ_MS, PAGE_READ_MS - (ANSWER_MAX_AGE_S + 1) * 1000, ANSWER_MAX_AGE_S, "report") !== null);
ok(
  "the month-old report is refused in words that name its own time",
  tooOld(PAGE_READ_MS, Date.parse("2026-11-11T19:20:05Z"), ANSWER_MAX_AGE_S, "report") === "the only report on hand is from 11 Nov 2026, 19:20 UTC, 30 days old",
  String(tooOld(PAGE_READ_MS, Date.parse("2026-11-11T19:20:05Z"), ANSWER_MAX_AGE_S, "report")),
);
ok("...an answer that carries no time is not refused (only a proven age is)", tooOld(PAGE_READ_MS, null, ANSWER_MAX_AGE_S, "report") === null);
ok("the history's bound is wider than its five-minute keep, narrower than an hour", HISTORY_MAX_AGE_S > 300 && HISTORY_MAX_AGE_S < 3600 && tooOld(PAGE_READ_MS, PAGE_READ_MS - 600_000, HISTORY_MAX_AGE_S, "history") === null && tooOld(PAGE_READ_MS, PAGE_READ_MS - 1_000_000, HISTORY_MAX_AGE_S, "history") === "the only history on hand is from 11 Dec 2026, 19:40 UTC, 17 minutes old");
ok("...and the refusal is plain ASCII", plainAscii(tooOld(PAGE_READ_MS, 1, ANSWER_MAX_AGE_S, "answer from Horizon") ?? ""));

/* ------------------------------------ [f] ------------------------------------ */
console.log("\n[f] the wasm's own metadata");
const leb = (n: number) => {
  const out: number[] = [];
  do {
    let b = n & 0x7f;
    n >>>= 7;
    if (n) b |= 0x80;
    out.push(b);
  } while (n);
  return out;
};
const xdrStr = (s: string) => {
  const b = [...Buffer.from(s, "utf8")];
  const len = [(b.length >>> 24) & 255, (b.length >>> 16) & 255, (b.length >>> 8) & 255, b.length & 255];
  return [...len, ...b, ...new Array((4 - (b.length % 4)) % 4).fill(0)];
};
const metaSection = (entries: Array<[string, string]>) => {
  const name = [...Buffer.from("contractmetav0")];
  const body = entries.flatMap(([k, v]) => [0, 0, 0, 0, ...xdrStr(k), ...xdrStr(v)]);
  const content = [...leb(name.length), ...name, ...body];
  return [0, ...leb(content.length), ...content];
};
const header = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
const typeSection = [1, 1, 0]; // a one-byte non-custom section with an empty type vector
const wasm = new Uint8Array([...header, ...typeSection, ...metaSection([["binver", "0.4.0"], ["source_repo", "github:getlumenia/lumenia"], ["rsver", "1.96.0"]])]);
const meta = contractMeta(wasm);
ok("contractmetav0 entries read in order", same(meta, [{ key: "binver", val: "0.4.0" }, { key: "source_repo", val: "github:getlumenia/lumenia" }, { key: "rsver", val: "1.96.0" }]));
ok("version and source repository", metaValue(meta, "binver") === "0.4.0" && same(sourceRepo(meta), { owner: "getlumenia", repo: "lumenia" }));
ok("a wasm without the section has no metadata (the 0.2.0 and 0.3.0 case for source_repo)", contractMeta(new Uint8Array([...header, ...typeSection])).length === 0 && sourceRepo([{ key: "binver", val: "0.2.0" }]) === null);
ok("a source that is not github:owner/repo is no source", sourceRepo([{ key: "source_repo", val: "https://evil.example/x" }]) === null && sourceRepo([{ key: "source_repo", val: "github:a/b/c" }]) === null);
ok("not a wasm module: throws", throws(() => customSections(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8]))));
ok("a section running past the end: throws", throws(() => customSections(new Uint8Array([...header, 0, 50, 1, 2]))));
ok("an unknown meta entry kind: throws", throws(() => contractMeta(new Uint8Array([...header, 0, ...leb(19), 14, ...Buffer.from("contractmetav0"), 0, 0, 0, 1]))));
const coded = readCode(PROPOSED_WASM, { data: xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({ ext: new xdr.ContractCodeEntryExt(0), hash: Buffer.from(PROPOSED_WASM, "hex"), code: Buffer.from(wasm) })), liveUntil: 6318736 });
ok("a code entry reads its size, expiry and metadata", coded.bytes === wasm.length && coded.liveUntil === 6318736 && metaValue(coded.meta, "binver") === "0.4.0" && coded.metaError === null);
const badCode = readCode(PROPOSED_WASM, { data: xdr.LedgerEntryData.contractCode(new xdr.ContractCodeEntry({ ext: new xdr.ContractCodeEntryExt(0), hash: Buffer.from(PROPOSED_WASM, "hex"), code: Buffer.from([9, 9, 9]) })), liveUntil: 1 });
ok("...metadata that cannot be read is reported, not dropped", badCode.metaError !== null && badCode.meta.length === 0);

/* ------------------------------------ [g] ------------------------------------ */
console.log("\n[g] GitHub build attestations");
const REPO = { owner: "getlumenia", repo: "lumenia" };
const COMMIT = "02ca480dbf3f7537d6fa72aeb6170fa512ba1ccf";
const statement = (digest: string, uri: string, commit?: string) => ({
  bundle: {
    dsseEnvelope: {
      payload: Buffer.from(
        JSON.stringify({
          subject: [{ name: "lumen_drop.wasm", digest: { sha256: digest } }],
          predicate: {
            buildDefinition: {
              externalParameters: { workflow: { ref: "refs/tags/lumen-drop-v0.4.0", path: ".github/workflows/contract-release.yml" } },
              resolvedDependencies: [{ uri, ...(commit ? { digest: { gitCommit: commit } } : {}) }],
            },
            runDetails: { metadata: { invocationId: "https://github.com/getlumenia/lumenia/actions/runs/1/attempts/1" } },
          },
        }),
      ).toString("base64"),
    },
  },
});
const good = checkAttestation(statement(PROPOSED_WASM, "git+https://github.com/getlumenia/lumenia@refs/tags/lumen-drop-v0.4.0", COMMIT), PROPOSED_WASM.toUpperCase(), REPO);
ok("a matching attestation names its commit, ref and workflow", good.status === "attested" && good.provenance.commit === COMMIT && good.provenance.workflow === ".github/workflows/contract-release.yml");
ok("another wasm's attestation does not match", checkAttestation(statement(TESTNET_WASM, "git+https://github.com/getlumenia/lumenia", COMMIT), PROPOSED_WASM, REPO).status === "invalid");
ok("another repository's build does not match (no prefix tricks)", checkAttestation(statement(PROPOSED_WASM, "git+https://github.com/getlumenia/lumenia-fork", COMMIT), PROPOSED_WASM, REPO).status === "invalid");
ok("a build without a commit does not match", checkAttestation(statement(PROPOSED_WASM, "git+https://github.com/getlumenia/lumenia"), PROPOSED_WASM, REPO).status === "invalid");
ok("no payload, or a payload that is not JSON: invalid", checkAttestation({}, PROPOSED_WASM, REPO).status === "invalid" && checkAttestation({ bundle: { dsseEnvelope: { payload: "%%%" } } }, PROPOSED_WASM, REPO).status === "invalid");
ok("GitHub's list: the first attestation, or a definite none", same(firstAttestation({ attestations: [1, 2] }), { first: 1 }) && same(firstAttestation({ attestations: [] }), { none: true }) && same(firstAttestation(null), { none: true }));
ok("a bundle URL is followed only over https, and only when the bundle is not inline", bundleUrlOf({ bundle_url: "https://x.example/b" }) === "https://x.example/b" && bundleUrlOf({ bundle_url: "http://x.example/b" }) === null && bundleUrlOf({ bundle: {}, bundle_url: "https://x" }) === null);

/* ------------------------------------ [h] ------------------------------------ */
console.log("\n[h] governance events (live)");
const decoded = TESTNET_EVENTS.map(decodeGovernanceEvent);
ok("all seven live events decode", decoded.every((e) => e !== null));
ok("...by name, in order", same(decoded.map((e) => e?.name), ["paused", "unpaused", "upgrade_proposed", "upgrade_cancelled", "upgrade_proposed", "paused", "unpaused"]));
const proposal = decoded[4]!;
ok("the live 0.4.0 proposal: its wasm, its not-before, its transaction", proposal.wasmHash === PROPOSED_WASM && proposal.notBefore === NOT_BEFORE && proposal.txHash === "d1cf18837a5747527fc6bb1261086891d7f162242e078cc163cf7b059a20cb20");
ok("...the withdrawn one names the code it withdrew", decoded[3]!.wasmHash === decoded[2]!.wasmHash && decoded[2]!.wasmHash !== PROPOSED_WASM);
ok("...close times and ledgers carried through", decoded[0]!.at === "2026-12-11T17:49:56.000Z" && decoded[0]!.ledger === 6197549);
ok("a name outside the governance set is not a governance event", decodeGovernanceEvent({ ...TESTNET_EVENTS[0]!, topic: [xdr.ScVal.scvSymbol("deposit").toXDR("base64")] }) === null);
ok("garbage is not an event", decodeGovernanceEvent(null) === null && decodeGovernanceEvent({ topic: ["!!"], id: "1", ledger: 1 }) === null && decodeGovernanceEvent({ ...TESTNET_EVENTS[0]!, id: "<script>" }) === null);
const titles = decoded.map((e) => eventWords(e!, false));
ok("plain words for each", titles[0]!.title.startsWith("Paused") && titles[4]!.title.startsWith("New code proposed") && titles[4]!.detail.includes("18 Dec 2026, 18:09 UTC"));
ok("...a pause says claims and returns keep working", titles[0]!.detail.includes("Claims and returns of existing links keep working"));
const limitsEv: GovernanceEvent = { ...proposal, id: "x", name: "limits_proposed", wasmHash: null, perLink: "50000000", total: "500000000" };
ok("limits events speak in the network's money", eventWords(limitsEv, true).detail.startsWith("$5.00 per link, $50.00 in total") && eventWords(limitsEv, false).detail.includes("practice dollars"));
ok("every event's words are plain ASCII", GOVERNANCE_NAMES.every((name) => {
  const w = eventWords({ ...proposal, name, perLink: "1", total: "2", newOwner: MAINNET_ESCROW }, true);
  return plainAscii(w.title) && plainAscii(w.detail);
}));
ok("a cursor's ledger is its high 32 bits", cursorLedger("0026618270270386176-0000000000") === 6197549 && cursorLedger("26618270270386176") === 6197549);
ok("...and a cursor this code cannot read is none", cursorLedger("abc") === null && cursorLedger(5) === null && cursorLedger("") === null);
const filters = governanceFilters(TESTNET_ESCROW);
ok("filters: twelve names over three filters of at most five topics, each 'name then **'", filters.length === 3 && filters.every((f) => f.topics.length <= 5 && f.topics.every((t) => t.length === 2 && t[1] === "**")) && filters.flatMap((f) => f.topics).length === 12);

/* ------------------------------------ [i] ------------------------------------ */
async function scanAndFeed(): Promise<void> {
  console.log("\n[i] the getEvents scan");
  const cursorAt = (ledger: number) => (BigInt(ledger) << 32n).toString().padStart(19, "0") + "-4294967295";
  function fakeRpc(pages: Array<{ events: unknown[]; cursor?: string; latestLedger?: number } | Error>, health: unknown = { oldestLedger: 6077914, latestLedger: 6198873 }) {
    const calls: Array<{ method: string; params?: unknown }> = [];
    let page = 0;
    const call: RpcCaller = async (method, params) => {
      calls.push({ method, params });
      if (method === "getHealth") return health;
      const next = pages[page++];
      if (next === undefined) throw new Error("no more pages");
      if (next instanceof Error) throw next;
      return next;
    };
    return { call, calls };
  }
  {
    const { call, calls } = fakeRpc([
      { events: TESTNET_EVENTS.slice(0, 3), cursor: cursorAt(6100000), latestLedger: 6198873 },
      { events: [TESTNET_EVENTS[2], ...TESTNET_EVENTS.slice(3, 5)], cursor: cursorAt(6150000), latestLedger: 6198873 },
      { events: TESTNET_EVENTS.slice(5), cursor: cursorAt(6198873), latestLedger: 6198873 },
    ]);
    const scan = await scanGovernance(call, TESTNET_ESCROW, { maxCalls: 16, deadlineMs: 10_000 });
    ok("a cursor that reaches the latest ledger is a complete scan", scan.complete && scan.toLedger === 6198873 && scan.fromLedger === 6077915);
    ok("...events are de-duplicated and newest first", scan.events.length === 7 && scan.events[0]!.ledger === 6198296 && scan.events[6]!.ledger === 6197549);
    ok("...the first call starts one past the oldest ledger, the rest follow the cursor", same((calls[1]!.params as { startLedger: number }).startLedger, 6077915) && (calls[2]!.params as { pagination: { cursor: string } }).pagination.cursor === cursorAt(6100000));
  }
  {
    const { call } = fakeRpc([{ events: TESTNET_EVENTS.slice(0, 2), cursor: cursorAt(6100000) }]);
    const scan = await scanGovernance(call, TESTNET_ESCROW, { maxCalls: 1, deadlineMs: 10_000 });
    ok("a call budget that runs out is a partial scan, stopped where the cursor was", !scan.complete && scan.toLedger === 6100000 && scan.events.length === 2);
  }
  {
    const { call } = fakeRpc([{ events: TESTNET_EVENTS.slice(0, 1) }]);
    const scan = await scanGovernance(call, TESTNET_ESCROW, { maxCalls: 16, deadlineMs: 10_000 });
    ok("no cursor: nothing proves the rest was read, so partial", !scan.complete && scan.events.length === 1);
  }
  {
    const { call } = fakeRpc([{ events: TESTNET_EVENTS.slice(0, 1), cursor: cursorAt(6100000) }, new Error("HTTP 429")]);
    const scan = await scanGovernance(call, TESTNET_ESCROW, { maxCalls: 16, deadlineMs: 10_000 });
    ok("a later failure ends the scan as partial, keeping what it read", !scan.complete && scan.events.length === 1);
  }
  {
    let t = 0;
    const { call } = fakeRpc([
      { events: [], cursor: cursorAt(6100000) },
      { events: [], cursor: cursorAt(6110000) },
      { events: [], cursor: cursorAt(6120000) },
    ]);
    const slow: RpcCaller = async (m, p) => {
      t += 4000;
      return call(m, p);
    };
    const scan = await scanGovernance(slow, TESTNET_ESCROW, { maxCalls: 16, deadlineMs: 6000, now: () => t });
    ok("a time budget that runs out is partial too", !scan.complete && scan.toLedger < 6198873);
  }
  ok("a first getEvents failure throws (the page says the history could not be read)", await rejects(scanGovernance(fakeRpc([new Error("down")]).call, TESTNET_ESCROW, { maxCalls: 3, deadlineMs: 1000 })));
  ok("...so does an answer without events", await rejects(scanGovernance(fakeRpc([{ nope: 1 } as never]).call, TESTNET_ESCROW, { maxCalls: 3, deadlineMs: 1000 })));
  ok("...and an unusable getHealth", await rejects(scanGovernance(fakeRpc([], { latestLedger: 5 }).call, TESTNET_ESCROW, { maxCalls: 3, deadlineMs: 1000 })));

  /* ------------------------------------ [j] ------------------------------------ */
  console.log("\n[j] the Atom feed");
  ok("XML escaping covers the five specials", escapeXml(`a&b<c>d"e'f`) === "a&amp;b&lt;c&gt;d&quot;e&apos;f");
  ok("...and drops what XML 1.0 forbids", escapeXml("a\u0000b\u0007c\u000Bd￾e") === "abcde" && escapeXml("tab\tnl\n") === "tab\tnl\n");
  const READ_AT = "2026-12-11T19:40:00Z";
  const net: FeedNetwork = {
    id: "testnet",
    label: "Practice",
    mainnet: false,
    contract: TESTNET_ESCROW,
    pendingUpgrade: { wasmHash: PROPOSED_WASM, notBefore: NOT_BEFORE, proposedAt: PROPOSED_AT },
    pendingLimits: { perLink: "50000000", total: "500000000", notBefore: NOT_BEFORE + 60, proposedAt: PROPOSED_AT + 60 },
    events: decoded.filter((e): e is GovernanceEvent => e !== null).reverse(),
  };
  const entries = networkEntries(net, "https://getlumenia.com/safety#practice", READ_AT);
  ok("the pending upgrade folds the event that proposed it (no second entry for it)", entries.length === 2 + 6 && !entries.some((e) => e.id.endsWith(`/event/${proposal.id}`)));
  const upEntry = entries.find((e) => e.id.includes("/upgrade/"))!;
  ok("...and links to that proposal's transaction", upEntry.link === "https://stellar.expert/explorer/testnet/tx/d1cf18837a5747527fc6bb1261086891d7f162242e078cc163cf7b059a20cb20");
  ok("...with its not-before in the title and the exact values in the content", upEntry.title.includes("18 Dec 2026, 18:09 UTC") && upEntry.content.includes(`not_before ${NOT_BEFORE}`) && upEntry.content.includes(PROPOSED_WASM));
  ok("the pending limits entry speaks practice dollars and carries its not-before", entries.some((e) => e.id.includes("/limits/") && e.summary.includes("5.00 practice dollars per link") && e.content.includes(`not_before ${NOT_BEFORE + 60}`)));
  ok("entry ids are unique tag URIs", new Set(entries.map((e) => e.id)).size === entries.length && entries.every((e) => e.id.startsWith("tag:getlumenia.com,2026:safety/testnet/")));
  const again = networkEntries(net, "https://getlumenia.com/safety#practice", "2027-01-01T00:00:00Z");
  ok("ids do not change between reads (a reader never sees an old entry as new)", same(entries.map((e) => e.id), again.map((e) => e.id)));
  const noTime = networkEntries({ ...net, pendingUpgrade: null, pendingLimits: null, events: [{ ...decoded[0]!, at: null }] }, "https://x/safety", READ_AT);
  ok("an event without a close time is dated to the read, never to 1970", noTime[0]!.updated === READ_AT && noTime[0]!.published === undefined);
  const unfolded = networkEntries({ ...net, pendingUpgrade: { ...net.pendingUpgrade!, notBefore: NOT_BEFORE + 1 } }, "https://x/safety", READ_AT);
  ok("an event for a different not-before is not folded", unfolded.length === 2 + 7);
  const sorted = sortEntries(entries);
  ok("sorted newest first", sorted.every((e, i) => i === 0 || sorted[i - 1]!.updated >= e.updated) && sorted[0]!.id.includes("/event/"));
  ok("...and the order is stable for equal times", same(sortEntries([...entries].reverse()).map((e) => e.id), sorted.map((e) => e.id)));
  const doc = atomFeed({
    id: "tag:getlumenia.com,2026:safety",
    title: "Lumenia safety: proposed changes & owner actions",
    subtitle: "Read <now>",
    selfUrl: "https://getlumenia.com/safety/feed.xml",
    siteUrl: "https://getlumenia.com/safety",
    updated: sorted[0]!.updated,
    author: "Lumenia",
    entries: sorted,
  });
  ok("the document is Atom: declaration, namespace, self link, one <entry> per entry", doc.startsWith('<?xml version="1.0" encoding="utf-8"?>\n<feed xmlns="http://www.w3.org/2005/Atom">') && doc.includes('<link rel="self" type="application/atom+xml" href="https://getlumenia.com/safety/feed.xml"/>') && (doc.match(/<entry>/g) ?? []).length === sorted.length && (doc.match(/<\/entry>/g) ?? []).length === sorted.length);
  ok("...with its text escaped", doc.includes("proposed changes &amp; owner actions") && doc.includes("Read &lt;now&gt;") && !doc.includes("<now>"));
  ok("...and plain ASCII throughout", plainAscii(doc));
  const empty = atomFeed({ id: "i", title: "t", subtitle: "s", selfUrl: "u", siteUrl: "v", updated: READ_AT, author: "a", entries: [] });
  ok("a feed with no entries is still a whole document", empty.includes("</author>\n</feed>") && !empty.includes("<entry>"));

  /* ------------------------------------ [k] ------------------------------------ */
  console.log("\n[k] the last canary, from the escrow's own events");
  // A real pair from the testnet escrow, 2026-12-11: a link funded in ledger 6198292 and claimed in 6198295.
  const REAL_DEPOSIT = {
    type: "contract",
    ledger: 6198292,
    ledgerClosedAt: "2026-12-11T18:51:51Z",
    contractId: TESTNET_ESCROW,
    id: "0026621461431132160-0000000001",
    operationIndex: 0,
    transactionIndex: 18,
    txHash: "6a3bda7fcbe57c200e9ddb3134bf41afbc6e9408b7aa948d7121225326d14923",
    topic: ["AAAADwAAAAdkZXBvc2l0AA==", "AAAADQAAACAN1wtfizmpeHDSvUPOI0gwQxgdJfIqxP29DgWC9JfjIg=="],
    value: "AAAAEQAAAAEAAAADAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAAHoSAAAAADwAAAAZleHBpcnkAAAAAAAUAAAAAax2XwwAAAA8AAAAGc2VuZGVyAAAAAAASAAAAAAAAAAC6iWVzxm1qpqECLF810IxHLZxbvoZla+AE1yzQwlhlUw==",
  };
  const REAL_CLAIM = {
    type: "contract",
    ledger: 6198295,
    ledgerClosedAt: "2026-12-11T18:52:06Z",
    contractId: TESTNET_ESCROW,
    id: "0026621474316046336-0000000001",
    operationIndex: 0,
    transactionIndex: 21,
    txHash: "748bf8e2cac58bce6e61d3c6430328a1355b948738b5c54126ff915c769fc5a2",
    topic: ["AAAADwAAAAVjbGFpbQAAAA==", "AAAADQAAACAN1wtfizmpeHDSvUPOI0gwQxgdJfIqxP29DgWC9JfjIg=="],
    value: "AAAAEQAAAAEAAAACAAAADwAAAAZhbW91bnQAAAAAAAoAAAAAAAAAAAAAAAAAHoSAAAAADwAAAAZwYXlvdXQAAAAAABIAAAAAAAAAAEORhkwVRQ6k46hUDiSL59wHd7wGJc/IPDqZ2L7HJMvO",
  };
  const REAL_LINK = "0dd70b5f8b39a97870d2bd43ce23483043181d25f22ac4fdbd0e0582f497e322";
  const dep = decodeLinkEvent(REAL_DEPOSIT);
  const cl = decodeLinkEvent(REAL_CLAIM);
  ok(
    "the live deposit: its link, sender, ledger, close time and transaction",
    dep !== null && dep.name === "deposit" && dep.link === REAL_LINK && dep.account === CANARY_A && dep.ledger === 6198292 && dep.at === Date.parse("2026-12-11T18:51:51Z") && dep.txHash === REAL_DEPOSIT.txHash,
    JSON.stringify(dep),
  );
  ok("the live claim: the same link, and where it paid out", cl !== null && cl.name === "claim" && cl.link === REAL_LINK && cl.account === CANARY_B && cl.ledger === 6198295);

  // Events in the same shape for other links, so every case below runs on what the contract really emits.
  const sym = (v: string) => xdr.ScVal.scvSymbol(v).toXDR("base64");
  const keyTopic = (hex: string) => xdr.ScVal.scvBytes(Buffer.from(hex, "hex")).toXDR("base64");
  const entry = (k: string, v: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v });
  const idAt = (ledger: number) => `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-0000000001`;
  const mkDeposit = (link: string, sender: string, ledger: number, iso: string | null, amount = 2_000_000n, expiry = 1797101507n) => ({
    type: "contract",
    ledger,
    ...(iso ? { ledgerClosedAt: iso } : {}),
    contractId: TESTNET_ESCROW,
    id: idAt(ledger),
    txHash: link,
    topic: [sym("deposit"), keyTopic(link)],
    value: xdr.ScVal.scvMap([entry("amount", nativeToScVal(amount, { type: "i128" })), entry("expiry", nativeToScVal(expiry, { type: "u64" })), entry("sender", Address.fromString(sender).toScVal())]).toXDR("base64"),
  });
  const mkClaim = (link: string, payout: string, ledger: number, iso: string, amount = 2_000_000n) => ({
    type: "contract",
    ledger,
    ledgerClosedAt: iso,
    contractId: TESTNET_ESCROW,
    id: idAt(ledger),
    txHash: "c".repeat(64),
    topic: [sym("claim"), keyTopic(link)],
    value: xdr.ScVal.scvMap([entry("amount", nativeToScVal(amount, { type: "i128" })), entry("payout", Address.fromString(payout).toScVal())]).toXDR("base64"),
  });
  ok(
    "the builder reproduces the live events byte for byte (so the cases below are the contract's real shape)",
    mkDeposit(REAL_LINK, CANARY_A, 6198292, "2026-12-11T18:51:51Z").value === REAL_DEPOSIT.value &&
      mkDeposit(REAL_LINK, CANARY_A, 6198292, null).topic[0] === REAL_DEPOSIT.topic[0] &&
      mkDeposit(REAL_LINK, CANARY_A, 6198292, null).topic[1] === REAL_DEPOSIT.topic[1] &&
      mkClaim(REAL_LINK, CANARY_B, 6198295, "2026-12-11T18:52:06Z").value === REAL_CLAIM.value &&
      mkClaim(REAL_LINK, CANARY_B, 6198295, "x").topic[0] === REAL_CLAIM.topic[0],
  );
  const STRANGER = "GDKVOB7JGLPDEAVDQKYQRCAVVQR6GPEBGRIXBY2W4GMM3YMHDFMWM2LU";
  const T0 = Date.parse("2026-12-11T18:51:51Z");
  const NOW = Date.parse("2026-12-11T20:00:00Z");
  const pair = [REAL_DEPOSIT, REAL_CLAIM];
  const run = lastCanaryRun(pair, [CANARY_A, CANARY_B], NOW);
  ok(
    "a link funded by one canary account and claimed into the other: passed, 15 seconds between the two ledgers",
    run !== null && run.ok && run.seconds === 15 && run.startedAt === "2026-12-11T18:51:51.000Z" && run.link === REAL_LINK && run.fundingTx === REAL_DEPOSIT.txHash && run.claimTx === REAL_CLAIM.txHash && run.failedStep === null,
    JSON.stringify(run),
  );
  ok("...in either event order", same(lastCanaryRun([REAL_CLAIM, REAL_DEPOSIT], [CANARY_B, CANARY_A], NOW), run));
  ok("a link somebody else funded is not a canary run", lastCanaryRun(pair, [CANARY_B, STRANGER], NOW) === null && lastCanaryRun(pair, [], NOW) === null);
  const stray = lastCanaryRun(pair, [CANARY_A, STRANGER], NOW);
  ok("claimed into an account that is not the canary's: failed, and it says so", stray !== null && !stray.ok && stray.seconds === null && stray.failedStep === "its link was claimed into an account that is not the canary's" && stray.claimTx === REAL_CLAIM.txHash);
  const lone = lastCanaryRun([REAL_DEPOSIT], [CANARY_A, CANARY_B], T0 + (CANARY_GRACE_S + 1) * 1000);
  ok("funded and not claimed past the grace period: failed", lone !== null && !lone.ok && lone.failedStep === "its link was funded and not claimed" && lone.claimTx === null && lone.fundingTx === REAL_DEPOSIT.txHash);
  ok("...inside the grace period it is under way, not failed", lastCanaryRun([REAL_DEPOSIT], [CANARY_A, CANARY_B], T0 + CANARY_GRACE_S * 1000) === null);
  const L2 = "ab".repeat(32);
  const newer = mkDeposit(L2, CANARY_B, 6198900, "2026-12-11T19:42:31Z");
  const underWay = lastCanaryRun([...pair, newer], [CANARY_A, CANARY_B], Date.parse("2026-12-11T19:43:00Z"));
  ok("a newer run still under way does not hide the last finished one", underWay !== null && underWay.ok && underWay.link === REAL_LINK);
  const newerFailed = lastCanaryRun([...pair, newer], [CANARY_A, CANARY_B], Date.parse("2026-12-11T20:00:00Z"));
  ok("...and once it is past the grace period, it is the last run and it failed", newerFailed !== null && !newerFailed.ok && newerFailed.link === L2);
  const newerDone = lastCanaryRun([...pair, newer, mkClaim(L2, CANARY_A, 6198902, "2026-12-11T19:42:41Z")], [CANARY_A, CANARY_B], NOW);
  ok("the newest finished run wins (the cent goes back the other way)", newerDone !== null && newerDone.ok && newerDone.link === L2 && newerDone.seconds === 10);
  ok("a claim from before the funding's ledger is not that funding's claim", lastCanaryRun([newer, mkClaim(L2, CANARY_A, 6198800, "2026-12-11T19:34:11Z")], [CANARY_A, CANARY_B], NOW)?.ok === false);
  ok("a deposit whose ledger carries no close time is skipped, never timed from a guess", lastCanaryRun([mkDeposit(L2, CANARY_A, 6198900, null), mkClaim(L2, CANARY_B, 6198902, "2026-12-11T19:42:41Z")], [CANARY_A, CANARY_B], NOW) === null);
  ok(
    "records that are not a link's deposit or claim are ignored",
    decodeLinkEvent(null) === null &&
      decodeLinkEvent("deposit") === null &&
      decodeLinkEvent({ ...REAL_DEPOSIT, topic: [sym("reclaim"), REAL_DEPOSIT.topic[1]] }) === null &&
      decodeLinkEvent({ ...REAL_DEPOSIT, topic: [sym("deposit"), xdr.ScVal.scvBytes(Buffer.alloc(31)).toXDR("base64")] }) === null &&
      decodeLinkEvent({ ...REAL_DEPOSIT, id: undefined }) === null &&
      decodeLinkEvent({ ...REAL_DEPOSIT, ledger: 0 }) === null &&
      decodeLinkEvent({ ...REAL_DEPOSIT, topic: ["not base64 xdr", REAL_DEPOSIT.topic[1]] }) === null,
  );
  ok("...a deposit with an unreadable value has no sender, so it is nobody's run", decodeLinkEvent({ ...REAL_DEPOSIT, value: "AAAA" })?.account === null && lastCanaryRun([{ ...REAL_DEPOSIT, value: "AAAA" }, REAL_CLAIM], [CANARY_A, CANARY_B], NOW) === null);
  const lf = linkEventFilters(TESTNET_ESCROW);
  ok("one filter: this contract, deposit or claim, exactly one more topic (the link)", lf.length === 1 && same(lf[0]!.contractIds, [TESTNET_ESCROW]) && same(lf[0]!.topics, [[sym("deposit"), "*"], [sym("claim"), "*"]]) && lf[0]!.topics[0]![0] === REAL_DEPOSIT.topic[0] && lf[0]!.topics[1]![0] === REAL_CLAIM.topic[0]);
  ok("the bounds: a day and a bit of ledgers, ten minutes to claim, late after thirteen hours", CANARY_WINDOW_LEDGERS === 18_720 && CANARY_GRACE_S === 600 && CANARY_LATE_S === 13 * 3600);

  const HEALTH = { oldestLedger: 6078661, latestLedger: 6199620 };
  const off = fakeRpc([]);
  ok("fewer than two accounts is no canary, and nothing is asked", (await scanCanary(off.call, TESTNET_ESCROW, [CANARY_A])).state === "off" && (await scanCanary(off.call, TESTNET_ESCROW, [CANARY_A, CANARY_A, "G123"])).state === "off" && off.calls.length === 0);
  const two = fakeRpc([{ events: [REAL_DEPOSIT], cursor: cursorAt(6190900), latestLedger: 6199620 }, { events: [REAL_CLAIM], cursor: cursorAt(6199620), latestLedger: 6199620 }], HEALTH);
  const scanned = await scanCanary(two.call, TESTNET_ESCROW, [CANARY_A, CANARY_B], { now: () => NOW });
  ok(
    "the scan starts a day and a bit back, follows the cursor to the latest ledger and finds the run",
    scanned.state === "run" && scanned.run.ok && scanned.run.seconds === 15 && scanned.complete && scanned.fromLedger === 6199620 - CANARY_WINDOW_LEDGERS && scanned.toLedger === 6199620 && same(scanned.accounts, [CANARY_A, CANARY_B]),
    JSON.stringify(scanned),
  );
  const first = two.calls[1]!.params as { startLedger: number; filters: unknown; pagination: { limit: number } };
  const second = two.calls[2]!.params as { startLedger?: number; pagination: { cursor: string } };
  ok("...first call by ledger, the next by cursor alone", two.calls.length === 3 && two.calls[0]!.method === "getHealth" && first.startLedger === 6199620 - CANARY_WINDOW_LEDGERS && same(first.filters, lf) && second.startLedger === undefined && second.pagination.cursor === cursorAt(6190900));
  const young = fakeRpc([{ events: [], cursor: cursorAt(6199620), latestLedger: 6199620 }], { oldestLedger: 6199520, latestLedger: 6199620 });
  const none = await scanCanary(young.call, TESTNET_ESCROW, [CANARY_A, CANARY_B], { now: () => NOW });
  ok("an RPC that keeps less than the window is read from one past its oldest ledger", none.state === "none" && none.complete && none.fromLedger === 6199521 && (young.calls[1]!.params as { startLedger: number }).startLedger === 6199521);
  const cut = fakeRpc([{ events: [...pair, newer], cursor: cursorAt(6198900), latestLedger: 6199620 }, new Error("the RPC answered HTTP 503 to getEvents")], HEALTH);
  const partial = await scanCanary(cut.call, TESTNET_ESCROW, [CANARY_A, CANARY_B], { now: () => NOW });
  ok(
    "a scan that stops short is partial, and a link whose claim may lie in the unread ledgers is not called failed",
    partial.state === "run" && !partial.complete && partial.toLedger === 6198900 && partial.run.ok && partial.run.link === REAL_LINK,
    JSON.stringify(partial),
  );
  const budget = fakeRpc([{ events: [], cursor: cursorAt(6190000), latestLedger: 6199620 }, { events: [], cursor: cursorAt(6195000), latestLedger: 6199620 }, { events: pair, cursor: cursorAt(6199620), latestLedger: 6199620 }], HEALTH);
  const spent = await scanCanary(budget.call, TESTNET_ESCROW, [CANARY_A, CANARY_B], { now: () => NOW, maxCalls: 2 });
  ok("a call budget that runs out is partial too: nothing found is not nothing happened", spent.state === "none" && !spent.complete && spent.toLedger === 6195000);
  let threw = "";
  await scanCanary(fakeRpc([new Error("the RPC answered HTTP 503 to getEvents")], HEALTH).call, TESTNET_ESCROW, [CANARY_A, CANARY_B]).catch((e: Error) => (threw = e.message));
  ok("a first answer that fails is a failure to read, never an empty window", threw === "the RPC answered HTTP 503 to getEvents");
  threw = "";
  await scanCanary(fakeRpc([], { latestLedger: 0 }).call, TESTNET_ESCROW, [CANARY_A, CANARY_B]).catch((e: Error) => (threw = e.message));
  ok("...and so is a getHealth without a ledger window", threw === "getHealth gave no ledger window");
  const noCursor = await scanCanary(fakeRpc([{ events: pair }], HEALTH).call, TESTNET_ESCROW, [CANARY_A, CANARY_B], { now: () => NOW });
  ok("an answer without a cursor proves no further ledger was read", noCursor.state === "run" && !noCursor.complete && noCursor.toLedger === noCursor.fromLedger);

  /* ------------------------------------ [l] ------------------------------------ */
  console.log("\n[l] /safety/data.json: the page's own reads, as JSON");
  ok(
    "a bigint is its decimal string, bytes are hex, a date is ISO-8601, a number that is not finite is null",
    same(jsonSafe({ a: 2n ** 80n, b: new Uint8Array([0, 15, 255]), c: new Date(Date.UTC(2026, 11, 13)), d: Number.NaN, e: Number.POSITIVE_INFINITY }), {
      a: "1208925819614629174706176",
      b: "000fff",
      c: "2026-12-13T00:00:00.000Z",
      d: null,
      e: null,
    }),
  );
  ok("an undefined key is left out, an undefined array slot is null, null stays null", same(jsonSafe({ a: undefined, b: [1, undefined, null], c: null, f: () => 1 }), { b: [1, null, null], c: null }));
  ok("anything that is not plain data throws instead of reading as an empty object", throws(() => jsonSafe({ m: new Map([["k", 1]]) })) && throws(() => jsonSafe(xdr.ScVal.scvVoid())));
  ok(
    "only the host of an endpoint is published, never a path or a query that could hold a key",
    hostOf("https://rpc.example.test:8443/v1/key-in-path?key=in-query") === "rpc.example.test:8443" && hostOf("not a url") === null && hostOf("") === null,
  );

  const PASSPHRASE = "Test SDF Network ; September 2015";
  const netOf = (mainnet: boolean, contract: string): SafetyNet => {
    const urls = {
      rpcUrl: "https://rpc.example.test/v1/key-in-path?key=in-query",
      horizonUrl: "https://horizon.example.test",
      sponsorUrl: "https://sponsor.example.test/base-path",
    };
    return {
      id: mainnet ? "public" : "testnet",
      label: mainnet ? "Real money" : "Practice",
      anchor: mainnet ? "real-money" : "practice",
      mainnet,
      contract,
      passphrase: PASSPHRASE,
      ...urls,
      config: { id: mainnet ? "public" : "testnet", passphrase: PASSPHRASE, contract, legacyContracts: [], isMainnet: mainnet, ...urls },
    };
  };
  const netRead: NetworkSafety = {
    net: netOf(false, TESTNET_ESCROW),
    readAt: "2026-12-11T19:40:00.000Z",
    clock: { ok: true, value: clock! },
    instance: { ok: true, value: { wasmHash: TESTNET_WASM, token: TESTNET_USDC_SAC, liveUntil: 7540000 } },
    owner: { ok: true, value: MAINNET_OWNER_ACCOUNT.signers[0]!.key },
    ownerRules: { ok: true, value: mainOwner! },
    paused: { ok: true, value: false },
    pendingUpgrade: { state: "value", value: { wasmHash: PROPOSED_WASM, notBefore: NOT_BEFORE, proposedAt: PROPOSED_AT } },
    limits: { state: "absent" },
    pendingLimits: { state: "error", reason: "the RPC answered HTTP 503 to simulateTransaction" },
    code: { ok: true, value: { wasmHash: TESTNET_WASM, bytes: 23108, liveUntil: 7540000, meta: [{ key: "binver", val: "0.3.0" }], metaError: null } },
    pendingCode: null,
    balance: { ok: false, reason: "the RPC answered HTTP 503 to getLedgerEntries" },
    issuer: { ok: true, value: { account: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5", canFreeze: true, canClawBack: false } },
    attestation: null,
    pendingAttestation: { status: "none" },
    health: { ok: true, value: th! },
    canary: { ok: true, value: { state: "off" } },
    governance: {
      ok: true,
      value: { events: decoded.filter((e): e is GovernanceEvent => e !== null), fromLedger: 6077915, toLedger: 6198873, oldestLedger: 6077914, latestLedger: 6198873, complete: true },
    },
  };
  const PAGE = "https://getlumenia.com/safety";
  const jsonDoc = safetyJson({ pageUrl: PAGE, generatedAt: "2026-12-11T19:40:05Z", nets: [netOf(true, MAINNET_ESCROW), netRead.net], reads: [null, netRead] });
  const jsonText = JSON.stringify(jsonDoc);
  const [unreadNet, readNet] = [jsonDoc.networks[0]!, jsonDoc.networks[1]!];
  ok(
    "the document names its schema, the page and one entry per configured network, in the page's order",
    jsonDoc.schema === SAFETY_JSON_SCHEMA && jsonDoc.page === PAGE && jsonDoc.generatedAt === "2026-12-11T19:40:05Z" && jsonDoc.networks.length === 2 && unreadNet.id === "public" && readNet.id === "testnet",
  );
  ok(
    "a network that could not be read stays in the list, with no values and the reason",
    unreadNet.values === null && unreadNet.readAt === null && unreadNet.unread === SAFETY_JSON_UNREAD && unreadNet.contract === MAINNET_ESCROW && unreadNet.mainnet === true,
  );
  const jsonValues = readNet.values ?? {};
  ok(
    "every field of the page's record is there, and only those",
    same(Object.keys(jsonValues).sort(), Object.keys(netRead).filter((k) => k !== "net" && k !== "readAt").sort()) && readNet.readAt === netRead.readAt && readNet.unread === undefined,
    Object.keys(jsonValues).join(","),
  );
  ok(
    "each read is handed out untouched: a value, a failed read with its reason, an absent view, a view that errored, a read that was not asked for",
    same(jsonValues.instance, netRead.instance) &&
      same(jsonValues.balance, { ok: false, reason: "the RPC answered HTTP 503 to getLedgerEntries" }) &&
      same(jsonValues.limits, { state: "absent" }) &&
      same(jsonValues.pendingLimits, netRead.pendingLimits) &&
      jsonValues.pendingCode === null &&
      jsonValues.attestation === null &&
      same(jsonValues.pendingUpgrade, netRead.pendingUpgrade) &&
      same(jsonValues.health, netRead.health) &&
      same(jsonValues.governance, netRead.governance),
  );
  ok(
    "the endpoints appear as hosts only: no path, no query, no passphrase, nothing else of the configuration",
    same(readNet.readFrom, { rpc: "rpc.example.test", horizon: "horizon.example.test", health: "sponsor.example.test" }) &&
      !/key-in-path|in-query|base-path|passphrase|legacyContracts|September 2015/.test(jsonText),
  );
  ok("each entry links the section of the page it is the data of", unreadNet.section === `${PAGE}#real-money` && readNet.section === `${PAGE}#practice` && unreadNet.label === "Real money" && readNet.label === "Practice money");
  ok("it survives a JSON round trip unchanged, and its own words are plain ASCII", same(JSON.parse(jsonText), jsonDoc) && jsonDoc.about === SAFETY_JSON_ABOUT && plainAscii(SAFETY_JSON_ABOUT) && plainAscii(SAFETY_JSON_UNREAD));

  console.log("\n[m] the rest of the site says no more than this page does");
  const WEB = new URL("../../", import.meta.url);
  const said = (rel: string) =>
    readFileSync(new URL(rel, WEB), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "") // what is said to a reader, not what the code says about it
      .replace(/<[^>]+>/g, " ")
      .replace(/&apos;/g, "'")
      .replace(/\{" "\}/g, " ")
      .replace(/\s+/g, " ");
  for (const [where, rel, sentence] of [
    ["the landing", "components/site/sections/Trust.tsx", /rules can still be changed, and the safety page shows who can do that and how much notice/],
    ["the guides", "lib/learn.ts", /rules can still be changed[^"]*getlumenia\.com\/safety, shows who can change them and how much notice/],
    ["how it works", "app/(site)/how-it-works/Beats.tsx", /owner can install new code, though[^.]*the safety page reads it from the ledger/],
    ["the terms", "app/(site)/terms/page.tsx", /a contract whose code can still be changed; the safety page shows who/],
    ["the store text", "../extension/store/description.txt", /code can still be changed by its owner, which is us; https:\/\/getlumenia\.com\/safety/],
  ] as const) {
    const text = said(rel);
    ok(`${where}: the contract's code can still be changed, and this page says by whom`, sentence.test(text));
    ok(
      "  ...and nothing there says nobody could ever move it, us included, and stops",
      !/no power to move|cannot move it\b|[Nn]obody else(, | can touch it, )including us\b|never with us\. Our/.test(text),
    );
  }

  console.log("\n[n] a copy from hours ago does not stand as the present");
  const site = (rel: string) => readFileSync(new URL(`app/(site)/safety/${rel}`, WEB), "utf8");
  const keptS = (rel: string) => Number(/^export const revalidate = (\d+);$/m.exec(site(rel))?.[1]);
  const handedOut = "2026-12-23T17:47:10Z"; // what the page answered with on 2026-12-23 at 21:47:20 UTC
  const readMs = Date.parse(handedOut);
  ok("the copy handed out four hours after its reading is old", copyIsOld(handedOut, Date.parse("2026-12-23T21:47:20Z")));
  ok(
    "a copy the server still keeps is not, and the limit itself is the last moment that is not",
    !copyIsOld(handedOut, readMs + keptS("page.tsx") * 1000) && !copyIsOld(handedOut, readMs + COPY_OLD_S * 1000) && copyIsOld(handedOut, readMs + COPY_OLD_S * 1000 + 1),
  );
  ok("a visitor's clock that runs behind, or a time that is none, asks for nothing", !copyIsOld(handedOut, readMs - 3_600_000) && !copyIsOld("", readMs) && !copyIsOld("soon", readMs));
  const NEWER = "2026-12-23T21:47:23Z";
  const serverMs = Date.parse("2026-12-23T21:47:24Z");
  ok("the server has a newer copy: it is taken, whatever the clocks say", afterAsking(handedOut, { serverMs, readAt: NEWER }) === "take" && afterAsking(handedOut, { serverMs: NaN, readAt: NEWER }) === "take");
  ok("the server still has the same old copy, or an older one: ask again", afterAsking(handedOut, { serverMs, readAt: handedOut }) === "ask-again" && afterAsking(NEWER, { serverMs: serverMs + 3_600_000, readAt: handedOut }) === "ask-again");
  ok("by the server's clock the copy is recent: only the visitor's clock runs ahead, so nothing is said", copyIsOld(NEWER, serverMs + 3_600_000) && afterAsking(NEWER, { serverMs, readAt: NEWER }) === "not-old");
  ok("a request that was lost, an answer without a time, or one that is not the page, does not end the asking", afterAsking(handedOut, null) === "ask-again" && afterAsking(NEWER, { serverMs: NaN, readAt: NEWER }) === "ask-again" && afterAsking(handedOut, { serverMs, readAt: readAtOf("<html>Checking your browser</html>") }) === "ask-again");
  ok("the reading time is found in the page's own HTML", readAtOf(`<p>Read. <span aria-live="polite" data-read-at="${NEWER}">The page`) === NEWER);
  const waitsMs = ASK_AFTER_MS.reduce((sum, ms) => sum + ms, 0);
  const ceilingS = Number(/^export const maxDuration = (\d+);$/m.exec(site("page.tsx"))?.[1]);
  ok(
    "it asks at once, then leaves a read the time it takes, and asks a last time after the server's ceiling for one",
    ASK_AFTER_MS[0] === 0 && (ASK_AFTER_MS[1] ?? 0) >= 3_000 && waitsMs > ceilingS * 1000 && ASK_AFTER_MS.length <= 8,
    `${waitsMs} ms, ceiling ${ceilingS} s`,
  );
  ok("the page hands over when it was read, and links the data and the feed by the same paths", /<ReadAgain readAt=\{readAt\} \/>/.test(site("page.tsx")) && /data-read-at=\{readAt\}/.test(site("ReadAgain.tsx")) && DATA_PATH === "/safety/data.json" && FEED_PATH === "/safety/feed.xml");
  ok("the data is kept as long as the page, and says of itself that a first answer can be the last copy", keptS("data.json/route.ts") === keptS("page.tsx") && /first answer is the last copy: `generatedAt` says when/.test(SAFETY_JSON_ABOUT));

  console.log(`\n${failed === 0 ? "PASS" : "FAIL"} SAFETY SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

void scanAndFeed();
