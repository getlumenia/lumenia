import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { expectMoneyLanded } from "./landed";
import { cents, mintClaimLink, usd } from "./mintLink";
import { rewriteSponsor } from "./sponsorRewrite";

/**
 * One payment to a person leaves once, whatever the line does (lib/sent-links.ts, lib/refused-sends.ts).
 *
 *   1. UNDECIDED: the payment reaches the sponsor and the answer never reaches the page. The screen says
 *      so, and leaving and opening the same request again comes back to that payment, not to a form
 *      that would pay it twice.
 *   2. REFUSED, AND THEN THERE AFTER ALL: the page hears a refusal while the first copy of the payment is
 *      still on its way, which is what a browser's own repeat does. The next press is stopped, and the
 *      app takes back what it said.
 *
 * Real testnet money throughout. What is staged is the line alone: the test holds the page's one POST,
 * hands the very same bytes to the same sponsor itself, and decides what the page hears.
 *
 * Local runs: see sponsorRewrite.ts.
 */
const SPONSOR = process.env.SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev";
const WEB = process.env.WEB_URL ?? "https://getlumenia.com";
const ASK = "0.20";

async function claimFresh(context: BrowserContext): Promise<string> {
  const page = await context.newPage();
  const link = await mintClaimLink({ sponsor: SPONSOR, web: WEB, from: "Alvin" });
  await page.goto(link.url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  await page.getByRole("button", { name: /claim my money|^take \$/i }).click();
  await expectMoneyLanded(page);
  await page.close();
  return link.amount;
}

/** A person with an account asks for ASK, and somebody else's phone has the money and the link. */
async function askerAndPayer(newContext: () => Promise<BrowserContext>) {
  const asker = await newContext();
  await rewriteSponsor(asker);
  await claimFresh(asker);
  const askerPage = await asker.newPage();
  await askerPage.goto(`${WEB}/request`, { waitUntil: "domcontentloaded" });
  await askerPage.getByPlaceholder("0.00").fill(ASK);
  await askerPage.getByPlaceholder(/so they know/i).fill("Ayse");
  await askerPage.getByRole("button", { name: /create my request link/i }).click();
  const askLink = (await askerPage.getByTestId("request-link").textContent())?.trim() ?? "";
  expect(askLink).toContain("to=G");
  const to = new URL(askLink).searchParams.get("to")!;

  const payer = await newContext();
  await rewriteSponsor(payer);
  const has = await claimFresh(payer);
  expect(cents(ASK)).toBeLessThan(cents(has));
  return { asker, payer, askLink, to };
}

/** From the request link to the button that pays it. */
async function openAsk(page: Page, askLink: string): Promise<void> {
  await page.goto(askLink, { waitUntil: "domcontentloaded" });
  await page.getByRole("button", { name: /pay ayse/i }).click();
  await expect(page).toHaveURL(/\/send\?/);
}

/** How many payments of ASK the ledger holds for `to`: each is one claimable balance in their name. */
async function waitingFor(to: string): Promise<number> {
  const res = await fetch(`https://horizon-testnet.stellar.org/claimable_balances?claimant=${to}&limit=50`);
  const page = (await res.json()) as { _embedded: { records: { amount: string }[] } };
  return page._embedded.records.filter((r) => cents(r.amount) === cents(ASK)).length;
}

const handOver = (body: string) =>
  fetch(`${SPONSOR}/send-link`, { method: "POST", headers: { "content-type": "application/json" }, body });

test("an undecided payment is still there after leaving, and is paid once", async ({ browser }) => {
  test.setTimeout(480_000);
  const { asker, payer, askLink, to } = await askerAndPayer(() => browser.newContext());
  const page = await payer.newPage();
  const posts: string[] = [];
  let landed: Promise<number> | null = null;
  await page.route("**/send-link", async (route) => {
    const body = route.request().postData()!;
    posts.push(body);
    landed = handOver(body).then((r) => r.status);
    await route.abort("connectionreset"); // the line dies before any answer
  });

  await openAsk(page, askLink);
  await page.getByRole("button", { name: /pay ayse/i }).click();
  await expect(page.getByText(/we couldn.t confirm this one/i)).toBeVisible({ timeout: 60_000 });
  expect(posts).toHaveLength(1);

  // Away and back through the same link, as somebody does who is not sure it was sent.
  await page.goto(`${WEB}/home`, { waitUntil: "domcontentloaded" });
  await openAsk(page, askLink);
  await expect(page.getByText(/on its way/i).or(page.getByText(/we couldn.t confirm this one/i))).toBeVisible({ timeout: 60_000 });
  await expect(page.getByPlaceholder("0.00")).toHaveCount(0);

  expect(await landed).toBe(200);
  const checkAgain = page.getByRole("button", { name: /check again/i });
  if (await checkAgain.isVisible()) await checkAgain.click();
  await expect(page.getByText(/on its way/i)).toBeVisible({ timeout: 90_000 });
  expect(posts, "the page posted one payment").toHaveLength(1);
  await expect.poll(() => waitingFor(to), { timeout: 60_000 }).toBe(1);
  console.log(`\n✅ undecided, left, came back: one payment on the ledger for ${to}\n`);
  await asker.close();
  await payer.close();
});

test("a refused payment that lands after all stops the next one, and the app says so", async ({ browser }) => {
  test.setTimeout(480_000);
  const { asker, payer, askLink, to } = await askerAndPayer(() => browser.newContext());
  const page = await payer.newPage();
  const posts: string[] = [];
  await page.route("**/send-link", async (route) => {
    posts.push(route.request().postData()!);
    await route.fulfill({
      status: 400,
      contentType: "application/json",
      body: JSON.stringify({ error: "your sends today reached the per-sender limit of 5 sponsored balances; try again tomorrow" }),
    });
  });

  await openAsk(page, askLink);
  const pay = page.getByRole("button", { name: /pay ayse/i });
  await pay.click();
  await expect(page.getByText(/your money hasn.t moved/i)).toBeVisible({ timeout: 60_000 });
  expect(posts).toHaveLength(1);

  // The first copy of the same payment gets through now.
  const first = await handOver(posts[0]!);
  expect(first.status, await first.text()).toBe(200);
  await expect.poll(() => waitingFor(to), { timeout: 60_000 }).toBe(1);

  // Pressed again by somebody who believes it was not sent: stopped before anything is posted.
  await pay.click();
  await expect(page.getByText(/went through after all, so nothing new was sent/i)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(`Your ${usd(ASK)} to Ayse went through after all`)).toBeVisible();
  expect(posts, "nothing new was posted").toHaveLength(1);
  expect(await waitingFor(to)).toBe(1);

  // The line stays over a reload until it is closed, and leads to the payment.
  await page.goto(`${WEB}/home`, { waitUntil: "domcontentloaded" });
  const line = page.getByRole("status").filter({ hasText: "went through after all" });
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.getByRole("link", { name: /see it/i }).click();
  await expect(page).toHaveURL(/\/sent\//);
  await expect(page.getByText(usd(ASK)).first()).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: /ok, got it/i }).click();
  await expect(page.getByText(/went through after all/i)).toHaveCount(0);
  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForTimeout(3_000);
  await expect(page.getByText(/went through after all/i)).toHaveCount(0);
  console.log(`\n✅ refused, landed after all, told and not paid twice: ${to}\n`);
  await asker.close();
  await payer.close();
});
