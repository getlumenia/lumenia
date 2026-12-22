import { test, expect, type BrowserContext, type Page } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Account, MuxedAccount, StrKey } from "@stellar/stellar-sdk";
import { expectMoneyLanded } from "./landed";
import { mintClaimLink, usd } from "./mintLink";
import { rewriteSponsor } from "./sponsorRewrite";

/**
 * Lookalike accounts ("address poisoning", lib/lookalike.ts), on the real pages. A LOCAL e2e, not in
 * CI: it opens two practice accounts per run and needs a web build and the deployed sponsor.
 *
 * On mainnet, ten seconds after a transfer, a bot sends dust from an address whose first four and
 * last four characters are those of the real counterparty. No screen here shows a counterparty from
 * ledger history, so the way in is an address somebody else wrote: a request link's `to`, the
 * contacts list, and the paste field of /send-out. Each must refuse a copy of an account this device
 * knows BEFORE a pay button exists, and ask again at the moment of paying; the direct pay must say
 * whether this very account was paid before instead of showing its last four characters.
 *
 * WHICH OF TWO LOOKALIKE ACCOUNTS IS THE COPY IS THE LEDGER'S TO SAY: the one opened later. So the
 * screens ask Horizon when each account was opened (lib/horizon.ts loadAccountOpening: the account's
 * sequence number, and only for an account that is not open now the oldest records of its history)
 * when an account resembles one on record. /send and /send-out ask about the account they are to pay
 * before every payment, because /send pays no account that is not open, and /contacts asks once about
 * every account it never asked about. The device keeps the earliest opening it reads of each account
 * (lumenia.openings.testnet), the copies it found (lumenia.copies.testnet) and the pairs the ledger
 * could not order (lumenia.disputes.testnet), so the checks below run in an order: what an earlier check
 * found stays found, and a check that needs a clean slate clears it (forgetFindings). The measured pairs
 * exist on mainnet only (testnet answers 404 for them), so this spec answers those two reads for them with
 * what mainnet Horizon answered on 2026-12-21 (lib/lookalike.selftest.ts OPENED): every copy opened a
 * ledger or more after its original, and closed since. The project's two other mainnet addresses are
 * answered as open, and fresh addresses are made for the checks that need ones nothing has read. It
 * lets every other ledger read through, and it logs which accounts were asked about (the account read,
 * the device's own accounts aside, whose balance every screen reads), so a payment to an account that
 * resembles nothing is seen to ask about that account alone. Nothing of the app is stubbed.
 *
 * What this device knows lives in its own storage, and the test writes it there the way the app
 * would have: confirmed direct pays in `lumenia.sent.testnet` (lib/sent-links.ts SentRecord, read by
 * lib/contacts.ts) and the saved cash-out address in `lumenia.sendout.destination.testnet`.
 *
 * Opens TWO practice accounts per run (one claim on a device with no account: the link's own account,
 * then the home its money is moved into, lib/claim-home.ts). Everything after the claim runs in the
 * same browser context, and one test holds every check, so a failing check never restarts the worker
 * and never claims again. Each numbered check records its own outcome and the run goes on.
 *
 * Checks E1 and E2 press the real pay button after a record was written behind the screen's back: the
 * second ask, at the moment of paying, must stop it. If that ask were broken they would move ten cents
 * of practice money (E1 a claimable balance to a mainnet test address that does not exist on testnet,
 * which the stub answers as open, E2 a payment back to the practice faucet), never real money. No
 * other check presses a button that pays.
 *
 * Local runs: WEB_URL=<local build> SPONSOR_REISSUE=1 (sponsorRewrite.ts). LOOKALIKE_SHOTS names a
 * folder for one screenshot per state and results.json (default: the test's output folder).
 */
const SPONSOR = process.env.SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev";
const WEB = (process.env.WEB_URL ?? "https://getlumenia.com").replace(/\/$/, "");
const HORIZON = "https://horizon-testnet.stellar.org";
/** Circle's testnet USDC, the asset the practice money is in (lib/network.ts USDC_ISSUER.testnet). */
const USDC_TESTNET = "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";

// lib/lookalike.selftest.ts: the real account, then the one made to pass for it (mainnet, 2026-12-20).
const PAYER = "GD6OJOFSUTMLMUK6VUHWETXIPGDMB2H7V6T5GKU34UZTZ3TDWU7JJ2VH";
const PAYER_COPY = "GD6OS6WMBPPR3QOHZWKCRXC6RQEMUKLNRWG7T5HPCFRM3SQQ7K3WJ2VH";
const TEST_A = "GBIGJN27HJ5XMEV7LHJNP7STCFTD7MGDY7W5HUYGKHZAKLQMIQ2XGKWD";
const TEST_A_COPY = "GBIGATDERQNYCCGL3EK5E3HQ5HLZMORJVU3KZXAORJIZFLA6LN5MGKWD";
// Unrelated to each other and to the pairs above (the project's public mainnet addresses).
const SPONSOR_ACCOUNT = "GBLBAKFVTS2GSEOUK3AKOZAO3I6T34YHNJPG4DMF5JODVWJDJIPDYZZ2";
const OWNER_ACCOUNT = "GBHB3NAY2ADZ3XAGJNO6UN6GWT2D3PC4DXEQ2SVBGPIX6N6RS4PRBUK2";

const SENT_KEY = "lumenia.sent.testnet";
const SAVED_KEY = "lumenia.sendout.destination.testnet";
/** The pairs of lookalikes this device could not order, and the copies it found (lib/lookalike-memory.ts). */
const DISPUTES_KEY = "lumenia.disputes.testnet";
const COPIES_KEY = "lumenia.copies.testnet";
const ASK = "0.20";
const PAID_AT = "2026-12-01T10:00:00.000Z";
const LATER_AT = "2026-12-10T10:00:00.000Z";

/** short(G) as lib/account-label.ts writes it: the first 6, three full stops, the last 6. Restated, not imported. */
const short = (a: string) => `${a.slice(0, 6)}...${a.slice(-6)}`;
/** The muxed address of account `g` with reference tag `id`, as an exchange hands it out. */
const mux = (g: string, id: string) => new MuxedAccount(new Account(g, "0"), id).accountId();
/** A valid account address that shares its first six characters with `g` (22 bits: over the line) and nothing else on purpose. */
function imitationOf(g: string): string {
  const key = StrKey.decodeEd25519PublicKey(g);
  const fake = Buffer.alloc(32);
  key.copy(fake, 0, 0, 3); // the version byte and these 24 bits are the address's first six characters
  for (let i = 3; i < 32; i++) fake[i] = Math.floor(Math.random() * 256);
  return StrKey.encodeEd25519PublicKey(fake);
}
/** A valid account address nobody has used: nothing on this device or the ledger knows it. */
function freshAccount(): string {
  return StrKey.encodeEd25519PublicKey(Buffer.from(Array.from({ length: 32 }, () => Math.floor(Math.random() * 256))));
}

/* The words of lib/copy.ts, restated so a changed sentence fails here instead of agreeing with itself. */
/** /send-out shows a refusal without the panel's title, so its first line is about "this address". */
const onSendOut = (text: string) => text.replace(/^It /, "This address ");

const SAID = {
  like: (of: string, plain = true) => (plain ? `starts and ends like ${of}` : `looks like ${of}`),
  known: (name: string) => `Goes straight to the same account this phone paid before as ${name}.`,
  knownAs: (was: string, name: string) => `This phone paid this account before as ${was}, not as ${name}. Check with ${name} first.`,
  fresh: (name: string, address: string) =>
    `Goes straight to the account in this request (${short(address)}). This phone has not paid it before. If you were not expecting this, check with ${name} first.`,
  namesake: (name: string) => `This phone paid someone called ${name} before, at a different account. Check with ${name} before you pay this one.`,
  ownNote: "Goes straight to another account of yours on this phone.",
  stopTitle: "This account only looks like one you know",
  stopBody: (like: string) => `It ${like}, but it is a different account, and a newer one.`,
  ofPaid: (name: string) => `the account this phone paid before as ${name}`,
  ofSaved: "the address this phone sent money out to before",
  ofEntered: "the exchange address you entered before",
  notOpen: (name: string) =>
    `The account in this request is not open, so you pay ${name} with a money link instead. Send the link to ${name} yourself, in a chat you already use with them. Whoever chose this account may not be ${name}.`,
  disputedTitle: "Another account looks like this one",
  disputedWhy: (of: string) =>
    `It is ${of}, but another account looks like it, and this phone cannot tell which of the two was opened first. So it will not send to either of them.`,
  listedDisputed: "Another account looks like this one, and this phone cannot tell which of the two was opened first.",
  listedCopied: "This account starts and ends like another account, which was opened before it. It may be a copy made to take your money.",
  copiedTitle: "This account may be a copy",
  copied: (name: string) =>
    `It is the account this phone paid before as ${name}, but it starts and ends like another account, which was opened before it. It may be a copy made to take your money, so this phone will not send to it again.`,
  copiedHeld: "This account starts and ends like another account, which was opened before it. It may be a copy made to take your money, so this phone will not send to it.",
  disputedHeld: "Another account looks like this one, and this phone cannot tell which of the two was opened first, so it will not send to it.",
  forgetSaved: "If you copied this one from the exchange's own deposit page just now, forget the saved address, then review the transfer again. From then on this phone will refuse the forgotten one.",
  forgetSavedCta: "Forget the saved address",
  savedCopy: "This phone found that this address may be a copy made to take your money, so it will not offer it again.",
  payByLink: (name: string) => `You can still pay ${name} with a money link: a link needs no account address.`,
  linkYourself: (name: string) => `Send the link to ${name} yourself, in a chat you already use with them. Whoever chose this account may not be ${name}.`,
  unsureTitle: "This account could not be checked yet",
  unsure: "This phone could not check this account just now, so it will not send to it yet. Try again in a minute.",
  lastingTitle: "This account looks like another one you know",
  lastingWhy: (like: string) => `It ${like}, and this phone cannot tell which of the two was opened first, so it will not send to it.`,
  checkAgain: "Check again",
  payByLinkCta: "Pay with a money link",
  copyAgain: "Copy the address again from the exchange's own deposit page.",
  ownAccount: "That is one of your own Lumenia accounts. Paste the address the exchange gave you.",
  listed: (like: string) => `This account ${like}, but it is newer. It may be a copy made to take your money.`,
  listedUnsure: (like: string) => `This account ${like}, and this phone could not check just now which of the two was opened first.`,
  sameName: (address: string) => `Another account here uses this name. This one is ${short(address)}.`,
};

/** What the ledger says of an account's opening, as lib/lookalike.ts reads it. */
type Opening = { now: number | null; first: { ledger: number; opened: boolean } | null };
/** Open since `ledger`, opened there. */
const openedIn = (ledger: number): Opening => ({ now: ledger, first: { ledger, opened: true } });
/** Opened in `ledger` and closed since, as the measured copies are. */
const closedAfter = (ledger: number): Opening => ({ now: null, first: { ledger, opened: true } });
/** A read that fails: Horizon answers 503, which the reader takes as "could not check". */
const UNREAD = "unread" as const;

/**
 * When each account was opened, as the ledger is made to answer for the accounts that exist only on
 * mainnet: what mainnet Horizon answered on 2026-12-21 (lib/lookalike.selftest.ts OPENED) for the
 * pairs, and open for the two unrelated ones, which /send asks about before it pays them (the ledger
 * they opened in decides nothing here: nothing on record resembles them). Every other account is read
 * from testnet.
 */
const OPENED = new Map<string, Opening | typeof UNREAD>([
  [PAYER, openedIn(66_086_502)],
  [PAYER_COPY, closedAfter(66_088_628)],
  [TEST_A, openedIn(66_088_627)],
  [TEST_A_COPY, closedAfter(66_088_628)],
  [SPONSOR_ACCOUNT, openedIn(57_000_000)],
  [OWNER_ACCOUNT, openedIn(58_000_000)],
]);

/** Horizon's ids carry the ledger in their upper 32 bits: a sequence number, an operation id. */
const inLedger = (ledger: number, low = 1) => ((BigInt(ledger) << 32n) + BigInt(low)).toString();

/**
 * Answers the two reads lib/horizon.ts loadAccountOpening makes (the account, and for one that is not open
 * the oldest records of its history), for the accounts in `opened`; logs every account read by its
 * address, which that reader always does first. The caller leaves the device's own accounts out: their
 * balance is read the same way, by every screen.
 */
async function answerOpenings(context: BrowserContext, opened: Map<string, Opening | typeof UNREAD>, asked: string[]): Promise<void> {
  const json = (status: number, body: unknown) => ({
    status,
    headers: { "access-control-allow-origin": "*", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  await context.route(/\/accounts\/G[A-Z2-7]{55}\/operations\?order=asc&limit=10$/, async (route) => {
    const address = /\/accounts\/(G[A-Z2-7]{55})\/operations/.exec(route.request().url())?.[1] ?? "";
    const o = opened.get(address);
    if (o === undefined) return route.fallback();
    if (o === UNREAD) return route.fulfill(json(503, { status: 503 }));
    const records = o.first ? [{ id: inLedger(o.first.ledger, 4097), type: o.first.opened ? "create_account" : "create_claimable_balance", account: address }] : [];
    return records.length ? route.fulfill(json(200, { _embedded: { records } })) : route.fulfill(json(404, { status: 404 }));
  });
  await context.route(/\/accounts\/G[A-Z2-7]{55}$/, async (route) => {
    const address = /\/accounts\/(G[A-Z2-7]{55})$/.exec(route.request().url())?.[1] ?? "";
    asked.push(address);
    const o = opened.get(address);
    if (o === undefined) return route.fallback();
    if (o === UNREAD) return route.fulfill(json(503, { status: 503 }));
    return o.now === null ? route.fulfill(json(404, { status: 404 })) : route.fulfill(json(200, { id: address, account_id: address, sequence: inLedger(o.now, 3), balances: [] }));
  });
}

interface Paid {
  toAddress: string;
  toName: string;
  at: string;
  amount: string;
}

/** A painted frame, as the recorder below saw it right before the browser drew it. */
interface Frame {
  t: number;
  stop: boolean;
  buttons: { text: string; disabled: boolean }[];
  note: string | null;
  namesake: boolean;
  asking: boolean;
  loading: boolean;
  h1: string | null;
  danger: string | null;
}

/**
 * Runs in every document before its own scripts: on each animation frame (right before a paint) it
 * notes what a person would see of the states this file is about, and keeps every change. That is how
 * a flash of the wrong state is told from a DOM that only existed between two paints.
 */
function recordFrames(): void {
  const frames: unknown[] = [];
  (window as unknown as { __lookalikeFrames: unknown[] }).__lookalikeFrames = frames;
  let last = "";
  const tick = () => {
    const text = document.body?.innerText ?? "";
    const state = {
      stop: document.querySelector('[data-testid="lookalike-stop"]') !== null,
      buttons: Array.from(document.querySelectorAll("button"))
        .map((b) => ({ text: (b.textContent ?? "").replace(/\s+/g, " ").trim(), disabled: b.disabled }))
        .filter((b) => /^(pay\b|one moment|paying|review the transfer|checking|send \$)/i.test(b.text)),
      note: document.querySelector('[data-testid="direct-note"]')?.textContent?.trim() ?? null,
      namesake: document.querySelector('[data-testid="direct-namesake"]') !== null,
      asking: /is asking for/.test(text),
      loading: /(^|\n)\s*(Loading\u2026|One moment\u2026|Opening your account\u2026)\s*($|\n)/.test(text),
      h1: document.querySelector("h1")?.textContent?.trim() ?? null,
      danger:
        Array.from(document.querySelectorAll(".text-danger"))
          .map((e) => (e.textContent ?? "").trim())
          .filter(Boolean)
          .join(" | ") || null,
    };
    const s = JSON.stringify(state);
    if (s !== last) {
      last = s;
      // Milliseconds since this navigation started (the document's time origin), server time included.
      frames.push({ t: Math.round(performance.now()), ...state });
    }
    if (performance.now() < 30_000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
}

async function framesOf(page: Page): Promise<Frame[]> {
  return page.evaluate(() => ((window as unknown as { __lookalikeFrames?: Frame[] }).__lookalikeFrames ?? []) as Frame[]);
}

/** One line per painted state: what a person saw, and from which millisecond of the page's life. */
function timeline(frames: Frame[]): string {
  return frames
    .map((f) => {
      const parts = [
        f.stop ? "REFUSAL" : "",
        f.loading ? "loading-text" : "",
        f.h1 && !f.stop ? `h1="${f.h1}"` : "",
        f.asking ? "ask-shown" : "",
        f.buttons.length ? `buttons=[${f.buttons.map((b) => `${b.text}${b.disabled ? " (disabled)" : ""}`).join(", ")}]` : "",
        f.note ? `note="${f.note.slice(0, 60)}${f.note.length > 60 ? "..." : ""}"` : "",
        f.namesake ? "namesake" : "",
        f.danger ? `danger="${f.danger.slice(0, 70)}${f.danger.length > 70 ? "..." : ""}"` : "",
      ].filter(Boolean);
      return `${f.t}ms ${parts.join(" ") || "(none of the watched states)"}`;
    })
    .join(" | ");
}

/** Write this device's record of earlier direct pays, as /send writes a confirmed one. */
async function seedPaid(page: Page, own: string, paid: Paid[]): Promise<void> {
  const records = Object.fromEntries(
    paid.map((p, i) => {
      const id = `5eed00${String(i).padStart(2, "0")}`;
      // A classic balance id's shape (72 hex). No reader that asks the ledger about links picks it up.
      return [id, { balanceId: `00000000${id.repeat(8)}`, hasLink: false, amount: p.amount, from: "", fromAddress: own, at: p.at, toName: p.toName, toAddress: p.toAddress, phase: "confirmed" }];
    }),
  );
  await page.evaluate(([key, value]) => localStorage.setItem(key, value), [SENT_KEY, JSON.stringify(records)] as const);
}

/** The cash-out address /send-out keeps after a payment the ledger accepted (its SavedDestination). */
async function seedSaved(page: Page, saved: { address: string; memo: string; memoKind: "text" | "id" | "none"; at: string; firstAt?: string } | null): Promise<void> {
  await page.evaluate(
    ([key, value]) => (value === null ? localStorage.removeItem(key) : localStorage.setItem(key, value)),
    [SAVED_KEY, saved ? JSON.stringify(saved) : null] as const,
  );
}

/** What this device found about lookalikes, cleared: a check that starts from none of it. */
async function forgetFindings(page: Page): Promise<void> {
  await page.evaluate((keys) => keys.forEach((key) => localStorage.removeItem(key)), [DISPUTES_KEY, COPIES_KEY]);
}
/** A list this device keeps (its found copies, its undecided pairs), as stored. */
async function keptList(page: Page, key: string): Promise<unknown> {
  return JSON.parse((await page.evaluate((k) => localStorage.getItem(k), key)) ?? "[]");
}

/** The accounts this device holds (lib/keystore.ts, IndexedDB "lumenia"/"keys"), and the active one. */
async function deviceAccounts(page: Page): Promise<{ home: string | null; all: { pubkey: string; kind: string | null }[] }> {
  return page.evaluate(
    () =>
      new Promise<{ home: string | null; all: { pubkey: string; kind: string | null }[] }>((resolve, reject) => {
        const req = indexedDB.open("lumenia");
        req.onerror = () => reject(req.error);
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains("keys")) {
            db.close();
            return resolve({ home: null, all: [] });
          }
          const q = db.transaction("keys", "readonly").objectStore("keys").getAll();
          q.onerror = () => {
            db.close();
            reject(q.error);
          };
          q.onsuccess = () => {
            const rows = q.result as { id: string; pubkey?: string; kind?: string }[];
            db.close();
            resolve({
              home: rows.find((r) => r.id === "__home__")?.pubkey ?? null,
              all: rows.filter((r) => !r.id.startsWith("__") && typeof r.pubkey === "string").map((r) => ({ pubkey: r.pubkey!, kind: r.kind ?? null })),
            });
          };
        };
      }),
  );
}

/** USDC on an account, from the ledger; null when the account or its dollar line is not there. */
async function usdcOf(address: string): Promise<number | null> {
  const res = await fetch(`${HORIZON}/accounts/${address}`).catch(() => null);
  if (!res?.ok) return null;
  const j = (await res.json()) as { balances?: { asset_code?: string; asset_issuer?: string; balance?: string }[] };
  const line = j.balances?.find((b) => b.asset_code === "USDC" && b.asset_issuer === USDC_TESTNET);
  return line ? Number(line.balance) : null;
}

type Outcome = { what: string; status: "passed" | "failed" | "not_run"; notes: string[] };

test("an account built to look like a known one is refused before any pay button, on every screen that pays", async ({ browser }) => {
  test.setTimeout(600_000);
  const shots = process.env.LOOKALIKE_SHOTS ?? test.info().outputDir;
  mkdirSync(shots, { recursive: true });
  /* From the top, and once a button's fade has finished: a full-page capture of a scrolled page paints
     the sticky header in the middle of it, and one taken mid-fade shows an enabled button half grey. */
  const shot = async (page: Page, name: string) => {
    await page.evaluate(() => window.scrollTo(0, 0));
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true });
  };

  const results: Record<string, Outcome> = {};
  const threw: string[] = [];
  const pageProblems: string[] = [];
  const timelines: Record<string, string> = {};

  /** One numbered check: its soft assertions and anything it throws are its own, and the run goes on. */
  async function check(id: string, what: string, body: (notes: string[]) => Promise<void | "not_run">): Promise<void> {
    const notes: string[] = [];
    const before = test.info().errors.length;
    let ran: void | "not_run" = undefined;
    try {
      ran = await test.step(`${id}: ${what}`, () => body(notes));
    } catch (e) {
      notes.push(`threw: ${(e as Error).message.split("\n").slice(0, 3).join(" ")}`);
      threw.push(id);
    }
    const failed = threw.includes(id) || test.info().errors.length > before;
    results[id] = { what, status: failed ? "failed" : ran === "not_run" ? "not_run" : "passed", notes };
    console.log(`[${id}] ${results[id]!.status}: ${what}${notes.length ? `\n    ${notes.join("\n    ")}` : ""}`);
  }

  // A phone, because that is where these screens are used and where a long line would be cut.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2 });
  await rewriteSponsor(context); // a local build reaches the deployed sponsor through the test process
  const opened = new Map(OPENED);
  const asked: string[] = [];
  await answerOpenings(context, opened, asked);
  await context.addInitScript(recordFrames);
  const page = await context.newPage();
  page.on("pageerror", (e) => pageProblems.push(`[pageerror] ${new URL(page.url()).pathname} ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") pageProblems.push(`[console.error] ${new URL(page.url()).pathname} ${m.text().slice(0, 300)}`);
  });
  /** The accounts asked about since `from` (an index into the log), the device's own aside. */
  const ownAccounts = new Set<string>();
  const askedSince = (from: number) => [...new Set(asked.slice(from))].filter((a) => !ownAccounts.has(a));

  /* ---------------------------- the device: one claim, as request.spec.ts ---------------------------- */
  const link = await mintClaimLink({ sponsor: SPONSOR, web: WEB, from: "Alvin" });
  // The practice faucet is the link's reclaim claimant: a real testnet account that holds these
  // dollars, so /send-out can open its review step for it (8e, E2). Read before the claim removes the balance.
  const cb = (await fetch(`${HORIZON}/claimable_balances/${link.balanceId}`)
    .then((r) => (r.ok ? r.json() : null))
    .catch(() => null)) as { claimants?: { destination: string; predicate?: { unconditional?: boolean } }[] } | null;
  const faucet = cb?.claimants?.find((c) => !c.predicate?.unconditional)?.destination ?? null;
  await page.goto(link.url, { waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => window.location.hash === "", null, { timeout: 20_000 });
  await page.getByRole("button", { name: /claim my money|^take \$/i }).click();
  await expectMoneyLanded(page);
  const device = await deviceAccounts(page);
  const own = device.home ?? "";
  expect(own, "the claim left this device an active account").toMatch(/^G[A-Z2-7]{55}$/);
  for (const a of device.all) ownAccounts.add(a.pubkey);
  let homeUsd = await usdcOf(own);
  console.log(`[setup] claimed ${usd(link.amount)} (balance ${link.balanceId}); device accounts ${JSON.stringify(device.all)}; home ${own} holds ${homeUsd} USDC; faucet ${faucet}`);

  /* ---------------------------------------- 1. the device ---------------------------------------- */
  await check("1", "a device with an account, and a record of having paid X (PAYER) as Ayse", async (notes) => {
    await seedSaved(page, null);
    await seedPaid(page, own, [{ toAddress: PAYER, toName: "Ayse", at: PAID_AT, amount: ASK }]);
    const from = asked.length;
    await page.goto(`${WEB}/contacts`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "People" })).toBeVisible({ timeout: 30_000 });
    const pay = page.getByRole("link", { name: "Pay again" });
    await expect.soft(pay).toHaveCount(1);
    await expect.soft(pay).toHaveAttribute("href", new RegExp(`to=${PAYER}`));
    await expect.soft(page.getByText("Ayse", { exact: true })).toBeVisible();
    await expect.soft(page.getByTestId("contact-lookalike")).toHaveCount(0);
    await expect.poll(() => askedSince(from), { message: "a record this phone never read is read once, so its opening is kept" }).toEqual([PAYER]);
    const again = asked.length;
    await page.goto(`${WEB}/contacts`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("link", { name: "Pay again" })).toHaveCount(1, { timeout: 30_000 });
    await page.waitForTimeout(1_000);
    expect.soft(askedSince(again), "  ...and never again, while nothing on record resembles it").toEqual([]);
    notes.push(`own account ${own}; accounts on the device: ${device.all.length} (${device.all.map((a) => `${short(a.pubkey)}:${a.kind}`).join(", ")}); home USDC on the ledger: ${homeUsd}`);
    await shot(page, "p1-device-paid-ayse-contacts");
  });

  /* ------------------------------ 2. the very account paid before ------------------------------ */
  await check("2", "/send?to=X&reqName=Ayse: 'the same account this phone paid before', and a pay button", async (notes) => {
    const from = asked.length;
    await page.goto(`${WEB}/send?${new URLSearchParams({ to: PAYER, reqName: "Ayse", a: ASK })}`, { waitUntil: "domcontentloaded" });
    const note = page.getByTestId("direct-note");
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect.soft(note).toHaveText(SAID.known("Ayse"));
    const pay = page.getByRole("button", { name: `Pay Ayse ${usd(ASK)}`, exact: true });
    await expect.soft(pay).toBeEnabled({ timeout: 60_000 });
    await expect.soft(page.getByTestId("lookalike-stop")).toHaveCount(0);
    await expect.soft(page.getByTestId("direct-namesake")).toHaveCount(0);
    await expect.soft(note).not.toContainText(PAYER.slice(-4)); // the old "ending XXXX" line is gone
    expect.soft(askedSince(from), "with nothing alike on record, the ledger is asked about the account itself only (is it open?)").toEqual([PAYER]);
    timelines["2"] = timeline(await framesOf(page));
    notes.push(`painted: ${timelines["2"]}`);
    await shot(page, "p2-send-known-account");
  });

  /* ------------------------------------ 3. the copy of it ------------------------------------ */
  await check("3", "/send?to=<PAYER_COPY>&reqName=Ayse: the refusal, the way forward, and no pay button", async (notes) => {
    const from = asked.length;
    await page.goto(`${WEB}/send?${new URLSearchParams({ to: PAYER_COPY, reqName: "Ayse", a: ASK })}`, { waitUntil: "domcontentloaded" });
    const stop = page.getByTestId("lookalike-stop");
    await expect(stop).toBeVisible({ timeout: 30_000 });
    await expect.soft(stop).toContainText(SAID.stopTitle);
    await expect.soft(stop).toContainText(SAID.stopBody(SAID.like(SAID.ofPaid("Ayse"))));
    await expect.soft(stop).toContainText(SAID.payByLink("Ayse"));
    await expect.soft(stop).toContainText(SAID.linkYourself("Ayse"));
    await expect.soft(stop).not.toContainText("new request"); // the old advice named the same account again
    await expect.soft(stop.getByRole("button", { name: SAID.checkAgain })).toHaveCount(0); // a copy is not "try again"
    await page.waitForTimeout(2_000); // it must stay refused once the balance and the pilot answer arrive
    await expect.soft(stop).toBeVisible();
    await expect.soft(page.getByRole("button", { name: /^Pay Ayse/ })).toHaveCount(0);
    await expect.soft(page.getByPlaceholder("0.00")).toHaveCount(0);
    await expect.soft(page.getByTestId("direct-note")).toHaveCount(0);
    expect.soft(askedSince(from).sort(), "the ledger was asked about the two accounts, and only those").toEqual([PAYER, PAYER_COPY].sort());
    const frames = await framesOf(page);
    timelines["3"] = timeline(frames);
    const firstStop = frames.find((f) => f.stop)?.t;
    const payBefore = frames.filter((f) => !f.stop && f.buttons.some((b) => /^pay ayse|one moment/i.test(b.text) && !b.disabled));
    expect.soft(payBefore.length, "no frame before the refusal had a pay button that could be pressed").toBe(0);
    notes.push(`refusal first painted at ${firstStop} ms`);
    notes.push(`painted: ${timelines["3"]}`);
    await shot(page, "p3-send-copy-refused");

    // The way forward: the amount as a money link, which needs no account address and answers no
    // request: a refused request is most often a forged one, and its writer must not get the link back.
    await page.getByRole("button", { name: SAID.payByLinkCta }).click();
    await expect.soft(page.getByTestId("lookalike-stop")).toHaveCount(0);
    await expect.soft(page.getByRole("heading", { name: "Send money" })).toBeVisible();
    await expect.soft(page.getByRole("heading", { name: "Pay Ayse" })).toHaveCount(0);
    await expect.soft(page.getByText(/asked for/)).toHaveCount(0);
    await expect.soft(page.getByTestId("direct-note")).toHaveCount(0);
    const after = new URL(page.url()).searchParams;
    expect.soft([after.get("to"), after.get("req"), after.get("reqName")], "the account and the request left the address bar").toEqual([null, null, null]);
    expect.soft(after.get("a"), "the amount stays").toBe(ASK);
    notes.push(`after 'Pay with a money link': ${page.url()}`);
    await shot(page, "p3b-send-copy-pay-by-link");
  });

  /* --------------------------------- 4. an account never paid --------------------------------- */
  await check("4", "/send?to=<SPONSOR>&reqName=Mehmet: 'the account in this request', with the 6...6 short address", async (notes) => {
    const from = asked.length;
    await page.goto(`${WEB}/send?${new URLSearchParams({ to: SPONSOR_ACCOUNT, reqName: "Mehmet", a: ASK })}`, { waitUntil: "domcontentloaded" });
    const note = page.getByTestId("direct-note");
    await expect(note).toBeVisible({ timeout: 30_000 });
    await expect.soft(note).toHaveText(SAID.fresh("Mehmet", SPONSOR_ACCOUNT));
    await expect.soft(note).not.toContainText("Mehmet's"); // the name is whatever the link says
    await expect.soft(page.getByRole("button", { name: `Pay Mehmet ${usd(ASK)}`, exact: true })).toBeEnabled({ timeout: 60_000 });
    await expect.soft(page.getByTestId("direct-namesake")).toHaveCount(0);
    await expect.soft(page.getByTestId("lookalike-stop")).toHaveCount(0);
    expect.soft(askedSince(from), "an account that resembles nothing: the ledger is asked about it alone").toEqual([SPONSOR_ACCOUNT]);
    timelines["4"] = timeline(await framesOf(page));
    notes.push(`painted: ${timelines["4"]}`);
    await shot(page, "p4-send-new-account");
  });

  /* ---------------------------- 5. names: one person, two accounts ---------------------------- */
  await check("5", "/send: a new account under a known name, a known account under another name, and an invisible character", async (notes) => {
    await page.goto(`${WEB}/send?${new URLSearchParams({ to: OWNER_ACCOUNT, reqName: "Ayse", a: ASK })}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("direct-note")).toHaveText(SAID.fresh("Ayse", OWNER_ACCOUNT), { timeout: 30_000 });
    await expect.soft(page.getByTestId("direct-namesake")).toHaveText(SAID.namesake("Ayse"));
    await expect.soft(page.getByRole("button", { name: `Pay Ayse ${usd(ASK)}`, exact: true })).toBeEnabled({ timeout: 60_000 });
    await shot(page, "p5a-send-same-name-other-account");

    // The account this phone paid as Ayse, asked for as Mehmet: the red line, not the grey one.
    await page.goto(`${WEB}/send?${new URLSearchParams({ to: PAYER, reqName: "Mehmet", a: ASK })}`, { waitUntil: "domcontentloaded" });
    const other = page.getByTestId("direct-note");
    await expect(other).toHaveText(SAID.knownAs("Ayse", "Mehmet"), { timeout: 30_000 });
    await expect.soft(other).toHaveClass(/text-danger/);
    await shot(page, "p5b-send-known-account-other-name");

    // A zero-width space in the link's name: taken out on the way in, so the same-name line still shows.
    await page.goto(`${WEB}/send?to=${OWNER_ACCOUNT}&reqName=Ay%E2%80%8Bse&a=${ASK}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("direct-namesake")).toHaveText(SAID.namesake("Ayse"), { timeout: 30_000 });
    expect.soft(await page.locator("h1").textContent(), "the heading shows the name without the invisible character").toBe("Pay Ayse");
    timelines["5"] = timeline(await framesOf(page));
    notes.push(`painted (zero-width): ${timelines["5"]}`);
    await shot(page, "p5c-send-invisible-character");
  });

  /* ------------------------------------ 6. a request link ------------------------------------ */
  await check("6", "/r request link naming PAYER_COPY: refused, with a money link instead; the same link naming X: a pay button", async (notes) => {
    const ask = (nonce: string, to: string) => `${WEB}/r/${nonce}?${new URLSearchParams({ a: ASK, n: "Ayse", to })}`; // lib/request.ts buildRequestLink
    await page.goto(ask("lkqacopyask", PAYER_COPY), { waitUntil: "domcontentloaded" });
    const stop = page.getByTestId("lookalike-stop");
    await expect(stop).toBeVisible({ timeout: 30_000 });
    await expect.soft(stop).toContainText(SAID.stopBody(SAID.like(SAID.ofPaid("Ayse"))));
    await expect.soft(stop).toContainText(SAID.payByLink("Ayse"));
    await expect.soft(stop).toContainText(SAID.linkYourself("Ayse"));
    // The money link answers no request: the amount only, never the forged request's id or name.
    await expect.soft(page.getByRole("link", { name: SAID.payByLinkCta })).toHaveAttribute("href", `/send?${new URLSearchParams({ a: ASK })}`);
    await page.waitForTimeout(2_000);
    await expect.soft(stop).toBeVisible();
    await expect.soft(page.getByRole("button", { name: /^Pay Ayse/ })).toHaveCount(0);
    await expect.soft(page.getByText(/is asking for/)).toHaveCount(0);
    const frames = await framesOf(page);
    timelines["6a"] = timeline(frames);
    const enabledBefore = frames.filter((f) => !f.stop && f.buttons.some((b) => /^pay ayse/i.test(b.text) && !b.disabled));
    expect.soft(enabledBefore.length, "the ask's pay button was never pressable before the refusal").toBe(0);
    notes.push(`copy painted: ${timelines["6a"]}`);
    await shot(page, "p6a-request-copy-refused");

    await page.goto(ask("lkqarealask", PAYER), { waitUntil: "domcontentloaded" });
    await expect(page.getByText("Ayse is asking for")).toBeVisible({ timeout: 30_000 });
    const pay = page.getByRole("button", { name: `Pay Ayse ${usd(ASK)}`, exact: true });
    await expect.soft(pay).toBeEnabled({ timeout: 30_000 });
    await expect.soft(page.getByTestId("lookalike-stop")).toHaveCount(0);
    timelines["6b"] = timeline(await framesOf(page));
    notes.push(`real painted: ${timelines["6b"]}`);
    await shot(page, "p6b-request-real-pay-button");
    // Its hand-off to /send carries the account, and /send knows it.
    await pay.click();
    await expect.soft(page).toHaveURL(new RegExp(`/send\\?.*to=${PAYER}`), { timeout: 30_000 });
    await expect.soft(page.getByTestId("direct-note")).toHaveText(SAID.known("Ayse"), { timeout: 30_000 });
    await shot(page, "p6c-request-real-handoff-to-send");
  });

  /* ------------------------------------ 7. the people list ------------------------------------ */
  await check("7", "/contacts, the COPY paid first: the ledger names the copy, which loses Pay again for good; with no answer the real one waits", async (notes) => {
    // The copy was paid first on this phone, the real account nine days later: the old rule, which went
    // by this phone's first payment, flagged the real account. The ledger says the copy opened later.
    await seedPaid(page, own, [
      { toAddress: PAYER_COPY, toName: "Ayse", at: PAID_AT, amount: "0.07" },
      { toAddress: PAYER, toName: "Ayse", at: LATER_AT, amount: "0.30" },
    ]);
    await page.goto(`${WEB}/contacts`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "People" })).toBeVisible({ timeout: 30_000 });
    const cards = page.locator('div[class*="rounded-[20px]"]');
    const copyRow = cards.filter({ hasText: "last $0.07" });
    const realRow = cards.filter({ hasText: "last $0.30" });
    await expect(copyRow).toHaveCount(1);
    await expect(realRow).toHaveCount(1);
    await expect.soft(copyRow.getByTestId("contact-lookalike")).toHaveText(SAID.listed(SAID.like(SAID.ofPaid("Ayse"))), { timeout: 30_000 });
    await expect.soft(copyRow.getByRole("link", { name: "Pay again" })).toHaveCount(0);
    await expect.soft(realRow.getByRole("link", { name: "Pay again" })).toHaveAttribute("href", new RegExp(`to=${PAYER}`));
    await expect.soft(realRow.getByTestId("contact-lookalike")).toHaveCount(0);
    await expect.soft(page.locator(`a[href*="${PAYER_COPY}"]`)).toHaveCount(0);
    // Two accounts under one name: the one left payable says which it is.
    await expect.soft(realRow.getByTestId("contact-same-name")).toHaveText(SAID.sameName(PAYER));
    notes.push(`rows top to bottom: ${JSON.stringify(await cards.allInnerTexts()).slice(0, 600)}`);
    await shot(page, "p7a-contacts-copy-flagged-by-the-ledger");

    expect.soft(await keptList(page, COPIES_KEY), "the copy the ledger named is kept, with the account it copies").toEqual([[PAYER_COPY, PAYER]]);
    // The ledger cannot be read for either: the copy stays a copy, the real row loses Pay again, says why, and
    // offers Check again.
    opened.set(PAYER, UNREAD);
    opened.set(PAYER_COPY, UNREAD);
    try {
      await page.goto(`${WEB}/contacts`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("contact-lookalike")).toHaveCount(2, { timeout: 30_000 });
      await expect.soft(copyRow.getByTestId("contact-lookalike")).toHaveText(SAID.listedCopied);
      await expect.soft(realRow.getByTestId("contact-lookalike")).toHaveText(SAID.listedUnsure(SAID.like(SAID.ofPaid("Ayse"))));
      await expect.soft(page.getByRole("link", { name: "Pay again" })).toHaveCount(0);
      await expect.soft(copyRow.getByTestId("contact-check-again")).toHaveCount(0);
      await expect.soft(realRow.getByTestId("contact-check-again")).toHaveCount(1);
      await shot(page, "p7b-contacts-ledger-unread");
      // The ledger answers again: one press of Check again settles the real row, without leaving the page.
      opened.set(PAYER, OPENED.get(PAYER)!);
      opened.set(PAYER_COPY, OPENED.get(PAYER_COPY)!);
      await page.getByTestId("contact-check-again").first().click();
      await expect.soft(copyRow.getByTestId("contact-lookalike")).toHaveText(SAID.listed(SAID.like(SAID.ofPaid("Ayse"))), { timeout: 30_000 });
      await expect.soft(realRow.getByRole("link", { name: "Pay again" })).toHaveAttribute("href", new RegExp(`to=${PAYER}`));
      await expect.soft(page.getByTestId("contact-check-again")).toHaveCount(0);
      await shot(page, "p7c-contacts-checked-again");
    } finally {
      opened.set(PAYER, OPENED.get(PAYER)!);
      opened.set(PAYER_COPY, OPENED.get(PAYER_COPY)!);
    }
  });

  /* ------------------------------------ 8. sending out ------------------------------------ */
  await check("8", "/send-out: a copy of the saved address and the device's own account are refused; another tag on the saved account is not", async (notes) => {
    if (!homeUsd) {
      // The money may still be in the link's own account (lib/claim-home.ts "home-made-money-waiting"):
      // /home gathers it, and /send-out reads the home account alone.
      await page.goto(`${WEB}/home`, { waitUntil: "domcontentloaded" });
      await expect.poll(() => usdcOf(own), { timeout: 120_000, intervals: [3_000] }).toBeGreaterThan(0).catch(() => undefined);
      homeUsd = await usdcOf(own);
      notes.push(`home held nothing after the claim; after /home: ${homeUsd}`);
    }
    await seedPaid(page, own, []); // only the saved cash-out address makes X known here
    await seedSaved(page, { address: PAYER, memo: "12345", memoKind: "text", at: LATER_AT, firstAt: PAID_AT });
    await page.goto(`${WEB}/send-out`, { waitUntil: "domcontentloaded" });
    await expect(page.getByRole("heading", { name: "Send to an exchange" })).toBeVisible({ timeout: 30_000 });
    await expect.soft(page.getByText("Send to the same place again")).toBeVisible();
    const has = page.getByText(/^You have \$[\d,.]+ to send\.$/);
    await expect(has).toBeVisible({ timeout: 30_000 });
    const balanceLine = (await has.textContent()) ?? "";
    notes.push(`screen says: ${balanceLine}`);
    if (/\$0\.00/.test(balanceLine)) {
      notes.push("the home account shows $0.00: review() answers 'more than you have' before it asks about the address, so the refusal cannot be reached");
      return "not_run";
    }
    const address = page.getByPlaceholder("Paste it here");
    const review = page.getByRole("button", { name: "Review the transfer" });
    await address.fill(PAYER_COPY);
    await page.getByPlaceholder("e.g. 104882913").fill("12345");
    await page.getByPlaceholder("0.00").fill("0.10");
    let t = Date.now();
    await review.click();
    await expect.soft(page.getByText(onSendOut(SAID.stopBody(SAID.like(SAID.ofSaved))), { exact: false })).toBeVisible({ timeout: 15_000 });
    notes.push(`8a copy of the saved address: refusal on screen ${Date.now() - t} ms after the tap`);
    await expect.soft(page.getByText(SAID.copyAgain, { exact: false })).toBeVisible();
    await expect.soft(page.getByRole("heading", { name: "Read this before you send" })).toHaveCount(0);
    await shot(page, "p8a-sendout-copy-of-saved-refused");

    await address.fill(own);
    t = Date.now();
    await review.click();
    await expect.soft(page.getByText(SAID.ownAccount)).toBeVisible({ timeout: 10_000 });
    notes.push(`8b own account: refusal on screen ${Date.now() - t} ms after the tap`);
    await expect.soft(page.getByRole("heading", { name: "Read this before you send" })).toHaveCount(0);
    await shot(page, "p8b-sendout-own-account-refused");

    // The saved address itself is known, never refused as a copy: what answers it is the ledger check.
    await address.fill(PAYER);
    await review.click();
    await expect.soft(page.getByText(/starts and ends like|one of your own Lumenia accounts/)).toHaveCount(0, { timeout: 15_000 });
    await expect(review.or(page.getByRole("heading", { name: "Read this before you send" }))).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(500);
    notes.push(`8c control, X itself (the saved address): the screen then said: ${(await page.locator(".text-danger").allInnerTexts()).join(" | ") || "(no error, review opened)"}`);
    await shot(page, "p8c-sendout-saved-address-itself-not-refused");

    // A copy of an account PAID before is refused here too (knownAddresses), named by the person.
    await seedSaved(page, null);
    await seedPaid(page, own, [{ toAddress: PAYER, toName: "Ayse", at: PAID_AT, amount: ASK }]);
    await page.goto(`${WEB}/send-out`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/^You have \$[\d,.]+ to send\.$/)).toBeVisible({ timeout: 30_000 });
    await page.getByPlaceholder("Paste it here").fill(PAYER_COPY);
    await page.getByPlaceholder("e.g. 104882913").fill("12345");
    await page.getByPlaceholder("0.00").fill("0.10");
    await page.getByRole("button", { name: "Review the transfer" }).click();
    await expect.soft(page.getByText(onSendOut(SAID.stopBody(SAID.like(SAID.ofPaid("Ayse")))), { exact: false })).toBeVisible({ timeout: 15_000 });
    await expect.soft(page.getByRole("heading", { name: "Read this before you send" })).toHaveCount(0);
    await shot(page, "p8d-sendout-copy-of-paid-refused");

    // Another reference tag on the saved exchange account is that account: no refusal, the review opens.
    if (!faucet) {
      notes.push("8e not run: the practice faucet's address could not be read");
      return;
    }
    await seedPaid(page, own, []);
    await seedSaved(page, { address: mux(faucet, "104882913"), memo: "", memoKind: "none", at: LATER_AT, firstAt: PAID_AT });
    await page.goto(`${WEB}/send-out`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/^You have \$[\d,.]+ to send\.$/)).toBeVisible({ timeout: 30_000 });
    await page.getByPlaceholder("Paste it here").fill(mux(faucet, "104882914"));
    await page.getByPlaceholder("0.00").fill("0.10");
    await page.getByRole("button", { name: "Review the transfer" }).click();
    await expect.soft(page.getByRole("heading", { name: "Read this before you send" })).toBeVisible({ timeout: 30_000 });
    await expect.soft(page.getByText(/starts and ends like/)).toHaveCount(0);
    await shot(page, "p8e-sendout-another-tag-same-account");
    await page.getByRole("button", { name: "Change something" }).click(); // nothing is sent
  });

  /* -------------- 9. a check that could not be made, and one that asking again cannot change -------------- */
  await check("9", "/send: a check that could not be made asks again in place; a pair the ledger cannot order refuses both, for good, with no Check again", async (notes) => {
    await forgetFindings(page); // check 7 found PAYER_COPY to be a copy, and that would refuse it without asking
    await seedSaved(page, null);
    await seedPaid(page, own, [{ toAddress: PAYER, toName: "Ayse", at: PAID_AT, amount: ASK }]);
    const url = `${WEB}/send?${new URLSearchParams({ to: PAYER_COPY, reqName: "Ayse", a: ASK })}`;
    const stop = page.getByTestId("lookalike-stop");
    // Horizon fails for the copy: refused for now, with what could not be done and a way to ask again.
    opened.set(PAYER_COPY, UNREAD);
    try {
      await page.goto(url, { waitUntil: "domcontentloaded" });
      await expect(stop).toContainText(SAID.unsureTitle, { timeout: 30_000 });
      await expect.soft(stop).toContainText(SAID.unsure);
      const again = stop.getByRole("button", { name: SAID.checkAgain });
      await expect.soft(again).toBeVisible();
      await expect.soft(page.getByRole("button", { name: /^Pay Ayse/ })).toHaveCount(0);
      await shot(page, "p9a-send-check-could-not-be-made");
      // The ledger answers now. Check again turns the same panel into the copy refusal, and the pay form
      // never comes back while it asks: that would read as if the account had passed.
      opened.set(PAYER_COPY, OPENED.get(PAYER_COPY)!);
      const clickedAt = await page.evaluate(() => performance.now());
      await again.click();
      await expect.soft(stop).toContainText(SAID.stopTitle, { timeout: 30_000 });
      const meanwhile = (await framesOf(page)).filter((f) => f.t >= clickedAt);
      expect.soft(meanwhile.filter((f) => !f.stop).length, "the refusal stayed on screen while it asked again").toBe(0);
      notes.push(`after Check again: ${timeline(meanwhile)}`);
      await shot(page, "p9b-send-checked-again");
    } finally {
      opened.set(PAYER_COPY, OPENED.get(PAYER_COPY)!);
    }
    // Two accounts opened in the same ledger: the ledger cannot order them, and asking again would give the
    // same answer. A fresh pair, so that no opening this device kept in the checks above decides it.
    const onRecord = freshAccount();
    const alike = imitationOf(onRecord);
    opened.set(onRecord, openedIn(66_100_000));
    opened.set(alike, openedIn(66_100_000));
    try {
      await seedPaid(page, own, [{ toAddress: onRecord, toName: "Ayse", at: PAID_AT, amount: ASK }]);
      await page.goto(`${WEB}/send?${new URLSearchParams({ to: alike, reqName: "Ayse", a: ASK })}`, { waitUntil: "domcontentloaded" });
      await expect(stop).toContainText(SAID.lastingTitle, { timeout: 30_000 });
      // The two share their first six characters, and (by chance) perhaps a few at the end.
      await expect.soft(stop).toContainText(/(It|This address) (starts and ends like|looks like) the account this phone paid before as Ayse, and this phone cannot tell which of the two was opened first, so it will not send to it/);
      await expect.soft(stop).not.toContainText(/try again|just now/i);
      await expect.soft(stop.getByRole("button", { name: SAID.checkAgain })).toHaveCount(0);
      await expect.soft(stop.getByRole("button", { name: SAID.payByLinkCta })).toBeVisible();
      await expect.soft(page.getByRole("button", { name: /^Pay Ayse/ })).toHaveCount(0);
      const kept = await page.evaluate((key) => localStorage.getItem(key), DISPUTES_KEY);
      expect.soft(JSON.parse(kept ?? "[]"), "the pair is kept on this device").toContainEqual([alike, onRecord]);
      await shot(page, "p9c-send-cannot-tell");
      // Undecided means both: from then on the account on record is refused as well, on /send and /contacts.
      await page.goto(`${WEB}/send?${new URLSearchParams({ to: onRecord, reqName: "Ayse", a: ASK })}`, { waitUntil: "domcontentloaded" });
      await expect(stop).toContainText(SAID.disputedTitle, { timeout: 30_000 });
      await expect.soft(stop).toContainText(SAID.disputedWhy(SAID.ofPaid("Ayse")));
      await expect.soft(stop.getByRole("button", { name: SAID.checkAgain })).toHaveCount(0);
      await expect.soft(page.getByTestId("direct-note")).toHaveCount(0);
      await shot(page, "p9d-send-the-pair-s-account-on-record");
      await page.goto(`${WEB}/contacts`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("contact-lookalike")).toHaveText(SAID.listedDisputed, { timeout: 30_000 });
      await expect.soft(page.getByRole("link", { name: "Pay again" })).toHaveCount(0);
      await expect.soft(page.getByTestId("contact-check-again")).toHaveCount(0);
      notes.push(`pair ${short(alike)} / ${short(onRecord)}; kept: ${kept}`);
      await shot(page, "p9e-contacts-the-pair-s-account-on-record");
    } finally {
      opened.delete(onRecord);
      opened.delete(alike);
      await seedPaid(page, own, []);
    }
  });

  /* ---------------------- 10. a request naming an account that is not open ---------------------- */
  await check("10", "/send?to=<an account that is not open>: nothing is paid to it; a money link that answers no request, and one line saying why", async (notes) => {
    const notOpen = freshAccount();
    opened.set(notOpen, { now: null, first: null }); // the ledger has never seen it: both reads answer 404
    try {
      await seedPaid(page, own, []);
      const from = asked.length;
      await page.goto(`${WEB}/send?${new URLSearchParams({ to: notOpen, reqName: "Mehmet", req: "lkqanotopen", a: ASK })}`, { waitUntil: "domcontentloaded" });
      const line = page.getByTestId("direct-not-open");
      await expect(line).toHaveText(SAID.notOpen("Mehmet"), { timeout: 30_000 });
      await expect.soft(page.getByRole("heading", { name: "Send money" })).toBeVisible();
      await expect.soft(page.getByRole("button", { name: /^Pay Mehmet/ })).toHaveCount(0);
      await expect.soft(page.getByRole("button", { name: "Create a money link" })).toBeVisible();
      await expect.soft(page.getByTestId("direct-note")).toHaveCount(0);
      await expect.soft(page.getByTestId("lookalike-stop")).toHaveCount(0);
      const after = new URL(page.url()).searchParams;
      expect.soft([after.get("to"), after.get("req"), after.get("reqName")], "the account and the request left the address bar").toEqual([null, null, null]);
      expect.soft(after.get("a"), "the amount stays").toBe(ASK);
      expect.soft(askedSince(from), "the ledger was asked about that account alone").toEqual([notOpen]);
      notes.push(`account ${notOpen}; then ${page.url()}`);
      await shot(page, "p10-send-account-not-open-money-link");
    } finally {
      opened.delete(notOpen);
    }
  });

  /* ------------------ 11. the saved cash-out address, found to be a copy ------------------ */
  await check("11", "/send-out: a saved address found to be a copy is marked with the one it copies, offered no more, and refused when entered again", async (notes) => {
    if (!homeUsd) {
      notes.push("not run: the home account holds nothing, so the review stops at 'more than you have' before it asks about the address");
      return "not_run";
    }
    await forgetFindings(page);
    await seedPaid(page, own, []);
    await seedSaved(page, { address: PAYER_COPY, memo: "12345", memoKind: "text", at: LATER_AT, firstAt: PAID_AT });
    await page.goto(`${WEB}/send-out`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText("You have $", { exact: false }).first()).toBeVisible({ timeout: 30_000 });
    const address = page.getByPlaceholder("Paste it here");
    const review = page.getByRole("button", { name: "Review the transfer" });
    await address.fill(PAYER);
    await page.getByPlaceholder("e.g. 104882913").fill("12345");
    await page.getByPlaceholder("0.00").fill("0.10");
    await review.click();
    // The real address is older than the saved one: the saved one is marked. PAYER is a mainnet account, so
    // the testnet checks that follow stop the review; the mark is made before them.
    await expect(page.getByText(/can't find that account|can't hold these dollars/)).toBeVisible({ timeout: 30_000 });
    const kept = await keptList(page, COPIES_KEY);
    expect.soft(kept, "the saved address is kept as a copy of the address entered").toEqual([[PAYER_COPY, PAYER]]);
    await address.fill("");
    await expect.soft(page.getByTestId("sendout-saved-copy")).toHaveText(SAID.savedCopy);
    await expect.soft(page.getByRole("button", { name: "Use this again" })).toHaveCount(0);
    await shot(page, "p11a-sendout-saved-copy-held-back");
    await address.fill(PAYER_COPY);
    await review.click();
    await expect.soft(page.getByText(onSendOut(SAID.stopBody(SAID.like(SAID.ofEntered))), { exact: false })).toBeVisible({ timeout: 15_000 });
    await expect.soft(page.getByRole("heading", { name: "Read this before you send" })).toHaveCount(0);
    await shot(page, "p11b-sendout-copy-entered-again-refused");
    // Known nowhere: a request naming it is refused on /send as a copy of the address entered.
    await page.goto(`${WEB}/send?${new URLSearchParams({ to: PAYER_COPY, reqName: "Exchange", a: ASK })}`, { waitUntil: "domcontentloaded" });
    await expect.soft(page.getByTestId("lookalike-stop")).toContainText(SAID.stopBody(SAID.like(SAID.ofEntered)), { timeout: 30_000 });
    await shot(page, "p11c-send-saved-copy-refused");
    // Forgetting the saved address keeps what was found: the copy entered again is still refused.
    await page.goto(`${WEB}/send-out`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/^You have \$[\d,.]+ to send\.$/)).toBeVisible({ timeout: 30_000 });
    await page.getByRole("button", { name: "Forget it" }).click();
    await expect.soft(page.getByText("Send to the same place again")).toHaveCount(0);
    await page.getByPlaceholder("Paste it here").fill(PAYER_COPY);
    await page.getByPlaceholder("e.g. 104882913").fill("12345");
    await page.getByPlaceholder("0.00").fill("0.10");
    await page.getByRole("button", { name: "Review the transfer" }).click();
    await expect.soft(page.getByText(`${SAID.copiedHeld} ${SAID.copyAgain}`)).toBeVisible({ timeout: 15_000 });
    await expect.soft(page.getByRole("heading", { name: "Read this before you send" })).toHaveCount(0);
    await shot(page, "p11d-sendout-copy-refused-after-forget");
    notes.push(`copies kept after the review: ${JSON.stringify(kept)}`);
    await seedSaved(page, null);
    await forgetFindings(page);
  });

  /* ----- 12. a key opened long ago, closed, and opened again to be named in a request ----- */
  await check("12", "a key opened before the real account, closed, and opened again: refused as the newer one on /send, /r and /send-out", async (notes) => {
    // Its history shows an opening long before PAYER's, its account opened after it. Shares the first six characters.
    const staged = imitationOf(PAYER);
    opened.set(staged, { now: 66_200_000, first: { ledger: 60_000_000, opened: true } });
    try {
      await seedPaid(page, own, [{ toAddress: PAYER, toName: "Ayse", at: PAID_AT, amount: ASK }]);
      // The two share their first six characters, and by chance perhaps a few at the end.
      const said = /(It|This address) (starts and ends like|looks like) the account this phone paid before as Ayse, but it is a different account, and a newer one\./;
      await page.goto(`${WEB}/send?${new URLSearchParams({ to: staged, reqName: "Ayse", a: ASK })}`, { waitUntil: "domcontentloaded" });
      await expect(page.getByTestId("lookalike-stop")).toContainText(said, { timeout: 30_000 });
      await expect.soft(page.getByTestId("direct-copy")).toHaveCount(0);
      await expect.soft(page.getByRole("button", { name: /^Pay Ayse/ })).toHaveCount(0);
      await shot(page, "p12a-send-reopened-key-refused");
      await page.goto(`${WEB}/r/lkqareopened?${new URLSearchParams({ a: ASK, n: "Ayse", to: staged })}`, { waitUntil: "domcontentloaded" });
      await expect.soft(page.getByTestId("lookalike-stop")).toContainText(said, { timeout: 30_000 });
      if (homeUsd) {
        await page.goto(`${WEB}/send-out`, { waitUntil: "domcontentloaded" });
        await expect(page.getByText(/^You have \$[\d,.]+ to send\.$/)).toBeVisible({ timeout: 30_000 });
        await page.getByPlaceholder("Paste it here").fill(staged);
        await page.getByPlaceholder("e.g. 104882913").fill("12345");
        await page.getByPlaceholder("0.00").fill("0.10");
        await page.getByRole("button", { name: "Review the transfer" }).click();
        await expect.soft(page.getByText(said)).toBeVisible({ timeout: 15_000 });
        await expect.soft(page.getByText(SAID.copyAgain, { exact: false })).toBeVisible();
        await expect.soft(page.getByRole("heading", { name: "Read this before you send" })).toHaveCount(0);
      }
      expect.soft(await keptList(page, COPIES_KEY), "the real account was never found to be a copy of it").toEqual([]);
      await page.goto(`${WEB}/send?${new URLSearchParams({ to: PAYER, reqName: "Ayse", a: ASK })}`, { waitUntil: "domcontentloaded" });
      await expect.soft(page.getByTestId("direct-note")).toHaveText(SAID.known("Ayse"), { timeout: 30_000 });
      await expect.soft(page.getByTestId("direct-copy")).toHaveCount(0);
      notes.push(`staged key ${staged}`);
    } finally {
      opened.delete(staged);
      await seedPaid(page, own, []);
    }
  });

  /* ----- 13. a saved address nothing dates, and the exchange's real one entered after it ----- */
  await check("13", "/send-out: an address the ledger cannot tell from the saved one is refused until the saved one is forgotten, which then stays refused", async (notes) => {
    if (!faucet || !homeUsd) {
      notes.push(`not run: ${!faucet ? "the practice faucet's address could not be read" : "the home account holds nothing"}`);
      return "not_run";
    }
    // The faucet stands for the exchange's real address (a testnet account that holds these dollars). The saved one is
    // a copy named in a claimable balance before it was opened and closed after: its history shows no opening of it.
    const undated = imitationOf(faucet);
    opened.set(undated, { now: null, first: { ledger: 1_000, opened: false } });
    try {
      await seedPaid(page, own, []);
      await seedSaved(page, { address: undated, memo: "12345", memoKind: "text", at: LATER_AT, firstAt: PAID_AT });
      await page.goto(`${WEB}/send-out`, { waitUntil: "domcontentloaded" });
      await expect(page.getByText(/^You have \$[\d,.]+ to send\.$/)).toBeVisible({ timeout: 30_000 });
      const address = page.getByPlaceholder("Paste it here");
      const review = page.getByRole("button", { name: "Review the transfer" });
      const reviewHeading = page.getByRole("heading", { name: "Read this before you send" });
      await address.fill(faucet);
      await page.getByPlaceholder("e.g. 104882913").fill("12345");
      await page.getByPlaceholder("0.00").fill("0.10");
      await review.click();
      await expect(page.getByText(/(It|This address) (starts and ends like|looks like) the address this phone sent money out to before, and this phone cannot tell which of the two was opened first, so it will not send to it\./)).toBeVisible({ timeout: 15_000 });
      await expect.soft(page.getByText(SAID.forgetSaved, { exact: false })).toBeVisible();
      await expect.soft(reviewHeading).toHaveCount(0);
      await shot(page, "p13a-sendout-cannot-tell-from-saved");
      // Another address in the field: the refusal and its button were about the one before, and go with it.
      await address.fill(undated);
      await expect.soft(page.getByRole("button", { name: SAID.forgetSavedCta })).toHaveCount(0);
      await expect.soft(page.getByText(SAID.forgetSaved, { exact: false })).toHaveCount(0);
      await address.fill(faucet);
      await review.click();
      await expect(page.getByRole("button", { name: SAID.forgetSavedCta })).toBeVisible({ timeout: 15_000 });
      await page.getByRole("button", { name: SAID.forgetSavedCta }).click();
      expect.soft(await keptList(page, DISPUTES_KEY), "the forgotten address is held back alone").toEqual([[faucet, undated, undated]]);
      await review.click();
      await expect.soft(reviewHeading).toBeVisible({ timeout: 30_000 });
      await shot(page, "p13b-sendout-review-after-forgetting");
      await page.getByRole("button", { name: "Change something" }).click(); // nothing is sent
      await address.fill(undated);
      await review.click();
      await expect.soft(page.getByText(SAID.disputedHeld, { exact: false })).toBeVisible({ timeout: 15_000 });
      await expect.soft(reviewHeading).toHaveCount(0);
      await shot(page, "p13c-sendout-forgotten-address-refused");
      notes.push(`saved ${undated}; the exchange's ${faucet}`);
    } finally {
      opened.delete(undated);
      await seedSaved(page, null);
      await forgetFindings(page);
    }
  });

  /* ----- 14. a copy paid first, found by the real account's request, and a known account that could not be read ----- */
  await check("14", "/send: a copy on record that the real account's request names is refused from then on, on record or not; a known account that could not be read is not doubted", async (notes) => {
    await forgetFindings(page);
    await seedSaved(page, null);
    const send = (to: string) => page.goto(`${WEB}/send?${new URLSearchParams({ to, reqName: "Ayse", a: ASK })}`, { waitUntil: "domcontentloaded" });
    const stop = page.getByTestId("lookalike-stop");
    opened.set(PAYER_COPY, openedIn(66_088_628)); // open, as when a forged request had it paid
    try {
      await seedPaid(page, own, [{ toAddress: PAYER_COPY, toName: "Ayse", at: PAID_AT, amount: ASK }]);
      await send(PAYER);
      await expect(page.getByTestId("direct-note")).toHaveText(SAID.fresh("Ayse", PAYER), { timeout: 30_000 });
      await expect.soft(page.getByTestId("direct-copy")).toContainText(`Careful: the account this phone paid before as Ayse (${short(PAYER_COPY)})`);
      expect.soft(await keptList(page, COPIES_KEY), "the copy is kept with the account it copies, though that one is not paid").toEqual([[PAYER_COPY, PAYER]]);
      await shot(page, "p14a-send-real-account-names-the-copy");
      // The person leaves without paying the real account. The copy asked for again is refused all the same.
      await send(PAYER_COPY);
      await expect(stop).toContainText(SAID.copiedTitle, { timeout: 30_000 });
      await expect.soft(stop).toContainText(SAID.copied("Ayse"));
      await expect.soft(stop.getByRole("button", { name: SAID.payByLinkCta })).toBeVisible();
      await expect.soft(page.getByTestId("direct-note")).toHaveCount(0);
      await shot(page, "p14b-send-found-copy-refused");
      // The payment to it taken back leaves it on no record, and it stays refused.
      await seedPaid(page, own, []);
      await send(PAYER_COPY);
      await expect(stop).toContainText(SAID.copiedHeld, { timeout: 30_000 });
      await shot(page, "p14c-send-found-copy-off-record");
      // An account this phone paid that the ledger could not be asked about: refused for now, and nobody is said to
      // have chosen it for them.
      await forgetFindings(page);
      await seedPaid(page, own, [{ toAddress: PAYER, toName: "Ayse", at: PAID_AT, amount: ASK }]);
      opened.set(PAYER, UNREAD);
      await send(PAYER);
      await expect(stop).toContainText(SAID.unsureTitle, { timeout: 30_000 });
      await expect.soft(stop).toContainText("Send the link to Ayse yourself, in a chat you already use with them.");
      await expect.soft(stop).not.toContainText("may not be");
      await expect.soft(stop.getByRole("button", { name: SAID.checkAgain })).toBeVisible();
      await shot(page, "p14d-send-known-account-unread");
      notes.push(`kept then: ${JSON.stringify(await keptList(page, COPIES_KEY))}`);
    } finally {
      opened.set(PAYER, OPENED.get(PAYER)!);
      opened.set(PAYER_COPY, OPENED.get(PAYER_COPY)!);
      await seedPaid(page, own, []);
      await forgetFindings(page);
    }
  });

  /* --------------- E1. the second ask on /send, after a record was written behind the screen --------------- */
  await check("E1", "extra: /send asks again when Pay is pressed, and the refusal replaces the form", async (notes) => {
    // The copy is opened first: nothing on record resembles it, so the screen calls it new. It is answered as
    // open (as it was until its dust was sent), because /send pays no account that is not open.
    opened.set(TEST_A_COPY, openedIn(66_088_628));
    await seedPaid(page, own, []);
    await page.goto(`${WEB}/send?${new URLSearchParams({ to: TEST_A_COPY, reqName: "Bob", a: "0.10" })}`, { waitUntil: "domcontentloaded" });
    await expect(page.getByTestId("direct-note")).toHaveText(SAID.fresh("Bob", TEST_A_COPY), { timeout: 30_000 });
    const pay = page.getByRole("button", { name: `Pay Bob ${usd("0.10")}`, exact: true });
    await expect(pay).toBeEnabled({ timeout: 60_000 });
    // Behind the screen's back: the real account, which the ledger says opened 5 seconds earlier, was paid as Bob.
    await seedPaid(page, own, [{ toAddress: TEST_A, toName: "Bob", at: PAID_AT, amount: "0.10" }]);
    await pay.click();
    const stop = page.getByTestId("lookalike-stop");
    await expect.soft(stop).toBeVisible({ timeout: 15_000 });
    await expect.soft(stop).toContainText(SAID.stopBody(SAID.like(SAID.ofPaid("Bob"))));
    await page.waitForTimeout(3_000);
    await expect.soft(page.getByText(/on its way|couldn.t confirm/i)).toHaveCount(0);
    await expect.soft(page.getByTestId("direct-note")).toHaveCount(0);
    await expect.soft(page.getByRole("button", { name: /^Pay Bob/ })).toHaveCount(0);
    const records = await page.evaluate((key) => localStorage.getItem(key), SENT_KEY);
    const signed = Object.values(JSON.parse(records ?? "{}") as Record<string, { toAddress?: string; phase?: string }>).filter((r) => r.toAddress === TEST_A_COPY || r.phase === "submitted");
    expect.soft(signed, "nothing was signed for the copy").toEqual([]);
    notes.push(`records after the tap: ${Object.keys(JSON.parse(records ?? "{}")).length}, any for the copy or submitted: ${signed.length}`);
    await shot(page, "e1-send-second-ask-refuses");
    opened.set(TEST_A_COPY, OPENED.get(TEST_A_COPY)!);
  });

  /* ------------- E2. the second ask on /send-out, between the review and the send ------------- */
  await check("E2", "extra: /send-out asks again when Send is pressed on the review step", async (notes) => {
    if (!faucet || !homeUsd) {
      notes.push(`not run: ${!faucet ? "the practice faucet's address could not be read" : "the home account holds nothing"}`);
      return "not_run";
    }
    await seedPaid(page, own, []);
    await seedSaved(page, null);
    await page.goto(`${WEB}/send-out`, { waitUntil: "domcontentloaded" });
    await expect(page.getByText(/^You have \$[\d,.]+ to send\.$/)).toBeVisible({ timeout: 30_000 });
    await page.getByPlaceholder("Paste it here").fill(faucet);
    await page.getByPlaceholder("e.g. 104882913").fill("12345");
    await page.getByPlaceholder("0.00").fill("0.10");
    await page.getByRole("button", { name: "Review the transfer" }).click();
    const reviewHeading = page.getByRole("heading", { name: "Read this before you send" });
    const reviewOpened = await reviewHeading.waitFor({ timeout: 30_000 }).then(() => true, () => false);
    if (!reviewOpened) {
      notes.push(`not run: the review did not open for the faucet ${faucet}: ${(await page.locator(".text-danger").allInnerTexts()).join(" | ")}`);
      return "not_run";
    }
    // While the review is on screen, an account sharing the faucet's first six characters is recorded as
    // paid (as Kim), and the ledger is made to say it opened in ledger 1, before the faucet: the faucet is
    // then the newer one, and its copy by the ledger's rule.
    const imitation = imitationOf(faucet);
    opened.set(imitation, openedIn(1));
    await seedPaid(page, own, [{ toAddress: imitation, toName: "Kim", at: PAID_AT, amount: "0.10" }]);
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: `Send ${usd("0.10")}` }).click();
    // Six characters at the start only: not "starts and ends like".
    await expect.soft(page.getByText(onSendOut(SAID.stopBody(SAID.like(SAID.ofPaid("Kim"), false))), { exact: false })).toBeVisible({ timeout: 15_000 });
    await expect.soft(page.getByRole("heading", { name: "Send to an exchange" })).toBeVisible();
    await page.waitForTimeout(3_000);
    await expect.soft(page.getByText(/^On its way$|couldn.t confirm/i)).toHaveCount(0);
    const pending = await page.evaluate(() => localStorage.getItem("lumenia.sendout.pending.testnet"));
    expect.soft(pending, "nothing was handed over").toBeNull();
    notes.push(`faucet ${faucet}; imitation ${imitation}; pending payment record: ${pending}`);
    await shot(page, "e2-sendout-second-ask-refuses");
  });

  /* ----------------- E3. an account a claim link produced is not "another account of yours" ----------------- */
  await check("E3", "extra: a claim link's own account on this device is new to a direct pay, never 'yours'", async (notes) => {
    const now = await deviceAccounts(page);
    const linkAccount = now.all.find((a) => a.pubkey !== now.home && a.kind !== "user")?.pubkey;
    if (!linkAccount) {
      notes.push(`not run: no account from the claim link is left on the device (${JSON.stringify(now.all)})`);
      return "not_run";
    }
    await seedPaid(page, own, []);
    // Answered as open: once its money moved home the link's account may be closed, and /send would turn a
    // closed one into a money link. This check is about whose account it is, not whether it is open.
    opened.set(linkAccount, openedIn(1));
    await page.goto(`${WEB}/send?${new URLSearchParams({ to: linkAccount, reqName: "Link", a: "0.10" })}`, { waitUntil: "domcontentloaded" });
    await expect.soft(page.getByTestId("direct-note")).toHaveText(SAID.fresh("Link", linkAccount), { timeout: 30_000 });
    await expect.soft(page.getByText(SAID.ownNote)).toHaveCount(0);
    notes.push(`the link's account ${linkAccount}`);
    await shot(page, "e3-send-link-account-is-not-yours");
    opened.delete(linkAccount);
  });

  const homeAfter = (await usdcOf(own)) ?? (await usdcOf(own));
  expect.soft(homeAfter, "no money left the device's account during the checks").toBe(homeUsd);
  writeFileSync(
    path.join(shots, "results.json"),
    JSON.stringify({ web: WEB, own, deviceAccounts: device.all, claimedBalanceId: link.balanceId, faucet, homeUsdBefore: homeUsd, homeUsdAfter: homeAfter, results, timelines, asked, pageProblems }, null, 2),
  );
  console.log(`[summary] ${Object.entries(results).map(([id, r]) => `${id}=${r.status}`).join(" ")}; home USDC ${homeUsd} -> ${homeAfter}`);
  if (pageProblems.length) console.log(`[page problems]\n  ${pageProblems.join("\n  ")}`);
  await context.close();
  expect(threw, "checks that threw before they finished").toEqual([]);
});
