/**
 * Network selection for the v2 (LumenDrop) money path.
 *
 * The app is a TESTNET product. A small number of MAINNET links exist as evidence that the flow
 * works with real money, so a single deployment has to serve both — a claim link carries its own
 * network in the URL (`?n=public`), which also makes a mainnet link visibly different from a
 * testnet one rather than something you have to take on trust.
 *
 * Testnet is the default everywhere. Nothing here touches the frozen v1 claim route (`/c/[id]`),
 * which stays testnet-only.
 */
import { fallbacksFor, registerEndpoints } from "./failover";

/* The two network passphrases, written out. They are what every signature is bound to, so they can
   never change; taking them from @stellar/stellar-sdk put the whole payment library (about 100 KB
   compressed) in front of the first picture of every screen that only wants an address or a URL from
   this file. lib/app-weight.selftest.ts holds them against the library's own `Networks`. */
const TESTNET_PASSPHRASE = "Test SDF Network ; September 2015";
const MAINNET_PASSPHRASE = "Public Global Stellar Network ; September 2015";

export type NetworkId = "testnet" | "public";

export interface NetworkConfig {
  id: NetworkId;
  passphrase: string;
  horizonUrl: string;
  rpcUrl: string;
  /** The LumenDrop escrow that receives NEW deposits on this network. */
  contract: string;
  /** Superseded escrows, read + exit only (a drop is released only by the contract holding it). */
  legacyContracts: string[];
  /** The sponsor service that relays and pays fees for this network. */
  sponsorUrl: string;
  isMainnet: boolean;
}

const list = (raw: string | undefined): string[] =>
  (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

const TESTNET: NetworkConfig = {
  id: "testnet",
  passphrase: TESTNET_PASSPHRASE,
  horizonUrl: process.env.NEXT_PUBLIC_HORIZON ?? "https://horizon-testnet.stellar.org",
  rpcUrl: process.env.NEXT_PUBLIC_SOROBAN_RPC ?? "https://soroban-testnet.stellar.org",
  contract:
    process.env.NEXT_PUBLIC_LUMENDROP_CONTRACT ?? "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3",
  legacyContracts: list(
    process.env.NEXT_PUBLIC_LUMENDROP_LEGACY ??
      "CDVZN53VEPNE4IFGOUBHOFDYF4N5XJXI5L7LWSN72HPB6ITJCHY4ST6S,CDYEDHBPMDOOZSJGB2Z6JVK7GS3S5CWNXNGTEPMJFS25TAWSYHTXA2RF,CAKEJAGCATVMJB6CMB6LM736DHUJ37YOTOER23SWRNDHPLTU2ZJUDIAB",
  ),
  sponsorUrl: process.env.NEXT_PUBLIC_SPONSOR_URL ?? "https://lumenia-sponsor.avakit.workers.dev",
  isMainnet: false,
};

/**
 * Mainnet is only usable once its env vars are set; until then `MAINNET.contract` is empty and
 * `resolveNetwork` refuses to hand back a half-configured network rather than silently sending a
 * user at the wrong chain.
 */
const MAINNET: NetworkConfig = {
  id: "public",
  passphrase: MAINNET_PASSPHRASE,
  horizonUrl: process.env.NEXT_PUBLIC_HORIZON_MAINNET ?? "https://horizon.stellar.org",
  rpcUrl: process.env.NEXT_PUBLIC_SOROBAN_RPC_MAINNET ?? "https://mainnet.sorobanrpc.com",
  contract: process.env.NEXT_PUBLIC_LUMENDROP_CONTRACT_MAINNET ?? "",
  legacyContracts: list(process.env.NEXT_PUBLIC_LUMENDROP_LEGACY_MAINNET),
  sponsorUrl: process.env.NEXT_PUBLIC_SPONSOR_URL_MAINNET ?? "",
  isMainnet: true,
};

/**
 * The second Horizon and RPC providers (lib/failover.ts): record the endpoints behind each of the
 * four primaries, so every failoverHorizon, failoverRpc and failoverFetch built for one of them
 * afterwards fails over to them. Unset, a default primary gets the researched provider behind it and
 * any other primary none; "none" turns it off (the browser extension's build). Each variable is
 * written out in full because Next inlines a NEXT_PUBLIC_ value only where it appears literally.
 * Runs once when this module loads, before any client can be built from a config here; exported for
 * lib/failover.selftest.ts, which resets the failover state between its cases.
 */
export function registerFailoverLists(): void {
  registerEndpoints(TESTNET.horizonUrl, fallbacksFor(TESTNET.horizonUrl, process.env.NEXT_PUBLIC_HORIZON_FALLBACK));
  registerEndpoints(TESTNET.rpcUrl, fallbacksFor(TESTNET.rpcUrl, process.env.NEXT_PUBLIC_SOROBAN_RPC_FALLBACK));
  registerEndpoints(MAINNET.horizonUrl, fallbacksFor(MAINNET.horizonUrl, process.env.NEXT_PUBLIC_HORIZON_FALLBACK_MAINNET));
  registerEndpoints(MAINNET.rpcUrl, fallbacksFor(MAINNET.rpcUrl, process.env.NEXT_PUBLIC_SOROBAN_RPC_FALLBACK_MAINNET));
}
registerFailoverLists();

/**
 * The USDC each network escrows: Circle's, on both.
 *
 * Testnet moved on 2026-09-06 from this project's own practice issuer (GDO7HI2W…) to Circle's own
 * testnet USDC. Two reasons, and the first is the one that forced it: the Turkish sandbox ramp
 * settles Circle's asset and no other, so while the two sides named different assets a dollar
 * arriving from that anchor could not travel through a Lumenia link at all. Second, it puts
 * practice money on the same issuer as real money, so the only difference between the two networks
 * is the network, which is one less thing that behaves differently in testing than in production.
 * The ramp itself was removed on 2026-10-03; the second reason still holds, and Circle CCTP mints
 * this same asset.
 *
 * Links already holding the old asset keep working: the escrow that holds them stays in the legacy
 * list, which is read and exit only.
 */
export const USDC_ISSUER: Record<NetworkId, string> = {
  testnet: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
  public: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
};

/**
 * The project's own practice issuer, retired on 2026-09-06. Practice accounts opened before that
 * day still hold its units. The product never moves them again; readers name them so a screen
 * can say "old practice dollars" instead of showing them as money. Same constant as the sponsor's
 * `LEGACY_TESTNET_USDC_ISSUER` in apps/sponsor/src/lib/config.ts.
 */
export const LEGACY_TESTNET_USDC_ISSUER = "GDO7HI2WKTMDLDG54XKAVE6BTJ5BYXE7PAYQNM5535J2SJNXR334ECYC";

/**
 * Resolve a link's network. Anything other than an explicit, fully-configured `public` falls back
 * to testnet — a misconfigured mainnet must never degrade into "quietly use the wrong chain".
 */
export function resolveNetwork(param?: string | null): NetworkConfig {
  if (param !== "public") return TESTNET;
  if (!MAINNET.contract || !MAINNET.sponsorUrl) {
    throw new Error("this link is a mainnet link, but mainnet is not configured in this deployment");
  }
  return MAINNET;
}

/** The test network's config, whatever this device is switched to (the event board reads both). */
export function testnetConfig(): NetworkConfig {
  return TESTNET;
}

/** stellar.expert link for a transaction on a NAMED network, independent of the device switch. */
export function explorerTxOn(net: NetworkConfig, hash: string): string {
  return `https://stellar.expert/explorer/${net.id}/tx/${hash}`;
}

/** Is a mainnet link servable by this deployment at all? (for UI that wants to hide/label it) */
export const MAINNET_CONFIGURED = Boolean(MAINNET.contract && MAINNET.sponsorUrl);

/** The mainnet config IF this deployment is configured for it, else null (used to ask "am I approved?"). */
export function mainnetConfig(): NetworkConfig | null {
  return MAINNET_CONFIGURED ? MAINNET : null;
}

/**
 * The network the v1 CLASSIC value path (link-send / claim / sweep / cash-out) and the
 * home/stats ledger reads operate on for THIS deployment. Testnet by default; a mainnet
 * deployment sets `NEXT_PUBLIC_STELLAR_NETWORK=mainnet`. This is a build-wide choice, not a
 * per-link one — unlike the v2 (LumenDrop) claim route, which carries its network in the URL
 * (`?n=public`) and resolves it with `resolveNetwork`. Value libs read `ACTIVE.horizonUrl` /
 * `ACTIVE.passphrase` from here instead of hardcoding testnet.
 */
export const ACTIVE: NetworkConfig =
  process.env.NEXT_PUBLIC_STELLAR_NETWORK === "mainnet" ? MAINNET : TESTNET;

const NETWORK_KEY = "lumenia.network";
const REAL_KEY = "lumenia.network.real";
/** Real claims that were asked for and not ruled on: `was` is the flag before the first of them. */
const CLAIMS_KEY = "lumenia.network.claims";

/**
 * The network the classic value path uses RIGHT NOW on THIS device. The product is testnet for
 * everyone by default; a whitelisted user the owner has approved may switch to mainnet. This
 * client flag only decides which network the UI builds and signs for — the real gate is the
 * sponsor's pilot allowlist, so a user who flips this by hand still cannot move mainnet money
 * without an approval. Server-side reads (e.g. /stats) fall back to the build-time ACTIVE.
 */
export function activeNetwork(): NetworkConfig {
  if (typeof window === "undefined") return ACTIVE;
  try {
    if (window.localStorage.getItem(NETWORK_KEY) === "public" && MAINNET_CONFIGURED) return MAINNET;
  } catch {
    /* storage blocked — stay on the safe testnet default */
  }
  return TESTNET;
}

/**
 * Switch this device's active network. Mainnet only sticks if this deployment is configured for it, and
 * leaves a mark, on the way in and on the way out: a device that has been on real money may hold some,
 * and keeps its way back to it.
 */
export function setActiveNetwork(id: NetworkId): void {
  try {
    if (id === "public" && !MAINNET_CONFIGURED) return;
    if (id === "public" || window.localStorage.getItem(NETWORK_KEY) === "public") window.localStorage.setItem(REAL_KEY, "1");
    window.localStorage.setItem(NETWORK_KEY, id);
    window.localStorage.removeItem(CLAIMS_KEY); // a choice, or a claim that landed: no claim undoes it any more
  } catch {
    /* storage blocked — no-op */
  }
}

/** Leave the mark alone: this device may hold real money, so the way there stays open. */
export function rememberRealMoney(): void {
  try {
    if (MAINNET_CONFIGURED) window.localStorage.setItem(REAL_KEY, "1");
  } catch {
    /* storage blocked — no-op */
  }
}

function claimsFollowed(): { was: string | null; links: string[] } | null {
  const f = JSON.parse(window.localStorage.getItem(CLAIMS_KEY) ?? "null") as { was?: unknown; links?: unknown } | null;
  if (!f || !Array.isArray(f.links)) return null;
  return { was: typeof f.was === "string" ? f.was : null, links: f.links.filter((l): l is string => typeof l === "string") };
}

/**
 * A claim of real money is about to be posted: the app reads real money from here on, not from the
 * answer, because the answer can be lost and the money arrive all the same. Two tabs can each have a
 * claim out, so it is remembered whose sake the app is there for.
 */
export function followClaim(linkHex: string): void {
  try {
    if (!MAINNET_CONFIGURED) return;
    const before = claimsFollowed();
    const was = before ? before.was : window.localStorage.getItem(NETWORK_KEY);
    if (!before && was === "public") return; // there already, and for no claim's sake
    window.localStorage.setItem(CLAIMS_KEY, JSON.stringify({ was, links: [...new Set([...(before?.links ?? []), linkHex])] }));
    window.localStorage.setItem(NETWORK_KEY, "public");
    window.localStorage.setItem(REAL_KEY, "1");
  } catch {
    /* storage blocked — no-op */
  }
}

/**
 * That claim was ruled out. The app goes back to what it read before, unless another claim is still
 * out, one has landed since, or the person has chosen. The mark stays: taking it back is how a phone
 * that had been paid in one tab was told in another that real money is invite-only.
 */
export function unfollowClaim(linkHex: string): void {
  try {
    const now = claimsFollowed();
    if (!now?.links.includes(linkHex)) return;
    const links = now.links.filter((l) => l !== linkHex);
    if (links.length > 0) return window.localStorage.setItem(CLAIMS_KEY, JSON.stringify({ ...now, links }));
    window.localStorage.removeItem(CLAIMS_KEY);
    if (now.was === null) window.localStorage.removeItem(NETWORK_KEY);
    else window.localStorage.setItem(NETWORK_KEY, now.was);
  } catch {
    /* storage blocked: nothing was changed either */
  }
}

/**
 * This device has been on real money: a claim brought it there, or somebody was let in. A practice claim
 * moves the phone to practice money, and the way back asked only whether the account is on the pilot's
 * list. Someone who was sent real dollars is not, and could not see them again.
 */
export function wasOnRealMoney(): boolean {
  try {
    return window.localStorage.getItem(REAL_KEY) === "1";
  } catch {
    return false;
  }
}

/** stellar.expert transaction link on the active network. */
export function explorerTx(hash: string): string {
  return `https://stellar.expert/explorer/${activeNetwork().id}/tx/${hash}`;
}

/** stellar.expert account link on the active network. */
export function explorerAccount(address: string): string {
  return `https://stellar.expert/explorer/${activeNetwork().id}/account/${address}`;
}
