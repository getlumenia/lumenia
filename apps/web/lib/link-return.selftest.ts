/**
 * Link-return self-test: the sender's side of LumenDrop 0.4.0's returns (lib/link-return.ts).
 *
 *   [a] the sponsor's answer, read strictly: "returned" only with the transaction that did it
 *   [b] whether an escrow sends links home, from what a simulated return says
 *   [c] the receipts this device keeps
 *   [d] what the app does when it opens: paced, gated on the escrow, bounded, never a signature
 *   [e] what /sent says about a link's way home, and its one ask per page load
 *   [f] the links that ended while the app was closed: which are still asked about, and which never
 *   [g] which money in was a link coming back: named only where nothing else can explain the row
 *   [h] opening the app asks about both, held links first, and tells the open screens once
 *
 * RUN: pnpm --filter @lumenia/web test:linkreturn   (offline, no keys, no network)
 */
import { readFileSync } from "node:fs";
import {
  askForReturn,
  askOnceAboutSent,
  homeView,
  markCameBack,
  noteNothing,
  readNothingNotes,
  shouldAskOnSent,
  unexplainedSends,
  withReturns,
  MAX_RECEIPTS,
  MAX_RETURNS_PER_OPEN,
  readReturnAnswer,
  readReturnReceipts,
  receiptOfAnswer,
  rememberReturn,
  RETURN_ASK_INTERVAL_MS,
  returnExpiredOnOpen,
  returnReceiptOf,
  type LinkReturnReceipt,
  type ReturnAnswer,
} from "./link-return";
import type { ActivityItem } from "./horizon";
import type { NetworkConfig } from "./network";
import { netKey } from "./scoped-store";
import type { SentRecord } from "./sent-links";
import { supportFromSimulation, type ReclaimableV2 } from "./lumendrop";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  console.log(`  ${cond ? "ok  " : "FAIL"} ${name}${detail ? `  (${detail})` : ""}`);
  if (cond) passed++;
  else failed++;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** A minimal localStorage (node has none). */
const store = new Map<string, string>();
(globalThis as unknown as { localStorage: Storage }).localStorage = {
  getItem: (k: string) => store.get(k) ?? null,
  setItem: (k: string, v: string) => void store.set(k, String(v)),
  removeItem: (k: string) => void store.delete(k),
  clear: () => store.clear(),
  key: (i: number) => [...store.keys()][i] ?? null,
  get length() {
    return store.size;
  },
} as Storage;

const H = "ab".repeat(32);
const L1 = "11".repeat(32);
const L2 = "22".repeat(32);
const L3 = "33".repeat(32);
const NET: NetworkConfig = {
  id: "testnet",
  passphrase: "Test SDF Network ; September 2015",
  horizonUrl: "https://horizon.invalid",
  rpcUrl: "https://rpc.invalid",
  contract: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3",
  legacyContracts: [],
  sponsorUrl: "https://sponsor.invalid/",
  isMainnet: false,
};

async function main() {
  console.log("============================================================");
  console.log(" SELF-TEST - link returns (the sender's side of LumenDrop 0.4.0)");
  console.log("============================================================\n");

  console.log("[a] the sponsor's answer, read strictly");
  const j = (v: unknown) => JSON.stringify(v);
  ok("200 returned with a hash and its second", same(readReturnAnswer(200, j({ status: "returned", hash: H, at: 1_800_000_000 })), { status: "returned", hash: H, at: 1_800_000_000 }));
  ok("200 returned with a hash and no second", same(readReturnAnswer(200, j({ status: "returned", hash: H })), { status: "returned", hash: H }));
  ok("200 returned WITHOUT a readable hash is no return at all", readReturnAnswer(200, j({ status: "returned", hash: "AB".repeat(32) })).status === "unavailable" && readReturnAnswer(200, j({ status: "returned" })).status === "unavailable");
  ok("200 waiting with its second", same(readReturnAnswer(200, j({ status: "waiting", dueAt: 1_800_000_030 })), { status: "waiting", dueAt: 1_800_000_030 }));
  ok("200 waiting without a whole second is unreadable", readReturnAnswer(200, j({ status: "waiting", dueAt: 1.5 })).status === "unavailable");
  ok("200 nothing", readReturnAnswer(200, j({ status: "nothing", why: "settled" })).status === "nothing");
  ok("202 unconfirmed with the hash", same(readReturnAnswer(202, j({ status: "unconfirmed", hash: H })), { status: "unconfirmed", hash: H }));
  ok("404 not-listed", same(readReturnAnswer(404, j({ status: "not-listed" })), { status: "refused", why: "not-listed" }));
  ok("409 failed carries its hash", same(readReturnAnswer(409, j({ status: "failed", hash: H })), { status: "refused", why: "failed", hash: H }));
  ok("409 blocked and 409 unsupported", readReturnAnswer(409, j({ status: "blocked" })).status === "refused" && same(readReturnAnswer(409, j({ status: "unsupported" })), { status: "refused", why: "unsupported" }));
  ok("503, a 500, HTML and an empty body are all 'unavailable'", ["503", "500"].every((c) => readReturnAnswer(Number(c), j({ status: "busy" })).status === "unavailable") && readReturnAnswer(200, "<html>").status === "unavailable" && readReturnAnswer(200, "").status === "unavailable");

  let sent: { url: string; body: unknown } | null = null;
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    sent = { url, body: JSON.parse(String(init?.body ?? "{}")) };
    return new Response(j({ status: "returned", hash: H }), { status: 200 });
  }) as unknown as typeof fetch;
  const asked = await askForReturn({ sponsorUrl: "https://sponsor.invalid/", linkHex: L1.toUpperCase(), group: true }, fakeFetch);
  ok(
    "an ask posts the lower-case link id and its kind, and nothing else: no address, no signature",
    asked.status === "returned" && sent !== null && (sent as { url: string }).url === "https://sponsor.invalid/v2-return" && same((sent as { body: unknown }).body, { linkHex: L1, kind: "pool" }),
    j(sent),
  );
  const thrown = await askForReturn({ sponsorUrl: "https://sponsor.invalid", linkHex: L1 }, (async () => {
    throw new TypeError("fetch failed");
  }) as unknown as typeof fetch);
  ok("a sponsor that does not answer is 'unavailable', never an exception", thrown.status === "unavailable");
  ok("a link id that is not one is never sent", (await askForReturn({ sponsorUrl: "https://s.invalid", linkHex: "zz" }, fakeFetch)).status === "unavailable");

  console.log("\n[b] whether an escrow sends links home");
  ok("0.4.0's own 'nothing here' for a link nobody made: yes", supportFromSimulation("HostError: Error(Contract, #2)\n\nEvent log (newest first): ...") === "yes");
  ok("the VM's missing function on 0.2.0 (seen live 2026-12-11): no", supportFromSimulation("HostError: Error(WasmVm, MissingValue)") === "no");
  /* The app's shell imports lib/link-return.ts on every screen. Its one way to the escrow client (and
     the payment library behind it) is the dynamic import at the moment something is asked. */
  const own = readFileSync(new URL("./link-return.ts", import.meta.url), "utf8");
  ok(
    "the escrow client is fetched when the escrow is asked, never with the module",
    (own.match(/await import\("\.\/lumendrop"\)/g) ?? []).length === 2 && !/^(?:import|export)(?! type)[^;]*from "\.\/lumendrop"/m.test(own),
  );
  ok("any other error, or a simulation that succeeded, is 'unknown'", supportFromSimulation("HostError: Error(Contract, #10)") === "unknown" && supportFromSimulation("timeout") === "unknown" && supportFromSimulation(null) === "unknown");

  console.log("\n[c] the receipts this device keeps");
  store.clear();
  rememberReturn(L1.toUpperCase(), { hash: H, at: 100 });
  ok("a receipt is kept under the lower-case link id and read back", same(returnReceiptOf(L1), { hash: H, at: 100 }));
  rememberReturn(L2, { hash: "nope", at: 100 });
  rememberReturn("zz", { hash: H, at: 100 });
  rememberReturn(L3, { hash: H, at: -1 });
  ok("a bad hash, link id or second is never kept", Object.keys(readReturnReceipts()).length === 1);
  for (let i = 0; i < MAX_RECEIPTS + 5; i++) rememberReturn(i.toString(16).padStart(64, "0"), { hash: H, at: 1_000 + i });
  const kept = readReturnReceipts();
  ok(`at most ${MAX_RECEIPTS} are kept, the newest`, Object.keys(kept).length === MAX_RECEIPTS && !(L1 in kept) && (MAX_RECEIPTS + 4).toString(16).padStart(64, "0") in kept);
  ok("an answer licenses a receipt only when it says returned", same(receiptOfAnswer({ status: "returned", hash: H }, 7), { hash: H, at: 7 }) && receiptOfAnswer({ status: "unconfirmed", hash: H }, 7) === null && receiptOfAnswer({ status: "nothing" }, 7) === null);
  ok("garbage in storage reads as no receipts, never a throw", (() => {
    store.clear();
    store.set(netKey("lumenia.returns"), "{not json");
    const garbled = Object.keys(readReturnReceipts()).length === 0;
    store.set(netKey("lumenia.returns"), JSON.stringify({ [L1]: { hash: H, at: 5 }, [L2]: { hash: H }, nope: { hash: H, at: 5 } }));
    return garbled && same(Object.keys(readReturnReceipts()), [L1]);
  })());

  console.log("\n[d] when the app opens");
  store.clear();
  let clock = 1_800_000_000_000;
  const links: ReclaimableV2[] = [
    { linkHex: L1, usd: "1", expiry: 1 },
    { linkHex: L2, usd: "2", expiry: 1, group: true, slots: 3, taken: 1 },
    { linkHex: L3, usd: "3", expiry: 1 },
  ];
  const calls: Array<{ linkHex: string; group?: boolean }> = [];
  const answers: Record<string, ReturnAnswer> = {
    [L1]: { status: "returned", hash: H, at: 1_799_999_000 },
    [L2]: { status: "unconfirmed", hash: H },
    [L3]: { status: "nothing" },
  };
  const deps = (over: Partial<Parameters<typeof returnExpiredOnOpen>[1]> = {}) => ({
    now: () => clock,
    net: NET,
    support: async () => "yes" as const,
    list: async () => links,
    ask: (async (o: { linkHex: string; group?: boolean }) => {
      calls.push({ linkHex: o.linkHex, group: o.group });
      return answers[o.linkHex] ?? { status: "unavailable" };
    }) as unknown as typeof askForReturn,
    ...over,
  });
  const first = await returnExpiredOnOpen("GSENDER", deps());
  ok("it asked for each of the sender's expired links, a group as a pool", first.ran && first.asked === 3 && same(calls.map((c) => c.group === true), [false, true, false]), j(first));
  ok("only the returned one got a receipt, with the sponsor's second", first.returned === 1 && same(returnReceiptOf(L1), { hash: H, at: 1_799_999_000 }) && returnReceiptOf(L2) === null && returnReceiptOf(L3) === null);
  calls.length = 0;
  clock += RETURN_ASK_INTERVAL_MS - 1;
  const soon = await returnExpiredOnOpen("GSENDER", deps());
  ok("opened again inside ten minutes: nothing is asked", !soon.ran && calls.length === 0 && /a moment ago/.test(soon.why ?? ""));
  clock += 2;
  const no = await returnExpiredOnOpen("GSENDER", deps({ support: async () => "no" }));
  ok("an escrow that cannot send links home: nothing is asked", !no.ran && calls.length === 0 && /does not send links home/.test(no.why ?? ""));
  clock += RETURN_ASK_INTERVAL_MS;
  const unsure = await returnExpiredOnOpen("GSENDER", deps({ support: async () => "unknown" }));
  ok("an escrow we could not ask: nothing is asked", !unsure.ran && calls.length === 0);
  clock += RETURN_ASK_INTERVAL_MS;
  const many: ReclaimableV2[] = Array.from({ length: MAX_RETURNS_PER_OPEN + 3 }, (_, i) => ({ linkHex: (i + 1).toString(16).padStart(64, "a"), usd: "1", expiry: 1 }));
  const bounded = await returnExpiredOnOpen("GSENDER", deps({ list: async () => many, ask: (async () => ({ status: "waiting", dueAt: 1 })) as unknown as typeof askForReturn }));
  ok(`at most ${MAX_RETURNS_PER_OPEN} asks per opening`, bounded.asked === MAX_RETURNS_PER_OPEN);
  clock += RETURN_ASK_INTERVAL_MS;
  let downCalls = 0;
  const down = await returnExpiredOnOpen("GSENDER", deps({ list: async () => many, ask: (async () => {
    downCalls++;
    return { status: "unavailable" };
  }) as unknown as typeof askForReturn }));
  ok("a sponsor that cannot answer stops the asks at the first one", down.asked === 1 && downCalls === 1 && /could not answer/.test(down.why ?? ""));
  clock += RETURN_ASK_INTERVAL_MS;
  const broken = await returnExpiredOnOpen("GSENDER", deps({ list: async () => {
    throw new Error("rpc down");
  } }));
  ok("a list that cannot be read stops quietly, never a throw", broken.asked === 0 && /rpc down/.test(broken.why ?? ""));

  console.log("\n[e] what /sent says about a link's way home");
  const R = { hash: "c".repeat(64), at: 1_700_000_500 };
  const base = { held: true as boolean | null, expiry: 1_700_000_000, nowSec: 1_699_999_000, support: "yes" as const, receipt: null };
  ok("held, before its expiry, on an escrow that sends links home: comes back on that date",
    same(homeView(base), { kind: "comes-back", expiry: 1_700_000_000 }));
  ok("held, past its expiry: on its way back", homeView({ ...base, nowSec: 1_700_000_000 }).kind === "on-its-way");
  ok("a receipt is evidence on its own, whatever the escrow or the read says",
    same(homeView({ ...base, support: "no", held: null, receipt: R }), { kind: "came-back", receipt: R }));
  for (const support of ["no", "unknown"] as const) {
    ok(`escrow answered "${support}": only the take-back sentence`, homeView({ ...base, support }).kind === "take-back");
  }
  ok("no expiry on the record: only the take-back sentence", homeView({ ...base, expiry: undefined }).kind === "take-back");
  ok("an unread link promises nothing", homeView({ ...base, held: null }).kind === "take-back");
  ok("a settled link without a receipt promises nothing", homeView({ ...base, held: false }).kind === "take-back");

  const past = { ...base, nowSec: 1_700_000_001 };
  ok("asks about a held link past its expiry", shouldAskOnSent(past));
  ok("asks about a settled link past its expiry (only the sponsor can say a return settled it)", shouldAskOnSent({ ...past, held: false }));
  ok("never before the expiry", !shouldAskOnSent(base));
  ok("never with a receipt already here", !shouldAskOnSent({ ...past, receipt: R }));
  ok("never on an escrow that has not said yes", !shouldAskOnSent({ ...past, support: "unknown" }) && !shouldAskOnSent({ ...past, support: "no" }));
  ok("never about an unread link", !shouldAskOnSent({ ...past, held: null }));

  store.clear();
  const sentLink = "d".repeat(64);
  let sentAsks = 0;
  const sentAsk = (async (o: { linkHex: string; group?: boolean }) => {
    sentAsks++;
    return o.group ? { status: "nothing" } : { status: "returned", hash: "e".repeat(64), at: 1_700_000_900 };
  }) as unknown as typeof askForReturn;
  const got = await askOnceAboutSent(sentLink.toUpperCase(), { net: { sponsorUrl: "https://s.example" } as NetworkConfig, ask: sentAsk });
  ok("a returned answer comes back as the receipt, and is kept on this device",
    same(got, { hash: "e".repeat(64), at: 1_700_000_900 }) && same(returnReceiptOf(sentLink), got));
  const again = await askOnceAboutSent(sentLink, { net: { sponsorUrl: "https://s.example" } as NetworkConfig, ask: sentAsk });
  ok("the same link is asked about once per page load", again === null && sentAsks === 1);
  const pot = await askOnceAboutSent("f".repeat(64), { group: true, net: { sponsorUrl: "https://s.example" } as NetworkConfig, ask: sentAsk });
  ok("an answer other than returned keeps nothing", pot === null && returnReceiptOf("f".repeat(64)) === null);
  const garbage = await askOnceAboutSent("not-a-link", { net: { sponsorUrl: "https://s.example" } as NetworkConfig, ask: sentAsk });
  ok("a malformed link id is never asked about", garbage === null && sentAsks === 2);
  const sentThrew = await askOnceAboutSent("1".repeat(64), { net: { sponsorUrl: "https://s.example" } as NetworkConfig, ask: (async () => {
    throw new Error("boom");
  }) as unknown as typeof askForReturn });
  ok("an ask that throws hands back null, never a throw", sentThrew === null);

  console.log("\n[f] the links that ended without this device hearing how");
  const DAY = 86_400;
  const EXP = 1_800_000_000; // unix seconds the links below stopped paying out
  const iso = (s: number) => new Date(s * 1000).toISOString();
  const id = (n: number) => n.toString(16).padStart(64, "0");
  const ME = "GME";
  const rec = (n: number, o: Partial<SentRecord> = {}): SentRecord => ({
    balanceId: id(n),
    hasLink: true,
    amount: "5",
    from: "",
    fromAddress: ME,
    at: iso(EXP - 7 * DAY),
    phase: "confirmed",
    expiry: EXP,
    ...o,
  });
  const book = (...rs: SentRecord[]): Record<string, SentRecord> => Object.fromEntries(rs.map((r) => [r.balanceId.slice(-8), r]));
  const NOW = EXP + 3_600;
  const asksAbout = (records: Record<string, SentRecord>, now = NOW, receipts: Record<string, LinkReturnReceipt> = {}, noted: string[] = []) =>
    unexplainedSends(now, records, receipts, noted).map((l) => l.linkHex);
  ok("a link past its expiry with no word about its end is asked about, with its kind", same(unexplainedSends(NOW, book(rec(1), rec(2, { slots: 3 })), {}, []), [
    { linkHex: id(1), group: false, expiry: EXP },
    { linkHex: id(2), group: true, expiry: EXP },
  ]));
  ok("not before its expiry, nor in the half minute after it (the sponsor waits as long)", asksAbout(book(rec(1)), EXP - 1).length === 0 && asksAbout(book(rec(1)), EXP + 29).length === 0 && asksAbout(book(rec(1)), EXP + 30).length === 1);
  ok("not once a receipt is here, nor once the sponsor said there was no return", asksAbout(book(rec(1)), NOW, { [id(1)]: { hash: H, at: EXP + 60 } }).length === 0 && asksAbout(book(rec(1)), NOW, {}, [id(1)]).length === 0);
  ok("not for a link this device took back itself", asksAbout(book(rec(1, { tookBackUsd: "5.0000000" }))).length === 0);
  ok("not ninety days later: the sponsor no longer keeps the receipt", asksAbout(book(rec(1)), EXP + 90 * DAY).length === 1 && asksAbout(book(rec(1)), EXP + 90 * DAY + 1).length === 0);
  ok("a payment to an address has no link, so nothing is asked", asksAbout(book(rec(1, { balanceId: "00000000" + id(1) }))).length === 0);
  ok("a deposit whose tab died before the answer is asked about too: it may have landed", asksAbout(book(rec(1, { phase: "submitted", retrySafeAfter: (EXP - 7 * DAY) * 1000 }))).length === 1);
  const old = rec(1);
  delete old.expiry;
  ok("a record with no expiry on it: after the longest a link can live (seven days and an hour)", asksAbout({ a: old }, EXP + 3_600 + 29).length === 0 && asksAbout({ a: old }, EXP + 3_600 + 30).length === 1);
  ok("  ...and never when it does not say when it was made either", asksAbout({ a: { ...old, at: "yesterday" } }).length === 0);
  ok("newest expiry first, each link once, and anything that is not a record skipped", same(asksAbout({ x: rec(1, { expiry: EXP - 50 }), y: rec(2), z: rec(2, { balanceId: id(2).toUpperCase() }), n: null as unknown as SentRecord, m: "x" as unknown as SentRecord, q: {} as SentRecord }), [id(2), id(1)]));
  store.clear();
  noteNothing(id(1).toUpperCase());
  noteNothing(id(2));
  noteNothing(id(1));
  noteNothing("not-a-link");
  ok("the notes keep each link once, newest last", same(readNothingNotes(), [id(2), id(1)]));
  for (let i = 0; i < MAX_RECEIPTS + 3; i++) noteNothing(id(1_000 + i));
  ok(`  ...at most ${MAX_RECEIPTS} of them`, readNothingNotes().length === MAX_RECEIPTS && !readNothingNotes().includes(id(1)));
  store.set(netKey("lumenia.returns.nothing"), '{"not":"a list"}');
  ok("  ...and garbage in storage reads as no notes, never a throw", same(readNothingNotes(), []));

  console.log("\n[g] which money in was a link coming back");
  const T = EXP + 60; // the second the ledger closed with the return in it
  const row = (n: number, o: Partial<ActivityItem> = {}): ActivityItem => ({ id: `e${n}`, direction: "in", usd: "5.0000000", at: iso(T), ...o });
  const receipts = (...ns: number[]): Record<string, LinkReturnReceipt> => Object.fromEntries(ns.map((n) => [id(n), { hash: H, at: T }]));
  const marks = (items: ActivityItem[], rs: Record<string, LinkReturnReceipt>, records: Record<string, SentRecord>, addresses?: string[]) =>
    markCameBack(items, rs, records, addresses).map((i) => i.cameBack ?? null);
  ok("a row with the return's second and the link's amount is that link coming back", same(marks([row(1)], receipts(1), book(rec(1))), [id(1)]));
  ok("  ...whatever way the amount is written ('5', '5.00', '5.0000000')", ["5", "5.0", "5.00", "5.0000000"].every((amount) => same(marks([row(1)], receipts(1), book(rec(1, { amount }))), [id(1)])));
  ok("no receipt, no claim: the row stays 'received'", same(marks([row(1)], {}, book(rec(1))), [null]));
  ok("another second, another amount or money going out is not it", same(marks([row(1, { at: iso(T + 1) }), row(2, { usd: "4.9999999" }), row(3, { direction: "out" })], receipts(1), book(rec(1))), [null, null, null]));
  ok("two rows of that amount in that second and one link: either could be somebody's payment, so neither is named", same(marks([row(1), row(2)], receipts(1), book(rec(1))), [null, null]));
  const twins = marks([row(1), row(2)], receipts(1, 2), book(rec(1), rec(2)));
  ok("two equal links back in one second with two rows: both are links, one each", twins.every((m) => m !== null) && new Set(twins).size === 2);
  ok("two equal links and one row: one of them went to another account, so nothing is named", same(marks([row(1)], receipts(1, 2), book(rec(1), rec(2))), [null]));
  const potRec = rec(3, { amount: "9", slots: 3, perShare: "3" });
  ok("a group link gives back up to its pot: one pot and one row in that second, and it is named", same(marks([row(1, { usd: "6.0000000" })], receipts(3), book(potRec)), [id(3)]) && same(marks([row(1, { usd: "9.0000000" })], receipts(3), book(potRec)), [id(3)]));
  ok("  ...never for more than the pot held, nor for nothing", same(marks([row(1, { usd: "9.0000001" })], receipts(3), book(potRec)), [null]) && same(marks([row(1, { usd: "0.0000000" })], receipts(3), book(potRec)), [null]));
  ok("  ...nor with a second unexplained row, nor with two pots", same(marks([row(1, { usd: "6" }), row(2, { usd: "2" })], receipts(3), book(potRec)), [null, null]) && same(marks([row(1, { usd: "6" })], receipts(3, 4), book(potRec, rec(4, { amount: "9", slots: 3 }))), [null]));
  ok("a link and a pot back in the same second are told apart by the link's exact amount", same(marks([row(1, { usd: "6" }), row(2)], receipts(1, 3), book(rec(1), potRec)), [id(3), id(1)]));
  ok("a link sent from an account these rows do not cover went back there, not here", same(marks([row(1)], receipts(1), book(rec(1, { fromAddress: "GOTHER" })), [ME]), [null]) && same(marks([row(1)], receipts(1), book(rec(1)), [ME, "GOTHER"]), [id(1)]));
  ok("  ...and a record that does not say which account is still matched by second and amount", same(marks([row(1)], receipts(1), book(rec(1, { fromAddress: undefined })), [ME]), [id(1)]));
  ok("a link this device took back is never told as having come back by itself", same(marks([row(1)], receipts(1), book(rec(1, { tookBackUsd: "5.0000000" }))), [null]));
  ok("an amount that is not a plain decimal is skipped, never guessed", same(marks([row(1), row(2, { usd: "5e0" })], receipts(1), book(rec(1, { amount: "five" }))), [null, null]));
  const input = [row(1)];
  markCameBack(input, receipts(1), book(rec(1)));
  ok("the rows handed in are left as they were", input[0]!.cameBack === undefined);
  store.clear();
  const untouched = [row(1)];
  ok("with nothing kept on this device the very same list comes back", withReturns(untouched, [ME]) === untouched);
  store.set(netKey("lumenia.sent"), JSON.stringify(book(rec(1))));
  rememberReturn(id(1), { hash: H, at: T });
  ok("from what this device keeps: the row is named", withReturns([row(1)], [ME])[0]!.cameBack === id(1));

  console.log("\n[h] opening the app: held links first, then the ones that ended unseen");
  const openWith = async (o: { held?: ReclaimableV2[]; records?: Record<string, SentRecord>; answers?: Record<string, ReturnAnswer>; keep?: boolean }) => {
    if (!o.keep) store.clear();
    if (o.records) store.set(netKey("lumenia.sent"), JSON.stringify(o.records));
    store.delete(netKey("lumenia.returns.asked"));
    const seen: { linkHex: string; group?: boolean }[] = [];
    let told = 0;
    const result = await returnExpiredOnOpen(ME, {
      now: () => NOW * 1000,
      net: NET,
      support: async () => "yes",
      list: async () => o.held ?? [],
      ask: (async (q: { linkHex: string; group?: boolean }) => {
        seen.push({ linkHex: q.linkHex, group: q.group });
        return o.answers?.[q.linkHex] ?? { status: "nothing" };
      }) as unknown as typeof askForReturn,
      announce: () => {
        told += 1;
      },
    });
    return { result, seen, told };
  };
  const heldRow = (n: number): ReclaimableV2 => ({ linkHex: id(n), usd: "5", expiry: EXP });
  const swept = await openWith({ records: book(rec(1)), answers: { [id(1)]: { status: "returned", hash: H, at: T } } });
  ok("a link the sweep sent home while the app was closed is learned of on opening", swept.result.returned === 1 && same(returnReceiptOf(id(1)), { hash: H, at: T }) && swept.told === 1);
  ok("  ...so the money-in row it left reads as that link from then on", withReturns([row(1)], [ME])[0]!.cameBack === id(1));
  const twice = await openWith({ keep: true });
  ok("  ...and the next opening has nothing left to ask", twice.seen.length === 0 && twice.told === 0);
  const claimed = await openWith({ records: book(rec(1), rec(2)), answers: { [id(1)]: { status: "nothing" }, [id(2)]: { status: "refused", why: "not-listed" } } });
  ok("a link that was claimed, or that the sponsor never listed: noted, and nobody is told of a return", claimed.told === 0 && same([...readNothingNotes()].sort(), [id(1), id(2)]));
  ok("  ...and never asked about again", (await openWith({ keep: true })).seen.length === 0);
  const heldOnly = await openWith({ records: book(rec(1)), held: [heldRow(1)], answers: { [id(1)]: { status: "refused", why: "not-listed" } } });
  ok("a link with money still on it is never written off: it is asked about again next time", heldOnly.seen.length === 1 && readNothingNotes().length === 0 && (await openWith({ keep: true, held: [heldRow(1)], answers: { [id(1)]: { status: "nothing" } } })).seen.length === 1 && readNothingNotes().length === 0);
  const order = await openWith({ records: book(rec(1), rec(2), rec(3), rec(4), rec(5), rec(6), rec(7)), held: [heldRow(6), heldRow(7)] });
  ok(`money still on a link goes first, the rest newest first, ${MAX_RETURNS_PER_OPEN} in all`, order.seen.length === MAX_RETURNS_PER_OPEN && same(order.seen.slice(0, 2).map((s) => s.linkHex), [id(6), id(7)]) && order.seen.slice(2).every((s) => ![id(6), id(7)].includes(s.linkHex)));
  const unsureAnswer = await openWith({ records: book(rec(1)), answers: { [id(1)]: { status: "unconfirmed", hash: H } } });
  ok("a return on its way is neither a receipt nor a note: the next opening asks again", unsureAnswer.told === 0 && returnReceiptOf(id(1)) === null && readNothingNotes().length === 0 && (await openWith({ keep: true })).seen.length === 1);
  const potAsk = await openWith({ records: book(rec(3, { slots: 3 })) });
  ok("a group link is asked about as a pool", same(potAsk.seen, [{ linkHex: id(3), group: true }]));

  console.log("\n============================================================");
  if (failed === 0) console.log(` LINK RETURN SELF-TEST PASS (${passed}/${passed})`);
  else console.log(` LINK RETURN SELF-TEST FAIL: ${failed} of ${passed + failed}`);
  console.log("============================================================");
  process.exit(failed === 0 ? 0 : 1);
}

void main();
