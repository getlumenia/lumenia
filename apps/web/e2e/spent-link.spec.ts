import { test, expect, type Browser, type Page } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import { expectMoneyLanded } from "./landed";
import { mintClaimLink, usd } from "./mintLink";
import { rewriteSponsor } from "./sponsorRewrite";

/**
 * A practice link that has nothing to pay: cut off on its way here, taken back by its sender, or
 * already used.
 *
 * All three used to show a claim button. The first failed inside the claim and offered "Try again"
 * for ever; for the other two a tap had the sponsor open an account for a link that could not pay, and
 * then said "You already have this money" to whoever tapped (security/REMEDIATION_LOG.md, P1-27 and
 * P2-16). The ledger's history names who emptied a balance, so the page now says which it was, and
 * offers nothing that cannot work.
 *
 * One practice link and one claim. Only the take-back is stubbed (it opens 7 days after a link is
 * made), as the two Horizon answers a taken-back balance gives.
 */
const SPONSOR = process.env.SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev";
const WEB = (process.env.WEB_URL ?? "https://getlumenia.com").replace(/\/$/, "");

const claimButton = (page: Page) => page.getByRole("button", { name: /claim my money|^take \$|try again/i });

/** A stranger's browser: nothing kept in it, the sponsor reached the way every spec reaches it. */
async function freshPage(browser: Browser): Promise<{ page: Page; asked: string[] }> {
  const context = await browser.newContext();
  await rewriteSponsor(context);
  const page = await context.newPage();
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  // What a page that has nothing to claim must never ask the sponsor for.
  const asked: string[] = [];
  page.on("request", (r) => {
    const path = new URL(r.url()).pathname;
    if (r.method() === "POST" && (path === "/create-account" || path === "/feebump")) asked.push(path);
  });
  return { page, asked };
}

test("a link with nothing to pay says so, and offers no button that cannot work", async ({ browser }) => {
  test.setTimeout(240_000);
  const link = await mintClaimLink({ sponsor: SPONSOR, web: WEB, from: "Alvin" });
  const [address, fragment] = link.url.split("#") as [string, string];

  await test.step("cut off on its way here: the key is not a key", async () => {
    const { page, asked } = await freshPage(browser);
    await page.goto(`${address}#${fragment.slice(0, 40)}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/this link is incomplete/i)).toBeVisible({ timeout: 30_000 });
    await expect(claimButton(page)).toHaveCount(0);
    expect(await page.evaluate(() => window.location.hash), "what was there is out of the address bar").toBe("");
    expect(asked).toEqual([]);
    await page.context().close();
  });

  await test.step("taken back by its sender", async () => {
    const { page, asked } = await freshPage(browser);
    const sender = Keypair.random().publicKey();
    await page.context().route(
      (url) => url.hostname.startsWith("horizon") && url.pathname.startsWith(`/claimable_balances/${link.balanceId}`),
      async (route) => {
        const history = new URL(route.request().url()).pathname.endsWith("/operations");
        await route.fulfill({
          status: history ? 200 : 404,
          contentType: "application/json",
          body: JSON.stringify(
            history
              ? {
                  _embedded: {
                    records: [
                      { type: "claim_claimable_balance", transaction_successful: true, claimant: sender, source_account: sender },
                      { type: "create_claimable_balance", transaction_successful: true, source_account: sender },
                    ],
                  },
                }
              : { status: 404, title: "Resource Missing" },
          ),
        });
      },
    );
    await page.goto(link.url, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("This money went back")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(new RegExp(`${link.from} took it back`))).toBeVisible();
    await expect(claimButton(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /see my money/i }), "nothing arrived on this phone").toHaveCount(0);
    expect(asked).toEqual([]);
    await page.context().close();
  });

  await test.step("claimed by somebody, for real", async () => {
    const { page } = await freshPage(browser);
    await page.goto(link.url, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(usd(link.amount))).toBeVisible({ timeout: 30_000 });
    await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
    await claimButton(page).click();
    await expectMoneyLanded(page);
    await page.context().close();
  });

  await test.step("the same link opened on another phone", async () => {
    const { page, asked } = await freshPage(browser);
    await page.goto(link.url, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("This link has already been used")).toBeVisible({ timeout: 60_000 });
    await expect(page.getByText(/you already have this money/i)).toHaveCount(0);
    await expect(claimButton(page)).toHaveCount(0);
    await expect(page.getByRole("link", { name: /see my money/i }), "it may have been claimed on this phone").toBeVisible();
    expect(asked, "no account is opened for a link that cannot pay").toEqual([]);
    await page.context().close();
  });
  console.log(`\n✅ a cut-off link, a taken-back one and a used one each say what they are (balance ${link.balanceId.slice(-8)})\n`);
});
