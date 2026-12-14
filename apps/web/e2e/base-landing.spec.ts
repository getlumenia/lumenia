import { test, expect, type Page } from "@playwright/test";
import { expectMoneyLanded } from "./landed";
import { cents, mintClaimLink, usd } from "./mintLink";
import { rewriteSponsor } from "./sponsorRewrite";
import { BASE_LANDING_PINS } from "../lib/base-landing";

/**
 * SOW 3 D3: the claim screen's second place to land. A recipient claims a link into a new
 * Lumenia account, then sends it on to an address on Base Sepolia through Circle's CCTP V2:
 * the burn on Stellar testnet, Circle's attestation, the mint on Base Sepolia. Nothing is stubbed.
 * The last step reads the mint from Base Sepolia itself and checks that USDC moved to the
 * recipient, so a screen that says "Arrived" without a mint behind it fails here.
 *
 * Opt-in, and not in the nightly workflow: every run burns testnet USDC on Circle's bridge and
 * depends on Circle's sandbox, which the claim regression should not. It needs a sponsor that
 * serves /cctp-burn (2026-12-11 or later). Against a local stack:
 *
 *   WEB_URL=http://localhost:3005 SPONSOR_URL=http://localhost:8787 \
 *     pnpm --filter @lumenia/web exec playwright test e2e/base-landing.spec.ts
 *
 * It prints the burn and mint links and the recipient's USDC on Base Sepolia before and after.
 *
 * The second test loses the answer to the burn on its way back to the page, after the sponsor took
 * it: the page must find the burn on the ledger by what it signed, and never say "not sent".
 */
const SPONSOR = process.env.SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev";
const WEB = process.env.WEB_URL ?? "https://getlumenia.com";
/** The Base Sepolia address the CCTP spikes mint to (spike 7 and spike 8 use it too). */
const RECIPIENT = process.env.BASE_RECIPIENT ?? "0x18762F1CB5871147ab83598956f695fa5Dc4d03D";
const BASE_RPC = process.env.BASE_SEPOLIA_RPC ?? "https://sepolia.base.org";
/** USDC on Base Sepolia, one of the Circle contracts the claim screen refuses as a recipient. */
const BASE_USDC = "0x036cbd53842c5426634e7929541ec2318f3dcf7e";
/** ERC-20 Transfer(address,address,uint256). */
const TRANSFER_TOPIC = "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef";
/**
 * Sent onward, then landed on Base. Below the 0.50 one demo claim holds (past it /send tops up
 * from the practice faucet, and the test would land money it never claimed), above the sponsor's
 * 0.10 minimum, and comfortably more than twice Circle's forwarding fee (about 0.05 on testnet).
 */
const ONWARD = "0.30";
const PINS = BASE_LANDING_PINS.testnet;

/**
 * BASE_LANDING_RECORD=1 keeps a video of the run at a phone's size (the SOW's "screen recording of
 * the landing choice at claim time"): Playwright writes it under test-results/, and the kept copy
 * goes to media/demo/ (gitignored).
 */
const RECORDING = process.env.BASE_LANDING_RECORD === "1";
if (RECORDING) {
  const phone = { width: 430, height: 900 };
  test.use({ viewport: phone, video: { mode: "on", size: phone } });
}

/** While recording, a screen stays up long enough to be read. A plain run does not wait. */
async function hold(page: Page, ms: number): Promise<void> {
  if (RECORDING) await page.waitForTimeout(ms);
}

async function stepDone(page: Page, label: string | RegExp, timeout: number): Promise<void> {
  await expect(page.locator('li[data-done="1"]', { hasText: label })).toBeVisible({ timeout });
}

interface Receipt {
  status: string;
  logs: { address: string; topics: string[]; data: string }[];
}

async function baseRpc<T>(method: string, params: unknown[]): Promise<T | null> {
  const res = await fetch(BASE_RPC, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
  const body = (await res.json().catch(() => ({}))) as { result?: T | null };
  return body.result ?? null;
}

const baseReceipt = (hash: string) => baseRpc<Receipt>("eth_getTransactionReceipt", [hash]);

/** The recipient's USDC on Base Sepolia, in its six-decimal units: balanceOf(address), read from the chain. */
async function baseUsdc(owner: string): Promise<bigint> {
  const data = `0x70a08231${owner.slice(2).toLowerCase().padStart(64, "0")}`;
  const hex = await baseRpc<string>("eth_call", [{ to: BASE_USDC, data }, "latest"]);
  if (!hex || !/^0x[0-9a-f]+$/i.test(hex)) throw new Error("Base Sepolia gave no balance");
  return BigInt(hex);
}

const six = (units: bigint) => `${units / 1_000_000n}.${(units % 1_000_000n).toString().padStart(6, "0")}`;

/** Claim a link, send part of it onward, claim that into a new account, and fill in the Base form. */
async function chooseBase(page: Page): Promise<void> {
  // 1. Money on this device: claim a demo link, then send part of it onward as a v2 link.
  const link = await mintClaimLink({ sponsor: SPONSOR, web: WEB, from: "Alvin" });
  expect(cents(ONWARD), `the onward ${usd(ONWARD)} must fit inside the claimed ${usd(link.amount)}`).toBeLessThan(
    cents(link.amount),
  );
  await page.goto(link.url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  await page.getByRole("button", { name: /claim my money|^take \$/i }).click();
  await expectMoneyLanded(page);

  await page.getByRole("link", { name: /send money to someone/i }).click();
  await expect(page).toHaveURL(/\/send/);
  await page.getByPlaceholder("0.00").fill(ONWARD);
  await page.getByRole("button", { name: /create a money link/i }).click();
  await expect(page.getByText(/your money link is ready/i)).toBeVisible({ timeout: 120_000 });
  const onward = (await page.getByTestId("money-link").textContent())?.trim() ?? "";
  expect(onward).toMatch(/\/c\/.+#S/);

  // 2. The recipient claims it into a new account. The claim screen offers Base afterwards.
  await page.goto(onward, { waitUntil: "domcontentloaded" });
  await expect(page.getByText(usd(ONWARD), { exact: true })).toBeVisible({ timeout: 30_000 });
  await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  await page.getByRole("button", { name: /claim my money|^take \$/i }).click();
  await expectMoneyLanded(page);

  // 3. Choose Base, paste the address, read the figures.
  await hold(page, 2_500); // the choice: keep it here, or send it to an address on Base
  await page.getByRole("button", { name: `Send it to an address on ${PINS.baseName} instead` }).click();
  const address = page.getByLabel(`Your address on ${PINS.baseName}`);
  await expect(address).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("Leaves this account")).toBeVisible();
  await expect(page.getByText(usd(ONWARD), { exact: true }).first()).toBeVisible();
  const send = page.getByRole("button", { name: `Send ${usd(ONWARD)} to ${PINS.baseName}` });
  // An address that is not one is refused before anything is signed.
  await address.fill("0x1234");
  await address.blur();
  await expect(send).toBeDisabled();
  await hold(page, 2_000); // the refusal of an address that is not one
  await address.fill(RECIPIENT);
  await expect(send).toBeEnabled();
}

const confirmSend = (page: Page) => page.getByRole("button", { name: `Send ${usd(ONWARD)} to ${PINS.baseName}` }).click();

/** The row that says what arrived. (A row's text begins with its bullet, so the label is matched inside it.) */
const ARRIVED = new RegExp(`Arrived on ${PINS.baseName}: \\$\\d+\\.\\d{2}\\.`);

test("claim a link, then land it on Base Sepolia: burned, attested, minted", async ({ page }) => {
  test.setTimeout(420_000);
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  expect(PINS.baseCircleContracts, "the spec's USDC address is the one the app pins").toContain(BASE_USDC);
  await rewriteSponsor(page.context(), SPONSOR);
  await chooseBase(page);
  const before = await baseUsdc(RECIPIENT);
  await hold(page, 5_000); // what leaves, Circle's fee, what arrives: all before anything is signed
  await confirmSend(page);

  // 4. The three steps, each read from the sponsor's status route (which reads the chains).
  await stepDone(page, "Sent from your Lumenia account.", 120_000);
  await stepDone(page, "Confirmed by Circle.", 180_000);
  await stepDone(page, ARRIVED, 180_000);
  const arrived = (await page.locator('li[data-done="1"]', { hasText: `Arrived on ${PINS.baseName}:` }).textContent()) ?? "";
  const received = /\$(\d+\.\d{2})/.exec(arrived)?.[1] ?? "0";
  expect(cents(received), "what arrived is no more than what left").toBeLessThanOrEqual(cents(ONWARD));
  expect(cents(received), "and is most of it").toBeGreaterThan(cents(ONWARD) / 2);

  // 5. The mint, from Base Sepolia itself: a successful transaction that moved USDC to the recipient.
  const baseHref = await page.getByRole("link", { name: new RegExp(`See it on ${PINS.baseName}`) }).getAttribute("href");
  expect(baseHref ?? "").toMatch(new RegExp(`^${PINS.baseExplorerTx.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&")}0x[0-9a-f]{64}$`, "i"));
  const mintHash = (baseHref ?? "").split("/tx/")[1];
  let receipt: Receipt | null = null;
  for (let i = 0; i < 20 && !receipt; i++) {
    receipt = await baseReceipt(mintHash);
    if (!receipt) await page.waitForTimeout(3_000);
  }
  expect(receipt, `Base Sepolia knows the mint ${mintHash}`).not.toBeNull();
  expect(receipt!.status, "the mint succeeded on Base Sepolia").toBe("0x1");
  const padded = `0x${RECIPIENT.slice(2).toLowerCase().padStart(64, "0")}`;
  const transfer = receipt!.logs.find(
    (l) => l.address.toLowerCase() === BASE_USDC && l.topics[0] === TRANSFER_TOPIC && l.topics[2]?.toLowerCase() === padded,
  );
  expect(transfer, "the mint moved USDC to the recipient").toBeTruthy();
  const minted = BigInt(transfer!.data); // six decimals on Base
  // The screen rounds what arrived DOWN to the cent, so it never shows more than was minted.
  expect(Number(minted / 10_000n), "the claim screen shows the minted amount, rounded down to the cent").toBe(cents(received));
  // The recipient's balance on Base Sepolia rose by what was minted (read a few times: a public RPC can lag a block).
  let after = await baseUsdc(RECIPIENT);
  for (let i = 0; i < 10 && after - before < minted; i++) {
    await page.waitForTimeout(2_000);
    after = await baseUsdc(RECIPIENT);
  }
  expect(after - before, "the recipient's USDC on Base Sepolia rose by at least the mint").toBeGreaterThanOrEqual(minted);
  const stellarHref = await page.getByRole("link", { name: /Public record/ }).getAttribute("href");
  await hold(page, 4_000); // the three steps with both transaction links
  console.log(
    `\n✅ landed on ${PINS.baseName}: ${usd(ONWARD)} burned, ${six(minted)} USDC minted to ${RECIPIENT}\n` +
      `   burn ${stellarHref}\n   mint ${baseHref}\n   recipient USDC before ${six(before)}, after ${six(after)}\n`,
  );

  // 6. The same page, opened again with no key left in its address: how the transfer went is still there.
  await page.reload({ waitUntil: "domcontentloaded" });
  await stepDone(page, ARRIVED, 60_000);
});

/** The sponsor origin the web build bakes, whose answer to the burn the next test loses. */
const BAKED = "https://lumenia-sponsor.avakit.workers.dev";

test("the answer to the burn is lost on its way back: the page finds it by what it signed", async ({ page }) => {
  test.setTimeout(420_000);
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await rewriteSponsor(page.context(), SPONSOR);
  await chooseBase(page);

  /* Two calls go to /cctp-burn, the allowance and then the burn. The second one reaches the sponsor,
     which submits it, and the page is told its connection was reset. */
  const answered: { status: number; hash: string }[] = [];
  let calls = 0;
  await page.route(`${BAKED}/cctp-burn`, async (route) => {
    if (route.request().method() !== "POST" || ++calls < 2) return route.fallback();
    const res = await fetch(`${SPONSOR}/cctp-burn`, { method: "POST", headers: { "content-type": "application/json" }, body: route.request().postData() ?? "" });
    answered.push({ status: res.status, hash: ((await res.json().catch(() => ({}))) as { hash?: string }).hash ?? "" });
    await route.abort("connectionreset");
  });
  await confirmSend(page);

  await stepDone(page, "Sent from your Lumenia account.", 120_000);
  expect(await page.getByText(/not sent|nothing left your account|your money stays here/i).count(), "the page never says it was not sent").toBe(0);
  expect(answered.map((a) => a.status), "the burn was posted once, and the sponsor took it").toEqual([200]);
  const link = await page.getByRole("link", { name: /Public record/ }).getAttribute("href");
  expect(link ?? "", "the page names the burn by the sponsor's hash, which it was never told").toContain(answered[0]!.hash);
  await stepDone(page, "Confirmed by Circle.", 180_000);
  await stepDone(page, ARRIVED, 180_000);
  console.log(`\n✅ the answer was lost and the page found the burn: ${link}\n`);
});
