import { test, expect, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { expectMoneyLanded } from "./landed";
import { mintClaimLink } from "./mintLink";
import { rewriteSponsor } from "./sponsorRewrite";

/**
 * A claim that paid, and a page that never heard it (lib/lumendrop.ts claimV2ToSponsoredAccount,
 * apps/sponsor/src/lib/claim-lock.ts). Four phones, each with a line that fails in its own way:
 *
 *   1. the browser repeats the claim by itself and the page hears only the second answer;
 *   2. the line dies after the claim landed;
 *   3. the line dies while the claim is still on its way, and the person taps again;
 *   4. the same as 1, for the last share of a group link, which used to read "someone took the last share".
 *
 * Real testnet money throughout. What is staged is the line alone: the test holds the page's POST, hands
 * the very same bytes to the same sponsor itself, and decides what the page hears.
 *
 * Local runs: see sponsorRewrite.ts. Needs a sponsor that remembers its claims (lib/claim-lock.ts).
 */
const SPONSOR = process.env.SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev";
const WEB = process.env.WEB_URL ?? "https://getlumenia.com";
const EACH = "0.10";

type Answer = { status: number; text: string };
const claimOnce = async (body: string): Promise<Answer> => {
  const res = await fetch(`${SPONSOR}/v2-claim`, { method: "POST", headers: { "content-type": "application/json" }, body });
  return { status: res.status, text: await res.text() };
};
const hashOf = (a: Answer) => (JSON.parse(a.text) as { hash: string }).hash;

async function makeLink(page: Page): Promise<string> {
  await page.goto(`${WEB}/send`, { waitUntil: "domcontentloaded" });
  await page.getByPlaceholder("0.00").fill(EACH);
  await page.getByRole("button", { name: /create a money link/i }).click();
  await expect(page.getByText(/your money link is ready/i)).toBeVisible({ timeout: 120_000 });
  return (await page.getByTestId("money-link").textContent())?.trim() ?? "";
}

/** A fresh phone with the link open and its button ready. */
async function phone(browser: Browser, link: string): Promise<{ context: BrowserContext; page: Page; claim: () => Promise<void> }> {
  const context = await browser.newContext();
  await rewriteSponsor(context);
  const page = await context.newPage();
  await page.goto(link, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  return { context, page, claim: () => page.getByRole("button", { name: /claim my money|^take (\$|my share)/i }).click() };
}

const record = (page: Page) => page.getByRole("link", { name: /see the public record/i });

test("a claim that paid is told as paid, however its answer was lost", async ({ browser }) => {
  test.setTimeout(600_000);
  const sender = await browser.newContext();
  await rewriteSponsor(sender);
  const page = await sender.newPage();
  const practice = await mintClaimLink({ sponsor: SPONSOR, web: WEB });
  await page.goto(practice.url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  await page.getByRole("button", { name: /claim my money|^take \$/i }).click();
  await expectMoneyLanded(page);

  // 1. The repeat's answer is the only one the page hears.
  {
    const a = await phone(browser, await makeLink(page));
    const heard: Answer[] = [];
    await a.page.route("**/v2-claim", async (route) => {
      const body = route.request().postData()!;
      heard.push(await claimOnce(body), await claimOnce(body));
      await route.fulfill({ status: heard[1]!.status, contentType: "application/json", body: heard[1]!.text });
    });
    await a.claim();
    await expectMoneyLanded(a.page);
    expect(heard.map((h) => h.status), heard.map((h) => h.text).join(" | ")).toEqual([200, 200]);
    expect(hashOf(heard[1]!)).toBe(hashOf(heard[0]!));
    await expect(record(a.page)).toHaveAttribute("data-tx-hash", hashOf(heard[0]!));
    console.log(`  1. the repeat was answered with the claim's own transaction, ${hashOf(heard[0]!)}`);
    await a.context.close();
  }

  // 2. The line dies after the claim landed. Only the account can say it, so the record names the account.
  {
    const b = await phone(browser, await makeLink(page));
    let landed: Answer | null = null;
    await b.page.route("**/v2-claim", async (route) => {
      landed = await claimOnce(route.request().postData()!);
      await route.abort("connectionreset");
    });
    await b.claim();
    await expectMoneyLanded(b.page);
    expect((landed as Answer | null)?.status).toBe(200);
    await expect(record(b.page)).toHaveAttribute("href", /\/account\/G[A-Z2-7]{55}$/);
    console.log(`  2. the line died after ${hashOf(landed!)} landed: told as paid`);
    await b.context.close();
  }

  // 3. The line dies at once, the claim lands behind it, and the person taps again.
  {
    const c = await phone(browser, await makeLink(page));
    let landing: Promise<Answer> | null = null;
    await c.page.route("**/v2-claim", async (route) => {
      if (landing) return route.fallback();
      landing = claimOnce(route.request().postData()!);
      await route.abort("connectionreset");
    });
    await c.claim();
    const again = c.page.getByRole("button", { name: /try again/i });
    await expect(again).toBeVisible({ timeout: 60_000 });
    const first = await landing!;
    expect(first.status, first.text).toBe(200);
    await again.click();
    await expectMoneyLanded(c.page);
    await expect(record(c.page)).toHaveAttribute("data-tx-hash", hashOf(first));
    console.log(`  3. tapped again after a dead line: the first claim is named, ${hashOf(first)}`);
    await c.context.close();
  }

  // 4. The last share of a group link, with the repeat's answer alone.
  {
    await page.goto(`${WEB}/group`, { waitUntil: "domcontentloaded" });
    await page.getByPlaceholder("0.00").fill(EACH);
    for (let i = 0; i < 30; i++) {
      const fewer = page.getByRole("button", { name: "fewer people" });
      if (!(await fewer.isEnabled())) break;
      const before = await page.locator("span.tabular-nums").first().textContent();
      await fewer.click();
      if ((await page.locator("span.tabular-nums").first().textContent()) === before) break;
    }
    await page.getByRole("button", { name: /make the link/i }).click();
    await expect(page.getByTestId("money-link")).toBeVisible({ timeout: 120_000 });
    const pot = (await page.getByTestId("money-link").textContent())?.trim() ?? "";
    expect(new URL(pot.split("#")[0]!).searchParams.get("g")).toBe("2");
    const one = await phone(browser, pot);
    await one.claim();
    await expectMoneyLanded(one.page);
    await one.context.close();

    const last = await phone(browser, pot);
    const heard: Answer[] = [];
    await last.page.route("**/v2-claim", async (route) => {
      const body = route.request().postData()!;
      heard.push(await claimOnce(body), await claimOnce(body));
      await route.fulfill({ status: heard[1]!.status, contentType: "application/json", body: heard[1]!.text });
    });
    await last.claim();
    await expectMoneyLanded(last.page);
    expect(heard.map((h) => h.status), heard.map((h) => h.text).join(" | ")).toEqual([200, 200]);
    await expect(record(last.page)).toHaveAttribute("data-tx-hash", hashOf(heard[0]!));
    console.log(`  4. the last share's repeat was answered with ${hashOf(heard[0]!)}`);
    await last.context.close();
  }
  await sender.close();
});
