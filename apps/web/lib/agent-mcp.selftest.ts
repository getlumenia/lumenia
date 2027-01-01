/**
 * Agent MCP self-test: the tool surface an AI agent sees, driven through a real MCP client over an
 * in-memory transport, with the ledger and the sponsor replaced by stubs. Pins what the tools
 * promise (a link comes back with its id and expiry; bad amounts are refused before anything is
 * built; reclaim goes to the right drop; nothing starts without the agent's own key). The surface
 * check holds that the four tools are the only ones, and that no resource hands out a stored link.
 *
 * RUN: pnpm --filter @lumenia/web test:agentmcp   (offline, no keys)
 */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { Keypair } from "@stellar/stellar-sdk";
import { fileBudget } from "./agent-budget";
import { copy } from "./copy";
import { DepositRefusedError } from "./deposit-refusal";
import { buildAgentServer, depsFromEnv, type AgentDeps } from "./agent-mcp";
import { DepositUncertainError } from "./lumendrop";
import { localSignerFromSeed } from "./signer";

let passed = 0;
let failed = 0;
function ok(name: string, cond: boolean, detail = "") {
  console.log(`  ${cond ? "✔" : "✗"} ${name}${detail ? `  (${detail})` : ""}`);
  cond ? passed++ : failed++;
}

const kp = Keypair.random();
const calls: { createLink: unknown[]; reclaim: unknown[]; list: string[][] } = { createLink: [], reclaim: [], list: [] };
/** What the stubbed escrow answers about the links it is asked about. */
const OLD_LINK = "cd".repeat(32);
let dueLinks: string[] = [];
let unreadLinks: string[] = [];
/** When true, the stub answers a take-back the way /v2-reclaim's 202 reaches reclaimV2. */
let unconfirmedReclaim = false;
/** When set, the stub fails the way lumendrop fails AFTER the POST: the hook has run, then this is thrown. */
let afterPrepared: (() => Error) | null = null;
/** When set, the fake escrow call fails with this BEFORE onPrepared: refused while simulating, nothing signed. */
let beforePrepared: (() => Error) | null = null;
const LINK_HEX = "ab".repeat(32);
const DEADLINE = 1_800_000_000_000;

// Where this test's clock starts.
const T0 = Date.parse("2026-11-11T12:00:00.000Z");
// What this agent has sent today: the real record, in a directory of this run, on a clock this test moves.
const spentDir = mkdtempSync(join(tmpdir(), "lumenia-agent-selftest-"));
const spentFile = join(spentDir, "data", "testnet.json");
let spendNowMs = T0;
const budgetOf = (limit: number) => fileBudget(spentFile, limit, () => spendNowMs);
/** What the stubbed sponsor says about itself. */
let health: { ok: boolean; network?: string } | null = { ok: true, network: "testnet" };

const deps: AgentDeps = {
  signer: localSignerFromSeed(kp.rawSecretKey()),
  network: "testnet",
  budget: budgetOf(1_000),
  sponsorUrl: "https://sponsor.invalid",
  webOrigin: "https://getlumenia.com",
  networkLabel: "testnet (practice money)",
  createLink: async (o) => {
    calls.createLink.push(o);
    if (beforePrepared) throw beforePrepared();
    // The private shape (lib/lumendrop.ts v2LinkUrl): no amount in the link, the name after the key.
    const link = `${o.webOrigin}/v2/c/${LINK_HEX}#SECRETFRAGMENT&s=${encodeURIComponent(o.from)}`;
    // As createV2Link does: the hook, with the link, before anything is posted.
    await o.onPrepared?.({ link, linkHex: LINK_HEX, sender: "G" + "A".repeat(55), retrySafeAfter: DEADLINE, innerHash: "cd".repeat(32), sequence: "101", expiry: o.expiry ?? 0, group: false, amount: o.amount });
    if (afterPrepared) throw afterPrepared();
    return { link, linkHex: LINK_HEX, hash: "deadbeef" };
  },
  listReclaimable: async (_sender, linkHexes) => {
    calls.list.push(linkHexes);
    return {
      rows: linkHexes.filter((l) => dueLinks.includes(l)).map((linkHex) => ({ linkHex, usd: "2.00", expiry: 1_700_000_000 })),
      unread: linkHexes.filter((l) => unreadLinks.includes(l)),
    };
  },
  reclaim: async (o) => {
    calls.reclaim.push(o);
    return unconfirmedReclaim ? { hash: "feedface", confirmed: false } : { hash: "feedface", confirmed: true };
  },
  usdcBalance: async () => "12.34",
  sponsorHealth: async () => health,
};

const ALL_TOOLS = "agent_status,create_payment_link,list_reclaimable,reclaim_link";
type ToolResult = Awaited<ReturnType<Client["callTool"]>>;
const textOf = (r: ToolResult) => ((((r as { content?: unknown }).content ?? []) as { type: string; text?: string }[]).find((c) => c.type === "text")?.text ?? "");

console.log("============================================================");
console.log(" SELF-TEST - agent-as-sender MCP (D14)");
console.log("============================================================\n");

async function main() {
  const server = buildAgentServer(deps);
  const [clientT, serverT] = InMemoryTransport.createLinkedPair();
  await server.connect(serverT);
  const client = new Client({ name: "selftest", version: "0" });
  await client.connect(clientT);

  console.log("[surface] the four tools, and only those");
  {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    ok("tools are create_payment_link, list_reclaimable, reclaim_link and agent_status, and no other", names.join(",") === ALL_TOOLS, names.join(","));
    const create = tools.find((t) => t.name === "create_payment_link");
    ok("create_payment_link says the fragment is the bearer key", /bearer key/.test(create?.description ?? ""));
    ok("...and what brings unclaimed money back, on either kind of escrow", /0\.4\.0 and later/.test(create?.description ?? "") && /older escrow nothing is automatic, and reclaim_link/.test(create?.description ?? ""));
    const asks = tools.filter((t) => t.annotations?.destructiveHint === true).map((t) => t.name).sort();
    ok("the tool that pays, and only that one, tells the host to ask its person first", asks.join(",") === "create_payment_link", asks.join(","));
    ok("  ...and create_payment_link says when to ask, and what may be sent in a day", /ask them first/.test(create?.description ?? "") && /1000\.00 in any 24 hours/.test(create?.description ?? ""));
    // This server keeps no link and offers no resource: asking for the list is refused, or empty.
    const uris = await client.listResources().then(
      (r) => r.resources.map((x) => x.uri).sort().join(","),
      () => "",
    );
    ok("no resource is offered: no stored link can be read through this server", uris === "", uris);
  }

  console.log("\n[create] a link comes back with its id, amount, sender and expiry");
  {
    const r = await client.callTool({ name: "create_payment_link", arguments: { amount: "2", note: "Ayse's translation" } });
    const sc = r.structuredContent as { link: string; linkHex: string; amount: string; from: string; sender: string; expiresAt: string } | undefined;
    ok("not an error", r.isError !== true);
    ok("the link is returned to the agent, fragment included", typeof sc?.link === "string" && sc.link.includes("#SECRETFRAGMENT"));
    ok("the amount is normalised to two decimals", sc?.amount === "2.00" && (calls.createLink[0] as { amount: string }).amount === "2.00");
    ok("the note becomes the sender name", sc?.from === "Ayse's translation");
    ok("the sender is the agent's own key", sc?.sender === kp.publicKey());
    const exp = Date.parse(sc?.expiresAt ?? "");
    ok("expiry defaults to about 7 days", Math.abs(exp - Date.now() - 7 * 24 * 3600 * 1000) < 60_000, sc?.expiresAt);
    ok("the escrow was asked with the sponsor and origin configured", (calls.createLink[0] as { sponsorUrl: string; webOrigin: string }).sponsorUrl === deps.sponsorUrl && (calls.createLink[0] as { webOrigin: string }).webOrigin === deps.webOrigin);
    const text = textOf(r);
    ok("the text names the network so the agent cannot confuse practice and real money", /testnet \(practice money\)/.test(text));
    ok("the escrow is handed a hook that keeps the link BEFORE the POST", typeof (calls.createLink[0] as { onPrepared?: unknown }).onPrepared === "function");
    ok("  ...and the structure says confirmed:true", (r.structuredContent as { confirmed?: boolean }).confirmed === true);
  }

  console.log("\n[create, undecided] the link kept before the POST comes back when the answer decides nothing");
  {
    const link = `https://getlumenia.com/v2/c/${LINK_HEX}#SECRETFRAGMENT`;
    // The relay's 202, settled by the escrow as "not yet": lumendrop throws the uncertain error.
    afterPrepared = () => new DepositUncertainError(LINK_HEX, link, DEADLINE);
    const r = await client.callTool({ name: "create_payment_link", arguments: { amount: "2", note: "Ayse's translation" } });
    const sc = r.structuredContent as { link?: string; linkHex?: string; confirmed?: boolean; retrySafeAfter?: number | null; amount?: string; expiresAt?: string } | undefined;
    ok("a deposit the escrow has not shown yet is not an error", r.isError !== true);
    ok("  ...it carries the link, fragment included, its id and confirmed:false", sc?.link === link && sc?.linkHex === LINK_HEX && sc?.confirmed === false && sc?.amount === "2.00" && typeof sc?.expiresAt === "string");
    ok("  ...and the deadline after which an empty escrow means nothing moved", sc?.retrySafeAfter === DEADLINE);
    const text = textOf(r);
    ok("  ...the text says accepted and not yet confirmed, carries the link, and says not to make another", /not yet confirmed/.test(text) && text.includes(link) && /Do not create another link/.test(text) && /reclaim_link/.test(text));
    ok("  ...and never 'Link ready'", !/Link ready/.test(text));

    // An escrow read empty at the bare deadline by this machine's clock, after the hook ran: the
    // link is kept, so it goes back with confirmed:false rather than being lost with the throw.
    afterPrepared = () => new Error("/v2-deposit -> not submitted: {}");
    const empty = await client.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
    const emptySc = empty.structuredContent as { link?: string; confirmed?: boolean; retrySafeAfter?: number | null } | undefined;
    ok("an escrow read empty at the deadline, after the hook ran, hands back the kept link as confirmed:false", empty.isError !== true && emptySc?.confirmed === false && emptySc?.link?.includes("#SECRETFRAGMENT") === true && emptySc?.retrySafeAfter === DEADLINE);
    ok("  ...and says so", /not yet confirmed/.test(textOf(empty)));

    // A stated refusal after the hook ran: nothing was submitted, so it is a refusal and no link.
    afterPrepared = () => new Error('/v2-deposit -> 403: {"error":"this wallet is not on the pilot allowlist yet"}');
    const refused = await client.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
    ok("a stated refusal after the hook ran is a refusal carrying the sponsor's words, with no link", refused.isError === true && /pilot allowlist/.test(textOf(refused)) && refused.structuredContent === undefined && !textOf(refused).includes("SECRETFRAGMENT"));
    afterPrepared = () => new Error('/v2-deposit -> 400: {"error":"amount above the cap"}');
    const capped = await client.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
    ok("  ...a 400 too", capped.isError === true && /above the cap/.test(textOf(capped)));
    afterPrepared = null;

    // The escrow's own limits (LumenDrop 0.4.0) refuse in the simulation, before the hook: the agent
    // reads the sentence people read, not a contract error number.
    beforePrepared = () => new DepositRefusedError("deposit", "HostError: Error(Contract, #17)\n\nEvent log (newest first): ...");
    const overLimit = await client.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
    ok("over the escrow's limit for one link: a refusal in plain words, with no link and no contract error", overLimit.isError === true && textOf(overLimit).includes(copy.errors.linkLimit) && !/Contract|HostError|#17/.test(textOf(overLimit)) && overLimit.structuredContent === undefined, textOf(overLimit));
    beforePrepared = () => new DepositRefusedError("deposit", "HostError: Error(Contract, #2)");
    const odd = await client.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
    ok("  ...any other refusal keeps the error as it is, for whoever runs the agent", odd.isError === true && /Error\(Contract, #2\)/.test(textOf(odd)), textOf(odd));
    beforePrepared = null;
  }

  console.log("\n[refuse] bad amounts never reach the escrow");
  {
    const before = calls.createLink.length;
    for (const [amount, why] of [["abc", "not a number"], ["2.005", "three decimals"], ["0", "zero"], ["0.001", "below a cent"], ["101", "above the local ceiling"]] as const) {
      const r = await client.callTool({ name: "create_payment_link", arguments: { amount } });
      ok(`"${amount}" (${why}) is refused`, r.isError === true, ((r.content as { text?: string }[])[0]?.text ?? "").slice(0, 60));
    }
    ok("...and nothing was built for any of them", calls.createLink.length === before);
    const r = await client.callTool({ name: "create_payment_link", arguments: { amount: "2", expiryHours: 0 } });
    ok("an expiry of 0 hours is refused by the schema", r.isError === true);
  }

  console.log("\n[network] a payment goes to the sponsor of the agent's own network, or nowhere");
  {
    const before = calls.createLink.length;
    const pay = () => client.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
    health = { ok: true, network: "mainnet" };
    const other = await pay();
    ok("a sponsor of the other network: refused, both networks named", other.isError === true && /serves mainnet and this agent sends on testnet/.test(textOf(other)) && /Nothing was sent/.test(textOf(other)), textOf(other));
    health = { ok: true };
    ok("a sponsor that does not name its network: refused", (await pay()).isError === true);
    health = null;
    const silent = await pay();
    ok("a sponsor that does not answer: refused, not reported as undecided", silent.isError === true && /did not answer/.test(textOf(silent)) && /Nothing was sent/.test(textOf(silent)), textOf(silent));
    health = { ok: true, network: "testnet" };
    ok("...and nothing was built for any of them", calls.createLink.length === before);
  }

  console.log("\n[budget] what this agent may send in a day, kept on disk");
  {
    spendNowMs += 25 * 3_600_000; // what the checks above sent is out of the window
    const [c3, s3] = InMemoryTransport.createLinkedPair();
    await buildAgentServer({ ...deps, budget: budgetOf(5) }).connect(s3);
    const small = new Client({ name: "selftest-budget", version: "0" });
    await small.connect(c3);
    const pay = (amount: string) => small.callTool({ name: "create_payment_link", arguments: { amount } });
    const left = async () => (await small.callTool({ name: "agent_status", arguments: {} })).structuredContent as { leftToday: string | null };
    ok("a day starts with all of it", (await left()).leftToday === "5.00");
    ok("2 of 5 goes through, and agent_status says 3 are left", (await pay("2")).isError !== true && (await left()).leftToday === "3.00");
    const built = calls.createLink.length;
    const over = await pay("3.01");
    ok("one cent too many is refused with the numbers, before anything is built", over.isError === true && /may send 5\.00 USDC in any 24 hours and has 3\.00 left/.test(textOf(over)) && calls.createLink.length === built, textOf(over));
    afterPrepared = () => new Error('/v2-deposit -> 403: {"error":"not on the list"}');
    await pay("3");
    afterPrepared = null;
    ok("a payment the sponsor refused is given back", (await left()).leftToday === "3.00");
    beforePrepared = () => new DepositRefusedError("deposit", "HostError: Error(Contract, #17)");
    await pay("3");
    beforePrepared = null;
    ok("  ...and one that failed before it was signed", (await left()).leftToday === "3.00");
    afterPrepared = () => new DepositUncertainError(LINK_HEX, "https://getlumenia.com/v2/c/x#y", DEADLINE);
    await pay("1");
    afterPrepared = null;
    ok("one that nobody could decide stays counted", (await left()).leftToday === "2.00");
    ok("a restart does not start a new day: the record is on disk", budgetOf(5).left() === 2);
    ok("  ...for its owner alone, with amounts and times and nothing else", (statSync(spentFile).mode & 0o077) === 0 && JSON.stringify(JSON.parse(readFileSync(spentFile, "utf8"))) === JSON.stringify([{ at: spendNowMs, cents: 200 }, { at: spendNowMs, cents: 100 }]));
    spendNowMs += 24 * 3_600_000 - 1;
    ok("a moment before the day is over it still counts", budgetOf(5).left() === 2);
    spendNowMs += 1;
    ok("  ...and a day later it does not", budgetOf(5).left() === 5);
    writeFileSync(spentFile, "[{]");
    const damaged = await pay("1");
    ok("a record that cannot be read stops the payment", damaged.isError === true && /damaged/.test(textOf(damaged)) && /Nothing was sent/.test(textOf(damaged)) && calls.createLink.length === built + 3, textOf(damaged));
    ok("  ...and agent_status says that it is not known, never the full amount", (await left()).leftToday === null);
    writeFileSync(spentFile, "[]");
    ok("a limit of 0 refuses everything", budgetOf(0).take(0.01) === null);
    await small.close();
  }

  console.log("\n[reclaim] the window list and the take-back");
  {
    /* The link made further up is the one asked about: nobody had to name it. The refused ones that
       ran the hook first (the pilot list, the cap) share its id in this stub and take it off the
       list again, so it is made once more here. */
    await client.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
    const listed = async (args: Record<string, unknown> = {}) => {
      const r = await client.callTool({ name: "list_reclaimable", arguments: args });
      return { text: textOf(r), sc: r.structuredContent as { reclaimable: { linkHex: string }[]; unread: string[]; asked: number }, error: r.isError === true };
    };
    const early = await listed();
    ok("the escrow is asked about the link this server made, with nobody naming it", JSON.stringify(calls.list.at(-1)) === JSON.stringify([LINK_HEX]) && early.sc.asked === 1);
    ok("  ...one still inside its time is nothing to take back, said of the links that were asked about", early.sc.reclaimable.length === 0 && /Nothing to take back among the 1 link asked about/.test(early.text), early.text);
    ok("  ...and the answer says what this server does not remember", /only the links it made since it started/.test(early.text) && /reclaim_link/.test(early.text));
    dueLinks = [LINK_HEX, OLD_LINK];
    const due = await listed();
    ok("expired, unclaimed links are listed", due.sc.reclaimable.length === 1 && due.sc.reclaimable[0]!.linkHex === LINK_HEX && due.text.includes(`${LINK_HEX}: 2.00 USDC`), due.text);
    ok("  ...and no link key is in the list", !due.text.includes("SECRETFRAGMENT") && !JSON.stringify(due.sc).includes("SECRETFRAGMENT"));
    const older = await listed({ linkHexes: [OLD_LINK, LINK_HEX] });
    ok("a link from before this server started is asked about when it is named, each id once", JSON.stringify(calls.list.at(-1)) === JSON.stringify([LINK_HEX, OLD_LINK]) && older.sc.reclaimable.length === 2);
    dueLinks = [];
    unreadLinks = [LINK_HEX];
    const blind = await listed();
    ok("an escrow that could not be asked is said as that, never as nothing to take back", blind.sc.unread.length === 1 && /could not be asked/.test(blind.text) && !/Nothing to take back/.test(blind.text), blind.text);
    unreadLinks = [];
    const badId = await listed({ linkHexes: ["nope"] });
    ok("a malformed id is refused by the schema", badId.error);
    {
      // A server that has made nothing, or only links that were refused, has nothing to ask about.
      const [c2, s2] = InMemoryTransport.createLinkedPair();
      await buildAgentServer(deps).connect(s2);
      const fresh = new Client({ name: "selftest-fresh", version: "0" });
      await fresh.connect(c2);
      const asks = calls.list.length;
      const none = await fresh.callTool({ name: "list_reclaimable", arguments: {} });
      ok("a server that made no link asks nothing and does not say there is nothing to take back", calls.list.length === asks && /No link to ask about/.test(textOf(none)) && !/Nothing to take back/.test(textOf(none)), textOf(none));
      afterPrepared = () => new Error('/v2-deposit -> 403: {"error":"this wallet is not on the pilot allowlist yet"}');
      await fresh.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
      afterPrepared = null;
      await fresh.callTool({ name: "list_reclaimable", arguments: {} });
      ok("  ...and a link the sponsor refused is not kept", calls.list.length === asks);
      afterPrepared = () => new DepositUncertainError(LINK_HEX, "https://getlumenia.com/v2/c/x#y", DEADLINE);
      await fresh.callTool({ name: "create_payment_link", arguments: { amount: "2" } });
      afterPrepared = null;
      await fresh.callTool({ name: "list_reclaimable", arguments: {} });
      ok("  ...while one whose deposit is still undecided is", JSON.stringify(calls.list.at(-1)) === JSON.stringify([LINK_HEX]));
      await fresh.close();
    }
    const r = await client.callTool({ name: "reclaim_link", arguments: { linkHex: "cd".repeat(32) } });
    ok("reclaim returns the hash", (r.structuredContent as { hash: string }).hash === "feedface");
    ok("...for that drop, signed by the agent's key, through the sponsor", (calls.reclaim[0] as { linkHex: string; sponsorUrl: string; signer: { publicKey(): string } }).linkHex === "cd".repeat(32) && (calls.reclaim[0] as { signer: { publicKey(): string } }).signer.publicKey() === kp.publicKey());
    const bad = await client.callTool({ name: "reclaim_link", arguments: { linkHex: "nope" } });
    ok("a malformed link id is refused by the schema", bad.isError === true);

    // The relay's 202: the take-back is on the network and not yet seen landing. Not "Reclaimed".
    unconfirmedReclaim = true;
    const pending = await client.callTool({ name: "reclaim_link", arguments: { linkHex: "cd".repeat(32) } });
    unconfirmedReclaim = false;
    const pendingText = textOf(pending);
    ok("a 202 take-back says 'accepted, not yet confirmed (tx ...)'", /accepted, not yet confirmed \(tx feedface\)/.test(pendingText), pendingText.slice(0, 80));
    ok("  ...and never 'Reclaimed'", !/Reclaimed/.test(pendingText));
    ok("  ...and carries confirmed:false for an agent that reads the structure", (pending.structuredContent as { confirmed?: boolean }).confirmed === false);
    const done = await client.callTool({ name: "reclaim_link", arguments: { linkHex: "cd".repeat(32) } });
    ok("a 200 take-back is reported as reclaimed, confirmed:true", (done.structuredContent as { confirmed?: boolean }).confirmed === true);
  }

  console.log("\n[status] the agent can see where it stands");
  {
    const r = await client.callTool({ name: "agent_status", arguments: {} });
    const sc = r.structuredContent as { address: string; usdc: string; sponsorOk: boolean };
    ok("address, balance and sponsor reachability", sc.address === kp.publicKey() && sc.usdc === "12.34" && sc.sponsorOk === true);
  }

  console.log("\n[env] nothing starts without the agent's own key");
  {
    delete process.env.LUMENIA_AGENT_SECRET;
    let threw = "";
    try {
      depsFromEnv();
    } catch (e) {
      threw = (e as Error).message;
    }
    ok("no secret -> refused", /LUMENIA_AGENT_SECRET/.test(threw));
    process.env.LUMENIA_AGENT_SECRET = "not-a-secret";
    threw = "";
    try {
      depsFromEnv();
    } catch (e) {
      threw = (e as Error).message;
    }
    ok("a malformed secret -> refused", /LUMENIA_AGENT_SECRET/.test(threw));
    process.env.LUMENIA_AGENT_SECRET = kp.secret();
    const d = depsFromEnv();
    ok("a real secret -> the agent's address, on the testnet sponsor by default", d.signer.publicKey() === kp.publicKey() && /testnet/.test(d.networkLabel) && d.sponsorUrl.startsWith("https://"));
    ok("  ...with a limit of 50 a day when the operator names none", d.network === "testnet" && d.budget.limit === 50);
    delete process.env.LUMENIA_WEB_ORIGIN;
    const home = depsFromEnv().webOrigin;
    ok("its links open on the website", home === "https://getlumenia.com", home);
    process.env.LUMENIA_WEB_ORIGIN = "https://staging.getlumenia.com/";
    const staging = depsFromEnv().webOrigin;
    ok("  ...or on the site LUMENIA_WEB_ORIGIN names, without its last slash", staging === "https://staging.getlumenia.com", staging);
    delete process.env.LUMENIA_WEB_ORIGIN;
    process.env.LUMENIA_AGENT_DATA_DIR = spentDir;
    process.env.LUMENIA_AGENT_DAILY_BUDGET_USDC = "12.5";
    const own = depsFromEnv();
    ok("the operator's own limit and directory are used", own.budget.limit === 12.5 && own.budget.left() === 12.5);
    process.env.LUMENIA_AGENT_DAILY_BUDGET_USDC = "a lot";
    threw = "";
    try {
      depsFromEnv();
    } catch (e) {
      threw = (e as Error).message;
    }
    ok("a limit that is not an amount -> refused, never no limit", /LUMENIA_AGENT_DAILY_BUDGET_USDC/.test(threw));
    delete process.env.LUMENIA_AGENT_DAILY_BUDGET_USDC;

    /* Mainnet, in a process of its own: lib/network.ts reads its settings once, when it loads. */
    const onMainnet = (env: Record<string, string>) => {
      const code = 'import("./lib/agent-mcp.ts").then((m) => { const d = m.depsFromEnv(); console.log(JSON.stringify([d.network, d.sponsorUrl])); }).catch((e) => console.log(e.message));';
      const run = spawnSync(process.execPath, [...process.execArgv, "-e", code], {
        encoding: "utf8",
        env: { ...process.env, NEXT_PUBLIC_STELLAR_NETWORK: "mainnet", NEXT_PUBLIC_SPONSOR_URL: "https://testnet-sponsor.invalid", ...env },
      });
      return run.stdout.trim() || run.stderr.trim();
    };
    const real = onMainnet({ NEXT_PUBLIC_LUMENDROP_CONTRACT_MAINNET: "C" + "A".repeat(55), NEXT_PUBLIC_SPONSOR_URL_MAINNET: "https://mainnet-sponsor.invalid/" });
    ok("on mainnet the mainnet sponsor is used, whatever NEXT_PUBLIC_SPONSOR_URL says", real === '["mainnet","https://mainnet-sponsor.invalid"]', real.slice(0, 160));
    const half = onMainnet({ NEXT_PUBLIC_LUMENDROP_CONTRACT_MAINNET: "", NEXT_PUBLIC_SPONSOR_URL_MAINNET: "" });
    ok("  ...and mainnet without its own settings does not start", /mainnet needs NEXT_PUBLIC_LUMENDROP_CONTRACT_MAINNET/.test(half), half.slice(0, 160));
  }

  await client.close();
  await server.close();
  console.log(`\n${failed === 0 ? "✅" : "❌"} AGENT MCP SELF-TEST ${passed}/${passed + failed}`);
  if (failed > 0) process.exit(1);
}

void main();
