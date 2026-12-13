/**
 * The /safety page's live half: every read the page makes, each on its own clock and each returning
 * a value or the reason it has none, so one slow or broken source never takes another section down
 * with it. Server only: app/(site)/safety/page.tsx and app/(site)/safety/feed.xml/route.ts import it.
 *
 * Sources, all public, none needing a key:
 *   - Stellar RPC (the network's own `rpcUrl` from lib/network.ts): the escrow's instance (the code it
 *     runs, the USDC contract it pins, its storage expiry), the code entries and the escrow's USDC
 *     balance entry (each with its expiry), the contract's own views by read-only simulation
 *     (get_owner, paused, pending_upgrade, limits, pending_limits), the ledger's clock (getHealth) and
 *     its governance events (getEvents);
 *   - Horizon: the owner account's signers and thresholds, and the USDC issuer's flags;
 *   - the sponsor Worker's public /health: the signing key, the halt switch, the watchdog, today's caps;
 *   - GitHub's attestation API, only for code that names its source (SEP-55, LumenDrop 0.4.0 on).
 *
 * The RPC and Horizon are read through lib/failover.ts: a read that gets no answer inside
 * CALL_TIMEOUT_MS, or a 5xx or a 429, is asked once more at the second provider behind that server
 * (lib/network.ts registers the lists), under the same bound. So a section can take up to two bounds
 * while a primary is down, and only says "could not be read" when both providers failed.
 *
 * The pure rules (what each answer may be read as) live in ./parse and ./events, held by
 * lib/safety/safety.selftest.ts.
 */
import {
  Account,
  Asset,
  Contract,
  TimeoutInfinite,
  TransactionBuilder,
  scValToNative,
  xdr,
} from "@stellar/stellar-sdk";
import { unstable_cache } from "next/cache";
import { FailoverTimeoutError, failoverFetch } from "../failover";
import { USDC_ISSUER, mainnetConfig, testnetConfig, type NetworkConfig, type NetworkId } from "../network";
import { scanCanary, type CanaryRead } from "./canary";
import { scanGovernance, type GovernanceScan } from "./events";
import { codeKey, entriesByKey, instanceKey, readBalance, readCode, readInstance, sacBalanceKey, type CodeRead, type FoundEntry, type InstanceRead } from "./ledger";
import {
  ANSWER_MAX_AGE_S,
  HISTORY_MAX_AGE_S,
  answeredAt,
  bundleUrlOf,
  checkAttestation,
  firstAttestation,
  got,
  isAccountId,
  issuerPowers,
  ledgerClock,
  missed,
  ownerRules,
  parseHealth,
  parseLimits,
  parseOwner,
  parsePaused,
  parsePendingLimits,
  parsePendingUpgrade,
  sourceRepo,
  tooOld,
  viewErrorKind,
  type AttestationResult,
  type BalanceView,
  type HealthView,
  type LedgerClock,
  type LimitsView,
  type OwnerRules,
  type PendingLimitsView,
  type PendingUpgradeView,
  type Read,
  type ViewRead,
} from "./parse";

/** A read-only simulation needs a source account, not an existing one: the SDK's impossible one (as lib/lumendrop.ts). */
const NULL_SOURCE = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
/** How long any one request may take before its section says it could not be read. */
const CALL_TIMEOUT_MS = 4_000;
/** GitHub's anonymous API allows 60 requests an hour per address: an attestation is asked about at most once an hour. */
const GITHUB_REVALIDATE_S = 3_600;
/** The public reads the page repeats on every regeneration (Horizon, /health). */
const PAGE_REVALIDATE_S = 60;

export type { CodeRead, InstanceRead } from "./ledger";

export const REPO_URL = "https://github.com/getlumenia/lumenia";

/* ------------------------------------ the networks ------------------------------------ */

export interface SafetyNet {
  id: NetworkId;
  label: "Real money" | "Practice";
  /** The anchor the page and the feed link to. */
  anchor: "real-money" | "practice";
  mainnet: boolean;
  contract: string;
  sponsorUrl: string;
  rpcUrl: string;
  horizonUrl: string;
  passphrase: string;
  /** The config it came from, for the readers that take one (the canary seam). */
  config: NetworkConfig;
}

function toSafetyNet(n: NetworkConfig): SafetyNet {
  return {
    config: n,
    id: n.id,
    label: n.isMainnet ? "Real money" : "Practice",
    anchor: n.isMainnet ? "real-money" : "practice",
    mainnet: n.isMainnet,
    contract: n.contract,
    sponsorUrl: n.sponsorUrl,
    rpcUrl: n.rpcUrl,
    horizonUrl: n.horizonUrl,
    passphrase: n.passphrase,
  };
}

/**
 * Every network this deployment is configured for, read from lib/network.ts exactly as the rest of
 * the app reads it: real money first when its env vars are set (a deployment without them has no
 * real money to describe), then practice, which always is.
 */
export function safetyNetworks(): SafetyNet[] {
  const main = mainnetConfig();
  return [...(main ? [toSafetyNet(main)] : []), toSafetyNet(testnetConfig())];
}

/** stellar.expert for a network. */
export function explorerUrl(net: SafetyNet, path: string): string {
  return `https://stellar.expert/explorer/${net.mainnet ? "public" : "testnet"}/${path}`;
}

/* ------------------------------------ plumbing ------------------------------------ */

/** A failure in words a reader can take, without upstream text that could say anything. */
function reasonOf(e: unknown): string {
  const err = e as { name?: string; message?: string } | null;
  if (e instanceof FailoverTimeoutError || err?.name === "TimeoutError" || err?.name === "AbortError") return `no answer within ${CALL_TIMEOUT_MS / 1000} seconds`;
  const msg = typeof err?.message === "string" ? err.message : "";
  if (/^(the |no |getHealth|getEvents|pending_|limits|get_owner|paused)/.test(msg)) return msg.slice(0, 160);
  return "the request failed";
}

async function rpcCall(url: string, method: string, params?: unknown): Promise<unknown> {
  // POST without a cache option: Next does not keep these in its data cache; the page's own
  // revalidate decides how fresh they are.
  // Through lib/failover.ts: a read that gets no answer from the RPC in CALL_TIMEOUT_MS, or a 5xx or
  // a 429, is asked once more at the second provider behind it, under the same bound.
  const res = await failoverFetch(
    url,
    {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
    },
    { attemptTimeoutMs: CALL_TIMEOUT_MS },
  );
  if (!res.ok) throw new Error(`the RPC answered HTTP ${res.status} to ${method}`);
  const body = (await res.json()) as { result?: unknown; error?: { code?: number } };
  if (body.error) throw new Error(`the RPC refused ${method}${typeof body.error.code === "number" ? ` (code ${body.error.code})` : ""}`);
  return body.result;
}

/**
 * A GET the framework may keep for `revalidate` seconds, and may hand back OLDER than that while it
 * fetches the next one. So every answer carries `at`, when its server made it (its Date header, kept
 * with a stored copy): callers that show state pass it through `tooOld` before believing it.
 */
async function getJson(url: string, revalidate: number, headers?: Record<string, string>): Promise<{ status: number; body: unknown; at: number | null }> {
  // Horizon reads fail over like the RPC's; any other url (the fee service, GitHub) is one bounded fetch.
  const res = await failoverFetch(url, { headers, next: { revalidate } }, { attemptTimeoutMs: CALL_TIMEOUT_MS });
  let body: unknown = null;
  if (res.ok) body = await res.json();
  return { status: res.status, body, at: answeredAt(res.headers.get("date"), Date.now()) };
}

async function ledgerEntries(net: SafetyNet, keys: xdr.LedgerKey[]): Promise<Map<string, FoundEntry>> {
  return entriesByKey(await rpcCall(net.rpcUrl, "getLedgerEntries", { keys: keys.map((k) => k.toXDR("base64")) }));
}

/* ------------------------------------ contract views ------------------------------------ */

async function simulateView(net: SafetyNet, fn: string): Promise<{ native: unknown } | { simError: string }> {
  const tx = new TransactionBuilder(new Account(NULL_SOURCE, "0"), { fee: "100", networkPassphrase: net.passphrase })
    .addOperation(new Contract(net.contract).call(fn))
    .setTimeout(TimeoutInfinite)
    .build();
  const r = (await rpcCall(net.rpcUrl, "simulateTransaction", { transaction: tx.toXDR() })) as {
    error?: unknown;
    results?: Array<{ xdr?: unknown }>;
  } | null;
  if (typeof r?.error === "string") return { simError: r.error };
  const b64 = r?.results?.[0]?.xdr;
  if (typeof b64 !== "string") throw new Error(`the simulation of ${fn} returned no value`);
  return { native: scValToNative(xdr.ScVal.fromXDR(b64, "base64")) };
}

async function readView<T>(net: SafetyNet, fn: string, parse: (native: unknown) => T): Promise<ViewRead<T>> {
  try {
    const r = await simulateView(net, fn);
    if ("simError" in r) return viewErrorKind(r.simError) === "absent" ? { state: "absent" } : { state: "error", reason: `the contract refused ${fn}` };
    return { state: "value", value: parse(r.native) };
  } catch (e) {
    return { state: "error", reason: reasonOf(e) };
  }
}

/** A view every version has (get_owner, paused): "absent" would mean this is not our contract, so it is a failure. */
function required<T>(v: ViewRead<T>, fn: string): Read<T> {
  if (v.state === "value") return got(v.value);
  return missed(v.state === "absent" ? `the contract has no ${fn} view` : v.reason);
}

/* ------------------------------------ what one network's page section is made of ------------------------------------ */

export interface BalanceRead {
  token: string;
  /** Null: the escrow has no balance entry on that token (it never held any, or the entry is archived). */
  balance: BalanceView | null;
  liveUntil: number | null;
}

export interface NetworkSafety {
  net: SafetyNet;
  /** When this section was read (ISO-8601). */
  readAt: string;
  clock: Read<LedgerClock>;
  /** Null value: the network holds no instance for this contract id. */
  instance: Read<InstanceRead | null>;
  /** Null value: the owner role was given up. */
  owner: Read<string | null>;
  /** The owner account's signing rules; null when the owner is not a classic account (a contract, nobody, or unread). */
  ownerRules: Read<OwnerRules> | null;
  paused: Read<boolean>;
  pendingUpgrade: ViewRead<PendingUpgradeView | null>;
  limits: ViewRead<LimitsView | null>;
  pendingLimits: ViewRead<PendingLimitsView | null>;
  /** The running code; null when the instance (and so its hash) could not be read. */
  code: Read<CodeRead> | null;
  /** The proposed code; null when nothing is proposed. */
  pendingCode: Read<CodeRead> | null;
  balance: Read<BalanceRead>;
  issuer: Read<{ account: string; canFreeze: boolean; canClawBack: boolean }>;
  /** Null when the running code names no source repository. */
  attestation: AttestationResult | null;
  pendingAttestation: AttestationResult | null;
  health: Read<HealthView>;
  /** The canary's last run, from the escrow's own events; "off" while the service names no canary accounts. */
  canary: Read<CanaryRead>;
  governance: Read<GovernanceScan>;
}

/** SEP-55, steps 5 to 9, against GitHub (cached an hour): the build record for this exact wasm, if GitHub holds one. */
async function lookupAttestation(code: CodeRead): Promise<AttestationResult | null> {
  const repo = sourceRepo(code.meta);
  if (!repo) return null;
  const headers = { accept: "application/vnd.github+json", "x-github-api-version": "2022-11-28" };
  try {
    const { status, body } = await getJson(`https://api.github.com/repos/${repo.owner}/${repo.repo}/attestations/sha256:${code.wasmHash}`, GITHUB_REVALIDATE_S, headers);
    if (status === 404) return { status: "none" };
    if (status !== 200) return { status: "unreachable", reason: status === 403 || status === 429 ? "GitHub's rate limit" : `GitHub answered HTTP ${status}` };
    const first = firstAttestation(body);
    if ("none" in first) return { status: "none" };
    let attestation: unknown = first.first;
    const bundleUrl = bundleUrlOf(attestation);
    if (bundleUrl) {
      const b = await getJson(bundleUrl, GITHUB_REVALIDATE_S, headers);
      if (b.status !== 200) return { status: "unreachable", reason: `the attestation bundle answered HTTP ${b.status}` };
      attestation = { bundle: b.body };
    }
    return checkAttestation(attestation, code.wasmHash, repo);
  } catch (e) {
    return { status: "unreachable", reason: reasonOf(e) };
  }
}

/**
 * The governance history, shared by the page (every minute) and the feed (every five) through Next's
 * data cache, so the thirteen-odd getEvents calls a full window takes run at most once in five
 * minutes per escrow. A failed scan is not cached: the next request asks again.
 */
const cachedGovernance = unstable_cache(
  // `at` is stamped inside, so a stored scan keeps the time it was made and can never pass as a new one.
  async (rpcUrl: string, contract: string): Promise<{ scan: GovernanceScan; at: number }> => ({
    scan: await scanGovernance((method, params) => rpcCall(rpcUrl, method, params), contract, { maxCalls: 16, deadlineMs: 6_000 }),
    at: Date.now(),
  }),
  ["safety-governance-v2"],
  { revalidate: 300 },
);

export async function readGovernance(net: SafetyNet, readAtMs: number = Date.now()): Promise<Read<GovernanceScan>> {
  try {
    const { scan, at } = await cachedGovernance(net.rpcUrl, net.contract);
    const old = tooOld(readAtMs, at, HISTORY_MAX_AGE_S, "history");
    return old ? missed(old) : got(scan);
  } catch (e) {
    return missed(reasonOf(e));
  }
}

/**
 * The canary's last run (lib/safety/canary.ts), kept five minutes like the history: a day's window is
 * two or three getEvents calls. Keyed by the accounts, so naming new ones reads again at once.
 */
const cachedCanary = unstable_cache(
  async (rpcUrl: string, contract: string, accounts: string): Promise<{ read: CanaryRead; at: number }> => ({
    read: await scanCanary((method, params) => rpcCall(rpcUrl, method, params), contract, accounts.split(",")),
    at: Date.now(),
  }),
  ["safety-canary-v1"],
  { revalidate: 300 },
);

/** Which accounts are the canary's is the service's to say (/health); what they did is the ledger's. */
async function readCanary(net: SafetyNet, health: Read<HealthView>, readAtMs: number): Promise<Read<CanaryRead>> {
  if (!health.ok) return missed("the service's report, which names the canary's accounts, could not be read");
  const accounts = health.value.canary?.accounts ?? [];
  if (accounts.length < 2) return got({ state: "off" });
  try {
    const { read, at } = await cachedCanary(net.rpcUrl, net.contract, [...accounts].sort().join(","));
    const old = tooOld(readAtMs, at, HISTORY_MAX_AGE_S, "canary reading");
    return old ? missed(old) : got(read);
  } catch (e) {
    return missed(reasonOf(e));
  }
}

/** What the feed needs for one network: the two pending proposals and the recent history. */
export async function readProposals(net: SafetyNet): Promise<{
  pendingUpgrade: ViewRead<PendingUpgradeView | null>;
  pendingLimits: ViewRead<PendingLimitsView | null>;
  governance: Read<GovernanceScan>;
}> {
  const [pendingUpgrade, pendingLimits, governance] = await Promise.all([
    readView(net, "pending_upgrade", parsePendingUpgrade),
    readView(net, "pending_limits", parsePendingLimits),
    readGovernance(net),
  ]);
  return { pendingUpgrade, pendingLimits, governance };
}

/** Runs one part of the read; whatever it throws, synchronously or not, becomes that part's reason. */
async function attempt<T>(work: () => Promise<Read<T>>): Promise<Read<T>> {
  try {
    return await work();
  } catch (e) {
    return missed(reasonOf(e));
  }
}

async function readHorizonAccount<T>(net: SafetyNet, account: string, read: (body: unknown) => T | null, what: string, readAtMs: number): Promise<Read<T>> {
  const { status, body, at } = await getJson(`${net.horizonUrl}/accounts/${account}`, PAGE_REVALIDATE_S);
  if (status === 404) return missed("the account is not on the ledger");
  if (status !== 200) return missed(`Horizon answered HTTP ${status}`);
  const old = tooOld(readAtMs, at, ANSWER_MAX_AGE_S, "answer from Horizon");
  if (old) return missed(old);
  const v = read(body);
  return v === null ? missed(`${what} were not readable`) : got(v);
}

/** Everything the page shows for one network. Never throws: each part carries its own failure. */
export async function readNetworkSafety(net: SafetyNet): Promise<NetworkSafety> {
  const readAtMs = Date.now();
  const readAt = new Date(readAtMs).toISOString();
  const issuerAccount = USDC_ISSUER[net.id];

  // Round one: everything that needs nothing else.
  const [instance, clock, owner, paused, pendingUpgrade, limits, pendingLimits, health, issuer, governance] = await Promise.all([
    attempt<InstanceRead | null>(async () => {
      const key = instanceKey(net.contract);
      const e = (await ledgerEntries(net, [key])).get(key.toXDR("base64"));
      return got(e ? readInstance(e) : null);
    }),
    attempt<LedgerClock>(async () => {
      const c = ledgerClock(await rpcCall(net.rpcUrl, "getHealth"));
      return c ? got(c) : missed("getHealth gave no ledger");
    }),
    readView(net, "get_owner", parseOwner).then((v) => required(v, "get_owner")),
    readView(net, "paused", parsePaused).then((v) => required(v, "paused")),
    readView(net, "pending_upgrade", parsePendingUpgrade),
    readView(net, "limits", parseLimits),
    readView(net, "pending_limits", parsePendingLimits),
    attempt<HealthView>(async () => {
      const { status, body, at } = await getJson(`${net.sponsorUrl}/health`, PAGE_REVALIDATE_S);
      if (status !== 200) return missed(`the service answered HTTP ${status}`);
      const old = tooOld(readAtMs, at, ANSWER_MAX_AGE_S, "report");
      if (old) return missed(old);
      const h = parseHealth(body);
      return h ? got(h) : missed("the service's report was not readable");
    }),
    attempt(async () => readHorizonAccount(net, issuerAccount, (b) => {
      const p = issuerPowers(b);
      return p ? { account: issuerAccount, ...p } : null;
    }, "the issuer's flags", readAtMs)),
    readGovernance(net, readAtMs),
  ]);

  // Round two: the code entries and the USDC balance entry (named inside the instance), and the owner's signers.
  const inst = instance.ok ? instance.value : null;
  const pending = pendingUpgrade.state === "value" ? pendingUpgrade.value : null;
  const ownerAddress = owner.ok ? owner.value : null;

  type Entries = { found: Map<string, FoundEntry>; token: string };
  const [entries, ownerRulesRead, canary] = await Promise.all([
    attempt<Entries>(async () => {
      const token = inst?.token ?? new Asset("USDC", issuerAccount).contractId(net.passphrase);
      const keys: xdr.LedgerKey[] = [sacBalanceKey(token, net.contract)];
      if (inst?.wasmHash) keys.push(codeKey(inst.wasmHash));
      if (pending && pending.wasmHash !== inst?.wasmHash) keys.push(codeKey(pending.wasmHash));
      return got({ found: await ledgerEntries(net, keys), token });
    }),
    ownerAddress && isAccountId(ownerAddress)
      ? attempt(async () => readHorizonAccount(net, ownerAddress, ownerRules, "the owner account's signers", readAtMs))
      : Promise.resolve(null),
    readCanary(net, health, readAtMs),
  ]);

  const codeFor = (wasmHash: string): Read<CodeRead> => {
    if (!entries.ok) return missed(entries.reason);
    try {
      return got(readCode(wasmHash, entries.value.found.get(codeKey(wasmHash).toXDR("base64"))));
    } catch {
      return missed("the code entry was not readable");
    }
  };
  const code: Read<CodeRead> | null = inst?.wasmHash ? codeFor(inst.wasmHash) : instance.ok ? null : missed(instance.reason);
  const pendingCode: Read<CodeRead> | null = pending ? codeFor(pending.wasmHash) : null;

  let balance: Read<BalanceRead>;
  if (!entries.ok) balance = missed(entries.reason);
  else {
    const { found, token } = entries.value;
    const b = found.get(sacBalanceKey(token, net.contract).toXDR("base64"));
    if (!b) balance = got({ token, balance: null, liveUntil: null });
    else {
      const view = readBalance(b);
      balance = view ? got({ token, balance: view, liveUntil: b.liveUntil }) : missed("the balance entry was not readable");
    }
  }

  // Round three: the build records, for code that names its source.
  const [attestation, pendingAttestation] = await Promise.all([
    code?.ok ? lookupAttestation(code.value) : Promise.resolve(null),
    pendingCode?.ok ? lookupAttestation(pendingCode.value) : Promise.resolve(null),
  ]);

  return {
    net,
    readAt,
    clock,
    instance,
    owner,
    ownerRules: ownerRulesRead,
    paused,
    pendingUpgrade,
    limits,
    pendingLimits,
    code,
    pendingCode,
    balance,
    issuer,
    attestation,
    pendingAttestation,
    health,
    canary,
    governance,
  };
}
