import { test, expect, type Page } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import { expectMoneyLanded } from "./landed";
import { cents, mintClaimLink, usd } from "./mintLink";
import { rewriteSponsor } from "./sponsorRewrite";

/**
 * A claim that lands while no account can be opened for it.
 *
 * A practice claim opens two accounts: the link's own, and then this device's home, which the money
 * moves into (lib/claim-home.ts). A connection that has used up its new accounts for the day gets the
 * first and not the second. The claim said "It's in your account", and "See my money" answered "No
 * money here yet" (found 2026-12-14 by recovery.spec.ts, on a laptop that had opened its 120 that
 * day). /home now names the money, opens the account when it can, and gathers the money into it.
 *
 * The refusal is the one thing stubbed, in the sponsor's own words. Everything else is the real
 * sponsor and real testnet, and the last step reads the ledger rather than the screen.
 */
const SPONSOR = process.env.SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev";
const WEB = (process.env.WEB_URL ?? "https://getlumenia.com").replace(/\/$/, "");
const HORIZON = "https://horizon-testnet.stellar.org";

interface Refusal {
  status: number;
  error: string;
}
const DAY_FULL: Refusal = {
  status: 400,
  error: "new accounts are paused for today: the limit of 600 a day is reached; try again tomorrow",
};
/** One connection's share of the day: the tap that fails here works on mobile data. */
const CONNECTION_FULL: Refusal = {
  status: 400,
  error: "new accounts from this connection are paused for today: its limit of 120 is reached; try again tomorrow",
};
const BUSY: Refusal = { status: 429, error: "rate limit exceeded" };

/** This device's home account, from the keystore itself. */
async function homeOf(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        const open = indexedDB.open("lumenia");
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          const get = open.result.transaction("keys", "readonly").objectStore("keys").get("__home__");
          get.onsuccess = () => resolve((get.result as { pubkey?: string } | undefined)?.pubkey ?? null);
          get.onerror = () => resolve(null);
        };
      }),
  );
}

/** An account's USDC in whole cents, or "closed" when the ledger has no such account. */
async function onLedger(address: string): Promise<number | "closed"> {
  const res = await fetch(`${HORIZON}/accounts/${address}`);
  if (res.status === 404) return "closed";
  if (!res.ok) throw new Error(`Horizon answered ${res.status}`);
  const { balances } = (await res.json()) as { balances: { asset_code?: string; balance: string }[] };
  return cents(balances.find((b) => b.asset_code === "USDC")?.balance ?? "0");
}

test("a claim that lands while no account can be opened: /home shows the money, then gathers it", async ({ page }) => {
  test.setTimeout(240_000);
  page.on("pageerror", (e) => console.log("[pageerror]", e.message));
  await rewriteSponsor(page.context());

  let asked = 0;
  let refusal: Refusal | null = DAY_FULL;
  // Registered after the rewrite on purpose: Playwright asks the newest route first.
  await page.context().route(
    (url) => url.pathname === "/create-account",
    async (route) => {
      asked++;
      // The first one is the link's own account: without it there is no claim at all.
      if (asked === 1 || !refusal) return route.fallback();
      return route.fulfill({
        status: refusal.status,
        contentType: "application/json",
        body: JSON.stringify({ error: refusal.error }),
      });
    },
  );

  const link = await mintClaimLink({ sponsor: SPONSOR, web: WEB, from: "Alvin" });
  const linkAccount = Keypair.fromSecret(link.url.split("#")[1]!.split("&")[0]!).publicKey();
  const money = usd(link.amount);
  await page.goto(link.url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  await page.getByRole("button", { name: /claim my money|^take \$/i }).click();
  await expectMoneyLanded(page);

  // 1. "See my money" shows the money, and says what is missing in words the person can act on.
  await page.getByRole("link", { name: /see my money/i }).click();
  await expect(page).toHaveURL(/\/home/);
  await expect(page.getByText(/today's limit on new accounts/i)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(money, { exact: true })).toBeVisible();
  await expect(page.getByText(/no money here yet/i)).toHaveCount(0);
  await expect(page.getByRole("button", { name: /try again/i }), "nothing changes before midnight UTC").toHaveCount(0);
  expect(await homeOf(page), "no account was made up in the meantime").toBeNull();

  // 2. This connection's own share is another matter: the way round it is named, and has a button.
  refusal = CONNECTION_FULL;
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText(/opened from this connection today.*another connection/i)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByRole("button", { name: /try again/i })).toBeVisible();

  // 3. A refusal that passes has a button.
  refusal = BUSY;
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(page.getByText(/couldn't set up your account just now/i)).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText(money, { exact: true })).toBeVisible();

  // 4. Once accounts open again, one tap makes /home the ordinary screen, with the money in it.
  refusal = null;
  await page.getByRole("button", { name: /try again/i }).click();
  await expect(page.getByText(/not locked/i)).toBeVisible({ timeout: 60_000 });
  await expect(page.getByText(money, { exact: true }).first()).toBeVisible({ timeout: 30_000 });

  // 5. On the ledger: the link's account is closed, and the money is in the account made here.
  const home = await homeOf(page);
  expect(home, "this device has a home account now").toMatch(/^G[A-Z2-7]{55}$/);
  expect(home, "and it is not the link's account").not.toBe(linkAccount);
  await expect.poll(() => onLedger(linkAccount), { timeout: 90_000, intervals: [3_000] }).toBe("closed");
  await expect.poll(() => onLedger(home!), { timeout: 30_000, intervals: [3_000] }).toBe(cents(link.amount));
  await expect(page.getByText(money, { exact: true }).first()).toBeVisible();
  console.log(`\n✅ ${money} claimed with no account, then gathered into ${home}; the link's account is closed\n`);
});
