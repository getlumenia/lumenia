/**
 * THE CANARY (SOW 3 D3 (a)).
 * ============================================================================
 *
 * At least twice a day one cent of USDC is funded behind a v2 link from one builder-owned account
 * and claimed into the other, through the same public sponsor routes a user's browser calls
 * (`POST /v2-deposit`, then `POST /v2-claim`). The time from funding to claim is recorded, and a
 * failure pages. No account is created (both accounts exist, with a USDC trustline, before the
 * first run), the same cent circulates (the next run sends it back the other way), and the two
 * accounts are excluded from every usage number (lib/canary-accounts.ts, `CANARY_ACCOUNTS`).
 *
 * WIRE PARITY WITH THE BROWSER. The transactions and request bodies are built exactly as
 * apps/web/lib/lumendrop.ts builds them in `createV2Link` and `claimV2`: the same `deposit`
 * contract call with the same argument types, the same inner fee (2,000,000 stroops) and time
 * bound (120 s), the default 7-day expiry, the same claim message built on this side and never
 * read from a server (lib/claim-message.ts), the same JSON keys, the same set of undecided deposit
 * statuses and the same rules for settling an undecided answer against the ledger. It is a copy
 * rather than an import because apps/web/lib pulls in browser-only modules; test-canary.ts pins
 * the shapes so a drift is a red test.
 *
 * ONE CHECK THE BROWSER DOES NOT MAKE. After its claim is decided, the canary asks the escrow for
 * its own `claim_message` and compares it with the bytes that were signed. A difference is a page
 * of its own (`claim_message_mismatch`): either the escrow's message changed, and every browser's
 * claim will be refused, or the RPC answered with bytes the escrow never produced.
 *
 * ONE RUN:
 *   1. GET /health: reachable, the expected network, not halted (a halted sponsor is a skip, not a
 *      page: the heartbeat pages for a halt), and naming the escrow the web app deposits into.
 *   2. A link a previous run left in the escrow (the state file's `pending`) is finished first:
 *      claimed into the account it was meant for, or dropped if it never landed or already left.
 *   3. Direction: the account that holds the cent sends it. Both holding one (a top-up) alternates;
 *      neither holding one is the "stuck cent" failure.
 *   4. Deposit 0.01 USDC behind a fresh link key, the link saved to the state file BEFORE the
 *      request leaves (the same rule as the web's onPrepared: a reply can be lost after the sponsor
 *      submitted, and a link nobody kept is money with no way to its key).
 *   5. Claim it into the other account; settle an undecided answer by reading the ledger. Then
 *      compare the signed message with the escrow's own.
 *   6. Horizon must show the cent in the payout account (the web reads balances from Horizon).
 *
 * Every dependency is injected (RPC, fetch, clock, link key, state store) so the whole run is
 * tested offline against a fake sponsor and a fake ledger: src/test-canary.ts.
 */
import {
  Address,
  Contract,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Account,
  type Keypair,
  type Transaction,
} from "@stellar/stellar-sdk";
import { claimMessageBytes } from "./claim-message.js";

export const CANARY_AMOUNT = "0.01";
/** 0.01 USDC in stroops (7 decimals). Also the escrow's MIN_DROP_USDC on both networks. */
export const CANARY_STROOPS = 100_000n;

/* The browser's numbers (apps/web/lib/lumendrop.ts), kept identical on purpose. */
const DEPOSIT_INNER_FEE = "2000000";
const VIEW_FEE = "1000000";
const DEPOSIT_TIMEOUT_S = 120;
const VIEW_TIMEOUT_S = 60;
/** Sponsor answers to /v2-deposit that decide nothing (lumendrop.ts UNDECIDED_DEPOSIT_STATUS). */
export const UNDECIDED_DEPOSIT_STATUS: ReadonlySet<number> = new Set([202, 408, 500, 502, 504, 522, 524]);
const TX_HASH = /^[0-9a-f]{64}$/i;
/** kind 1 = a one-to-one link (TAG_SINGLE in the contract's claim message). */
const KIND_SINGLE = 1;

export type CanaryNetworkId = "testnet" | "mainnet";

export interface CanaryNetwork {
  id: CanaryNetworkId;
  passphrase: string;
  rpcUrl: string;
  horizonUrl: string;
  /** The sponsor the browser calls on this network. */
  sponsorUrl: string;
  /** The escrow the web app deposits into on this network: /health must name the same one. */
  contract: string;
}

export const CANARY_NETWORKS: Record<CanaryNetworkId, CanaryNetwork> = {
  testnet: {
    id: "testnet",
    passphrase: Networks.TESTNET,
    rpcUrl: "https://soroban-testnet.stellar.org",
    horizonUrl: "https://horizon-testnet.stellar.org",
    sponsorUrl: "https://lumenia-sponsor.avakit.workers.dev",
    contract: "CAMCI5VPRLQUL6H4QKLZ6X7ASLVCEYBYWS7N3QG7JVOA25HCY2TN3HP3",
  },
  mainnet: {
    id: "mainnet",
    passphrase: Networks.PUBLIC,
    rpcUrl: "https://mainnet.sorobanrpc.com",
    horizonUrl: "https://horizon.stellar.org",
    sponsorUrl: "https://lumenia-sponsor-mainnet.avakit.workers.dev",
    contract: "CAC5JYQ2XEEVJ54EXC7KCG6MTARO5CSUQ2WNKSOM6FALCCU5UTEIWGR4",
  },
};

export interface CanaryTiming {
  /** The link's expiry, from now: the web's default, 7 days (the reclaim window). */
  expirySeconds: number;
  /** A claim the relayer stopped watching can still land for its 60 s time bound... */
  claimTimeboundMs: number;
  /** ...plus this margin for ledger close and RPC lag (lumendrop.ts CLAIM_SETTLE). */
  claimMarginMs: number;
  /** After the signed deposit's maxTime, an empty escrow means "did not land", plus this margin. */
  depositMarginMs: number;
  /** Polling step for every ledger read. */
  stepMs: number;
  /** How long Horizon may take to show the cent in the payout account. */
  horizonWaitMs: number;
  /** Per sponsor request; the relays watch a transaction for about a minute before answering 202. */
  requestTimeoutMs: number;
}

export const DEFAULT_TIMING: CanaryTiming = {
  expirySeconds: 7 * 24 * 3600,
  claimTimeboundMs: 60_000,
  claimMarginMs: 20_000,
  depositMarginMs: 10_000,
  stepMs: 2_000,
  horizonWaitMs: 60_000,
  requestTimeoutMs: 120_000,
};

/** The RPC calls the canary makes; `rpc.Server` satisfies it, and the test plays a fake ledger behind it. */
export interface CanaryRpc {
  getAccount(address: string): Promise<Account>;
  simulateTransaction(tx: Transaction): Promise<rpc.Api.SimulateTransactionResponse>;
  getTransaction(hash: string): Promise<{ status: string; ledger?: number; createdAt?: number | string }>;
}

/** A link this canary funded and has not yet seen claimed. Holds the link's secret: the state file is 0600. */
export interface PendingLink {
  linkSecret: string;
  linkHex: string;
  from: string;
  to: string;
  contract: string;
  innerHash: string;
  /** The sponsor's hash for the deposit, "" until an answer named one. */
  depositHash: string;
  /** Unix ms after which the signed deposit can no longer be included. */
  retrySafeAfter: number;
  fundStartedAt: number;
}

export interface CanaryState {
  version: 1;
  network: CanaryNetworkId;
  /** The account that sent the last cent, to alternate when both accounts hold one. */
  lastSender?: string;
  lastRunAt?: string;
  pending: PendingLink | null;
}

export interface CanaryDeps {
  rpc: CanaryRpc;
  /** For the sponsor and Horizon. */
  fetch: typeof fetch;
  now(): number;
  sleep(ms: number): Promise<void>;
  /** A fresh link key per run (Keypair.random in production). */
  newLinkKey(): Keypair;
  /** Rebuild a link key from a saved secret (Keypair.fromSecret in production). */
  linkKeyFromSecret(secret: string): Keypair;
  loadState(): Promise<CanaryState | null>;
  saveState(state: CanaryState): Promise<void>;
  /** Human progress lines (the journal). Never handed a secret. */
  progress?(msg: string): void;
}

export interface CanaryConfig {
  network: CanaryNetwork;
  /** Account A's key (holds the cent first). */
  a: Keypair;
  /** Account B's key. */
  b: Keypair;
  timing?: Partial<CanaryTiming>;
}

export type CanaryFailure =
  | "health_unreachable"
  | "wrong_network"
  | "escrow_mismatch"
  | "setup"
  | "stuck"
  | "deposit_refused"
  | "deposit_not_landed"
  | "deposit_uncertain"
  | "claim_refused"
  | "claim_not_landed"
  | "claim_uncertain"
  | "claim_message_mismatch"
  | "balance_not_seen"
  | "pending_expired"
  | "unexpected";

export interface CanaryResult {
  outcome: "ok" | "failed" | "skipped";
  network: CanaryNetworkId;
  /** When the run started (ISO). */
  at: string;
  failure?: CanaryFailure;
  error?: string;
  sponsorVersion?: string | null;
  contract?: string;
  direction?: "A->B" | "B->A";
  from?: string;
  to?: string;
  linkHex?: string;
  depositHash?: string;
  claimHash?: string;
  depositLedger?: number;
  claimLedger?: number;
  /** /v2-deposit request sent to the deposit known landed. */
  depositSeconds?: number;
  /** Claim started (the message signed) to the claim known landed. */
  claimSeconds?: number;
  /** True when the escrow's own claim_message was read after the claim and equals the signed bytes; false when it could not be read. */
  messageChecked?: boolean;
  /** THE number: the funding request sent to the claim known landed. */
  fundToClaimSeconds?: number;
  /** Close time of the claim's ledger minus close time of the deposit's ledger. */
  ledgerSeconds?: number;
  /** A previous run's link, finished before this run's own transfer. */
  recovered?: { linkHex: string; result: "claimed" | "never-landed" | "already-left"; claimHash?: string };
  /** USDC (7 decimals as a string) in A and B after the run, as Horizon showed them. */
  balances?: { a: string; b: string };
}

/* ----------------------------------------------------------------------------------------- */

/** "1.2345678" -> stroops. Throws on anything that is not a non-negative decimal with <= 7 places. */
export function usdcToStroops(amount: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount.trim());
  if (!m) throw new Error(`not a USDC amount: ${amount}`);
  return BigInt(m[1]!) * 10_000_000n + BigInt((m[2] ?? "").padEnd(7, "0"));
}

export function stroopsToUsdc(stroops: bigint): string {
  const neg = stroops < 0n;
  const v = neg ? -stroops : stroops;
  return `${neg ? "-" : ""}${v / 10_000_000n}.${(v % 10_000_000n).toString().padStart(7, "0")}`;
}

/** The sponsor's transaction hash from an answer's body; "" when it names none (lumendrop.ts depositHashOf). */
export function depositHashOf(text: string | null): string {
  if (text === null) return "";
  try {
    const h = (JSON.parse(text) as { hash?: unknown } | null)?.hash;
    return typeof h === "string" && TX_HASH.test(h) ? h.toLowerCase() : "";
  } catch {
    return "";
  }
}

/** Whether a /v2-deposit answer must be settled by reading the escrow (lumendrop.ts depositUndecided). */
export function depositUndecided(status: number, ok: boolean, text: string | null): boolean {
  return text === null || UNDECIDED_DEPOSIT_STATUS.has(status) || (ok && depositHashOf(text) === "");
}

/** A relay's "accepted, undecided" reply, or null (lumendrop.ts readRelayReply). */
export function readRelayReply(status: number, text: string): { hash: string; confirmed: false } | null {
  type RelayBody = { hash?: unknown; confirmed?: unknown; error?: unknown };
  let body: RelayBody | null = null;
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === "object") body = parsed as RelayBody;
  } catch {
    /* not JSON */
  }
  const said = body?.confirmed === false || (typeof body?.error === "string" && /submit unconfirmed/i.test(body.error));
  if (status !== 202 && !(status >= 200 && status < 300 && said)) return null;
  const hash = typeof body?.hash === "string" && TX_HASH.test(body.hash) ? body.hash.toLowerCase() : "";
  return { hash, confirmed: false };
}

/**
 * Who sends this run's cent. The account that holds one sends it; if both do (someone topped one
 * up), the one that did not send last; with no history, the larger balance (A on a tie). Null when
 * neither holds a cent.
 */
export function chooseDirection(
  balA: bigint,
  balB: bigint,
  lastSender: string | undefined,
  a: string,
  b: string,
): "A->B" | "B->A" | null {
  const aHas = balA >= CANARY_STROOPS;
  const bHas = balB >= CANARY_STROOPS;
  if (aHas && !bHas) return "A->B";
  if (bHas && !aHas) return "B->A";
  if (!aHas && !bHas) return null;
  if (lastSender === a) return "B->A";
  if (lastSender === b) return "A->B";
  return balA >= balB ? "A->B" : "B->A";
}

/** The wire bodies, exported so the test can pin them against the browser's. */
export function depositBody(signedXdr: string, sender: string): { xdr: string; senderPublicKey: string } {
  return { xdr: signedXdr, senderPublicKey: sender };
}

export function claimBody(
  linkHex: string,
  payout: string,
  sigHex: string,
  contract: string,
): { method: "claim"; linkHex: string; payout: string; sigHex: string; contract: string } {
  return { method: "claim", linkHex, payout, sigHex, contract };
}

/* ----------------------------------------------------------------------------------------- */

interface HealthView {
  network: string;
  version: string | null;
  halted: boolean;
  haltReason: string | null;
  contract: string;
  usdcCode: string;
  usdcIssuer: string;
}

type Answer = { status: number; ok: boolean; text: string | null };

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const secondsBetween = (from: number, to: number) => Math.round((to - from) / 100) / 10;

export async function runCanary(cfg: CanaryConfig, deps: CanaryDeps): Promise<CanaryResult> {
  const t: CanaryTiming = { ...DEFAULT_TIMING, ...cfg.timing };
  const net = cfg.network;
  const sponsor = net.sponsorUrl.replace(/\/$/, "");
  const A = cfg.a.publicKey();
  const B = cfg.b.publicKey();
  const say = (m: string) => deps.progress?.(m);
  const result: CanaryResult = { outcome: "failed", network: net.id, at: new Date(deps.now()).toISOString() };
  const fail = (failure: CanaryFailure, error: string): CanaryResult => ({ ...result, outcome: "failed", failure, error });

  /* -- the wire ------------------------------------------------------------------------- */

  async function request(method: "GET" | "POST", url: string, body?: unknown): Promise<Answer> {
    const res = await deps.fetch(url, {
      method,
      headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(t.requestTimeoutMs),
    });
    let text: string | null;
    try {
      text = await res.text();
    } catch {
      text = null;
    }
    return { status: res.status, ok: res.ok, text };
  }

  async function readHealth(): Promise<HealthView | string> {
    let a: Answer;
    try {
      a = await request("GET", `${sponsor}/health`);
    } catch (e) {
      return `GET /health did not answer: ${errText(e)}`;
    }
    if (a.status !== 200 || a.text === null) return `GET /health answered ${a.status}`;
    try {
      const h = JSON.parse(a.text) as Record<string, unknown>;
      const halt = (h.halt ?? {}) as { halted?: unknown; reason?: unknown };
      const version = (h.version ?? {}) as { id?: unknown; tag?: unknown };
      return {
        network: String(h.network ?? ""),
        version: typeof version.tag === "string" && version.tag ? version.tag : typeof version.id === "string" ? version.id.slice(0, 8) : null,
        halted: halt.halted === true,
        haltReason: typeof halt.reason === "string" ? halt.reason : null,
        contract: String(h.contract ?? ""),
        usdcCode: String(h.usdcCode ?? ""),
        usdcIssuer: String(h.usdcIssuer ?? ""),
      };
    } catch {
      return "GET /health did not answer JSON";
    }
  }

  /** USDC in stroops, or a sentence saying why it could not be read (missing account, no trustline, Horizon down). */
  async function usdcBalance(account: string, h: HealthView): Promise<bigint | string> {
    let a: Answer;
    try {
      a = await request("GET", `${net.horizonUrl.replace(/\/$/, "")}/accounts/${account}`);
    } catch (e) {
      return `Horizon did not answer for ${account}: ${errText(e)}`;
    }
    if (a.status === 404) return `account ${account} does not exist on ${net.id}`;
    if (a.status !== 200 || a.text === null) return `Horizon answered ${a.status} for ${account}`;
    try {
      const balances = (JSON.parse(a.text) as { balances?: { asset_code?: string; asset_issuer?: string; balance?: string }[] }).balances ?? [];
      const line = balances.find((x) => x.asset_code === h.usdcCode && x.asset_issuer === h.usdcIssuer);
      if (!line?.balance) return `account ${account} has no ${h.usdcCode} trustline to ${h.usdcIssuer}`;
      return usdcToStroops(line.balance);
    } catch (e) {
      return `Horizon's answer for ${account} could not be read: ${errText(e)}`;
    }
  }

  /** get_drop through a read-only simulation: the drop, null for "this escrow holds nothing for this link", "unknown" when it could not be asked. */
  async function readDrop(contract: string, linkHex: string, source: string): Promise<{ claimed: boolean; expiry: number; amount: bigint; sender: string } | null | "unknown"> {
    try {
      const src = await deps.rpc.getAccount(source);
      const tx = new TransactionBuilder(src, { fee: VIEW_FEE, networkPassphrase: net.passphrase })
        .addOperation(new Contract(contract).call("get_drop", xdr.ScVal.scvBytes(Buffer.from(linkHex, "hex"))))
        .setTimeout(VIEW_TIMEOUT_S)
        .build();
      const sim = await deps.rpc.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) return "unknown";
      const val = (sim as rpc.Api.SimulateTransactionSuccessResponse).result?.retval;
      if (!val) return "unknown";
      const drop = scValToNative(val) as { claimed?: boolean; expiry?: bigint | number; amount?: bigint; sender?: string } | null;
      if (drop == null) return null;
      return { claimed: drop.claimed === true, expiry: Number(drop.expiry ?? 0), amount: BigInt(drop.amount ?? 0), sender: String(drop.sender ?? "") };
    } catch {
      return "unknown";
    }
  }

  /** Ledger and close time of a transaction, or null if the RPC cannot say. */
  async function ledgerOf(hash: string): Promise<{ ledger: number; closedAt: number } | null> {
    if (!TX_HASH.test(hash)) return null;
    try {
      const r = await deps.rpc.getTransaction(hash);
      if (r.status !== "SUCCESS" || typeof r.ledger !== "number") return null;
      const closedAt = typeof r.createdAt === "number" ? r.createdAt : Number(r.createdAt);
      return Number.isFinite(closedAt) ? { ledger: r.ledger, closedAt } : null;
    } catch {
      return null;
    }
  }

  async function waitForBalance(account: string, atLeast: bigint, h: HealthView): Promise<bigint | null> {
    const deadline = deps.now() + t.horizonWaitMs;
    for (;;) {
      const bal = await usdcBalance(account, h);
      if (typeof bal === "bigint" && bal >= atLeast) return bal;
      if (deps.now() >= deadline) return null;
      await deps.sleep(t.stepMs);
    }
  }

  /* -- the claim, shared by this run's link and a previous run's ------------------------- */

  const signedMessage = (linkRaw: Buffer, payout: string, contract: string): Buffer =>
    claimMessageBytes({ group: false, passphrase: net.passphrase, contract, linkPublicKey: linkRaw, payout });

  /**
   * The escrow's own `claim_message` for the same link and payout, against the bytes signed here.
   * "unread" decides nothing (the claim's own outcome stands); a difference is a failure of its own.
   */
  async function messageCheck(link: Keypair, payout: string, contract: string): Promise<{ kind: "same" | "unread" } | { kind: "differs"; text: string }> {
    const linkRaw = Buffer.from(link.rawPublicKey());
    try {
      const src = await deps.rpc.getAccount(payout);
      const view = new TransactionBuilder(src, { fee: VIEW_FEE, networkPassphrase: net.passphrase })
        .addOperation(
          new Contract(contract).call(
            "claim_message",
            nativeToScVal(KIND_SINGLE, { type: "u32" }),
            xdr.ScVal.scvBytes(linkRaw),
            Address.fromString(payout).toScVal(),
          ),
        )
        .setTimeout(VIEW_TIMEOUT_S)
        .build();
      const sim = await deps.rpc.simulateTransaction(view);
      if (rpc.Api.isSimulationError(sim)) return { kind: "unread" };
      const theirs = Buffer.from(scValToNative((sim as rpc.Api.SimulateTransactionSuccessResponse).result!.retval) as Uint8Array);
      const ours = signedMessage(linkRaw, payout, contract);
      if (theirs.equals(ours)) return { kind: "same" };
      let at = 0;
      while (at < theirs.length && at < ours.length && theirs[at] === ours[at]) at += 1;
      const from = (b: Buffer) => `${b.subarray(at, at + 12).toString("hex") || "(nothing)"} (${b.length} bytes in all)`;
      return { kind: "differs", text: `escrow ${contract} answers claim_message with other bytes than a browser signs, from byte ${at}: the escrow's ${from(theirs)}, the signed ${from(ours)}` };
    } catch {
      return { kind: "unread" };
    }
  }

  type ClaimOutcome = { hash: string; landedAt: number } | { failure: CanaryFailure; error: string };

  async function claim(link: Keypair, payout: string, contract: string, payoutBefore: bigint | null, h: HealthView): Promise<ClaimOutcome> {
    const linkRaw = Buffer.from(link.rawPublicKey());
    const linkHex = linkRaw.toString("hex");
    // Built here, as the browser builds it: a link key never signs bytes a server returned.
    const sigHex = Buffer.from(link.sign(signedMessage(linkRaw, payout, contract))).toString("hex");

    let answer: Answer | null;
    try {
      answer = await request("POST", `${sponsor}/v2-claim`, claimBody(linkHex, payout, sigHex, contract));
    } catch {
      answer = null; // the request may have arrived: settle by reading
    }
    const acceptedAt = deps.now();
    let hash = "";
    if (answer !== null) {
      const undecided = readRelayReply(answer.status, answer.text ?? "");
      if (!undecided) {
        if (!answer.ok) return { failure: "claim_refused", error: `/v2-claim -> ${answer.status}: ${answer.text ?? "(no readable body)"}` };
        hash = depositHashOf(answer.text);
        if (hash) return { hash, landedAt: acceptedAt };
        // a 2xx naming no transaction is not the sponsor's word: settle it like a 202
      } else {
        hash = undecided.hash;
      }
    }
    say(`claim answer undecided (${answer ? answer.status : "no answer"}); reading the ledger`);
    /* lumendrop.ts settleUnconfirmedClaim: the claim transaction decides; NOT_FOUND is "not yet"
       until its time bound plus a margin has passed; the payout's balance is a second signal (the
       canary's payout account receives nothing else). Never the escrow's `claimed` flag, which any
       exit of the drop sets. */
    const deadline = acceptedAt + t.claimTimeboundMs + t.claimMarginMs;
    for (;;) {
      const at = deps.now();
      let notFound = false;
      if (TX_HASH.test(hash)) {
        try {
          const r = await deps.rpc.getTransaction(hash);
          if (r.status === "SUCCESS") return { hash, landedAt: deps.now() };
          if (r.status === "FAILED") return { failure: "claim_not_landed", error: `the relayed claim ${hash} FAILED on the ledger` };
          notFound = r.status === "NOT_FOUND";
        } catch {
          /* the RPC did not answer: the balance below still can */
        }
      }
      if (payoutBefore !== null) {
        const bal = await usdcBalance(payout, h);
        if (typeof bal === "bigint" && bal >= payoutBefore + CANARY_STROOPS) return { hash, landedAt: deps.now() };
      }
      if (at >= deadline) {
        return notFound
          ? { failure: "claim_not_landed", error: `the relayed claim ${hash} was not on the ledger ${Math.round((t.claimTimeboundMs + t.claimMarginMs) / 1000)} s after the relay accepted it` }
          : { failure: "claim_uncertain", error: `no ledger answer for the claim${hash ? ` ${hash}` : ""} before its time bound passed` };
      }
      await deps.sleep(t.stepMs);
    }
  }

  /* -- the run ----------------------------------------------------------------------------- */

  try {
    const h = await readHealth();
    if (typeof h === "string") return fail("health_unreachable", h);
    result.sponsorVersion = h.version;
    if (h.network !== net.id) return fail("wrong_network", `${sponsor} says it serves ${h.network || "(nothing)"}, not ${net.id}`);
    if (h.halted) {
      return { ...result, outcome: "skipped", error: `the sponsor is halted (${h.haltReason ?? "no reason given"}); nothing was sent. The heartbeat pages for a halt.` };
    }
    if (h.contract !== net.contract) {
      return fail("escrow_mismatch", `the sponsor relays to escrow ${h.contract || "(none)"}, the web app deposits into ${net.contract}`);
    }
    result.contract = net.contract;

    let state: CanaryState = (await deps.loadState()) ?? { version: 1, network: net.id, pending: null };
    if (state.network !== net.id) return fail("setup", `the state file belongs to ${state.network}, not ${net.id}`);

    /* 2. A link a previous run left behind is finished first. */
    if (state.pending) {
      const p = state.pending;
      say(`finishing the link a previous run left: ${p.linkHex}`);
      let drop = await readDrop(p.contract, p.linkHex, p.to);
      while (drop === null && deps.now() < p.retrySafeAfter + t.depositMarginMs) {
        await deps.sleep(t.stepMs); // its deposit can still be included: "no drop yet" is not "never"
        drop = await readDrop(p.contract, p.linkHex, p.to);
      }
      if (drop === "unknown") return fail("deposit_uncertain", `the escrow could not be read for the pending link ${p.linkHex}`);
      if (drop === null) {
        result.recovered = { linkHex: p.linkHex, result: "never-landed" };
      } else if (drop.claimed) {
        result.recovered = { linkHex: p.linkHex, result: "already-left" };
      } else if (drop.expiry * 1000 <= deps.now()) {
        return fail(
          "pending_expired",
          `the pending link ${p.linkHex} expired unclaimed in escrow ${p.contract}; its sender ${p.from} can take it back (the web app's take-back, or the escrow's automatic return on 0.4.0), then clear "pending" in the state file`,
        );
      } else {
        const before = await usdcBalance(p.to, h);
        const c = await claim(deps.linkKeyFromSecret(p.linkSecret), p.to, p.contract, typeof before === "bigint" ? before : null, h);
        if ("failure" in c) return fail(c.failure, `finishing the pending link ${p.linkHex}: ${c.error}`);
        result.recovered = { linkHex: p.linkHex, result: "claimed", claimHash: c.hash || undefined };
        state = { ...state, lastSender: p.from };
      }
      state = { ...state, pending: null };
      await deps.saveState(state);
    }

    /* 3. Who holds the cent. */
    const [balA, balB] = await Promise.all([usdcBalance(A, h), usdcBalance(B, h)]);
    if (typeof balA === "string") return fail("setup", balA);
    if (typeof balB === "string") return fail("setup", balB);
    const direction = chooseDirection(balA, balB, state.lastSender, A, B);
    if (!direction) {
      return fail(
        "stuck",
        `neither canary account holds ${CANARY_AMOUNT} USDC (A ${stroopsToUsdc(balA)}, B ${stroopsToUsdc(balB)}) and no link is pending: the cent is stuck (look for it in escrow ${net.contract})`,
      );
    }
    const sender = direction === "A->B" ? cfg.a : cfg.b;
    const from = sender.publicKey();
    const to = direction === "A->B" ? B : A;
    const payoutBefore = direction === "A->B" ? balB : balA;
    Object.assign(result, { direction, from, to });

    /* 4. Deposit, exactly as createV2Link builds it. */
    const link = deps.newLinkKey();
    const linkRaw = Buffer.from(link.rawPublicKey());
    const linkHex = linkRaw.toString("hex");
    result.linkHex = linkHex;
    const expiry = BigInt(Math.floor(deps.now() / 1000) + t.expirySeconds);
    let prepared: Transaction;
    try {
      const source = await deps.rpc.getAccount(from);
      const tx = new TransactionBuilder(source, { fee: DEPOSIT_INNER_FEE, networkPassphrase: net.passphrase })
        .addOperation(
          new Contract(net.contract).call(
            "deposit",
            Address.fromString(from).toScVal(),
            xdr.ScVal.scvBytes(linkRaw),
            nativeToScVal(CANARY_STROOPS, { type: "i128" }),
            nativeToScVal(expiry, { type: "u64" }),
          ),
        )
        .setTimeout(DEPOSIT_TIMEOUT_S)
        .build();
      const sim = await deps.rpc.simulateTransaction(tx);
      if (rpc.Api.isSimulationError(sim)) return fail("deposit_refused", `deposit simulation failed: ${sim.error}`);
      prepared = rpc.assembleTransaction(tx, sim).build();
      prepared.sign(sender);
    } catch (e) {
      return fail("deposit_refused", `the deposit could not be prepared: ${errText(e)}`);
    }
    const retrySafeAfter = Number(prepared.timeBounds?.maxTime ?? 0) * 1000 || Number.POSITIVE_INFINITY;
    const fundStartedAt = deps.now();
    state = {
      ...state,
      pending: {
        linkSecret: link.secret(),
        linkHex,
        from,
        to,
        contract: net.contract,
        innerHash: prepared.hash().toString("hex"),
        depositHash: "",
        retrySafeAfter,
        fundStartedAt,
      },
    };
    await deps.saveState(state); // BEFORE the request leaves
    say(`${direction}: depositing ${CANARY_AMOUNT} USDC behind link ${linkHex}`);

    let answer: Answer | null;
    try {
      answer = await request("POST", `${sponsor}/v2-deposit`, depositBody(prepared.toXDR(), from));
    } catch {
      answer = null; // a dropped connection says nothing about whether the sponsor submitted
    }
    let depositHash = "";
    if (answer === null || depositUndecided(answer.status, answer.ok, answer.text)) {
      say(`deposit answer undecided (${answer ? answer.status : "no answer"}); reading the escrow`);
      depositHash = answer ? depositHashOf(answer.text) : "";
      let landed = await readDrop(net.contract, linkHex, from);
      while (landed === null || landed === "unknown") {
        if (deps.now() >= retrySafeAfter + t.depositMarginMs) break;
        await deps.sleep(t.stepMs);
        landed = await readDrop(net.contract, linkHex, from);
      }
      if (landed === "unknown") return fail("deposit_uncertain", `/v2-deposit -> ${answer ? answer.status : "no answer"}, and the escrow could not be read; the link stays pending for the next run`);
      if (landed === null) {
        state = { ...state, pending: null };
        await deps.saveState(state);
        return fail("deposit_not_landed", `/v2-deposit -> ${answer ? `${answer.status}: ${answer.text ?? "(no readable body)"}` : "no answer"}; no drop by the time the signed deposit expired, so nothing moved`);
      }
    } else if (!answer.ok) {
      state = { ...state, pending: null };
      await deps.saveState(state);
      const hint = answer.status === 403 && /pilot/i.test(answer.text ?? "") ? " (the mainnet pilot gate: check that both canary accounts are approved and their per-wallet budget is not spent)" : "";
      return fail("deposit_refused", `/v2-deposit -> ${answer.status}: ${answer.text ?? "(no readable body)"}${hint}`);
    } else {
      depositHash = depositHashOf(answer.text);
    }
    const fundedAt = deps.now();
    result.depositHash = depositHash || undefined;
    result.depositSeconds = secondsBetween(fundStartedAt, fundedAt);
    state = { ...state, pending: { ...state.pending!, depositHash } };
    await deps.saveState(state);
    say(`deposit landed${depositHash ? ` (${depositHash})` : ""} in ${result.depositSeconds} s; claiming into ${to}`);

    /* 5. Claim, exactly as claimV2 asks. Then the escrow's own message for the same inputs, read
       after the claim is decided so that the timed path stays the browser's. */
    const claimStartedAt = deps.now();
    const c = await claim(link, to, net.contract, payoutBefore, h);
    const check = await messageCheck(link, to, net.contract);
    if ("failure" in c) {
      if (check.kind === "differs") return fail("claim_message_mismatch", `${check.text}; the claim itself: ${c.error}; the link stays pending for the next run`);
      return fail(c.failure, `${c.error}; the link stays pending for the next run`);
    }
    result.claimHash = c.hash || undefined;
    result.claimSeconds = secondsBetween(claimStartedAt, c.landedAt);
    result.fundToClaimSeconds = secondsBetween(fundStartedAt, c.landedAt);
    state = { version: 1, network: net.id, lastSender: from, lastRunAt: new Date(deps.now()).toISOString(), pending: null };
    await deps.saveState(state);
    if (check.kind === "differs") {
      return fail("claim_message_mismatch", `${check.text}; this claim landed${c.hash ? ` (${c.hash})` : ""}, so the escrow accepted the bytes signed here and the RPC that answered is the one to doubt`);
    }
    result.messageChecked = check.kind === "same";

    /* 6. The recipient's view: Horizon must show the cent. */
    const seen = await waitForBalance(to, payoutBefore + CANARY_STROOPS, h);
    if (seen === null) {
      return fail("balance_not_seen", `the claim landed${c.hash ? ` (${c.hash})` : ""} but Horizon did not show ${CANARY_AMOUNT} USDC more in ${to} within ${Math.round(t.horizonWaitMs / 1000)} s`);
    }
    const [dl, cl] = await Promise.all([
      ledgerOf(depositHash).then((r) => r ?? ledgerOf(state.pending?.innerHash ?? "")),
      ledgerOf(c.hash),
    ]);
    if (dl) result.depositLedger = dl.ledger;
    if (cl) result.claimLedger = cl.ledger;
    if (dl && cl) result.ledgerSeconds = cl.closedAt - dl.closedAt;
    const other = await usdcBalance(from, h);
    const after = { from: typeof other === "bigint" ? stroopsToUsdc(other) : "?", to: stroopsToUsdc(seen) };
    result.balances = direction === "A->B" ? { a: after.from, b: after.to } : { a: after.to, b: after.from };
    return { ...result, outcome: "ok" };
  } catch (e) {
    return fail("unexpected", errText(e));
  }
}

/**
 * The command-line tool's exit code for a run. 3 whenever the page for a failure, or the note that
 * closes one, could not leave, whatever the run itself did: a failure nobody was told about is the
 * case a caller most needs to tell apart, and the heartbeat and the OpenZeppelin liveness check use
 * 3 the same way. Otherwise 1 for a failed run (paged, or deliberately not: --no-page) and 0 for a
 * pass or a skip.
 */
export function canaryExitCode(outcome: CanaryResult["outcome"], pagerFailed: boolean): 0 | 1 | 3 {
  if (pagerFailed) return 3;
  return outcome === "failed" ? 1 : 0;
}

/** One line for the journal and the page: what happened, without a secret. */
export function describeResult(r: CanaryResult): string {
  if (r.outcome === "ok") {
    return `canary ${r.network} OK ${r.direction}: funded to claimed in ${r.fundToClaimSeconds} s (deposit ${r.depositSeconds} s, claim ${r.claimSeconds} s${r.ledgerSeconds !== undefined ? `, ledger ${r.ledgerSeconds} s` : ""}); deposit ${r.depositHash ?? "?"}, claim ${r.claimHash ?? "?"}; the signed claim message ${r.messageChecked ? "equals the escrow's own" : "was not compared (the escrow's could not be read)"}`;
  }
  if (r.outcome === "skipped") return `canary ${r.network} SKIPPED: ${r.error}`;
  return `canary ${r.network} FAILED (${r.failure}): ${r.error}`;
}
