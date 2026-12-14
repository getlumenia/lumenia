import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { Keypair } from "@stellar/stellar-sdk";
import { emptyBox, prfToBoxId, putCopy, wrapWithPassword, wrapWithPrf, type RecoveryBox } from "../lib/recovery";

/**
 * "Find my money with Face ID", end to end, in a real browser.
 *
 * This is normally the flow nobody can automate, so it is normally the flow nobody tests. Chromium
 * exposes a VIRTUAL AUTHENTICATOR over CDP that supports discoverable credentials, automatic user
 * verification, AND the PRF extension — verified before this was written. That means the whole
 * mechanism is exercised for real here: a discoverable credential is created, the PRF output comes
 * back, and the assertion returns the `userHandle` the restore cross-checks against.
 *
 * What it proves: the same PRF produces the same box id every time (so a backup can be found
 * again), a different passkey produces a different one (so backups can't collide), the id is not
 * the key that opens the box, and the assertion really does hand back the account's public key
 * with nothing typed.
 *
 * What it CANNOT prove, and this matters: that a real iPhone or Android returns the SAME PRF on a
 * second device after iCloud/Google sync. A virtual authenticator has no sync. That is Spike #2 and
 * needs physical hardware; until it runs, cross-device Face-ID restore is unverified, and this file
 * deliberately does not pretend otherwise.
 *
 * The tests below the second one drive THIS branch's screens, so they run only against a local
 * server: `next dev -p 3111` with NEXT_PUBLIC_RP_ID unset (the passkey is made for localhost). Every
 * sponsor route is answered here, the backup ones with a box built from a key the test makes, so
 * nothing reaches a real server and nothing real is restored:
 *   - the backup password after a Face ID find (W12);
 *   - a backup that stops half way. A phone keeps one passkey per account and making another
 *     replaces it, so this used to leave an account that no face could bring back.
 *
 * RUN: pnpm --filter @lumenia/web exec playwright test e2e/faceid.spec.ts
 *      [WEB_URL=http://localhost:3111]
 */
const WEB = (process.env.WEB_URL ?? "https://getlumenia.com").replace(/\/$/, "");
const LOCAL = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(WEB);

/**
 * Attach a discoverable, user-verifying, PRF-capable authenticator to the context. Returns a reader
 * of the passkeys on it, by id: what the phone really holds, whatever the page believes.
 */
async function addAuthenticator(context: BrowserContext, page: Page): Promise<() => Promise<string[]>> {
  const cdp = await context.newCDPSession(page);
  await cdp.send("WebAuthn.enable", { enableUI: false });
  const { authenticatorId } = await cdp.send("WebAuthn.addVirtualAuthenticator", {
    options: {
      protocol: "ctap2",
      ctap2Version: "ctap2_1",
      transport: "internal",
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
      hasPrf: true,
    },
  });
  return async () => (await cdp.send("WebAuthn.getCredentials", { authenticatorId })).credentials.map((c) => c.credentialId);
}

const SPONSOR = /\/\/lumenia-sponsor[^/]*\//;
const answer = (status: number, body: unknown) => ({ status, contentType: "application/json", body: JSON.stringify(body) });

/** No sponsor route reaches a server; a test adds the answers it needs after this one. */
async function stubSponsor(page: Page): Promise<void> {
  await page.route(SPONSOR, (route) => route.fulfill(answer(503, { error: "not part of this test" })));
}

/** A passkey for `account` on the page's origin, made as lib/passkey-prf.ts makes it, and its PRF output. */
async function makePasskey(page: Page, account: Keypair): Promise<Uint8Array> {
  const prf = await page.evaluate(async (userId: number[]) => {
    const SALT = new TextEncoder().encode("lumenia-recovery-prf-salt-v1");
    await navigator.credentials.create({
      publicKey: {
        rp: { name: "Lumenia" },
        user: { id: new Uint8Array(userId), name: "Lumenia test", displayName: "Lumenia test" },
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        pubKeyCredParams: [{ type: "public-key", alg: -7 }],
        authenticatorSelection: { residentKey: "required", userVerification: "required" },
        extensions: { prf: { eval: { first: SALT } } },
      },
    });
    const a = (await navigator.credentials.get({
      publicKey: {
        challenge: crypto.getRandomValues(new Uint8Array(32)),
        allowCredentials: [],
        userVerification: "required",
        extensions: { prf: { eval: { first: SALT } } },
      },
    })) as PublicKeyCredential;
    const out = (a.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf?.results?.first;
    return out ? [...new Uint8Array(out)] : [];
  }, [...account.rawPublicKey()]);
  expect(prf.length, "the virtual authenticator returns a PRF").toBe(32);
  return Uint8Array.from(prf);
}

const FAST = { memMiB: 19, time: 2, parallelism: 1 }; // the Argon2id bounds' minimums

/** The backup a server would hold for `account`: its key under a password and, when given, a passkey. */
async function backupOf(account: Keypair, password: string, prf?: Uint8Array): Promise<RecoveryBox> {
  const seed = Uint8Array.from(account.rawSecretKey());
  const box = putCopy(emptyBox(), await wrapWithPassword(seed, password, FAST));
  return prf ? putCopy(box, await wrapWithPrf(seed, prf)) : box;
}

test.describe("Face ID account discovery", () => {
  test("a discoverable passkey yields a stable box id and hands back the account", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await addAuthenticator(context, page);
    // Any page on the origin: the ceremony is bound to the origin, not to a route.
    await page.goto(`${WEB}/account`, { waitUntil: "domcontentloaded" });

    const result = await page.evaluate(async () => {
      const SALT = new TextEncoder().encode("lumenia-recovery-prf-salt-v1");
      const ID_INFO = new TextEncoder().encode("lumenia-recovery-id-v1");
      const hex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, "0")).join("");

      // The same derivation lib/recovery.ts::prfToBoxId performs.
      async function boxId(prf: ArrayBuffer): Promise<string> {
        const ikm = await crypto.subtle.importKey("raw", prf, "HKDF", false, ["deriveBits"]);
        return hex(
          await crypto.subtle.deriveBits(
            { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: ID_INFO },
            ikm,
            256,
          ),
        );
      }

      // Enrol exactly the way wallet.tsx does: user.id IS the account's raw public key.
      const accountKey = new Uint8Array(32).map((_, i) => (i * 7 + 3) % 251);
      const mk = async (userId: Uint8Array) =>
        (await navigator.credentials.create({
          publicKey: {
            rp: { name: "Lumenia" },
            user: { id: userId, name: "Lumenia GTEST", displayName: "Lumenia GTEST" },
            challenge: crypto.getRandomValues(new Uint8Array(32)),
            pubKeyCredParams: [{ type: "public-key", alg: -7 }],
            authenticatorSelection: { residentKey: "required", userVerification: "required" },
            extensions: { prf: { eval: { first: SALT } } },
          },
        })) as PublicKeyCredential;

      const cred = await mk(accountKey);
      const enrolPrf = (cred.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf
        ?.results?.first;

      // The restore ceremony: NO allowCredentials, i.e. exactly what a fresh device does.
      const assert1 = (await navigator.credentials.get({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          allowCredentials: [],
          userVerification: "required",
          extensions: { prf: { eval: { first: SALT } } },
        },
      })) as PublicKeyCredential;
      const prf1 = (assert1.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf
        ?.results?.first;
      const handle = (assert1.response as AuthenticatorAssertionResponse).userHandle;

      // A second assertion must derive the SAME id, or a backup could never be found twice.
      const assert2 = (await navigator.credentials.get({
        publicKey: {
          challenge: crypto.getRandomValues(new Uint8Array(32)),
          allowCredentials: [],
          userVerification: "required",
          extensions: { prf: { eval: { first: SALT } } },
        },
      })) as PublicKeyCredential;
      const prf2 = (assert2.getClientExtensionResults() as { prf?: { results?: { first?: ArrayBuffer } } }).prf
        ?.results?.first;

      return {
        enrolPrfPresent: Boolean(enrolPrf),
        id1: prf1 ? await boxId(prf1) : null,
        id2: prf2 ? await boxId(prf2) : null,
        idIsNotKey: prf1 ? (await boxId(prf1)) !== hex(prf1) : false,
        userHandleHex: handle ? hex(handle) : null,
        expectedHandleHex: hex(accountKey.buffer as ArrayBuffer),
      };
    });

    expect(result.enrolPrfPresent, "the authenticator returns a PRF on create").toBeTruthy();
    expect(result.id1, "an assertion yields a box id").toMatch(/^[0-9a-f]{64}$/);
    expect(result.id2, "the SAME passkey always finds the SAME backup").toBe(result.id1);
    expect(result.idIsNotKey, "the id is not the raw PRF (it can be handed to a server)").toBeTruthy();
    // The identity, handed back with nothing typed.
    expect(result.userHandleHex, "the assertion returns the account's public key").toBe(result.expectedHandleHex);

    await context.close();
  });

  test("the find-my-money entry point is offered when no account exists", async ({ browser }) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    await addAuthenticator(context, page);
    await page.goto(`${WEB}/account`, { waitUntil: "domcontentloaded" });
    // A browser with no keystore lands on the no-account state, where the zero-typing path leads.
    await expect(page.getByRole("button", { name: /find my money with face id/i })).toBeVisible({ timeout: 15000 });
    // …and the email path is still offered underneath, because Face ID is not the only way back.
    await expect(page.getByText(/already have money on another phone/i)).toBeVisible();
    await context.close();
  });

  /* W12. A Face ID find brings the account back unlocked, and asks for a password to lock it. The
     backup it came from also holds a PASSWORD copy, the one the email restore opens. The typed
     password is tried on that copy first: the person's own backup password is accepted even below
     today's strength floor (it already guards that backup, it is not a new choice), and a different
     one locks the phone but says the email backup still opens with the old one. */
  for (const scenario of ["the backup's own password", "a new password"] as const) {
    test(`after a Face ID find, the lock step with ${scenario}`, async ({ browser }) => {
      test.skip(!LOCAL, "local run only: drives this branch's screens with a stubbed sponsor");
      const context = await browser.newContext();
      const page = await context.newPage();
      await addAuthenticator(context, page);
      await stubSponsor(page);
      await page.goto(`${WEB}/account`, { waitUntil: "domcontentloaded" });

      // TEST-ONLY key, made here; the passkey's user id is its raw public key, as wallet.tsx enrols.
      const account = Keypair.random();
      const OLD = "short9"; // below the 10-character floor: set before the floor existed
      const box = await backupOf(account, OLD, await makePasskey(page, account));
      await page.route("**/recovery-alias-fetch", (route) => route.fulfill(answer(200, { box })));

      await page.getByRole("button", { name: /find my money with face id/i }).click();
      await expect(page.getByText(/found it\. your money is back\./i)).toBeVisible({ timeout: 20000 });
      await expect(page.getByText(`This is ${account.publicKey().slice(0, 6)}...${account.publicKey().slice(-6)}.`)).toBeVisible();

      await page.getByLabel("Password").fill(scenario === "a new password" ? "Brand-new 4ever pass" : OLD);
      await page.getByRole("button", { name: /lock it to me/i }).click();
      const note = page.getByText("Your email backup still opens with your old password. Use that one, or choose a new one and back up again.");
      if (scenario === "a new password") {
        // Locked, and the find stays on screen to say the email backup still has the old password,
        // with the backup step right under it.
        await expect(page.getByText(/locked to you on this phone/i)).toBeVisible({ timeout: 30000 });
        await expect(note, "a new password says the backup still opens with the old one").toBeVisible();
        await expect(page.getByRole("button", { name: /send me a code/i })).toBeVisible();
      } else {
        // Its own backup password, six characters, below today's floor: accepted, the find is done,
        // and /account shows the account locked, with no warning about an old password.
        await expect(page.getByText("Locked with your password")).toBeVisible({ timeout: 30000 });
        await expect(note, "its own backup password is accepted, below the floor, with no warning").toHaveCount(0);
        await expect(page.getByText(/, backed up$/).first(), "and the page knows the account has a backup").toBeVisible();
      }
      await context.close();
    });
  }

  const PASSWORD = "Brand-new 4ever pass";

  /** /account's backup form, from the email to the button, with Face ID ticked. */
  async function backUpWithFaceId(page: Page): Promise<void> {
    const form = page.locator("div").filter({ has: page.getByText("Back up your money", { exact: true }) }).last();
    await form.getByLabel("Your email").fill("person@example.com");
    await form.getByRole("button", { name: /send me a code/i }).click();
    await form.getByLabel("6-digit code").fill("123456");
    await form.getByLabel(/^your password$|^choose a password$/i).fill(PASSWORD);
    const again = form.getByLabel("Type the password again");
    if (await again.count()) await again.fill(PASSWORD);
    await form.getByRole("checkbox", { name: /also unlock with face id/i }).check();
    await form.getByRole("button", { name: /back up my money/i }).click();
  }

  /** The server that stores backups: refuses the code until told otherwise, and keeps what it was sent. */
  async function backupServer(page: Page): Promise<{ accept: () => void; stored: { aliasId?: string }[] }> {
    const stored: { aliasId?: string }[] = [];
    let accepting = false;
    await page.route("**/recovery-otp", (route) => route.fulfill(answer(200, { ok: true })));
    await page.route("**/recovery", (route) => {
      if (!accepting) return route.fulfill(answer(401, { error: "invalid or expired code" }));
      stored.push(route.request().postDataJSON() as { aliasId?: string });
      return route.fulfill(answer(200, { ok: true, bound: true }));
    });
    return { accept: () => { accepting = true; }, stored };
  }

  test("a second backup that stops half way leaves the passkey that was there", async ({ browser }) => {
    test.skip(!LOCAL, "local run only: drives this branch's screens with a stubbed sponsor");
    const context = await browser.newContext();
    const page = await context.newPage();
    const passkeys = await addAuthenticator(context, page);
    await stubSponsor(page);
    await page.goto(`${WEB}/account`, { waitUntil: "domcontentloaded" });

    const account = Keypair.random();
    const prf = await makePasskey(page, account);
    const box = await backupOf(account, PASSWORD, prf);
    await page.route("**/recovery-alias-fetch", (route) => route.fulfill(answer(200, { box })));
    await page.getByRole("button", { name: /find my money with face id/i }).click();
    await page.getByLabel("Password").fill(PASSWORD);
    await page.getByRole("button", { name: /lock it to me/i }).click();
    await expect(page.getByText("Locked with your password")).toBeVisible({ timeout: 30000 });
    const before = await passkeys();
    expect(before, "one passkey on the phone").toHaveLength(1);

    const server = await backupServer(page);
    await backUpWithFaceId(page);
    await expect(page.getByText(/that code/i), "the code is refused, and nothing is stored").toBeVisible({ timeout: 30000 });
    expect(await passkeys(), "the passkey the old backup opens with is still the one on the phone").toEqual(before);

    await page.reload({ waitUntil: "domcontentloaded" });
    server.accept();
    await backUpWithFaceId(page);
    await expect(page.getByText(/your money is backed up.*face id is added\./i)).toBeVisible({ timeout: 30000 });
    expect(await passkeys(), "and the backup that landed used it too").toEqual(before);
    expect(server.stored.map((s) => s.aliasId), "so it is found where the old one was").toEqual([await prfToBoxId(prf)]);
    await context.close();
  });

  test("a first Face ID backup that stops half way is finished with the same passkey", async ({ browser }) => {
    test.skip(!LOCAL, "local run only: drives this branch's screens with a stubbed sponsor");
    const context = await browser.newContext();
    const page = await context.newPage();
    const passkeys = await addAuthenticator(context, page);
    await stubSponsor(page);
    await page.goto(`${WEB}/account`, { waitUntil: "domcontentloaded" });

    // Brought here with its email and password: an account this browser knows no passkey for.
    const account = Keypair.random();
    const box = await backupOf(account, PASSWORD);
    const server = await backupServer(page);
    await page.route("**/recovery-fetch", (route) => route.fulfill(answer(200, { box, bound: true })));
    await page.route("**/recovery-check", (route) => route.fulfill(answer(200, { mine: true })));
    await page.getByLabel("Your email").fill("person@example.com");
    await page.getByRole("button", { name: /send me a code/i }).click();
    await page.getByLabel("6-digit code").fill("123456");
    await page.getByLabel("Your password").fill(PASSWORD);
    await page.getByRole("button", { name: /restore my money/i }).click();
    await expect(page.getByText("Locked with your password")).toBeVisible({ timeout: 30000 });
    expect(await passkeys(), "no passkey yet").toHaveLength(0);

    await backUpWithFaceId(page);
    await expect(page.getByText(/that code/i)).toBeVisible({ timeout: 30000 });
    const made = await passkeys();
    expect(made, "the passkey was made before the code was refused").toHaveLength(1);

    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByText(/your last backup stopped before face id was saved/i)).toBeVisible({ timeout: 30000 });
    server.accept();
    await backUpWithFaceId(page);
    await expect(page.getByText(/your money is backed up.*face id is added\./i)).toBeVisible({ timeout: 30000 });
    expect(await passkeys(), "finished with the same passkey, not with another").toEqual(made);
    expect(server.stored).toHaveLength(1);
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(page.getByText("Locked with your password")).toBeVisible({ timeout: 30000 });
    await expect(page.getByText(/your last backup stopped/i), "and nothing is left unfinished").toHaveCount(0);
    await context.close();
  });
});
