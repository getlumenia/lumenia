/**
 * v2 client — the browser side of the deployed LumenDrop Soroban escrow (RECOVERY/§ V2 doc).
 * The v2 primitive: the link key doesn't hold the money — it authorizes a payout chosen AT CLAIM
 * TIME. So there is no per-recipient reserve, no throwaway-account fragmentation, and no sweep.
 *
 *   createV2Link — a sender deposits USDC behind a fresh ephemeral link key (Soroban invoke).
 *   claimV2      — a recipient picks a payout NOW, the link key signs it, and the sponsor RELAYER
 *                  submits the claim + pays the Soroban fee (walletless + gasless). Proven on-chain
 *                  (7/7) + the relayer path is exercised against the live contract.
 *   createV2GroupLink - the same link carrying a POT of N equal shares (create_drop / claim_share /
 *                  reclaim_pool). One link, many claimants, one share each into their own account.
 *
 * The link secret (an Ed25519 private key = a Stellar S… secret) lives only in the URL #fragment.
 */
import {
  rpc,
  Account,
  Address,
  Contract,
  Keypair,
  Networks,
  StrKey,
  TransactionBuilder,
  hash,
  nativeToScVal,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import type { Signer } from "./signer";
import { failoverHorizon, failoverRpc, primaryRpc } from "./failover";
import { resolveNetwork, activeNetwork, USDC_ISSUER, type NetworkConfig } from "./network";
import { deriveLinkKey, makeLinkSeed, passwordFragment } from "./claim-password";
import { assertSponsoredOnboarding } from "./tx-guard";
import { submitOrConfirm } from "./submit";
/* The relayer's contract-error tokens are read in exactly one place. A resumed group claim coming
   back "this payout already has a share" is a SUCCESS wearing a failure's clothes, and the classifier
   is what knows the difference. (No cycle: claim-error.ts imports nothing from here.) */
import { classifyClaimError } from "./claim-error";
import { DepositRefusedError } from "./deposit-refusal";

import { netKey } from "./scoped-store";
/* What a link carries besides its id is read and written in lib/link-fragment.ts, a pure module the
   v1 claim route can load without this SDK. The pool bounds and the `g` reader moved there with it,
   and are re-exported here so every existing import keeps working. */
import {
  MIN_POOL_SLOTS,
  MAX_POOL_SLOTS,
  RICH_PREVIEW_PARAM,
  RICH_PREVIEW_VALUE,
  claimFragment,
  parseClaimFragment,
} from "./link-fragment";
export { MIN_POOL_SLOTS, MAX_POOL_SLOTS, parseSlots } from "./link-fragment";
/**
 * Every v2 call takes an optional network; omitting it means THE NETWORK THIS DEVICE IS ON.
 *
 * It used to mean testnet, frozen at import via `resolveNetwork(undefined)` — and that was not a
 * stale-capture bug that a reload could clear, it could never be anything but testnet. So on real
 * money the deposit was built against the testnet RPC, the testnet passphrase and the testnet
 * escrow, then posted to the mainnet sponsor: sending failed outright, and `loadReclaimableV2`
 * searched the testnet escrow for mainnet drops, so an unclaimed real-money link never appeared on
 * /notifications and its dollars sat past expiry with no way back in the UI.
 *
 * A claim link still carries its own network (`?n=public`) and passes it through explicitly — the
 * recipient's device has no prior state to read, which is the entire point of the product.
 */
function defaultNet(): NetworkConfig {
  return activeNetwork();
}

/**
 * Lookup order for an EXISTING drop on a given network: the current escrow first, then each
 * SUPERSEDED one. A drop can only ever be released by the contract that holds it, so after an
 * upgrade the app must keep reading and exiting the old ones — otherwise a link already sitting
 * in someone's chat silently stops resolving. Superseded escrows are never written to.
 */
const dropContracts = (net: NetworkConfig): string[] => [
  net.contract,
  ...net.legacyContracts.filter((c) => c !== net.contract),
];
const UNIT = 10_000_000n; // 1 USDC = 1e7 stroops

/* Split the decimal string; never multiply a float by 1e7. Past ~$900M that product crosses
   MAX_SAFE_INTEGER before the rounding can catch it, and the escrow would be handed an amount that
   is not the one the sender typed. Same conversion lib/horizon.ts sums balances with. */
const usdcStroops = (amount: string): bigint => {
  const [whole, frac = ""] = amount.trim().split(".");
  return BigInt(whole || "0") * UNIT + BigInt(`${frac}0000000`.slice(0, 7));
};
const stroopsToUsdc = (s: bigint): string => {
  const neg = s < 0n;
  const a = neg ? -s : s;
  const whole = a / UNIT;
  const frac = (a % UNIT).toString().padStart(7, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
};

/* ---------------------------- group links: a pot of equal shares ----------------------------
 * A group link is the same link carrying a POOL instead of a single drop: `create_drop` escrows one
 * pot of N equal shares, and each claimant takes exactly one into their own fresh sponsored account.
 *
 * What the ledger actually guarantees, and the only thing to say out loud: at most N shares, exactly
 * `amount_per` each, only to an address the link signed for, and nothing at all after the deadline.
 * NOT one share per person - the contract keys uniqueness on the PAYOUT ADDRESS, and addresses are
 * free. The shared word keeps strangers out; it does not make anyone unique.
 *
 * Pool and Drop are SEPARATE storage maps under the same link key, so the claim path asks the escrow
 * which one holds a link rather than believing the `g` hint in the URL (see readClaimState).
 *
 * MIN_POOL_SLOTS, MAX_POOL_SLOTS and parseSlots (the `g` reader) live in lib/link-fragment.ts.
 */

/* REAL MONEY: mainnet pools are bounded far tighter than practice ones, because every share
   claimed opens a sponsored account out of a float measured in tens of onboardings. The sponsor
   enforces the same six and refuses to read anything above eight, whatever its configuration says;
   this is the copy of that number the screen can show BEFORE the sender signs. */
export const MAINNET_MAX_POOL_SLOTS = 6;

/** The ceiling that applies on a given network. */
export function maxPoolSlots(isMainnet: boolean): number {
  return isMainnet ? MAINNET_MAX_POOL_SLOTS : MAX_POOL_SLOTS;
}

/** Which escrow holds a link. The URL's `g` is a hint; only the escrow gives an answer. */
export type V2LinkKind = "single" | "group";

/**
 * Split everything that rides behind the key in the #fragment off the key material: the `g` copy of
 * the share count, and on a private link the sender's name (`&s=`) and the lock marker (`&p=1`).
 * `fragment` comes back as the key alone.
 *
 * The count travels twice on purpose: chat apps trim query strings and leave fragments intact, and a
 * claimant whose `?g` was trimmed would otherwise be told by the get_drop probe that the link is
 * empty. `g` is not a secret - it is the share count already printed on the page.
 *
 * EVERY reader of a claim fragment must pass it through here (or lib/link-fragment.ts
 * parseClaimFragment, which this is) BEFORE lib/claim-password.ts sees it: that parser treats the
 * whole fragment as the key, so an unsplit `S...&g=6` or `S...&s=Ayse` is simply a bad secret.
 */
export function splitGroupHint(fragment: string): {
  slots: number | null;
  fragment: string;
  from: string | null;
  passwordLocked: boolean;
} {
  const c = parseClaimFragment(fragment);
  return { slots: c.slots, fragment: c.key, from: c.from, passwordLocked: c.passwordLocked };
}

/**
 * The exact pot for `slots` shares of `perShare`.
 *
 * The contract floor-divides `amount / slots`, so a pot that is not an exact multiple leaves dust
 * that nobody can claim and that sits there until the sender takes it back. Multiplying in stroops is
 * the only way to stay exact; a float reintroduces the dust this is here to avoid.
 */
export function groupTotal(perShare: string, slots: number): string {
  return stroopsToUsdc(usdcStroops(perShare) * BigInt(slots));
}

export interface V2Link {
  /** The share link: the link id in the path, public markers in the query, the key in the #fragment. See `v2LinkUrl`. */
  link: string;
  /** The link id (the ephemeral key's 32-byte public key, hex) — the drop's on-chain key. */
  linkHex: string;
  hash: string;
}

/**
 * A deposit at the moment it is signed and its link assembled, and before it is sent. Handed to
 * `onPrepared` so a caller that can be killed mid-request (an extension's service worker, a tab) can
 * keep it FIRST: the POST is the point of no return, and after it the sponsor may submit the deposit
 * while the reply never arrives. With this saved the link is not lost, and the escrow can still be
 * asked whether the money landed (`v2DepositLanded`).
 */
export interface PreparedDeposit {
  /** The claim URL this deposit produces, bearer secret included. Keep it as carefully as the money. */
  link: string;
  /** The link id (the ephemeral key's 32-byte public key, hex), the drop's on-chain key. */
  linkHex: string;
  /**
   * The account that signed and funded the deposit, as the escrow stores it. A return, a take-back
   * and nothing else pays this account, so a caller that may later close accounts must keep it with
   * its record (lib/sent-links.ts `fromAddress`).
   */
  sender: string;
  /** Unix ms after which the signed transaction can no longer be included. See DepositUncertainError. */
  retrySafeAfter: number;
  /** Hex hash of the SIGNED INNER transaction. The sponsor fee-bumps it, so this is the id the ledger can be asked about. */
  innerHash: string;
  /** Unix seconds the sender's take-back opens at (a group link also stops paying out then). */
  expiry: number;
  /** A pot of shares (create_drop) rather than a one-to-one drop (deposit). */
  group: boolean;
  /** Group only: how many shares. */
  slots?: number;
  /** What the claim screen shows as the amount: the whole amount of a one-to-one link, ONE share of a group link. */
  amount: string;
  /** Group only: the whole pot, exactly `amount` times `slots`. */
  total?: string;
}

/** The parts of a claim URL. See `v2LinkUrl`. */
export interface V2LinkParts {
  webOrigin: string;
  /** The link id: the link key's public half, hex. */
  linkHex: string;
  /** `a=`, on a rich link only: the whole amount of a one-to-one link, ONE share of a group link. A private link never carries it. */
  amount: string;
  /**
   * The sender's display name: `&s=` after the '#' of a private link, `s=` in the query of a rich one.
   * Empty (after trimming) is no name at all, and then no `s=` is written in either shape: since D3
   * (2026-10-09) a new link carries a name only when the sender typed one.
   */
  from: string;
  /** The key material, first in the fragment: the S... secret, or `p1.<seed>` for a password-locked link. Never the password. */
  fragment: string;
  /** Group links only: the share count, as `g=` in the query and as the `&g=` copy in the fragment. */
  slots?: number;
  /** The key is derived from a password the recipient has to know: `&p=1` after the '#' (private), `p=1` in the query (rich). */
  passwordLocked?: boolean;
  /** `n=public`. */
  mainnet?: boolean;
  /** `seeded=1`. */
  seeded?: boolean;
  /** `src=`, last in the query. One to eight lowercase letters; anything else throws. */
  src?: string;
  /**
   * What chat previews may show. Omitted or "private" (anything but "rich" is private): no amount
   * anywhere in the link and the name after the '#'. "rich" is the sender's explicit choice to show
   * their name and the amount: the pre-D2 link plus `preview=rich`.
   */
  preview?: "private" | "rich";
}

/* `src` is written by code (the extension passes "ext"), never typed by a person, so a bad one is a
   bug to surface and not input to clean up. Lowercase letters only: the value goes into the query
   as written, and this is what keeps it from ever carrying a second parameter or a fragment. */
const LINK_SRC = /^[a-z]{1,8}$/;

function assertLinkSrc(src: unknown): void {
  if (typeof src !== "string" || !LINK_SRC.test(src)) {
    throw new Error("a link's src must be one to eight lowercase letters");
  }
}

/**
 * The claim URL for a deposit, as ONE pure function: the link id in the path, public markers in the
 * query, the key material in the #fragment. createV2Link and createV2GroupLink both build their link
 * here, lib/ext-seam.selftest.ts holds the rich shape byte for byte to the templates they carried
 * inline before, and lib/link-privacy.selftest.ts holds the private one to the contract below.
 *
 * PRIVATE, the default for every link (D2):
 *
 *   <origin>/v2/c/<linkHex>[?<query>]#<key>[&s=<name>][&g=N][&p=1]
 *
 * where the query is `g=N` (group), `n=public` (mainnet), `seeded=1`, `src=..` (always last), in that
 * order and each only when it applies, with no "?" at all when none does.
 *
 * Why it changed: every chat app fetches a pasted link to draw its preview, and the old query handed
 * that fetch the amount and the sender's name for EVERY link, so both were printed on the card and
 * written into the request line of every server on the way, whether or not the sender wanted them
 * shown.
 *   - The AMOUNT leaves the URL entirely. The claim page reads it from the escrow, which is the only
 *     authority on it anyway: a figure in a URL anyone can edit never proved anything.
 *   - The NAME moves after the '#', next to the key (lib/link-fragment.ts claimFragment). A fragment
 *     is never sent in an HTTP request, so no server on the way to the claim page sees it and no
 *     preview is built from it. Anyone who holds the whole link still reads it: this keeps the name
 *     out of previews and logs, not out of the chat. So since D3 (2026-10-09) there is no name unless
 *     the sender typed one: the send screens start the field empty, an empty name writes no `s=` at
 *     all, and every claim page prints "Someone" for a link without one. A link that carries `s=`
 *     keeps working as before.
 *   - `p=1` moves after the '#' too. It still lets the claim screen ask for the password before it
 *     touches the key, so a recipient sees "this one needs the password" rather than a button that
 *     quietly fails.
 *
 * RICH, only when the sender explicitly chose it (`preview: "rich"`): the pre-D2 link byte for byte
 * (`a=`, `s=`, then `g`, `p`, `n`, `seeded` in the query, and `<key>[&g=N]` after the '#'), with
 * `preview=rich` inserted before `src`. That flag is what licenses a preview card to name the sender,
 * and the amount on that card is still read from the ledger, never from `a=`. The one difference
 * from the pre-D2 link: a sender with no name gets no `s=` (the old one wrote `s=` empty, or a
 * placeholder the claim page prints anyway).
 *
 * What stays where it was, and why:
 *   - `g=` (group only) is the share count, and it rides in the fragment as well as the query: chat
 *     apps trim queries and keep fragments, and a claimant who arrives with neither hint would have
 *     the pool probed second.
 *   - `n=public` is what tells the RECIPIENT's device this is real money. resolveNetwork() treats a
 *     missing `n` as testnet, so a mainnet link without it sent the claimer looking for the drop in
 *     the testnet escrow, where it does not exist, and the claim failed for a reason neither side
 *     could see. The recipient arrives with no prior state (that is the whole point of the product),
 *     so the network cannot come from their device; it has to travel in the link. A pool needs it
 *     as much as a one-to-one link does.
 *   - `seeded=1` and `src=` are public markers, never secrets. `src` goes at the very END of the
 *     query. The claim page ignores params it does not know.
 *   - The key material is only ever in the fragment, and always FIRST in it: nothing in the path or
 *     the query can carry it, and a key that is not base32 or base64url throws rather than build a
 *     link that could not be read back.
 */
export function v2LinkUrl(p: V2LinkParts): string {
  if (p.src !== undefined) assertLinkSrc(p.src);
  const origin = p.webOrigin.replace(/\/$/, "");
  const group = p.slots !== undefined;
  if (p.preview === "rich") {
    // A name is written as given (the pre-D2 bytes), and only when there is one to write.
    const named = (p.from ?? "").trim() !== "";
    const q =
      `a=${encodeURIComponent(p.amount)}${named ? `&s=${encodeURIComponent(p.from)}` : ""}` +
      `${group ? `&g=${p.slots}` : ""}${p.passwordLocked ? "&p=1" : ""}${p.mainnet ? "&n=public" : ""}` +
      `${p.seeded ? "&seeded=1" : ""}&${RICH_PREVIEW_PARAM}=${RICH_PREVIEW_VALUE}` +
      `${p.src !== undefined ? `&src=${p.src}` : ""}`;
    // The pre-D2 fragment: the key and the `g` copy, nothing else.
    return `${origin}/v2/c/${p.linkHex}?${q}#${claimFragment({ key: p.fragment, slots: p.slots })}`;
  }
  const q = [
    ...(group ? [`g=${p.slots}`] : []),
    ...(p.mainnet ? ["n=public"] : []),
    ...(p.seeded ? ["seeded=1"] : []),
    ...(p.src !== undefined ? [`src=${p.src}`] : []),
  ].join("&");
  const fragment = claimFragment({ key: p.fragment, from: p.from, slots: p.slots, passwordLocked: p.passwordLocked });
  return `${origin}/v2/c/${p.linkHex}${q ? `?${q}` : ""}#${fragment}`;
}

/**
 * The origin a claim link is minted against: the deployment's public site URL when the build has
 * one, otherwise the origin the page is running on.
 *
 * Minted against `window.location.origin` alone, a link made on a preview deployment or on the www
 * host pointed there: behind bot protection, on a deployment that can disappear, with a keystore of
 * its own per origin. The caller reads the env value (Next inlines `process.env.NEXT_PUBLIC_SITE_URL`
 * at build time only where it is written out in full), and it has to be an http(s) URL: anything
 * else leaves the fallback, and a path, a query or a trailing slash on it is dropped.
 */
export function linkOrigin(siteUrl: string | null | undefined, fallback: string): string {
  if (typeof siteUrl === "string" && siteUrl.trim() !== "") {
    try {
      const u = new URL(siteUrl.trim());
      if (u.protocol === "https:" || u.protocol === "http:") return u.origin;
    } catch {
      /* not a URL: the page's own origin below */
    }
  }
  return fallback.replace(/\/$/, "");
}

/**
 * Sponsor answers to /v2-deposit that decide nothing, the set lib/payout.ts reads a cash-out's
 * answer with. The Worker maps its own relay exceptions to 202 (submitted, undecided), 400
 * (refused) and 503 (busy or halted, before anything is submitted), so a 5xx on this route is the
 * platform's: a Cloudflare error page or a resource-limit kill after sendTransaction may already
 * have run; 408 is a timeout the request may have been served through. Each is settled by asking
 * the escrow, exactly as a dropped connection is. Thrown as plain errors they read as "your money
 * hasn't moved, try again", the retry minted a second drop, and the first link was never kept. 503
 * is deliberately absent: the kill-switch and the busy answer come before anything is submitted.
 */
const UNDECIDED_DEPOSIT_STATUS = new Set([202, 408, 500, 502, 504, 522, 524]);

const TX_HASH = /^[0-9a-f]{64}$/i;

/** The answer's body, or null when it could not be read: a reply that died halfway says nothing about what the sponsor had submitted. */
async function answerText(res: Response): Promise<string | null> {
  try {
    return await res.text();
  } catch {
    return null;
  }
}

/** The sponsor's transaction hash from an answer's body; "" when the body names none. */
function depositHashOf(text: string | null): string {
  if (text === null) return "";
  try {
    const hash = (JSON.parse(text) as { hash?: unknown } | null)?.hash;
    return typeof hash === "string" && TX_HASH.test(hash) ? hash.toLowerCase() : "";
  } catch {
    return "";
  }
}

/**
 * Whether an answer has to be settled by reading the escrow: an undecided status, a body that could
 * not be read, or a 2xx that names no transaction (an empty body, a proxy's page). The sponsor's 200
 * always names the transaction, so a 2xx without one is not the sponsor's word.
 */
function depositUndecided(status: number, ok: boolean, text: string | null): boolean {
  return text === null || UNDECIDED_DEPOSIT_STATUS.has(status) || (ok && depositHashOf(text) === "");
}

/**
 * Deposit `amount` USDC behind a fresh link — GASLESS. The SENDER signs the invoke (authorizes the
 * USDC transfer into the escrow) but pays no gas: the sponsor FEE-BUMPS it via /v2-deposit, so even
 * a 0-XLM sender can create a link (proven: the gasless-deposit spike, 5/5).
 *
 * With `password`, the link key is DERIVED from a random seed plus that password instead of being
 * random (see ./claim-password.ts): the fragment then carries only half the key, so intercepting
 * the link is no longer enough to take the money. The escrow, the deposit and the reclaim path are
 * identical either way — only where the key comes from changes.
 */
export async function createV2Link(opts: {
  signer: Signer;
  amount: string;
  /**
   * display name shown as "<from> sent you money" on the claim screen (it rides after the '#', see
   * `v2LinkUrl`). Pass what the sender typed, "" when they typed nothing: the link then carries no
   * name and the claim screen says "Someone".
   */
  from: string;
  webOrigin: string;
  sponsorUrl: string;
  /**
   * What chat previews may show about this link. Omitted (the default) or "private": nothing
   * personal, no amount anywhere in the link and the name after the '#'. "rich" only when the sender
   * chose to show their name and the amount. See `v2LinkUrl`.
   */
  preview?: "private" | "rich";
  /** unix seconds; default now + 7 days (the reclaim window) */
  expiry?: number;
  /** optional claim password — the recipient must know it before the money will move */
  password?: string;
  /**
   * The team funded this link for the event ("try it with $2 from us"). Adds a public `seeded=1`
   * marker to the link's query (never the fragment) so the claim beacons are counted apart and
   * never as sender adoption. Public on purpose: the marker is honest, not hidden.
   */
  seeded?: boolean;
  /**
   * The network to build, sign and look up against. Omit it for THE NETWORK THIS DEVICE IS ON (see
   * `defaultNet`). A caller with no device state to read, such as an extension's service worker,
   * names it instead.
   */
  net?: NetworkConfig;
  /**
   * Where this link was made, when it is not the website: a trailing `&src=<value>` on the link's
   * query (never the fragment), a public marker like `seeded`. One to eight lowercase letters, or
   * it throws. See `v2LinkUrl`.
   */
  src?: string;
  /**
   * Awaited AFTER the deposit is signed and the link assembled, and BEFORE anything is sent. Keep
   * what it is handed: the sponsor may submit the deposit and the reply never arrive, and a caller
   * that can die mid-request would otherwise lose the only copy of the link. If it throws, this
   * rethrows and nothing is posted, so a failed save can never leave money behind a lost link.
   */
  onPrepared?: (p: PreparedDeposit) => void | Promise<void>;
}): Promise<V2Link> {
  // Resolved ONCE and reused for the transaction, the link's `n` label and every escrow read below.
  // Deriving it twice is how the tx and the label could disagree, which would mint a link pointing
  // at an escrow that never received the money.
  const net = opts.net ?? defaultNet();
  // A bad `src` is a bug in the caller. Say so before a key is derived (Argon2id, with a password)
  // or the RPC is asked, not after.
  if (opts.src !== undefined) assertLinkSrc(opts.src);
  const server = failoverRpc(net.rpcUrl);
  // No password ⇒ a random ephemeral key that IS the fragment (the fast default).
  // A password ⇒ a key derived from a random seed + the password; the seed is the fragment.
  const seed = opts.password ? makeLinkSeed() : null;
  const link = seed ? await deriveLinkKey(seed, opts.password!) : Keypair.random();
  const linkHex = Buffer.from(link.rawPublicKey()).toString("hex");
  const sender = opts.signer.publicKey();
  const expiry = BigInt(opts.expiry ?? Math.floor(Date.now() / 1000) + 7 * 24 * 3600);

  const source = await server.getAccount(sender);
  const tx = new TransactionBuilder(source, { fee: "2000000", networkPassphrase: net.passphrase })
    .addOperation(
      new Contract(net.contract).call(
        "deposit",
        Address.fromString(sender).toScVal(),
        xdr.ScVal.scvBytes(Buffer.from(link.rawPublicKey())),
        nativeToScVal(usdcStroops(opts.amount), { type: "i128" }),
        nativeToScVal(expiry, { type: "u64" }),
      ),
    )
    .setTimeout(120)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new DepositRefusedError("deposit", sim.error);
  // Sender authorizes (source-account auth covers the SAC transfer). The transaction the signer
  // RETURNS is the one that goes on the wire: a local key signs in place, but an external wallet
  // (lib/wallets-kit.ts) signs a copy it received as XDR, and the copy is where the signature is.
  const prepared = await opts.signer.sign(rpc.assembleTransaction(tx, sim).build());

  /* The instant this signed transaction stops being includable, and therefore the instant an empty
     escrow starts meaning anything. The sponsor gives up watching after ~60s while the tx keeps its
     full validity window, so "no drop yet" before this is still in flight, not a refusal. A tx
     without an upper bound would never reach that point. */
  const retrySafeAfter = Number(prepared.timeBounds?.maxTime ?? 0) * 1000 || Number.POSITIVE_INFINITY;

  // Gasless: the sponsor fee-bumps + submits the sender-signed inner (the sender pays no XLM).
  /* Assembled BEFORE the deposit is submitted. The link is a pure function of the key we just
     generated, so having it early costs nothing — and it means an unconfirmed deposit can still be
     handed to the user if the ledger later shows it landed. */
  const url = v2LinkUrl({
    webOrigin: opts.webOrigin,
    linkHex,
    amount: opts.amount,
    from: opts.from,
    fragment: seed ? passwordFragment(seed) : link.secret(),
    passwordLocked: Boolean(seed),
    mainnet: net.isMainnet,
    seeded: opts.seeded,
    src: opts.src,
    preview: opts.preview,
  });

  /* The caller keeps this BEFORE the request leaves, because the request is the point of no return:
     the sponsor can submit the deposit and the reply be lost, and a link that was never saved is
     money with no way to its key. A save that fails stops the send here, with nothing posted. */
  await opts.onPrepared?.({
    link: url,
    linkHex,
    sender,
    retrySafeAfter,
    innerHash: prepared.hash().toString("hex"),
    expiry: Number(expiry),
    group: false,
    amount: opts.amount,
  });

  const base = opts.sponsorUrl.replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}/v2-deposit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: prepared.toXDR(), senderPublicKey: sender }),
    });
  } catch {
    /* The connection dropped. A rejected fetch cannot tell us whether the request arrived — a phone
     * losing signal mid-flight looks identical to one that never sent — and the sponsor may have
     * submitted the deposit before we lost the reply. So we ask the escrow rather than assume the
     * convenient answer. */
    const landed = await v2DepositLanded(linkHex, sender, { net });
    if (landed === true) return { link: url, linkHex, hash: "" };
    if (landed === "unknown" || Date.now() < retrySafeAfter)
      throw new DepositUncertainError(linkHex, url, retrySafeAfter);
    throw new Error("couldn't reach the sponsor");
  }
  /* Three outcomes, and conflating them is what lost money.
   *
   * 200 with a transaction hash: the sponsor watched it land. Done.
   *
   * UNDECIDED (depositUndecided): the 202, "accepted by the ledger, not yet observed"; a platform
   *       5xx or a 408, which can arrive after the sponsor submitted; a body that could not be read;
   *       a 2xx that names no transaction. NOT failures. Ask the escrow directly; it is the only
   *       authority on whether this drop exists. If it does, the send succeeded and the user gets
   *       their link. An empty escrow only means "nothing moved" once the signed tx can no longer
   *       be included; until then it may still be in the queue, and a retry mints a SECOND drop
   *       under a fresh link key. If we cannot read the escrow either, we say so, and the caller
   *       must not offer a plain "try again".
   *
   * A refusal (a 4xx, or the sponsor's 503) never reached the ledger, so those still throw plainly
   * with the sponsor's words: the pilot gate, the caps, the rate limiter and the anti-drain
   * validator all answer before anything is submitted.
   */
  const text = await answerText(res);
  if (depositUndecided(res.status, res.ok, text)) {
    const landed = await v2DepositLanded(linkHex, sender, { net });
    if (landed === "unknown" || (landed === false && Date.now() < retrySafeAfter))
      throw new DepositUncertainError(linkHex, url, retrySafeAfter);
    if (landed === false) throw new Error(`/v2-deposit → not submitted: ${text ?? `${res.status} with no readable body`}`);
    // landed === true → it did happen; fall through and hand back the link.
  } else if (!res.ok) {
    throw new Error(`/v2-deposit → ${res.status}: ${text}`);
  }

  return { link: url, linkHex, hash: depositHashOf(text) };
}

/**
 * Escrow a POT of `slots` equal shares behind a fresh link - one link, many claimants, and none of
 * them pays gas. Same escrow, same relayer, same fee-bump as `createV2Link`; the entrypoint is
 * `create_drop` and the record it writes is a Pool.
 *
 * Deliberately a separate function rather than a flag on `createV2Link`. The single-link path is the
 * live money loop every /send hands out today, and the two differ in the escrow view they must ask
 * about an unconfirmed deposit (get_pool vs get_drop) - a shared body would have to branch on that in
 * three places, and getting it wrong means telling a sender "nothing moved" about a pot that did.
 */
export async function createV2GroupLink(opts: {
  signer: Signer;
  /** what ONE claimant takes, as a decimal string; the pot is this times `slots`, exactly */
  perShare: string;
  /** how many equal shares, 2..MAX_POOL_SLOTS */
  slots: number;
  /** display name shown on the claim screen, "" for none (see `createV2Link`) */
  from: string;
  webOrigin: string;
  sponsorUrl: string;
  /** What chat previews may show; private unless the sender chose "rich". See `createV2Link`. */
  preview?: "private" | "rich";
  /** unix seconds the link closes; after it, only the sender can take the leftover back */
  expiry?: number;
  /** optional shared word - everyone claiming has to know it before the money will move */
  password?: string;
  /** the team funded this pot for the event; marks the claims so they are never counted as adoption */
  seeded?: boolean;
  /** The network to build, sign and look up against; omitted, the one this device is on. See `createV2Link`. */
  net?: NetworkConfig;
  /** Where this link was made, when it is not the website: a trailing `&src=` on the query. See `createV2Link`. */
  src?: string;
  /** Awaited after signing and before anything is sent; if it throws, nothing is posted. See `createV2Link`. */
  onPrepared?: (p: PreparedDeposit) => void | Promise<void>;
}): Promise<V2Link & { perShare: string; slots: number; total: string }> {
  const net = opts.net ?? defaultNet();
  if (opts.src !== undefined) assertLinkSrc(opts.src);
  /* REAL MONEY: mainnet pools are open (owner decision, 2026-09-20) and bounded rather than
     refused. Three things hold them: the per-transfer cap binds the POT and not the share, the
     per-share floor stops a cent buying a row of sponsored accounts, and the seat ceiling below
     bounds the reserve one link can mortgage. The sponsor enforces every one of them again on its
     own side, which is the half an attacker cannot skip by opening the screen anyway. */
  const ceiling = maxPoolSlots(net.isMainnet);
  if (!Number.isInteger(opts.slots) || opts.slots < MIN_POOL_SLOTS || opts.slots > ceiling) {
    throw new Error(`A group link holds between ${MIN_POOL_SLOTS} and ${ceiling} shares.`);
  }

  const server = failoverRpc(net.rpcUrl);
  const seed = opts.password ? makeLinkSeed() : null;
  const link = seed ? await deriveLinkKey(seed, opts.password!) : Keypair.random();
  const linkHex = Buffer.from(link.rawPublicKey()).toString("hex");
  const sender = opts.signer.publicKey();
  const expiry = BigInt(opts.expiry ?? Math.floor(Date.now() / 1000) + 24 * 3600);
  // Exact multiple of the share, so the contract's floor division leaves nothing behind.
  const total = groupTotal(opts.perShare, opts.slots);

  const source = await server.getAccount(sender);
  const tx = new TransactionBuilder(source, { fee: "2000000", networkPassphrase: net.passphrase })
    .addOperation(
      // Contract order: (from, link, amount, slots, expiry). `amount` is the WHOLE pot.
      new Contract(net.contract).call(
        "create_drop",
        Address.fromString(sender).toScVal(),
        xdr.ScVal.scvBytes(Buffer.from(link.rawPublicKey())),
        nativeToScVal(usdcStroops(total), { type: "i128" }),
        nativeToScVal(opts.slots, { type: "u32" }),
        nativeToScVal(expiry, { type: "u64" }),
      ),
    )
    .setTimeout(120)
    .build();

  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new DepositRefusedError("group deposit", sim.error);
  const prepared = await opts.signer.sign(rpc.assembleTransaction(tx, sim).build());
  const retrySafeAfter = Number(prepared.timeBounds?.maxTime ?? 0) * 1000 || Number.POSITIVE_INFINITY;

  // A rich link's `a=` is ONE share here, and `g=` rides in the fragment too (see v2LinkUrl).
  const url = v2LinkUrl({
    webOrigin: opts.webOrigin,
    linkHex,
    amount: opts.perShare,
    from: opts.from,
    fragment: seed ? passwordFragment(seed) : link.secret(),
    slots: opts.slots,
    passwordLocked: Boolean(seed),
    mainnet: net.isMainnet,
    seeded: opts.seeded,
    src: opts.src,
    preview: opts.preview,
  });
  const made = { link: url, linkHex, perShare: opts.perShare, slots: opts.slots, total };

  // Kept by the caller before the request leaves; see the same call in createV2Link.
  await opts.onPrepared?.({
    link: url,
    linkHex,
    sender,
    retrySafeAfter,
    innerHash: prepared.hash().toString("hex"),
    expiry: Number(expiry),
    group: true,
    slots: opts.slots,
    amount: opts.perShare,
    total,
  });

  const base = opts.sponsorUrl.replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}/v2-deposit`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ xdr: prepared.toXDR(), senderPublicKey: sender }),
    });
  } catch {
    /* Same three-valued answer as the single-link path, asked of get_pool. A retry that mints a
       SECOND pot escrows the whole amount twice, so "we could not tell" must never become "try
       again" until the signed transaction can no longer be included. */
    const landed = await v2DepositLanded(linkHex, sender, { group: true, net });
    if (landed === true) return { ...made, hash: "" };
    if (landed === "unknown" || Date.now() < retrySafeAfter)
      throw new DepositUncertainError(linkHex, url, retrySafeAfter);
    throw new Error("couldn't reach the sponsor");
  }
  // The same three outcomes as createV2Link, the undecided ones asked of get_pool.
  const text = await answerText(res);
  if (depositUndecided(res.status, res.ok, text)) {
    const landed = await v2DepositLanded(linkHex, sender, { group: true, net });
    if (landed === "unknown" || (landed === false && Date.now() < retrySafeAfter))
      throw new DepositUncertainError(linkHex, url, retrySafeAfter);
    if (landed === false) throw new Error(`/v2-deposit → not submitted: ${text ?? `${res.status} with no readable body`}`);
  } else if (!res.ok) {
    throw new Error(`/v2-deposit → ${res.status}: ${text}`);
  }
  return { ...made, hash: depositHashOf(text) };
}


/**
 * The exact bytes a link key signs to release its money to `payout`, as LumenDrop's `message()`
 * builds them (contracts/lumen-drop/src/lib.rs, pinned there by the test
 * `claim_message_layout_binds_full_context`):
 *
 *   tag (1 byte: 0x01 a single link, 0x02 a group share)
 *   network id (32 bytes: SHA-256 of the network passphrase)
 *   the escrow's address, as ScVal XDR
 *   the link's public key (32 bytes)
 *   the payout address, as ScVal XDR
 *
 * Built in the browser on purpose. Until 2026-12-12 the claim asked the RPC for these bytes
 * (`claim_message`) and signed what came back, so a provider that answered with a message naming
 * its own payout, and could then see the signature, held a valid claim on the link. The link key
 * now signs only bytes made from this device's own configuration (the escrow address and the
 * passphrase), the link it opened and the payout it chose. Checked byte for byte against every
 * deployed escrow, both networks, on 2026-12-11; the vectors are in lumendrop.selftest.ts.
 */
export function claimMessageBytes(o: { group: boolean; passphrase: string; contract: string; linkPublicKey: Uint8Array; payout: string }): Buffer {
  if (o.linkPublicKey.length !== 32) throw new Error("a link key is 32 bytes");
  return Buffer.concat([
    Buffer.from([o.group ? 0x02 : 0x01]),
    hash(Buffer.from(o.passphrase, "utf8")),
    Address.fromString(o.contract).toScVal().toXDR(),
    Buffer.from(o.linkPublicKey),
    Address.fromString(o.payout).toScVal().toXDR(),
  ]);
}

/**
 * Claim a v2 drop to `payout`, chosen NOW (late binding). Reads the exact message to sign from the
 * contract (parity), signs it with the link key, and asks the sponsor RELAYER to submit + pay the
 * fee. The `payout` account must already exist (a USDC trustline, or a contract account) so the
 * escrow's SAC transfer to it succeeds. Returns the claim tx hash.
 */
export async function claimV2(opts: {
  /** the S… link secret from the URL #fragment */
  linkSecret: string;
  /** the recipient's payout account (G… or C…) */
  payout: string;
  /** which network this link lives on; omit for testnet (the product default) */
  net?: NetworkConfig;
  sponsorUrl: string;
  /**
   * True for a group-drop share (claim_share); false/undefined for a one-to-one claim.
   *
   * This must be what the ESCROW answered, never what the link's `?g` said. It picks the
   * domain-separation tag folded into the signed message (TAG_GROUP = kind 2), and the contract
   * silently reads any other kind as TAG_SINGLE - so a wrong value here signs bytes the pool will
   * reject, after a sponsored account has already been paid for.
   */
  group?: boolean;
}): Promise<{ hash: string; confirmed: boolean }> {
  const net = opts.net ?? defaultNet();
  const server = failoverRpc(net.rpcUrl);
  const link = Keypair.fromSecret(opts.linkSecret);
  const linkHex = Buffer.from(link.rawPublicKey()).toString("hex");
  const method = opts.group ? "claim_share" : "claim";

  // Find the escrow that actually holds this drop — a link minted before a contract upgrade
  // still lives in the superseded one, and only that contract can release it.
  const contract = await resolveDropContract(server, opts.payout, linkHex, opts.group, net);

  // The bytes to sign are built HERE, from what this device already holds, and never read back
  // from a server (claimMessageBytes). The message binds the contract address, so the resolution
  // above has to happen first: signed for the wrong escrow, the signature is one the right one
  // rejects.
  const message = claimMessageBytes({ group: opts.group === true, passphrase: net.passphrase, contract, linkPublicKey: link.rawPublicKey(), payout: opts.payout });

  const sigHex = Buffer.from(link.sign(message)).toString("hex");

  const base = (opts.sponsorUrl || net.sponsorUrl).replace(/\/$/, "");
  const res = await fetch(`${base}/v2-claim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ method, linkHex, payout: opts.payout, sigHex, contract }),
  });
  const text = await res.text();
  /* 202: the relayer accepted the claim and the ledger had not shown it landing when the relayer's
   * window closed (apps/sponsor/src/lib/soroban-relay.ts). It is not a refusal and not a success,
   * and it used to arrive as a 400 the screen could only read as "failed, try again", which minted
   * another sponsored payout account for a claim that then landed. The caller settles it against
   * the ledger before it says anything (settleUnconfirmedClaim). See readRelayReply. */
  const undecided = readRelayReply(res.status, text);
  if (undecided) return undecided;
  if (!res.ok) throw new Error(`/v2-claim → ${res.status}: ${text}`);
  return { hash: (JSON.parse(text) as { hash: string }).hash, confirmed: true };
}

/**
 * A relay's "accepted, undecided" reply, or null for anything else (the caller handles those as it
 * always has). Two bodies mean it: `{hash, confirmed:false}`, and `{error:"submit unconfirmed", hash}`
 * when the RPC stopped answering, or the send itself failed undecided, inside the relay. Read off
 * the 202 or off `confirmed:false` itself, since a server that sends the body with a 200 means the
 * same thing. A body that is not JSON still says "undecided" on a 202; it just carries no hash.
 */
export function readRelayReply(status: number, text: string): { hash: string; confirmed: false } | null {
  let body: { hash?: unknown; confirmed?: unknown; error?: unknown } | null = null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object") body = parsed as { hash?: unknown; confirmed?: unknown; error?: unknown };
  } catch {
    /* not JSON */
  }
  const said = body?.confirmed === false || (typeof body?.error === "string" && /submit unconfirmed/i.test(body.error));
  if (status !== 202 && !(status >= 200 && status < 300 && said)) return null;
  const hash = typeof body?.hash === "string" && /^[0-9a-f]{64}$/i.test(body.hash) ? body.hash.toLowerCase() : "";
  return { hash, confirmed: false };
}

/** What settleUnconfirmedClaim reads, behind one seam so the self-test can play the ledger. */
export interface ClaimSettleReaders {
  /** the RPC's getTransaction for the relayed claim: SUCCESS, FAILED or NOT_FOUND (anything else is not an answer) */
  transaction(hash: string): Promise<{ status: string }>;
  /** the payout account's USDC in stroops; null when it could not be read */
  payoutStroops(): Promise<bigint | null>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/** How long a claim the relayer stopped watching can still land: its 60 s time bound, plus a margin. */
export const CLAIM_SETTLE = { timeboundMs: 60_000, marginMs: 20_000, stepMs: 2_000 } as const;

/**
 * Settle a claim the relayer accepted but could not watch to the end (its 202), by READING.
 *
 * Nothing is signed or sent here. The claim transaction itself decides: the RPC's getTransaction
 * says SUCCESS (claimed) or FAILED (this claim did not go through: nothing left the escrow for it).
 * NOT_FOUND is "not yet" until no ledger can include it any more: the relayer built it with a 60 s
 * time bound before it answered, so a NOT_FOUND read at least that long after the answer, plus a
 * margin for ledger close and RPC lag, is "did not land". The payout account's USDC balance is a
 * second signal for "claimed", but only for a payout made in THIS attempt (`useBalance`): a resumed
 * claim presents the latch's payout, and a first claimant's payout becomes their home account,
 * which other links' money is swept into, so its balance proves nothing about this claim. A review
 * found that resume reading money swept in from elsewhere as "claimed" while the link sat in escrow.
 *
 * NEVER the escrow's own `claimed` flag. LumenDrop sets it on ANY exit of the drop: this claim, a
 * claim of the same link on another device, and the sender's take-back after expiry
 * (contracts/lumen-drop/src/lib.rs). Reading it as "this claim landed" told a recipient whose claim
 * FAILED behind a sender's take-back that the money was theirs, with an empty account.
 *
 * "not-landed" is safe to answer with a retry: a retry asks the escrow first (readClaimState) and
 * presents the SAME payout from the latch, so it either lands, or the escrow names what happened.
 * "unknown" (no answer before the window closed) is not: the caller reports "uncertain", offers no
 * button, and reopening the link resumes against the same payout (readClaimProgress).
 * `acceptedAt` is when the relayer's 202 arrived, on this device's clock: only durations are taken
 * from it, so a device clock that is minutes off does not move the deadline.
 */
export async function settleUnconfirmedClaim(
  hash: string,
  readers: ClaimSettleReaders,
  opts: { acceptedAt: number; timeboundMs?: number; marginMs?: number; stepMs?: number; useBalance?: boolean },
): Promise<"claimed" | "not-landed" | "unknown"> {
  const useBalance = opts.useBalance ?? true;
  const deadline = opts.acceptedAt + (opts.timeboundMs ?? CLAIM_SETTLE.timeboundMs) + (opts.marginMs ?? CLAIM_SETTLE.marginMs);
  const named = /^[0-9a-f]{64}$/i.test(hash);
  for (;;) {
    // Taken BEFORE the reads: only a NOT_FOUND asked for at or past the deadline is final.
    const at = readers.now();
    let notFound = false;
    if (named) {
      try {
        const t = await readers.transaction(hash);
        if (t.status === "SUCCESS") return "claimed";
        if (t.status === "FAILED") return "not-landed";
        notFound = t.status === "NOT_FOUND";
      } catch {
        /* the RPC did not answer: the account below still can */
      }
    }
    if (useBalance) {
      try {
        const held = await readers.payoutStroops();
        if (held !== null && held > 0n) return "claimed";
      } catch {
        /* unreadable is not empty */
      }
    }
    if (at >= deadline) return notFound ? "not-landed" : "unknown";
    await readers.sleep(opts.stepMs ?? CLAIM_SETTLE.stepMs);
  }
}

/** The real readers: this link's network's RPC and Horizon. */
function claimSettleReaders(server: rpc.Server, payout: string, net: NetworkConfig): ClaimSettleReaders {
  return {
    transaction: async (hash) => ({ status: String((await server.getTransaction(hash)).status) }),
    payoutStroops: async () => {
      const usd = await loadPayoutUsd(payout, net);
      return usd === null ? null : usdcStroops(usd);
    },
    now: () => Date.now(),
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
  };
}


/**
 * What a claim attempt actually did. A discriminated result rather than a thrown Error, because
 * these three failures are the escrow's settled answer about the drop itself — the claim screen has
 * to name which one it is and must not offer a retry — while everything that CAN be retried (the
 * RPC, the relayer, a dropped connection) still arrives as a throw.
 */
export type V2ClaimOutcome =
  | {
      kind: "claimed";
      hash: string;
      publicKey: string;
      /* No seed here. The payout's key is handed to `onAccountReady` once, before the money moves,
         and that is the only copy that leaves this module: a second copy on the outcome was zeroed
         by every caller on arrival and kept the Keypair's own buffer alive for nothing (W4). */
      link: V2LinkKind;
    }
  /**
   * The escrow says THIS device's payout address already holds a share of this pool - the first
   * attempt landed and its answer was lost on the way back. The money is theirs and it is on this
   * phone; this is the one settled answer that may say where the money is, because the contract
   * keyed it to an address only this device has. `held` is false when this device no longer holds
   * that account's key (the latch outlived a "Leave this device", review P0-8): the money is still
   * there, and the screen must then not say "on this phone". Absent means held.
   */
  | { kind: "already-yours"; publicKey: string; link: V2LinkKind; held?: boolean }
  | { kind: "already-claimed"; link: V2LinkKind }
  | { kind: "no-such-drop"; link: V2LinkKind }
  /**
   * `claim_share` is refused from the expiry on; so is a one-to-one `claim` on an escrow that sends
   * links home (0.4.0). `comesBack`: the escrow holding it said it sends what nobody took home by
   * itself; absent or false, the sender has to take it back.
   */
  | { kind: "expired"; link: V2LinkKind; comesBack?: boolean };

/**
 * True when asking again cannot change the answer. A "claimed" outcome is not a retry question —
 * it already paid out — and every retryable failure reaches the caller as a thrown error instead.
 */
export function isTerminalClaimOutcome(o: V2ClaimOutcome): boolean {
  return o.kind !== "claimed";
}

/** A read-only simulation needs a source account, not an existing one — the SDK's impossible one. */
export const NULL_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";

/* ------------------------- does this escrow send links home? ------------------------- */

export type ReturnSupport = "yes" | "no" | "unknown";

/**
 * What a simulated `return_drop` of a link nobody made says about an escrow. Pure. LumenDrop 0.4.0
 * answers its own "nothing here" (contract error 2); an escrow without the entrypoint answers the
 * VM's missing-function error (seen on the live 0.2.0 escrow, 2026-12-11). Anything else is
 * "unknown", and "unknown" never licenses saying the money comes back by itself.
 */
export function supportFromSimulation(error: string | null): ReturnSupport {
  if (error === null) return "unknown"; // a return of a link nobody made cannot succeed
  if (/Error\(Contract, #2\)/.test(error)) return "yes";
  if (/Error\(WasmVm, MissingValue\)/.test(error)) return "no";
  return "unknown";
}

const returnSupport = new Map<string, Promise<ReturnSupport>>();

/**
 * Whether `contract` (by default the escrow taking NEW links on `net`) sends unclaimed links home by
 * itself, and therefore also stops a one-to-one link from being claimed at its expiry (0.4.0). One
 * read-only simulation per escrow per page load; an "unknown" is not kept, so the next call asks
 * again. A superseded escrow keeps its old code, so a link is always asked about where it lives.
 */
export function escrowSendsLinksHome(net: NetworkConfig = defaultNet(), contract: string = net.contract): Promise<ReturnSupport> {
  if (!contract) return Promise.resolve("no");
  const key = `${net.id}:${contract}`;
  const hit = returnSupport.get(key);
  if (hit) return hit;
  const probe = (async (): Promise<ReturnSupport> => {
    try {
      const tx = new TransactionBuilder(new Account(NULL_SOURCE, "0"), { fee: "1000000", networkPassphrase: net.passphrase })
        .addOperation(new Contract(contract).call("return_drop", xdr.ScVal.scvBytes(Buffer.alloc(32))))
        .setTimeout(60)
        .build();
      const sim = await failoverRpc(net.rpcUrl).simulateTransaction(tx);
      return supportFromSimulation(rpc.Api.isSimulationError(sim) ? sim.error : null);
    } catch {
      return "unknown";
    }
  })().then((answer) => {
    if (answer === "unknown") returnSupport.delete(key);
    return answer;
  });
  returnSupport.set(key, probe);
  return probe;
}

/** Forget the cached answers (a test, or a network switch that should ask again). */
export function forgetReturnSupport(): void {
  returnSupport.clear();
}

/** A link id is the 32-byte link public key. Anything else is not a drop in any escrow. */
const isLinkHex = (s: string): boolean => /^[0-9a-f]{64}$/i.test(s);

/**
 * Read ONE view on ONE escrow (read-only simulation). Three answers, kept apart on purpose:
 *
 *   a record  - this escrow holds the link
 *   null      - this escrow answered, and holds nothing
 *   a throw   - we could not ask
 *
 * Collapsing the last two into null is exactly how an unreachable RPC once reported itself as a
 * settled payment. Every caller here decides what to do with a throw; none of them may guess.
 */
async function readView<T>(
  server: rpc.Server,
  contract: string,
  view: "get_drop" | "get_pool",
  linkHex: string,
  net: NetworkConfig,
  sourceAccount?: string,
): Promise<T | null> {
  const src = sourceAccount ? await server.getAccount(sourceAccount) : new Account(NULL_SOURCE, "0");
  const tx = new TransactionBuilder(src, { fee: "1000000", networkPassphrase: net.passphrase })
    .addOperation(new Contract(contract).call(view, xdr.ScVal.scvBytes(Buffer.from(linkHex, "hex"))))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`${view} could not be read`);
  const val = (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
  if (!val) throw new Error(`${view} returned nothing`);
  // A successful simulation returning None is a definitive "this escrow holds nothing for this link".
  return (scValToNative(val) as T | null) ?? null;
}

/** The Pool record as the contract stores it. No `amount` field: the pot is not carried anywhere. */
interface PoolRecord {
  sender: string;
  amount_per: bigint;
  remaining: bigint;
  slots: number;
  claimed: number;
  expiry: bigint | number;
}

/**
 * Can this link still pay out? Asked of whichever escrow holds it, and asked BEFORE anything is
 * created for the claim.
 *
 * The order is the point. Creating the sponsored account first meant every tap on a dead link burnt
 * a sponsor reserve and filed an empty account into this device's keystore, which then costs a
 * balance read on every /home, /send and /account for as long as the device keeps it — so anyone
 * holding a spent link could run that up with the retry button.
 *
 * A read we could not finish is not "no such drop": it throws, so the caller keeps its retry.
 */
async function readClaimState(
  server: rpc.Server,
  linkHex: string,
  groupHint: boolean,
  net: NetworkConfig,
): Promise<{
  state: "claimable" | "already-claimed" | "no-such-drop" | "expired";
  kind: V2LinkKind;
  /** expired only: the escrow holding it sends what nobody took home by itself. */
  comesBack?: boolean;
}> {
  /* WHICH ESCROW IS ASKED, and why the order matters.
   *
   * Drop and Pool are separate storage maps under the same link key, and anyone who has seen a link
   * knows its id - so either kind can be shadowed by a cheap record of the other kind under the same
   * id. When the link says `g`, the pool is the authority and there is no fallback: a claimant whose
   * query was trimmed by a chat app still carries `g` in the fragment, and believing a shadow drop
   * would spend a sponsored account and then sign TAG_SINGLE bytes the pool rejects.
   *
   * With no hint at all, the single drop is asked first (the overwhelming majority of links) and the
   * pool second, so a trimmed group link still resolves instead of reading as empty. */
  const views: { view: "get_drop" | "get_pool"; kind: V2LinkKind }[] = groupHint
    ? [{ view: "get_pool", kind: "group" }]
    : [
        { view: "get_drop", kind: "single" },
        { view: "get_pool", kind: "group" },
      ];
  let unread = false;
  const nowSec = Math.floor(Date.now() / 1000);
  for (const { view, kind } of views) {
    for (const contract of dropContracts(net)) {
      try {
        const d = await readView<{
          claimed?: boolean | number;
          expiry?: bigint | number;
          slots?: number;
          remaining?: bigint;
          amount_per?: bigint;
        }>(server, contract, view, linkHex, net);
        if (d == null) continue; // this escrow doesn't hold it => try the next
        if (kind === "single") {
          if (d.claimed) return { state: "already-claimed", kind };
          /* LumenDrop 0.4.0 refuses a one-to-one claim from its expiry on (the money goes back to
             its sender by itself); an escrow without returns keeps it claimable until the sender
             takes it back. Asked of THIS escrow: a superseded one keeps its old code. Only a "yes"
             stops the tap here; an escrow we could not ask still gets the claim, and its own answer. */
          if (nowSec >= Number(d.expiry ?? 0) && (await escrowSendsLinksHome(net, contract)) === "yes") return { state: "expired", kind, comesBack: true };
          return { state: "claimable", kind };
        }
        // claim_share is refused once expiry passes, on every version of the escrow.
        // Expiry is checked first because the contract checks it first: past it, an exhausted pool
        // and a pool still holding money are refused identically, and "expired" is true of both.
        if (nowSec >= Number(d.expiry ?? 0)) return { state: "expired", kind, comesBack: (await escrowSendsLinksHome(net, contract)) === "yes" };
        const exhausted =
          Number(d.claimed ?? 0) >= Number(d.slots ?? 0) || (d.remaining ?? 0n) < (d.amount_per ?? 0n);
        return { state: exhausted ? "already-claimed" : "claimable", kind };
      } catch {
        unread = true; // unreachable escrow => try the next one
      }
    }
  }
  // "No drop" only holds if EVERY escrow said so. One we could not reach may be the one holding the
  // money, and "your link is dead" is the one answer that must never be a guess.
  if (unread) throw new Error("couldn't read the escrow");
  return { state: "no-such-drop", kind: groupHint ? "group" : "single" };
}

/* --------------------------- the device latch (one claim per link) ---------------------------
 * What this phone already asked for, per link. It is the only record that survives a lost response,
 * and a pool is where losing one costs somebody else their share: the relayer gives up watching
 * after ~60s while the transaction stays includable, so an attempt that really landed can come back
 * as a failure. A retry that minted a FRESH payout would present an address the contract's per-payout
 * dedupe has never seen, and the pool would pay this person twice and starve the last claimant.
 *
 * `attempted` is written before the claim is relayed and asserts NOTHING about where the money is.
 * `taken` is written only after a confirmed hash. The difference is the whole point: a screen may
 * say "it's yours" off `taken`, and must go and look before saying anything off `attempted`.
 *
 * NOT netKey(): a first-time claimant's device flag says practice until a mainnet claim lands and
 * flips it, so a network-scoped key would move under the latch on the very next render. A link id is
 * a 32-byte public key and is already unique across networks.
 */
const latchKey = (linkHex: string): string => `lumenia.v2claim.${linkHex.toLowerCase()}`;

export interface ClaimLatch {
  /** `attempted`: we asked and never saw the answer. `taken`: we saw the money land. */
  state: "attempted" | "taken";
  /** the payout account this device already asked the escrow to pay - the contract's dedupe key */
  payout: string;
  /** which escrow answered, so a resume signs the same tag it signed the first time */
  link: V2LinkKind;
  /** unix ms */
  at: number;
}

/** What this device already asked for on this link, or null. Blocked storage answers null. */
export function readClaimLatch(linkHex: string): ClaimLatch | null {
  try {
    const raw = localStorage.getItem(latchKey(linkHex));
    if (!raw) return null;
    const l = JSON.parse(raw) as ClaimLatch;
    if (typeof l?.payout !== "string" || (l.state !== "attempted" && l.state !== "taken")) return null;
    // Anything but an explicit "group" reads as a single link: the group branch is the one that
    // changes what gets signed, and it may only be taken on a record that actually says so.
    return { ...l, link: l.link === "group" ? "group" : "single" };
  } catch {
    /* blocked storage or a record we can't read - never a reason to refuse a claim */
    return null;
  }
}

function writeClaimLatch(linkHex: string, latch: ClaimLatch): void {
  try {
    localStorage.setItem(latchKey(linkHex), JSON.stringify(latch));
  } catch {
    /* private mode, a locked-down webview. The claim still runs; it just loses its guard. */
  }
}

const LATCH_PREFIX = "lumenia.v2claim.";

/**
 * Drop every ATTEMPTED latch on this device. "Leave this device" calls it next to the keystore wipe
 * (components/brand/DisconnectButton.tsx): an attempted latch names a payout this device will no
 * longer hold the key for, and the one thing it could still do is resume a claim into it (review
 * P0-8). `taken` latches stay: they record that money LANDED in a named account, which a backup can
 * bring back, and a reopened link then says so (`held: false`) rather than paying a second share.
 * A record that cannot be read is dropped too: nothing can resume from it. Returns how many went;
 * blocked storage drops nothing and answers 0.
 */
export function forgetAttemptedClaims(): number {
  try {
    const doomed: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith(LATCH_PREFIX)) continue;
      try {
        const l = JSON.parse(localStorage.getItem(key) ?? "null") as ClaimLatch | null;
        if (l?.state !== "taken") doomed.push(key);
      } catch {
        doomed.push(key);
      }
    }
    for (const key of doomed) localStorage.removeItem(key);
    return doomed.length;
  } catch {
    return 0;
  }
}

/**
 * Thrown by claimV2ToSponsoredAccount when this device's latch names an account it no longer holds
 * the key for AND the ledger could not say whether that earlier attempt landed. Neither resuming
 * (money into a keyless account) nor a fresh payout (a second share if it did land) is safe on a
 * guess, so the claim stops before anything is minted. The screen names it by class.
 */
export class PriorAttemptUnreadError extends Error {
  constructor() {
    super("An earlier attempt from this phone could not be checked on the ledger. Open the link again in a moment.");
    this.name = "PriorAttemptUnreadError";
  }
}

/**
 * Zero a Keypair's secret material in place (W4). `rawSecretKey()` returns the Keypair's own seed
 * buffer in this SDK, so filling it wipes the seed; the expanded signing key sits in a private
 * field, reached best-effort. Nothing here throws: a shape this does not know is simply left.
 */
function wipeKeypair(k: Keypair): void {
  try {
    k.rawSecretKey().fill(0);
  } catch {
    /* no secret seed on this keypair */
  }
  try {
    (k as unknown as { _secretKey?: Uint8Array | null })._secretKey?.fill(0);
  } catch {
    /* private field not where this expects it: the seed above is still wiped */
  }
}

/**
 * The walletless recipient path for the v2 UI: create a fresh account with a sponsored USDC
 * trustline (reusing the sponsor's /create-account — 0 XLM to the recipient), then claim the v2
 * drop straight into it via the relayer. On success the outcome carries the new account; its key
 * was handed to `onAccountReady` before the money moved, and nowhere else.
 *
 * (A classic account needs a USDC trustline to hold the SAC balance — hence the sponsored
 * create-account; the trustline reserve is the sponsor's. The zero-reserve win fully lands once
 * the payout is a passkey smart-account contract, which holds the SAC with no trustline — v2.1.)
 */
export async function claimV2ToSponsoredAccount(opts: {
  linkSecret: string;
  sponsorUrl: string;
  /** which network this link lives on; omit for testnet (the product default) */
  net?: NetworkConfig;
  /**
   * What the LINK said (`?g`, or the `&g=` copy in the fragment). A hint that decides which escrow
   * view is asked first and nothing else - the escrow's own answer decides what gets signed.
   */
  group?: boolean;
  /**
   * Called once the payout account exists on-ledger, BEFORE the claim is relayed. A throw here STOPS
   * the claim: nothing is relayed into an account whose key the caller could not keep (review P0-7).
   */
  onAccountReady?: (publicKey: string, seed: Uint8Array) => Promise<void> | void;
  /**
   * Whether this device still holds the key for an account (lib/keystore.ts hasAccountKey). The
   * latch below is a RESUME only while it does; a caller that passes nothing trusts its latch.
   */
  hasKeyFor?: (publicKey: string) => Promise<boolean>;
}): Promise<V2ClaimOutcome> {
  const net = opts.net ?? defaultNet();
  const base = (opts.sponsorUrl || net.sponsorUrl).replace(/\/$/, "");
  const server = failoverRpc(net.rpcUrl);
  const linkHex = Buffer.from(Keypair.fromSecret(opts.linkSecret).rawPublicKey()).toString("hex");

  /* THE LATCH IS A RESUME ONLY WHILE THIS DEVICE STILL HOLDS THE KEY IT NAMES (review P0-8). The
     latch lives in localStorage and the key in IndexedDB, and "Leave this device" clears the second:
     a claim resumed into an account whose key is gone pays money to nobody, and every later tap
     would do it again. */
  const latch = readClaimLatch(linkHex);
  const held = latch !== null && (opts.hasKeyFor ? await opts.hasKeyFor(latch.payout) : true);

  /* A confirmed claim, before any request leaves this phone. `taken` is only ever written after a
     hash came back, so this is a fact about this device, not a guess about the money.
     Group links only: a single link that was already claimed keeps the answer it has always given,
     which names the way back it cannot rule out (lib/claim-words.ts settledCopy). */
  if (latch?.state === "taken" && latch.link === "group") {
    return { kind: "already-yours", publicKey: latch.payout, link: latch.link, held };
  }

  /* Everything below this line spends a sponsor reserve and leaves an account on this device. A
     drop that can never pay out must cost neither, however many times the button is pressed - and
     the answer carries WHICH escrow replied, because that is what the signature is bound to. */
  const { state, kind, comesBack } = await readClaimState(server, linkHex, Boolean(opts.group), net);
  if (state === "expired") return { kind: state, link: kind, comesBack };
  if (state !== "claimable") return { kind: state, link: kind };

  /* RESUME rather than a second claim. Reusing the payout this device already presented makes a
     retry idempotent at the contract: it either lands, or the pool answers "this address already has
     one" - which is the truth, and is this person's own share. The account already exists, so the
     sponsored create is skipped and no second reserve is spent. */
  let payout: Keypair | null = null;
  let payoutPublic = "";
  if (latch && held) {
    payoutPublic = latch.payout;
  } else if (latch && kind === "group") {
    /* The key is gone, so resuming is out. Whether a FRESH payout may be minted depends on what the
       earlier attempt did, which only the ledger knows: money in the old account means that attempt
       landed, and a fresh claim on a pool would be a second share (the contract dedupes by payout
       address, which a fresh one defeats). Unreadable is not "empty", and neither path is safe on a
       guess, so that stops here. Empty means the earlier attempt did not land (or its share was
       moved on and the device then wiped, which only the person who did both can bring about), and
       a fresh payout replaces the latch below. A one-to-one link needs none of this: the escrow just
       said "claimable", so the earlier attempt never landed. */
    const usd = await loadPayoutUsd(latch.payout, net);
    if (usd === null) throw new PriorAttemptUnreadError();
    if (usdcStroops(usd) > 0n) {
      writeClaimLatch(linkHex, { ...latch, state: "taken" });
      return { kind: "already-yours", publicKey: latch.payout, link: latch.link, held: false };
    }
  }
  if (!payoutPublic) {
    payout = Keypair.random();
    payoutPublic = payout.publicKey();
    try {
      const horizon = failoverHorizon(net.horizonUrl);

      // 1. sponsor creates the account + USDC trustline (recipient holds 0 XLM); recipient co-signs.
      const created = (await (
        await fetch(`${base}/create-account`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ recipientPublicKey: payoutPublic }),
        })
      ).json()) as { xdr?: string; error?: string };
      if (!created.xdr) throw new Error(created.error ?? "create-account failed");
      const sandwich = TransactionBuilder.fromXDR(created.xdr, net.passphrase) as Transaction;
      assertSponsoredOnboarding(sandwich, payoutPublic, net.id);
      sandwich.sign(payout);
      // A lost Horizon reply is answered by the ledger, not by waiting (lib/submit.ts).
      await submitOrConfirm(horizon, sandwich, net);

      /* The account exists on-ledger now, so the caller gets the key BEFORE the money is sent to it.
       *
       * The old order persisted only after a successful claim, which meant a dropped connection during
       * the claim - a phone on a Turkish mobile network, the exact user this product is for - left the
       * money sitting in an account whose only key had just gone out of scope. The claim relayer polls
       * for up to a minute, so that window is real, not theoretical. Saving first costs nothing if the
       * claim then fails: an empty sponsored account is harmless. And a caller that CANNOT keep the
       * key throws here, which ends the claim before the relay: the latch below is never written and
       * nothing is sent to an account nobody holds (review P0-7). */
      await opts.onAccountReady?.(payoutPublic, new Uint8Array(payout.rawSecretKey()));
    } finally {
      /* The key's one job here, co-signing its own creation, is done, and the callback holds the
         only copy that matters: wiped now, on every path, rather than left to the collector (W4). */
      wipeKeypair(payout);
    }
  }

  // The guard goes down BEFORE the relay, because the response is the thing that gets lost.
  writeClaimLatch(linkHex, { state: "attempted", payout: payoutPublic, link: kind, at: Date.now() });

  // 2. claim the v2 drop into the new account via the relayer (walletless + gasless).
  let hash = "";
  try {
    const relayed = await claimV2({
      linkSecret: opts.linkSecret,
      payout: payoutPublic,
      sponsorUrl: base,
      net,
      group: kind === "group",
    });
    hash = relayed.hash;
    if (!relayed.confirmed) {
      /* The relayer's 202 (SOW 2, D3 item g): accepted, undecided. The claim transaction decides,
         not a guess (settleUnconfirmedClaim). Silent for the whole window: the error carries the
         words the classifier files as "uncertain" (lib/claim-error.ts), no retry button, and the
         latch written above makes a reopen resume against this same payout. Refused, or past the
         point where it could land: a plain failure with a retry, which is safe because a retry asks
         the escrow first and presents this same payout. */
      const verdict = await settleUnconfirmedClaim(hash, claimSettleReaders(server, payoutPublic, net), {
        acceptedAt: Date.now(),
        // The balance means something only for a payout made in this attempt (see the settle).
        useBalance: payout !== null,
      });
      if (verdict === "not-landed") {
        throw new Error(`v2-claim did not go through (tx ${hash}): the network refused it or its window closed`);
      }
      if (verdict === "unknown") {
        throw new Error(`v2-claim tx NOT_FOUND: the relayer accepted this claim (${hash}) but the ledger has not shown it yet`);
      }
    }
  } catch (e) {
    /* The pool says this exact payout already holds a share. Only this device has that address, so
       this is not a guess: the earlier attempt landed and its answer was lost. */
    if (classifyClaimError(e).kind === "already-yours") {
      writeClaimLatch(linkHex, { state: "taken", payout: payoutPublic, link: kind, at: Date.now() });
      return { kind: "already-yours", publicKey: payoutPublic, link: kind };
    }
    throw e;
  }
  writeClaimLatch(linkHex, { state: "taken", payout: payoutPublic, link: kind, at: Date.now() });
  return { kind: "claimed", hash, publicKey: payoutPublic, link: kind };
}

/* -------------------------- v2 reclaim (C2 recovery) -------------------------- */

export interface ReclaimableV2 {
  /** the drop id (32-byte link public key, hex) — pass to reclaimV2 */
  linkHex: string;
  usd: string;
  /** unix seconds the reclaim window opened (already past for a reclaimable drop) */
  expiry: number;
  /** A pool: take it back with `reclaimV2({ group: true })`, which calls reclaim_pool. */
  group?: boolean;
  /** How many shares the pool held, and how many were taken before it closed. */
  slots?: number;
  taken?: number;
  /** The escrow that holds it: whether it also goes home by itself is asked of that one. */
  contract?: string;
}

/* ------------------------------- reading a pool ------------------------------- */

/**
 * What a pool can still do. Decided in one place so the claim screen and the sender's screen can
 * never disagree about the same record.
 *
 * `closed` is its own state and must be rendered as its own state. `reclaim_pool` sets
 * remaining = 0 AND claimed = slots together, so a pool the sender took the leftover back from reads
 * with every slot marked claimed - printing "6 of 6 taken" over a take-back would be the ledger's
 * words for a story that never happened. What a closed pool licenses saying is only this: nothing
 * more can be claimed and nothing more can be taken back.
 */
export type PoolStatus =
  /** shares left, deadline not passed */
  | "open"
  /** every share taken, deadline not passed */
  | "full"
  /** deadline passed with money still on the link - the sender can take it back */
  | "expired"
  /** deadline passed and the link holds nothing */
  | "closed";

export interface PoolState {
  linkHex: string;
  status: PoolStatus;
  /** what ONE claimant takes, exactly, as the contract stores it */
  perShare: string;
  /** what the link still holds, dust included */
  remaining: string;
  slots: number;
  /**
   * Shares taken, read straight off `claimed`. Never derived from a total minus `remaining`: the
   * deployed Pool struct carries no pot amount, and every remaining-derived formula reports a
   * take-back as a full payout. Meaningless when `status` is "closed" - branch on status first.
   */
  taken: number;
  sharesLeft: number;
  /** unix seconds the link closes */
  expiry: number;
  sender: string;
  /** the escrow that holds it (a link minted before an upgrade lives in a superseded one) */
  contract: string;
}

/** The four states, from the record alone. Pure, so the self-test can hold it to the contract. */
export function poolStatusOf(
  p: { remaining: bigint; slots: number; claimed: number; expiry: number },
  nowSec: number,
): PoolStatus {
  const past = nowSec >= p.expiry;
  const empty = p.remaining <= 0n;
  if (past) return empty ? "closed" : "expired";
  return p.claimed >= p.slots || empty ? "full" : "open";
}

/**
 * Read a pool from whichever escrow holds it. `null` when every escrow answered and none does;
 * a throw when one could not be asked, because "this link is empty" must never be a guess.
 */
export async function loadPool(
  linkHex: string,
  opts?: { net?: NetworkConfig; sourceAccount?: string },
): Promise<PoolState | null> {
  if (!isLinkHex(linkHex)) return null;
  const net = opts?.net ?? defaultNet();
  const server = failoverRpc(net.rpcUrl);
  const nowSec = Math.floor(Date.now() / 1000);
  let unread = false;
  for (const contract of dropContracts(net)) {
    try {
      const p = await readView<PoolRecord>(server, contract, "get_pool", linkHex, net, opts?.sourceAccount);
      if (p == null) continue;
      const remaining = BigInt(p.remaining ?? 0n);
      const slots = Number(p.slots ?? 0);
      const claimed = Number(p.claimed ?? 0);
      const expiry = Number(p.expiry ?? 0);
      return {
        linkHex,
        status: poolStatusOf({ remaining, slots, claimed, expiry }, nowSec),
        perShare: stroopsToUsdc(BigInt(p.amount_per ?? 0n)),
        remaining: stroopsToUsdc(remaining),
        slots,
        taken: claimed,
        sharesLeft: Math.max(0, slots - claimed),
        expiry,
        sender: String(p.sender ?? ""),
        contract,
      };
    } catch {
      unread = true;
    }
  }
  if (unread) throw new Error("couldn't read the escrow");
  return null;
}

/* ------------------------------- reading a drop ------------------------------- */

/** A one-to-one drop as the escrow stores it. */
export interface DropState {
  linkHex: string;
  /** what the link pays, 7dp USDC as the contract stores it, e.g. "0.2000000" */
  amount: string;
  /** unix seconds the sender's take-back opens */
  expiry: number;
  /** true once it was claimed OR taken back by the sender: the contract keeps one flag for both */
  claimed: boolean;
  sender: string;
  /** the escrow that holds it (a link minted before an upgrade lives in a superseded one) */
  contract: string;
}

/**
 * Read a one-to-one drop from whichever escrow holds it - the amount a private link no longer
 * carries, from the only place that can vouch for it.
 *
 * Same three answers as `loadPool`: a malformed id is null, every escrow answered and none holds it
 * is null, and an escrow that could not be asked THROWS, because "there is nothing behind this link"
 * must never be a guess. With no `sourceAccount` the read simulates from a null source, which is what
 * a recipient's phone has: no account yet.
 */
export async function loadDrop(
  linkHex: string,
  opts?: { net?: NetworkConfig; sourceAccount?: string },
): Promise<DropState | null> {
  if (!isLinkHex(linkHex)) return null;
  const net = opts?.net ?? defaultNet();
  const d = await readDrop(failoverRpc(net.rpcUrl), linkHex, net, opts?.sourceAccount);
  if (!d) return null;
  return {
    linkHex,
    amount: stroopsToUsdc(d.amount),
    expiry: d.expiry,
    claimed: d.claimed,
    sender: d.sender,
    contract: d.contract,
  };
}

/* ------------------- what a device that already asked may honestly say -------------------- */

/**
 * The decision the claim screen renders on mount when this device holds a latch. Pure: it takes what
 * was actually looked up and returns what may be said, so "you already took your share, it's in your
 * account on this phone" can only be printed when somebody went and looked.
 *
 * `payoutUsd` is null for "we could not tell" (a 429, venue wifi, an account Horizon hasn't caught up
 * with). That is not zero, and it is not a reason to state where the money is.
 *
 * A "resume" that turns out to be unnecessary is cheap and safe - somebody who already swept their
 * share to their main account reads as empty here - because the resume presents the SAME payout and
 * the escrow answers "this address already has one", which is the truth and costs no second reserve.
 */
export type ResumeDecision =
  /** no latch: an ordinary first claim, say nothing */
  | { say: "nothing" }
  /** a confirmed hash, or the escrow's own "this address already has one", said so */
  | { say: "taken" }
  /** we asked and never saw the answer, and the link can still pay: one resume, same payout */
  | { say: "resume" }
  /** we never saw the answer, the link cannot pay any more, and the account it would have paid is empty */
  | { say: "missed" }
  /** the same, and that account holds money: this link's or another's, which nothing here can tell */
  | { say: "over" }
  /** we could not look. Offer the claim, promise nothing */
  | { say: "unsure" }
  /**
   * The latch names an account this device no longer holds the key for (review P0-8). `landed`
   * true: the money is in that account, and only a backup of it brings it back, so no claim is
   * offered and "on this phone" is never said. False: nothing landed there and the link can still
   * pay, so a FRESH claim is offered, with the honest note. Null: we could not look, and nothing is
   * offered, because resuming would pay a keyless account and a fresh claim might pay twice.
   */
  | { say: "unheld"; landed: boolean | null };

export function resumeDecision(input: {
  latch: ClaimLatch | null;
  /** the latched payout's USDC balance, or null when we could not read it */
  payoutUsd: string | null;
  /** whether the link can still pay, or null when we could not read it */
  claimable: boolean | null;
  /** whether this device still holds the latched payout's key; omitted means it does */
  held?: boolean;
}): ResumeDecision {
  if (!input.latch) return { say: "nothing" };
  if (input.held === false) {
    if (input.latch.state === "taken") return { say: "unheld", landed: true };
    if (input.payoutUsd === null) return { say: "unheld", landed: null };
    if (usdcStroops(input.payoutUsd) > 0n) return { say: "unheld", landed: true };
    if (input.claimable === null) return { say: "unheld", landed: null };
    return input.claimable ? { say: "unheld", landed: false } : { say: "missed" };
  }
  /* A fact about this device, whatever the account holds today: a share swept on to the main account
     used to read as missed, and to be offered again (review P1-2). */
  if (input.latch.state === "taken") return { say: "taken" };
  if (input.payoutUsd === null || input.claimable === null) return { say: "unsure" };
  /* While the link can still pay, money in the account proves nothing: the first account a phone makes
     becomes its home, and every later link's money ends up in it. "You already took your share" off
     that balance took the button away from somebody whose share was still there (review P1-1). */
  if (input.claimable) return { say: "resume" };
  return usdcStroops(input.payoutUsd) > 0n ? { say: "over" } : { say: "missed" };
}

/**
 * Resolve this device's latch against the ledger: what is in the payout account, and whether the
 * link can still pay. Reads only - nothing is created and no sponsor request is made. `hasKeyFor`
 * is the caller's keystore (lib/keystore.ts hasAccountKey); without it the latch is taken as held.
 */
export async function readClaimProgress(
  linkHex: string,
  opts?: { net?: NetworkConfig; group?: boolean; hasKeyFor?: (publicKey: string) => Promise<boolean> },
): Promise<{ decision: ResumeDecision; latch: ClaimLatch | null }> {
  const latch = readClaimLatch(linkHex);
  if (!latch) return { decision: { say: "nothing" }, latch: null };
  const net = opts?.net ?? defaultNet();
  const held = opts?.hasKeyFor ? await opts.hasKeyFor(latch.payout) : true;
  // Nothing on the ledger can change what a confirmed claim licenses saying, so nothing is read.
  if (latch.state === "taken") return { decision: resumeDecision({ latch, payoutUsd: null, claimable: null, held }), latch };
  const payoutUsd = await loadPayoutUsd(latch.payout, net);
  /* Not asked when an account this device no longer holds has money in it: whatever the link says,
     no claim is offered then. */
  let claimable: boolean | null = null;
  if (payoutUsd !== null && (held || usdcStroops(payoutUsd) === 0n)) {
    try {
      const server = failoverRpc(net.rpcUrl);
      const probe = await readClaimState(server, linkHex, opts?.group ?? (latch.link === "group"), net);
      claimable = probe.state === "claimable";
    } catch {
      claimable = null;
    }
  }
  const decision = resumeDecision({ latch, payoutUsd, claimable, held });
  if (decision.say === "unheld" && decision.landed === true) {
    writeClaimLatch(linkHex, { ...latch, state: "taken" });
  }
  return { decision, latch };
}

/**
 * The USDC this link's network says an account holds, or null when we could not tell.
 *
 * lib/horizon.ts reads the network this DEVICE is switched to, which is the practice one for a
 * first-time claimant holding a real-money link - so this reads the link's own network instead. A
 * 404 is "could not tell", not zero: an account Horizon has not caught up with is not an empty one.
 */
async function loadPayoutUsd(address: string, net: NetworkConfig): Promise<string | null> {
  try {
    const acc = await failoverHorizon(net.horizonUrl).loadAccount(address);
    // Pinned by issuer, the same way lib/horizon.ts pins it: a look-alike token is not this money.
    const lines = acc.balances.filter((b) => "asset_code" in b && b.asset_code === "USDC") as {
      balance: string;
      asset_issuer?: string;
    }[];
    return lines.find((b) => b.asset_issuer === USDC_ISSUER[net.id])?.balance ?? "0";
  } catch {
    return null;
  }
}

/**
 * Read a drop's on-chain state from ONE contract via its get_drop view (read-only simulation).
 * `sourceAccount` is an existing account to simulate from; omitted, the null source (see `readView`).
 */
async function readDropFrom(
  server: rpc.Server,
  linkHex: string,
  contract: string,
  net: NetworkConfig,
  sourceAccount?: string,
): Promise<{ amount: bigint; expiry: number; claimed: boolean; sender: string } | null> {
  const d = await readView<{ sender?: string; amount?: bigint; expiry?: bigint | number; claimed?: boolean }>(
    server,
    contract,
    "get_drop",
    linkHex,
    net,
    sourceAccount,
  );
  if (!d) return null; // None ⇒ this contract doesn't hold the drop (or it's already gone)
  return { amount: BigInt(d.amount ?? 0n), expiry: Number(d.expiry ?? 0), claimed: !!d.claimed, sender: String(d.sender ?? "") };
}

/**
 * Read a drop from whichever escrow holds it (current first, then superseded ones).
 *
 * `null` means every escrow answered and none holds it. An escrow we could not ask THROWS, because
 * the caller above turns "no drop" into "this payment is settled" - and an unreachable RPC reported
 * as a settlement is a sender being told their money arrived when nobody has touched it.
 */
async function readDrop(
  server: rpc.Server,
  linkHex: string,
  net: NetworkConfig,
  sourceAccount?: string,
): Promise<({ amount: bigint; expiry: number; claimed: boolean; sender: string } & { contract: string }) | null> {
  let unread = false;
  for (const contract of dropContracts(net)) {
    try {
      const d = await readDropFrom(server, linkHex, contract, net, sourceAccount);
      if (d) return { ...d, contract };
    } catch {
      unread = true; // unreachable contract => try the next one
    }
  }
  if (unread) throw new Error("couldn't read the escrow");
  return null;
}

/**
 * Did a deposit for this link actually reach the escrow?
 *
 * The one question that decides whether it is safe to send again, so it answers in three values and
 * never guesses. `readDrop` cannot be reused here: it swallows per-contract errors and returns null,
 * which conflates "no such drop" with "could not ask" — and treating the second as the first is
 * precisely how a user gets told to retry a deposit that already landed.
 *
 * A link key is freshly random per attempt, so for THIS link "no drop" is unambiguous: the money
 * did not move. Anything that stops us reading is "unknown", which is a real answer, not a failure.
 */
export async function v2DepositLanded(
  linkHex: string,
  sourceAccount: string,
  /**
   * `group: true` asks get_pool instead of get_drop. Without it an unconfirmed pool reads as
   * "nothing moved", and the retry that follows mints a SECOND pot under a fresh link key with the
   * whole amount escrowed twice - the worst money bug this path has.
   *
   * `net` is the network the deposit was built for. The create functions pass theirs on, so the
   * question is asked of the escrow the money actually went to; omitted, it is this device's.
   */
  opts?: { group?: boolean; net?: NetworkConfig },
): Promise<boolean | "unknown"> {
  const net = opts?.net ?? defaultNet();
  const view = (server: rpc.Server) => readView(server, net.contract, opts?.group ? "get_pool" : "get_drop", linkHex, net, sourceAccount);
  try {
    // Any provider may say the deposit is there.
    if ((await view(failoverRpc(net.rpcUrl))) != null) return true;
  } catch {
    /* not answered: the primary below still can */
  }
  try {
    // "Nothing moved" is what makes a second send safe, so only the primary may say it
    // (lib/failover.ts rule 9): a second provider a few ledgers behind has not seen a deposit that landed.
    return (await view(primaryRpc(net.rpcUrl))) != null;
  } catch {
    return "unknown";
  }
}

/**
 * The account this link's money can still come back to: the sender the escrow stores, which is the
 * only account its return or its take-back pays.
 *
 * Asked by the one reader that must never get it wrong, /home's merge of throwaway accounts, for a
 * record written before the funding account was kept with it (lib/sent-senders.ts). Three answers:
 *   - the sender's address, as soon as ANY provider shows an entry that still holds money. That
 *     answer keeps an account open, it never closes one, and a record that is there is a fact;
 *   - null, when nothing of this link can come back to any account: no escrow holds an entry for
 *     it, or the entry it has is spent (a link that was claimed, taken back or returned sets
 *     `claimed`; a group link's leftover that went back leaves `remaining` at zero). The contract
 *     never deletes an entry, so without the second half the account behind a link that settled
 *     long ago would be kept apart for good. An account is closed on this word, so only the
 *     PRIMARY may say it (lib/failover.ts rule 9: a second provider a few ledgers behind has not
 *     seen a deposit that landed);
 *   - "unknown" when it could not be asked, or the entry does not read as expected. Never a guess.
 */
export async function v2SenderOf(linkHex: string, opts?: { group?: boolean; net?: NetworkConfig }): Promise<string | null | "unknown"> {
  if (!isLinkHex(linkHex)) return "unknown";
  const net = opts?.net ?? defaultNet();
  const group = opts?.group === true;
  type Held = { sender: string; spent: boolean };
  /**
   * Every escrow, current first. An entry that still holds money is the answer whatever the other
   * escrows say; a spent one only when no escrow holds a live one; null when all answered and none
   * holds an entry. Throws when one could not be asked and no live entry was found, because the
   * escrow that was not read could be the one that holds it.
   */
  const ask = async (server: rpc.Server): Promise<Held | null> => {
    let unread = false;
    let spent: Held | null = null;
    for (const contract of dropContracts(net)) {
      try {
        const entry = await readView<{ sender?: unknown; claimed?: unknown; remaining?: unknown }>(server, contract, group ? "get_pool" : "get_drop", linkHex, net);
        if (entry == null) continue;
        const held: Held = { sender: String(entry.sender ?? ""), spent: group ? isSpentAmount(entry.remaining) : entry.claimed === true };
        if (!held.spent) return held;
        spent = held;
      } catch {
        unread = true;
      }
    }
    if (unread) throw new Error("couldn't read the escrow");
    return spent;
  };
  const named = (sender: string): string | "unknown" => (StrKey.isValidEd25519PublicKey(sender) || StrKey.isValidContract(sender) ? sender : "unknown");
  try {
    const seen = await ask(failoverRpc(net.rpcUrl));
    if (seen !== null && !seen.spent) return named(seen.sender);
  } catch {
    /* not answered: the primary below still can */
  }
  try {
    const own = await ask(primaryRpc(net.rpcUrl));
    return own === null || own.spent ? null : named(own.sender);
  } catch {
    return "unknown";
  }
}

/** A group link's `remaining` that reads as zero. Anything that is not a number is not "spent". */
function isSpentAmount(remaining: unknown): boolean {
  return typeof remaining === "bigint" ? remaining <= 0n : typeof remaining === "number" && Number.isFinite(remaining) && remaining <= 0;
}

/**
 * Thrown when a deposit could not be confirmed. `landed` carries what we actually established, so
 * the UI can tell the truth instead of asserting the comfortable thing.
 */
export class DepositUncertainError extends Error {
  constructor(
    readonly linkHex: string,
    /** The claim URL this attempt would produce. Carried because the deposit may yet land, and a
     *  recipient cannot be paid with a drop whose link we threw away. */
    readonly link: string,
    /** Unix ms after which the signed deposit can no longer be included, so an empty escrow is at
     *  last proof that nothing moved. A re-check before this can only ever answer "not yet"; only
     *  past it may the UI offer to send again. */
    readonly retrySafeAfter: number,
  ) {
    super("deposit submitted but not confirmed");
    this.name = "DepositUncertainError";
  }
}

/**
 * What a send screen may put in the console about a failed deposit: the error's class, nothing
 * else. DepositUncertainError carries the whole claim URL, bearer key included, and a logged error
 * object is one copy away from a bug report or a support screenshot; the claim route logs the same
 * way (V2ClaimButton.tsx, through classifyClaimError).
 */
export function errorName(e: unknown): string {
  return e instanceof Error ? e.name : typeof e;
}

/**
 * Has this v2 link been claimed yet? The counterpart to `loadLinkStatus` for the CLASSIC path.
 *
 * They cannot share a reader: a classic Claimable Balance id is 72 hex and lives on Horizon, while
 * a v2 drop id is the 64-hex link pubkey and lives in the Soroban escrow. Asking Horizon about a
 * 64-hex id does not 404, it **400s** ("does not validate as claimableBalanceID"), so the sender's
 * "is it claimed yet?" read threw on every single v2 send — and the caller's catch defaulted to
 * "pending". Every link a sender ever made read "Still waiting to be claimed" forever, including
 * seconds after the recipient had the money.
 *
 * `unknown` is a real third answer, not a failure dressed as one: a read we could not complete must
 * never be reported as a settled or an outstanding payment.
 */
export async function loadV2DropStatus(
  linkHex: string,
  sourceAccount: string,
  /**
   * `group: true` reads the pool. A pool has no get_drop record at all, so without this every group
   * link a sender ever made reads "settled" the instant it is created - money still on the link,
   * reported as received.
   *
   * `net` is the network the link lives on; omitted, the one this device is on.
   */
  opts?: { group?: boolean; net?: NetworkConfig },
): Promise<"pending" | "settled" | "unknown"> {
  return (await loadV2LinkState(linkHex, sourceAccount, opts)).status;
}

/**
 * `loadV2DropStatus`'s answer plus the escrow that holds the link, when one still does. A link minted
 * before an upgrade lives in a superseded escrow, which keeps its old code, so what can happen to it
 * (LumenDrop 0.4.0 sends unclaimed links home; older escrows do not) is asked of THAT escrow.
 */
export async function loadV2LinkState(
  linkHex: string,
  sourceAccount: string,
  opts?: { group?: boolean; net?: NetworkConfig },
): Promise<{ status: "pending" | "settled" | "unknown"; contract?: string }> {
  try {
    const net = opts?.net ?? defaultNet();
    if (opts?.group) {
      const pool = await loadPool(linkHex, { net, sourceAccount });
      if (!pool) return { status: "settled" };
      // Still the sender's business while shares are open OR while there is a leftover to take back.
      return { status: pool.status === "open" || pool.status === "expired" ? "pending" : "settled", contract: pool.contract };
    }
    const server = failoverRpc(net.rpcUrl);
    const drop = await readDrop(server, linkHex, net, sourceAccount);
    // No escrow holds it ⇒ it has been claimed or reclaimed and cleared — the same conclusion the
    // classic path draws from a 404.
    if (!drop) return { status: "settled" };
    return { status: drop.claimed ? "settled" : "pending", contract: drop.contract };
  } catch {
    return { status: "unknown" };
  }
}

/**
 * Which escrow holds this link? Returns the current contract when nothing is found, so a caller
 * still produces a normal on-chain error rather than a confusing client-side one. A group drop
 * lives under `get_pool`, so the probe follows the drop kind.
 */
async function resolveDropContract(
  server: rpc.Server,
  sourceAccount: string,
  linkHex: string,
  group?: boolean,
  net: NetworkConfig = defaultNet(),
): Promise<string> {
  const candidates = dropContracts(net);
  if (candidates.length === 1) return net.contract;
  const view = group ? "get_pool" : "get_drop";
  for (const contract of candidates) {
    try {
      const src = await server.getAccount(sourceAccount);
      const tx = new TransactionBuilder(src, { fee: "1000000", networkPassphrase: net.passphrase })
        .addOperation(new Contract(contract).call(view, xdr.ScVal.scvBytes(Buffer.from(linkHex, "hex"))))
        .setTimeout(60)
        .build();
      const sim = await server.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) continue;
      const val = (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
      if (val && scValToNative(val) != null) return contract;
    } catch {
      /* try the next contract */
    }
  }
  return net.contract;
}

/**
 * Your v2 sends that have come back: local `lumenia.sent` records whose drop is still on-chain,
 * UNCLAIMED, and past its expiry — so you can reclaim them gaslessly (reclaimV2). Reads
 * get_drop(link) per record (a read-only simulation); classic-CB ids (not 64-hex link keys) are
 * skipped, so this never double-counts the classic Horizon path (loadReclaimableSends).
 * `sender` is the user's home account (an existing account is needed as the simulation source).
 *
 * `net` chooses the escrow that is asked and nothing else: the local records are still read from
 * this device's own network scope (`netKey`). Where there is no localStorage (a service worker) the
 * answer is an empty list, and a `net` other than this device's would pair its records with the
 * wrong escrow, so do not pass one here.
 *
 * `links` names one-to-one links instead, for a caller that keeps its own list and has no browser
 * storage (the agent server): those are asked about, storage is not read, and a link another account
 * funded is left out, because an id can be anybody's. `onUnread` is told each link the escrow could
 * not be asked about, so that caller never has to report it as nothing to take back.
 */
export async function loadReclaimableV2(
  sender: string,
  opts?: { net?: NetworkConfig; links?: string[]; onUnread?: (linkHex: string) => void },
): Promise<ReclaimableV2[]> {
  const net = opts?.net ?? defaultNet();
  const named = opts?.links;
  let records: Record<string, { balanceId?: string; slots?: number }>;
  try {
    records = named
      ? Object.fromEntries(named.map((linkHex) => [linkHex, { balanceId: linkHex }]))
      : (JSON.parse(localStorage.getItem(netKey("lumenia.sent")) ?? "{}") as typeof records);
  } catch {
    return [];
  }
  /* `slots` on the local record is what says a link is a POOL. It is a display hint that decides
     which view is asked - the escrow still has the final word on what is there - and without it a
     pool is probed with get_drop, finds nothing, and never appears as money to take back. */
  const links = new Map<string, number | undefined>();
  for (const r of Object.values(records)) {
    const b = r.balanceId;
    if (typeof b === "string" && /^[0-9a-f]{64}$/i.test(b) && !links.has(b)) {
      links.set(b, typeof r.slots === "number" ? r.slots : undefined);
    }
  }
  if (links.size === 0) return [];
  const server = failoverRpc(net.rpcUrl);
  const nowSec = Math.floor(Date.now() / 1000);
  // Parallel per-drop reads (bounded by the local send count) so the bell poll stays light.
  const results = await Promise.all(
    Array.from(links, async ([linkHex, slots]): Promise<ReclaimableV2 | null> => {
      try {
        if (slots !== undefined && slots >= MIN_POOL_SLOTS) {
          const pool = await loadPool(linkHex, { net, sourceAccount: sender });
          // "expired" is precisely the reclaimable state: past the deadline with money still on it.
          if (pool && pool.status === "expired") {
            return {
              linkHex,
              usd: pool.remaining,
              expiry: pool.expiry,
              group: true,
              slots: pool.slots,
              taken: pool.taken,
              contract: pool.contract,
            };
          }
          return null;
        }
        const drop = await readDrop(server, linkHex, net, sender);
        if (named && drop && drop.sender !== sender) return null;
        if (drop && !drop.claimed && nowSec >= drop.expiry && drop.amount > 0n) {
          return { linkHex, usd: stroopsToUsdc(drop.amount), expiry: drop.expiry, contract: drop.contract };
        }
      } catch {
        /* unreadable / archived ⇒ skip (it isn't reclaimable right now) */
        opts?.onUnread?.(linkHex);
      }
      return null;
    }),
  );
  return results.filter((r): r is ReclaimableV2 => r !== null);
}

/**
 * Reclaim your OWN unclaimed v2 drop after its expiry — GASLESS. You sign the reclaim(link)
 * invoke (the contract does sender.require_auth, satisfied by source-account auth); the sponsor
 * FEE-BUMPS it via /v2-reclaim so you pay no gas. Your USDC returns to you. Proven: spike10.
 */
export async function reclaimV2(opts: {
  signer: Signer;
  linkHex: string;
  sponsorUrl: string;
  /**
   * true for a group drop (reclaim_pool), false for a one-to-one drop (reclaim). OMIT IT and the
   * escrow is asked: a pool and a drop live in separate storage maps, so this is answerable, and
   * every caller that had no way to know (the bell, the agent tool) would otherwise send a pool's
   * take-back to `reclaim`, which reverts with nothing moved and no way for the screen to explain it.
   */
  group?: boolean;
  /** The network the link lives on; omitted, the one this device is on. */
  net?: NetworkConfig;
  /**
   * Called once, right before the signed take-back is posted. A failure before it posted nothing,
   * so the caller can say "nothing moved" for certain; a failure after it may have been relayed.
   */
  onPosting?: () => void;
}): Promise<{ hash: string; confirmed?: boolean }> {
  const net = opts.net ?? defaultNet();
  const server = failoverRpc(net.rpcUrl);
  const sender = opts.signer.publicKey();
  /* A wrong answer here cannot move money the wrong way - the contract simply refuses a `reclaim`
     on a link it holds no Drop for - so an escrow we could not read falls back to the one-to-one
     path this function has always taken. */
  let group = opts.group;
  if (group === undefined) {
    group = await loadPool(opts.linkHex, { net, sourceAccount: sender })
      .then((p) => p !== null)
      .catch(() => false);
  }
  const method = group ? "reclaim_pool" : "reclaim";
  // Your own money can be sitting in a superseded escrow — reclaim from wherever it is.
  const contract = await resolveDropContract(server, sender, opts.linkHex, group, net);
  const source = await server.getAccount(sender);
  const tx = new TransactionBuilder(source, { fee: "2000000", networkPassphrase: net.passphrase })
    .addOperation(new Contract(contract).call(method, xdr.ScVal.scvBytes(Buffer.from(opts.linkHex, "hex"))))
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`reclaim simulation failed: ${sim.error}`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  await opts.signer.sign(prepared); // sender authorizes (source-account auth); sponsor fee-bumps

  const base = opts.sponsorUrl.replace(/\/$/, "");
  opts.onPosting?.();
  const res = await fetch(`${base}/v2-reclaim`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ xdr: prepared.toXDR(), senderPublicKey: sender }),
  });
  const text = await res.text();
  /* 202 (SOW 2, D3 item g): the relayer accepted the take-back and the ledger had not shown it
   * landing when its window closed. `confirmed: false` says exactly that, and callers must not
   * report the money as back on it. Asking again later is SAFE here, unlike a claim or a deposit:
   * the contract releases a drop once, so a second take-back of one that already landed is refused
   * by its own simulation with nothing moved. */
  const undecided = readRelayReply(res.status, text);
  if (undecided) return undecided;
  if (!res.ok) throw new Error(`/v2-reclaim → ${res.status}: ${text}`);
  return { hash: (JSON.parse(text) as { hash: string }).hash, confirmed: true };
}
