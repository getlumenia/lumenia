import { test, expect, type Browser, type BrowserContext, type Page, type TestInfo } from "@playwright/test";
import {
  Account,
  Contract,
  FeeBumpTransaction,
  Keypair,
  Networks,
  TransactionBuilder,
  rpc,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { expectMoneyLanded } from "./landed";
import { cents, mintClaimLink, usd } from "./mintLink";
import { rewriteSponsor } from "./sponsorRewrite";

/**
 * SOW 3 D2: a link nobody claims goes back to its sender by itself (LumenDrop 0.4.0), driven in a
 * real browser against a real escrow, a real sponsor and the real testnet. Nothing is stubbed.
 *
 *   1. one person, the sender's phone OFF: the link expires, the escrow stops paying it out, the
 *      sponsor's scheduled sweep sends the money home, and the sender finds "Came back" on their
 *      home screen, one tap from the transaction, when they open the app again;
 *   2. the sweep NOT running: the sender's app asks for the return itself when it opens, and the
 *      screen it opened on changes to say the money came back, without being loaded again;
 *   3. a group link: one person takes a share, what nobody took comes back.
 *
 * After each, Home, Activity and Notifications tell it as a link coming back, never as money received.
 *
 * In every case the return is then read from the ledger, not from the screen: one call to
 * `return_drop` / `return_pool` on the escrow, for this link, that moved the stored amount to the
 * stored sender, and every signature on it belongs to the account that paid the fee or lent the
 * sequence. None is the sender's.
 *
 * Opt-in, not in the nightly workflow: it needs an escrow on 0.4.0. The escrow is the one the
 * sponsor's /health names, and the web build has to name the same one
 * (NEXT_PUBLIC_LUMENDROP_CONTRACT). Against a local stack, `wrangler dev --test-scheduled`:
 *
 *   WEB_URL=http://localhost:3133 SPONSOR_URL=http://127.0.0.1:8790 \
 *   RETURN_SWEEP_URL=http://127.0.0.1:8790/cdn-cgi/handler/scheduled \
 *     pnpm --filter @lumenia/web exec playwright test e2e/return-home.spec.ts
 *
 * Against a deployed sponsor leave RETURN_SWEEP_URL out: the test then waits for the Worker's own
 * schedule (at most a quarter of an hour), and SPONSOR_REISSUE=1 lets a local web build talk to it.
 *
 * THE ONE THING THAT IS NOT AS IN REAL LIFE: the links here live LINK_LIFE seconds instead of seven
 * days. The escrow accepts any expiry up to a week ahead; the app always asks for the full week (or
 * the closing time chosen for a group). So the page's clock is set back for the single moment the
 * expiry is computed and put right before the next line runs (`shortLife` below). What is signed,
 * relayed, stored, refused and returned afterwards is the unmodified app, sponsor and escrow.
 */
const SPONSOR = process.env.SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev";
const WEB = process.env.WEB_URL ?? "https://getlumenia.com";
const RPC_URL = process.env.SOROBAN_RPC_URL ?? "https://soroban-testnet.stellar.org";
const HORIZON = "https://horizon-testnet.stellar.org";
/** Runs the sponsor's scheduled return sweep now; unset, the test waits for the Worker's schedule. */
const SWEEP_URL = process.env.RETURN_SWEEP_URL ?? "";
/** The trigger the sweep shares with the Worker's other short jobs (apps/sponsor/src/lib/schedule.ts). */
const SWEEP_CRON = "3,7,18,22,33,37,48,52 * * * *";
/** How long a link of this spec lives, in seconds: enough to look at it, send it and close the app. */
const LINK_LIFE = Number(process.env.LINK_LIFE ?? "150");
/** The sponsor looks at a link this long after its expiry (RETURN_GRACE_SECONDS), plus a ledger or two. */
const GRACE = 42;
/** Sent on from the 0.50 one demo claim holds, so the test never has to ask the faucet for more. */
const SENT = "0.30";
const SHARE = "0.10";
const SHARES = 3;

const DAY = 86_400;
const WEEK = 7 * DAY;

/**
 * RETURN_HOME_RECORD=1 keeps a video of the sender's phone (the SOW's "screen recording of the
 * sender's view from sending to 'returned to you'"). Playwright writes it under test-results/; the
 * kept copy goes to media/demo/ (gitignored), and the wait in the middle may be cut there.
 */
const RECORDING = process.env.RETURN_HOME_RECORD === "1";
const PHONE = { width: 430, height: 900 };

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nowSeconds = () => Math.floor(Date.now() / 1000);

/** While recording, a screen stays up long enough to be read. A plain run does not wait. */
async function hold(page: Page, ms: number): Promise<void> {
  if (RECORDING) await page.waitForTimeout(ms);
}

/* ------------------------------------- the ledger's side ------------------------------------- */

const server = new rpc.Server(RPC_URL);

/** The escrow this sponsor serves, and the account it pays fees from: its own public answer. */
async function deployment(): Promise<{ escrow: string; sponsor: string }> {
  const res = await fetch(`${SPONSOR}/health`);
  const body = (await res.json()) as { contract?: string; account?: string };
  expect(body.contract ?? "", "the sponsor names its escrow").toMatch(/^C[A-Z2-7]{55}$/);
  expect(body.account ?? "", "the sponsor names its account").toMatch(/^G[A-Z2-7]{55}$/);
  return { escrow: body.contract!, sponsor: body.account! };
}

interface Stored {
  sender: string;
  expiry: number;
  /** What the escrow still holds for the link, in the token's seven decimals. */
  held: bigint;
}

/** What the escrow stores for a link, by its own read. */
async function stored(escrow: string, linkHex: string, group: boolean): Promise<Stored> {
  const tx = new TransactionBuilder(new Account(Keypair.random().publicKey(), "0"), {
    fee: "100",
    networkPassphrase: Networks.TESTNET,
  })
    .addOperation(new Contract(escrow).call(group ? "get_pool" : "get_drop", xdr.ScVal.scvBytes(Buffer.from(linkHex, "hex"))))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`the escrow did not answer: ${sim.error.slice(0, 200)}`);
  const r = scValToNative(sim.result!.retval) as Record<string, unknown> | null;
  expect(r, `the escrow holds a record for ${linkHex.slice(0, 8)}`).toBeTruthy();
  const held = group ? (r!.remaining as bigint) : r!.claimed ? 0n : (r!.amount as bigint);
  return { sender: r!.sender as string, expiry: Number(r!.expiry), held };
}

async function horizon<T>(path: string): Promise<T> {
  let last = 0;
  // Horizon trails the RPC by a ledger or two, so a transaction just seen may be a 404 for a moment.
  for (let i = 0; i < 12; i++) {
    const res = await fetch(`${HORIZON}${path}`);
    if (res.ok) return (await res.json()) as T;
    last = res.status;
    await sleep(2_500);
  }
  throw new Error(`Horizon answered ${last} for ${path}`);
}

/** An account's practice dollars, in whole cents, from Horizon. */
async function dollars(address: string): Promise<number> {
  const acc = await horizon<{ balances: { asset_code?: string; balance: string }[] }>(`/accounts/${address}`);
  return cents(acc.balances.find((b) => b.asset_code === "USDC")?.balance ?? "0");
}

/**
 * The return, read from the ledger: one call to the escrow, the right function, this link, the
 * stored sender paid the stored amount, and no signature but the fee payer's and the channel's.
 */
async function expectReturnOnLedger(
  hash: string,
  want: { escrow: string; sponsor: string; linkHex: string; group: boolean; sender: string; amount: string },
): Promise<{ payer: string; source: string; feeStroops: string; at: string }> {
  const tx = await horizon<{
    successful: boolean;
    source_account: string;
    fee_account: string;
    fee_charged: string;
    created_at: string;
    envelope_xdr: string;
  }>(`/transactions/${hash}`);
  expect(tx.successful, "the return succeeded on the ledger").toBe(true);
  expect(tx.fee_account, "the sponsor paid the fee").toBe(want.sponsor);
  expect(tx.source_account, "the sender is not the source").not.toBe(want.sender);

  const ops = await horizon<{
    _embedded: {
      records: {
        type: string;
        parameters?: { value: string }[];
        asset_balance_changes?: { type: string; from: string; to: string; amount: string }[];
      }[];
    };
  }>(`/transactions/${hash}/operations`);
  expect(ops._embedded.records, "one operation").toHaveLength(1);
  const op = ops._embedded.records[0];
  expect(op.type).toBe("invoke_host_function");
  const [contract, fn, link] = (op.parameters ?? []).map((p) => scValToNative(xdr.ScVal.fromXDR(p.value, "base64")) as unknown);
  expect(contract, "called on the escrow").toBe(want.escrow);
  expect(fn, "the function anyone may call").toBe(want.group ? "return_pool" : "return_drop");
  expect(Buffer.from(link as Uint8Array).toString("hex"), "for this link").toBe(want.linkHex);
  expect(op.asset_balance_changes, "one movement of money").toHaveLength(1);
  const moved = op.asset_balance_changes![0];
  expect({ from: moved.from, to: moved.to, cents: cents(moved.amount) }, "from the escrow to the sender, the whole amount").toEqual({
    from: want.escrow,
    to: want.sender,
    cents: cents(want.amount),
  });

  // Every signature is accounted for: the fee payer's on the outer transaction, the source's inside.
  const outer = TransactionBuilder.fromXDR(tx.envelope_xdr, Networks.TESTNET);
  const layers = outer instanceof FeeBumpTransaction ? [outer, outer.innerTransaction] : [outer];
  for (const layer of layers) {
    for (const s of layer.signatures) {
      const signer = [tx.fee_account, tx.source_account].find((a) => Keypair.fromPublicKey(a).verify(layer.hash(), s.signature()));
      expect(signer, "every signature is the sponsor's or its channel's").toBeTruthy();
      expect(signer, "and none is the sender's").not.toBe(want.sender);
    }
  }
  return { payer: tx.fee_account, source: tx.source_account, feeStroops: tx.fee_charged, at: tx.created_at };
}

/* ------------------------------------- the sponsor's side ------------------------------------- */

/** One scheduled return sweep now (a local Worker), or nothing: a deployed Worker runs its own. */
async function runSweep(): Promise<void> {
  if (!SWEEP_URL) return;
  // The shared trigger runs the return sweep at the third minute of every quarter of an hour.
  const at = Math.floor(Date.now() / 900_000) * 900_000 + 3 * 60_000;
  const res = await fetch(`${SWEEP_URL}?cron=${encodeURIComponent(SWEEP_CRON)}&time=${at}`);
  expect(res.ok, `the scheduled run answered (HTTP ${res.status})`).toBe(true);
}

/**
 * Wait until the escrow holds nothing for the link any more. A read that fails is read again: one lost
 * request to the RPC (seen 2026-12-19, 37 s after the sweep had sent the link home) says nothing about
 * the escrow. Only the deadline fails the wait, and it names the last read that failed.
 */
async function untilEmpty(escrow: string, linkHex: string, group: boolean, seconds: number): Promise<void> {
  const deadline = Date.now() + seconds * 1000;
  let lastError = "";
  for (;;) {
    try {
      if ((await stored(escrow, linkHex, group)).held === 0n) return;
    } catch (e) {
      lastError = (e as Error).message.split("\n")[0] ?? "";
    }
    if (Date.now() > deadline) throw new Error(`the escrow still holds ${linkHex.slice(0, 8)} after ${seconds} s${lastError ? ` (the last failed read: ${lastError})` : ""}`);
    await sleep(3_000);
  }
}

/* --------------------------------------- the phones --------------------------------------- */

/**
 * `window.__linkLife(ms)` sets the page's clock back until the app next asks the RPC for an account,
 * which is the line after the one that computes a new link's expiry (lib/lumendrop.ts). Balances,
 * timers and every later use of the clock are untouched.
 */
const CLOCK = `(() => {
  const real = Date.now.bind(Date);
  let back = 0;
  Date.now = () => real() - back;
  const asksForAnAccount = (body) => typeof body === "string" && body.includes("getLedgerEntries");
  const fetched = window.fetch;
  window.fetch = function (input, init) {
    if (back && asksForAnAccount(init && init.body)) back = 0;
    return fetched.apply(this, arguments);
  };
  const sent = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.send = function (body) {
    if (back && asksForAnAccount(body)) back = 0;
    return sent.apply(this, arguments);
  };
  window.__linkLife = (ms) => { back = ms; };
})();`;

async function phone(browser: Browser, info: TestInfo, record = false): Promise<BrowserContext> {
  const ctx = await browser.newContext({
    viewport: PHONE,
    ...(RECORDING && record ? { recordVideo: { dir: info.outputPath("video"), size: PHONE } } : {}),
  });
  await ctx.addInitScript(CLOCK);
  await rewriteSponsor(ctx, SPONSOR, process.env.SPONSOR_REISSUE === "1");
  return ctx;
}

/** A person with money on their phone: they claimed a demo link a moment ago. */
async function withMoney(ctx: BrowserContext): Promise<Page> {
  const page = await ctx.newPage();
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  const link = await mintClaimLink({ sponsor: SPONSOR, web: WEB, from: "Alvin" });
  expect(cents(link.amount), "a demo link carries more than this spec sends").toBeGreaterThan(cents(SENT));
  await page.goto(link.url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  await page.getByRole("button", { name: CLAIM_BUTTON }).click();
  await expectMoneyLanded(page);
  return page;
}

/** The claim button, whatever it knows: a figure, no figure yet, or one share of a pot. */
const CLAIM_BUTTON = /take my share|claim my money|^take \$/i;

/**
 * The app asks about its links at most every ten minutes per device (lib/link-return.ts), and this
 * device asked when it made the link. Ten minutes later is a timestamp here, not a wait. /claimed has
 * none of the app around it, so opening it asks for nothing.
 */
async function tenMinutesLater(page: Page): Promise<void> {
  await page.goto(`${WEB}/claimed`, { waitUntil: "domcontentloaded" });
  const aged = await page.evaluate(() => {
    const keys = Object.keys(localStorage).filter((k) => k.startsWith("lumenia.returns.asked"));
    for (const k of keys) localStorage.setItem(k, String(Date.now() - 11 * 60_000));
    return keys.length;
  });
  expect(aged, "this device had asked before").toBe(1);
}

/** The row for a returned link in a list of movements: what it says, how much, and where it leads. */
function backRow(page: Page, amount: string) {
  return page.locator("a", { hasText: "Came back" }).filter({ hasText: `+${usd(amount)}` });
}

/** Activity and Notifications tell the return as one too. */
async function expectToldEverywhere(page: Page, info: TestInfo, made: Made, amount: string, group: boolean): Promise<void> {
  await page.goto(`${WEB}/activity`, { waitUntil: "domcontentloaded" });
  await expect(backRow(page, amount)).toHaveAttribute("href", `/sent/${made.id}`, { timeout: 60_000 });
  await page.screenshot({ path: info.outputPath("activity.png"), fullPage: true });
  await page.goto(`${WEB}/notifications`, { waitUntil: "domcontentloaded" });
  await expect(page.getByText(`${usd(amount)} came back to you`, { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(group ? /^Nobody took that part in time\./ : /^Nobody claimed it in time\./)).toBeVisible();
  await expect(page.getByRole("link", { name: "See the return" })).toHaveAttribute("href", `/sent/${made.id}`);
  await expect(page.getByText(`You received ${usd(amount)}`, { exact: true }), "and not also as money received").toHaveCount(0);
  await page.screenshot({ path: info.outputPath("notifications.png"), fullPage: true });
}

/** Set the page's clock back so that a link asked to live `asked` seconds lives LINK_LIFE. */
async function shortLife(page: Page, asked: number): Promise<void> {
  await page.evaluate((ms) => (window as unknown as { __linkLife: (ms: number) => void }).__linkLife(ms), (asked - LINK_LIFE) * 1000);
}

interface Made {
  url: string;
  linkHex: string;
  id: string;
}

/** Read the link off the ready card. */
async function madeLink(page: Page): Promise<Made> {
  const url = (await page.getByTestId("money-link").textContent())?.trim() ?? "";
  const linkHex = /\/v2\/c\/([0-9a-f]{64})/.exec(url)?.[1] ?? "";
  expect(linkHex, `a link of the escrow: ${url.split("#")[0]}`).not.toBe("");
  return { url, linkHex, id: linkHex.slice(-8) };
}

/** Make a one-to-one link for SENT from the account this page holds; `shorten` false keeps the app's own week. */
async function makeLink(page: Page, shorten = true): Promise<Made> {
  await page.goto(`${WEB}/send`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("0.00").fill(SENT);
  // The balance has been read, so nothing but the new link itself asks the RPC for an account.
  await expect(page.getByText(/^You have \$\d+\.\d{2} to send\.$/)).toBeVisible({ timeout: 60_000 });
  await hold(page, 3_000);
  if (shorten) await shortLife(page, WEEK);
  await page.getByRole("button", { name: /create a money link/i }).click();
  await expect(page.getByText(/your money link is ready/i)).toBeVisible({ timeout: 120_000 });
  return madeLink(page);
}

/** What the sender's page for a link says, once it has settled on an answer. */
async function openSent(page: Page, id: string): Promise<void> {
  await page.goto(`${WEB}/sent/${id}`, { waitUntil: "domcontentloaded" });
}

/** The receipt on the sender's page: "Came back", when, and the transaction. Returns its hash. */
async function expectCameBack(page: Page, group: boolean): Promise<string> {
  await expect(page.getByText("Came back", { exact: true })).toBeVisible({ timeout: 90_000 });
  await expect(
    page.getByText(group ? /^What nobody took came back to you on .+\. Nothing more to do\.$/ : /^Nobody claimed it in time, so it came back to you on .+\. Nothing more to do\.$/),
  ).toBeVisible();
  await expect(page.getByText("The return, on the ledger")).toBeVisible();
  const hash = ((await page.locator("a", { hasText: /^[0-9a-f]{64}$/ }).textContent()) ?? "").trim();
  expect(hash).toMatch(/^[0-9a-f]{64}$/);
  return hash;
}

/** The person the link was sent to opens it once it has expired: no button, and the truth. */
async function lateVisitor(browser: Browser, info: TestInfo, url: string, title: string, body: RegExp): Promise<void> {
  const ctx = await phone(browser, info);
  const page = await ctx.newPage();
  await page.goto(url.replace(/^https?:\/\/[^/]+/, WEB), { waitUntil: "domcontentloaded" });
  await expect(page.getByText(title, { exact: true })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(body)).toBeVisible();
  await expect(page.getByRole("button", { name: CLAIM_BUTTON })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("late-visitor.png") });
  await ctx.close();
}

async function report(title: string, made: Made, at: Stored, hash: string, tx: Awaited<ReturnType<typeof expectReturnOnLedger>>): Promise<void> {
  const seconds = Math.round(Date.parse(tx.at) / 1000) - at.expiry;
  console.log(
    `\n[return] ${title}\n` +
      `  link     ${made.linkHex}\n` +
      `  sender   ${at.sender}\n` +
      `  expired  ${new Date(at.expiry * 1000).toISOString()}\n` +
      `  returned ${tx.at} (${seconds} s after the expiry)\n` +
      `  tx       ${hash}\n` +
      `  fee      ${tx.feeStroops} stroops, paid by ${tx.payer}; source ${tx.source}\n`,
  );
}

/* --------------------------------------- the tests --------------------------------------- */

test.describe.configure({ mode: "serial" });

test("a link nobody claims comes home with the sender's phone off: the sponsor's sweep sends it", async ({ browser }, info) => {
  test.setTimeout((LINK_LIFE + GRACE + (SWEEP_URL ? 0 : 1_200) + 420) * 1000);
  const { escrow, sponsor } = await deployment();

  // 1. Send, and read the promise before it can be needed.
  const ctx = await phone(browser, info, true);
  let page = await withMoney(ctx);
  const made = await makeLink(page);
  await expect(page.getByText(/If nobody claims it by .+, it comes back to you by itself, and nobody has to sign anything\./)).toBeVisible({
    timeout: 30_000,
  });
  await page.screenshot({ path: info.outputPath("ready.png"), fullPage: true });
  await hold(page, 5_000);
  await page.getByRole("link", { name: /track this link/i }).click();
  await expect(page.getByText(/^Still waiting to be claimed\. If nobody claims it by .+, it comes back to you by itself/)).toBeVisible({
    timeout: 60_000,
  });
  await page.screenshot({ path: info.outputPath("waiting.png"), fullPage: true });
  await hold(page, 5_000);

  const before = await stored(escrow, made.linkHex, false);
  expect(before.held, "the escrow holds the whole amount").toBe(BigInt(cents(SENT)) * 100_000n);
  expect(before.expiry - nowSeconds(), "and the link lives minutes, not a week (see shortLife)").toBeLessThanOrEqual(LINK_LIFE);
  const left = await dollars(before.sender);

  // 2. The phone goes off. Nothing of the sender's runs from here until the money is back.
  await page.close();
  await sleep(Math.max(0, before.expiry - nowSeconds() + GRACE) * 1000);

  // 3. Past the expiry the escrow pays it out to nobody else: the recipient is told so.
  await lateVisitor(browser, info, made.url, "This link has expired", /can't be claimed any more\. The money is going back to the sender by itself\./);

  // 4. The sweep.
  await runSweep();
  await untilEmpty(escrow, made.linkHex, false, SWEEP_URL ? 90 : 1_140);

  // 5. The sender opens the app again: the whole balance, and a line that says what happened.
  page = await ctx.newPage();
  await tenMinutesLater(page);
  await page.goto(`${WEB}/home`, { waitUntil: "domcontentloaded" });
  await expect(backRow(page, SENT)).toHaveAttribute("href", `/sent/${made.id}`, { timeout: 90_000 });
  await expect(page.getByText(usd((left + cents(SENT)) / 100), { exact: true }).first()).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: info.outputPath("home.png"), fullPage: true });
  await hold(page, 5_000);

  // 6. One tap further: when, and the transaction that did it.
  await backRow(page, SENT).click();
  const hash = await expectCameBack(page, false);
  await page.screenshot({ path: info.outputPath("came-back.png"), fullPage: true });
  await hold(page, 6_000);

  // 7. The same story, from the ledger, and in the app's other two lists.
  const tx = await expectReturnOnLedger(hash, { escrow, sponsor, linkHex: made.linkHex, group: false, sender: before.sender, amount: SENT });
  expect(await dollars(before.sender), "the sender has the whole amount back").toBe(left + cents(SENT));
  await expectToldEverywhere(page, info, made, SENT, false);
  await hold(page, 4_000);
  await report("one person, returned by the scheduled sweep", made, before, hash, tx);
  await ctx.close();
});

test("with no sweep at all the sender's app asks for the return when it opens", async ({ browser }, info) => {
  // Against a deployed Worker the sweep runs on its own schedule and may win the race, which is not
  // what this one is about; it is a local-stack test.
  test.skip(!SWEEP_URL, "needs a local Worker whose schedule this test controls");
  test.setTimeout((LINK_LIFE + GRACE + 420) * 1000);
  const { escrow, sponsor } = await deployment();

  const ctx = await phone(browser, info);
  let page = await withMoney(ctx);
  const made = await makeLink(page);
  const before = await stored(escrow, made.linkHex, false);
  const left = await dollars(before.sender);
  await page.close();
  await sleep(Math.max(0, before.expiry - nowSeconds() + GRACE) * 1000);
  expect((await stored(escrow, made.linkHex, false)).held, "nobody has sent it home yet").toBe(before.held);

  page = await ctx.newPage();
  await tenMinutesLater(page);

  // Just opening the app is enough: no tap, no signature, no page about the link. And the screen it
  // opened on, whose balance was read before the money was back, reads again and says so.
  await page.goto(`${WEB}/home`, { waitUntil: "domcontentloaded" });
  await untilEmpty(escrow, made.linkHex, false, 90);
  await expect(backRow(page, SENT)).toHaveAttribute("href", `/sent/${made.id}`, { timeout: 60_000 });
  await expect(page.getByText(usd((left + cents(SENT)) / 100), { exact: true }).first()).toBeVisible({ timeout: 30_000 });
  await page.screenshot({ path: info.outputPath("home.png"), fullPage: true });
  await openSent(page, made.id);
  const hash = await expectCameBack(page, false);
  await page.screenshot({ path: info.outputPath("came-back.png"), fullPage: true });

  const tx = await expectReturnOnLedger(hash, { escrow, sponsor, linkHex: made.linkHex, group: false, sender: before.sender, amount: SENT });
  expect(await dollars(before.sender), "the sender has the whole amount back").toBe(left + cents(SENT));
  await expectToldEverywhere(page, info, made, SENT, false);
  await report("one person, returned because the app was opened", made, before, hash, tx);
  await ctx.close();
});

test("a group link: one person takes a share, what nobody took comes home", async ({ browser }, info) => {
  test.setTimeout((LINK_LIFE + GRACE + (SWEEP_URL ? 0 : 1_200) + 480) * 1000);
  const { escrow, sponsor } = await deployment();
  const pot = ((cents(SHARE) * SHARES) / 100).toFixed(2);
  const rest = ((cents(SHARE) * (SHARES - 1)) / 100).toFixed(2);

  const ctx = await phone(browser, info);
  let page = await withMoney(ctx);
  await page.goto(`${WEB}/group`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("0.00").fill(SHARE);
  for (let n = 6; n > SHARES; n--) await page.getByRole("button", { name: "fewer people" }).click();
  await expect(page.getByText(usd(pot), { exact: true })).toBeVisible();
  await expect(page.getByText(/Whatever nobody takes comes back to you by itself after it closes/)).toBeVisible({ timeout: 60_000 });
  await page.screenshot({ path: info.outputPath("group-form.png"), fullPage: true });
  await shortLife(page, DAY); // "In 24 hours" is the form's own default
  await page.getByRole("button", { name: /make the link/i }).click();
  await expect(page.getByTestId("money-link")).toBeVisible({ timeout: 120_000 });
  const made = await madeLink(page);
  await page.screenshot({ path: info.outputPath("group-ready.png"), fullPage: true });
  const before = await stored(escrow, made.linkHex, true);
  expect(before.held).toBe(BigInt(cents(pot)) * 100_000n);
  expect(before.expiry - nowSeconds(), "and the link closes in minutes (see shortLife)").toBeLessThanOrEqual(LINK_LIFE);
  const left = await dollars(before.sender);

  // One person takes their share in time.
  const friend = await phone(browser, info);
  const theirs = await friend.newPage();
  await theirs.goto(made.url.replace(/^https?:\/\/[^/]+/, WEB), { waitUntil: "domcontentloaded" });
  await theirs.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  await theirs.getByRole("button", { name: CLAIM_BUTTON }).click({ timeout: 60_000 });
  await expectMoneyLanded(theirs);
  await friend.close();
  expect((await stored(escrow, made.linkHex, true)).held, "two shares are left").toBe(BigInt(cents(rest)) * 100_000n);

  await page.close();
  await sleep(Math.max(0, before.expiry - nowSeconds() + GRACE) * 1000);
  await lateVisitor(browser, info, made.url, "This link has closed", /^Shares stopped at the closing time, and what nobody took goes back to the sender by itself\./);
  await runSweep();
  await untilEmpty(escrow, made.linkHex, true, SWEEP_URL ? 90 : 1_140);

  page = await ctx.newPage();
  await tenMinutesLater(page);
  await page.goto(`${WEB}/home`, { waitUntil: "domcontentloaded" });
  await expect(backRow(page, rest)).toHaveAttribute("href", `/sent/${made.id}`, { timeout: 90_000 });
  await page.screenshot({ path: info.outputPath("home.png"), fullPage: true });
  await backRow(page, rest).click();
  const hash = await expectCameBack(page, true);
  await page.screenshot({ path: info.outputPath("group-came-back.png"), fullPage: true });
  const tx = await expectReturnOnLedger(hash, { escrow, sponsor, linkHex: made.linkHex, group: true, sender: before.sender, amount: rest });
  expect(await dollars(before.sender), "the sender has what nobody took").toBe(left + cents(rest));
  await expectToldEverywhere(page, info, made, rest, true);
  await report(`a group link of ${SHARES} shares, one taken, the rest returned by the sweep`, made, before, hash, tx);
  await ctx.close();
});

/**
 * Opt-in, and it does not wait: one link made with the app's own expiry, nothing set back, so that
 * the DEPLOYED sweep sends it home a week later with nothing of ours running. It prints the link's
 * id (never its address: whoever holds what follows the "#" could claim it). After its expiry:
 *   pnpm -C apps/sponsor return-proof --network testnet --link <id> --write
 */
test("a true week: one link that lives the app's own seven days, left for the sweep", async ({ browser }, info) => {
  test.skip(process.env.RETURN_HOME_WEEK !== "1", "opt-in: RETURN_HOME_WEEK=1 makes one link that lives the full week");
  test.setTimeout(420_000);
  const { escrow } = await deployment();

  const ctx = await phone(browser, info);
  const page = await withMoney(ctx);
  const made = await makeLink(page, false);
  await expect(page.getByText(/If nobody claims it by .+, it comes back to you by itself, and nobody has to sign anything\./)).toBeVisible({
    timeout: 30_000,
  });

  const at = await stored(escrow, made.linkHex, false);
  const life = at.expiry - nowSeconds();
  expect(at.held, "the escrow holds the whole amount").toBe(BigInt(cents(SENT)) * 100_000n);
  expect(life, "the link lives the app's own week, not a test's minutes").toBeGreaterThan(WEEK - 600);
  expect(life, "and no longer").toBeLessThanOrEqual(WEEK);
  console.log(
    `\n[week] one link that lives the full week\n` +
      `  link     ${made.linkHex}\n` +
      `  sender   ${at.sender}\n` +
      `  expires  ${new Date(at.expiry * 1000).toISOString()}\n` +
      `  then     pnpm -C apps/sponsor return-proof --network testnet --link ${made.linkHex} --write\n`,
  );
  await ctx.close();
});
