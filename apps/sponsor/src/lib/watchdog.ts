/**
 * WATCHDOG: the tripwire that makes the incident runbook start in minutes instead of days.
 *
 * The Worker is already always-on, so the watchdog runs inside it as a Cron Trigger every fifteen
 * minutes. It is the FIRST watcher. A second one, on another host and another network path
 * (ops/monitor/second-watcher/, with the OpenZeppelin Monitor rules in ops/monitor/), exists so
 * that this one's own death or blindness is noticed; this file does not depend on it.
 *
 * WHAT A RUN CHECKS, in this order (`CHECKS` is the list a full run must complete; 1 and 2 are
 * its one entry `sponsor-account`):
 *
 *   1. **Sponsor balance floor and onboarding runway**: the float is meant to be small and topped
 *      up on a schedule. Under the floor means the top-up stopped or something spends faster than
 *      expected.
 *   2. **Sponsor sourcing value**: the sponsor opens 0-XLM accounts, sponsors their reserves,
 *      relays escrow calls and pays fees and rent, and that short ALLOWLIST (`SPONSOR_ALLOWED_OPS`)
 *      is all it may source. A payment, a merge, a SetOptions, a funded create_account or a call
 *      into any other contract in its history is the signature of a stolen key. It is one of the
 *      two findings that HALT the sponsor on their own. Its CHANNEL accounts (lib/channels.ts) are
 *      held to the same list, `CHANNELS_PER_RUN` of them on each run, after every other check.
 *   3. **Escrow governance events**: pause / unpause / upgrade proposals and cancellations /
 *      ownership transfers / limit changes are rare and human-initiated. An unexpected one means
 *      the owner keys are in other hands. And from the same events THE ESCROW'S BOOKS
 *      (lib/escrow-books.ts): its USDC balance must move by exactly what its events say was paid in
 *      and out, and no link may be paid more than it held. Either is a CRITICAL mail.
 *   4. **The escrow's code**: the wasm hash the instance runs against `LUMENDROP_WASM_HASH` (an
 *      install emits no event of its own here). A confirmed change to anything but the announced
 *      `LUMENDROP_WASM_NEXT` is the other finding that HALTS.
 *   5. **State expiry**: when the instance, the code and the escrow's USDC balance entry archive;
 *      and, from that same balance entry, the ISSUER'S FLAGS on it (a frozen balance stops every
 *      claim, take-back and return; a clawback flag is paged).
 *   6. **Who controls the escrow** (lib/owner-watch.ts): the owner the instance names and, for an
 *      account owner, its signers, weights and thresholds, against `LUMENDROP_OWNER_PIN` or the
 *      store's baseline. A signer added or a threshold lowered emits no contract event, so this
 *      reading is the only signal. Its account entry rides in check 5's request.
 *   7. **The day's fee spend** against the sponsor's fee budget.
 *   8. **The return sweep's backlog** (lib/return-index.ts): links parked after twenty tries, and
 *      links overdue for their automatic return.
 *   9. **The Worker's own key on Base** (lib/cctp-base-mint.ts), where it is set (testnet only): what
 *      it holds, and transfers that left Stellar over an hour ago and that nobody has minted on Base.
 *  10. **The NEAR relayer's balance**, where one is configured (testnet only).
 *
 * Beside those: a protocol tripwire (testnet ahead of mainnet, or a protocol newer than the one
 * verified), and a line when the store or a source could not be read. A check that could not read
 * what it needed is said to be unobserved, never reported as fine; a run that did not complete
 * every check is not stamped as a full run, and the heartbeat reads that stamp.
 *
 * Nothing but checks 2 and 4 halts: every other finding is a page or a CRITICAL mail for a person.
 * The owner cannot move escrowed money and neither can the issuer's freeze be undone by stopping
 * the sponsor, so halting on those would only stop exits that still work.
 *
 * Alerts go to the console (visible in `wrangler tail`) and, when RESEND_API_KEY +
 * ALERT_NOTIFY_TO are set, by email. Without those nothing reaches a human, which from the
 * outside looks exactly like a healthy service — so "alerting is not configured" is itself an
 * alert and a field on the report (see `alertingStatus`). Cursors live in the same Upstash store
 * as the rate limiter. With no cursor (a first run, no store, or a key the store lost) the
 * forbidden-operation scan reads the account's NEWEST operations, not its oldest, and a forbidden
 * operation older than a day pages without halting; with a cursor it walks forward from it.
 *
 * Only the Worker's scheduled run changes anything: it calls `runWatchdog(config, account,
 * { autoHalt: true, heartbeat: true })`. Without those flags a run reads and reports and writes
 * nothing (no halt, no stamp, no cursor, no baseline, no cooldown, no email), so a smoke test or an
 * operator's script started from a shell that holds the production store's variables can neither
 * stop a live sponsor nor move its scan past an operation the Worker has not seen yet.
 */
import { Address, Keypair, scValToNative, xdr } from "@stellar/stellar-sdk";
import { formatEther } from "viem";
import type { SponsorConfig, StellarNetwork } from "./config.js";
import { PROTOCOL_HEADS_UP_HOLD_MS, protocolAlerts, readProtocols } from "./protocol-tripwire.js";
import { kvConfigFromEnv } from "./rate-limit.js";
import { feeBudgetFromEnv, readSponsorFeeDay, stroopsToXlm } from "./caps.js";
import { OWED_READ_MAX, baseMintConfigFromEnv, baseMintKeys, minterAddress, readMinter, type MinterReading } from "./cctp-base-mint.js";
import { CCTP_FORWARDERS } from "./cctp-relay.js";
import { ownerMailKey, parseOwnerMail, recordOwnerMail, type OwnerMailOutcome } from "./mail-budget.js";
import { haltKey, haltReasonKey, setHalt, storeHaltIsSet } from "./kill-switch.js";
import { formatNear, minNearYocto, nearConfigFromEnv } from "./near-relay.js";
import { storeFetch } from "./store-fetch.js";
import { subrequestsLeft } from "./subrequests.js";
import { failoverFetch } from "./failover.js";
import { SWEEP_STOPPED_UNSUPPORTED, parkedKey, returnBacklog } from "./return-index.js";
import {
  keepBooks,
  keepLinks,
  linkOf,
  moneyMoved,
  parseBooks,
  writeBooks,
  type BalanceReading,
  type Books,
  type BooksRun,
  type Movement,
} from "./escrow-books.js";
import {
  accountLedgerKey,
  controlChanges,
  describeActing,
  describeControl,
  isAccountEntry,
  isAccountOwner,
  observeOwner,
  ownerOfInstance,
  parseControl,
  type OwnerControl,
} from "./owner-watch.js";

/**
 * What the sponsor legitimately SOURCES. Every other operation it sources is the signature of a
 * stolen key and trips the auto-halt.
 *
 * Until 2026-11-10 this was a DENYLIST of nine operation types, and a denylist is a list of the
 * thefts somebody thought of: a sponsor-sourced `create_account` with a positive starting balance,
 * an `invoke_host_function` moving XLM or USDC through a Stellar Asset Contract, a `change_trust`
 * or a `liquidity_pool_deposit` never paged, and with the hot key signing on both Workers this scan
 * is the only theft detection there is. The allowlist is derived from the code that builds
 * sponsor-sourced operations (lib/create-account.ts, lib/soroban-relay.ts, lib/cctp-relay.ts, and
 * anti-drain.ts `SPONSOR_SOURCEABLE_OPS` for the client-built shapes) and was checked against every
 * sponsor-sourced operation Horizon lists for both accounts on 2026-11-10: mainnet GBLBAK...YZZ2
 * sourced 85 begin_sponsoring_future_reserves, 78 create_account (every one at 0 XLM) and 5
 * invoke_host_function (all `claim`/`claim_share` on the escrow); testnet GDQFGI...XDLL sourced
 * 984, 925 (every one at 0 XLM) and 19 (all `claim`, on the current and the three legacy escrows);
 * nothing else, ever. So the halt cannot fire on anything the sponsor has actually done.
 *
 *   - begin_sponsoring_future_reserves and end_sponsoring_future_reserves: the sandwich around every
 *     onboarding. The sponsor sources `begin`; `end` is recipient-sourced today and moves nothing
 *     whoever sources it, so it is allowed rather than made an outage;
 *   - create_account, ONLY with a starting balance of exactly 0: the sponsored 0-XLM account
 *     (anti-drain.ts `maxStartingBalance` defaults to "0" and nothing overrides it). Any other
 *     balance is XLM leaving the sponsor;
 *   - invoke_host_function, ONLY an InvokeContract of the escrow, a superseded escrow or the CCTP
 *     forwarder, and ONLY when no balance change names the sponsor as the payer: the relayed v2
 *     claims, LumenDrop 0.4.0's returns of expired links (lib/v2-return.ts, the escrow paying the
 *     stored sender) and the CCTP mint, each when no channel was free. A call into any other
 *     contract, the XLM or USDC Stellar Asset Contract above all, is value leaving the sponsor;
 *   - extend_footprint_ttl and restore_footprint: rent. The state-expiry runbook lets any funded
 *     key pay it, the sponsor hot key included, and both move nothing.
 *
 * A CHANNEL account sources a subset: the relayed contract calls and the keeper's rent. The
 * onboarding sandwich it lends its sequence to names the sponsor and the recipient as the sources.
 *
 * `set_options` stays out on purpose, as before: it is how a stolen key adds a signer or drops a
 * threshold BEFORE the operation that moves value, and catching the preparation is the only chance
 * to catch it in time; the KMS cutover's and every rotation's SetOptions trip this by design
 * (ops/RUNBOOK_SPONSOR_KEY.md section 4).
 */
export const SPONSOR_ALLOWED_OPS = new Set([
  "begin_sponsoring_future_reserves",
  "end_sponsoring_future_reserves",
  "create_account",
  "invoke_host_function",
  "extend_footprint_ttl",
  "restore_footprint",
]);

/** Horizon's `function` of an invoke_host_function that calls a contract (not an upload or a create). */
const INVOKE_CONTRACT = "HostFunctionTypeHostFunctionTypeInvokeContract";

/** The contracts the sponsor may invoke: the escrow, its superseded ids (exit only) and the CCTP forwarder. */
function allowedContracts(config: SponsorConfig): Set<string> {
  return new Set([
    ...(config.lumendropContract ? [config.lumendropContract] : []),
    ...config.lumendropLegacyContracts,
    ...CCTP_FORWARDERS,
  ]);
}

/** The contract an invoke_host_function record calls (its first parameter, an Address); null when unreadable. */
function invokedContract(op: Record<string, unknown>): string | null {
  const params = op.parameters;
  if (!Array.isArray(params) || params.length === 0) return null;
  const first = params[0] as { value?: unknown } | null;
  if (typeof first?.value !== "string") return null;
  try {
    return Address.fromScVal(xdr.ScVal.fromXDR(first.value, "base64")).toString();
  } catch {
    return null;
  }
}

/**
 * Why a sponsor-sourced Horizon operation record is forbidden, as a phrase for the page, or null
 * when it is one of the allowed shapes. Strict: a shape that cannot be read (a create_account
 * without a starting balance, an invocation whose contract does not decode) is forbidden, because
 * a theft signal is never downgraded on a missing field. Exported so the offline suite can prove
 * every allowed shape quiet and every other one loud.
 */
export function forbiddenSponsorOp(op: Record<string, unknown>, config: SponsorConfig, sponsorPublicKey: string): string | null {
  const type = String(op.type ?? "");
  if (!SPONSOR_ALLOWED_OPS.has(type)) return `a ${type || "(typeless operation)"}: the sponsor never sources one`;
  if (type === "create_account") {
    const raw = typeof op.starting_balance === "string" ? op.starting_balance : "";
    const balance = Number.parseFloat(raw);
    if (!Number.isFinite(balance) || balance !== 0) {
      return `a create_account with a starting balance of ${raw || "(unreadable)"} XLM: the sponsor funds accounts with exactly 0 XLM`;
    }
    return null;
  }
  if (type === "invoke_host_function") {
    const fn = String(op.function ?? "");
    if (fn !== INVOKE_CONTRACT) {
      return `an invoke_host_function of kind ${fn || "(unreadable)"}: the sponsor only calls contracts, it never uploads or creates one`;
    }
    const contract = invokedContract(op);
    if (!contract || !allowedContracts(config).has(contract)) {
      return `an invoke_host_function on ${contract ?? "an unreadable contract"}: the sponsor only calls the escrow, a superseded escrow or the CCTP forwarder`;
    }
    const changes = Array.isArray(op.asset_balance_changes)
      ? (op.asset_balance_changes as Array<{ from?: unknown; to?: unknown; amount?: unknown; asset_code?: unknown; asset_type?: unknown }>)
      : [];
    const paid = changes.find((c) => c.from === sponsorPublicKey);
    if (paid) {
      const asset = typeof paid.asset_code === "string" ? paid.asset_code : paid.asset_type === "native" ? "XLM" : "an asset";
      return `an invoke_host_function on ${contract} that moved ${String(paid.amount ?? "?")} ${asset} out of the sponsor to ${String(paid.to ?? "?")}: the sponsor's own balance never pays a contract call`;
    }
    return null;
  }
  return null;
}

/** An owner has scheduled new bytecode: a governance event that pages at the highest severity. */
export const UPGRADE_PROPOSED_EVENT = "upgrade_proposed";
/**
 * An owner has scheduled looser escrow limits (LumenDrop 0.4.0): the other governance event that pages
 * at the highest severity. Lowering a limit is instant and needs no proposal; only a raise waits seven
 * days, so a proposal is the one window in which a stolen owner key can still be stopped.
 */
export const LIMITS_PROPOSED_EVENT = "limits_proposed";

/**
 * Escrow event names that are always worth a page: the DECODED first topics of the events the
 * OpenZeppelin modules the contract uses actually emit, read from the vendored crates
 * (stellar-access 0.7.2 `ownable`, stellar-contract-utils 0.7.2 `pausable`; a `#[contractevent]`
 * without `topics` is named after its struct in snake case), plus the three the timelock being
 * added to contracts/lumen-drop emits. Until 2026-11-10 this set named ownership_transfer_started,
 * owner_set, role_granted and role_revoked, none of which exists in those crates, so the START of an
 * ownership transfer went unpaged. OZ's `upgrade` itself emits nothing (it calls
 * `update_current_contract_wasm`), which is why an upgrade is also detected by watching the
 * deployed wasm hash, `checkWasmHash`; once the timelock lands, `upgraded` names it and the hash
 * check confirms it.
 */
const GOVERNANCE_EVENTS = new Set([
  "paused", // Paused {}
  "unpaused", // Unpaused {}
  "ownership_transfer", // OwnershipTransfer { old_owner, new_owner, live_until_ledger }: the transfer STARTED
  "ownership_transfer_completed", // OwnershipTransferCompleted { new_owner }
  "ownership_renounced", // OwnershipRenounced { old_owner }
  UPGRADE_PROPOSED_EVENT, // the timelock: new bytecode scheduled, installable after the 7-day delay
  "upgrade_cancelled", // the timelock: the pending bytecode was withdrawn
  "upgraded", // the timelock: the pending bytecode was installed
  // LumenDrop 0.4.0's limits, each with the data map {per_link: i128, total: i128} (+ not_before on a proposal):
  "limits_lowered", // tightened (or first set) at once: a stolen key could still use it to stop new links
  LIMITS_PROPOSED_EVENT, // a raise scheduled, appliable after the 7-day delay
  "limits_cancelled", // the pending raise was withdrawn
  "limits_applied", // the pending raise is in force
]);

/** USDC's seven decimals, from a decoded i128 field; null when the field is not an integer. */
export function usdcOf(raw: unknown): string | null {
  const n = typeof raw === "bigint" ? raw : typeof raw === "number" && Number.isInteger(raw) ? BigInt(raw) : null;
  if (n === null) return null;
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const whole = abs / 10_000_000n;
  const frac = (abs % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${whole}${frac ? `.${frac}` : ""} USDC`;
}

/** Decode a base64 XDR topic into its native value (topics are ScVals, never plain strings). */
function decodeTopic(t: string): string {
  try {
    const v = scValToNative(xdr.ScVal.fromXDR(t, "base64"));
    return typeof v === "string" ? v : String(v);
  } catch {
    return "";
  }
}

/** A base64 ScVal decoded to its native value; `undefined` when it does not decode (a void decodes to null). */
function nativeOf(b64: string): unknown {
  try {
    return scValToNative(xdr.ScVal.fromXDR(b64, "base64"));
  } catch {
    return undefined;
  }
}

/** A decoded ScVal as a reader can use it: bytes as hex, integers as digits, addresses as strings, maps as JSON. */
function describeNative(v: unknown): string {
  if (v === undefined) return "(undecoded)";
  if (v === null) return "(void)";
  if (v instanceof Uint8Array) return Buffer.from(v).toString("hex");
  if (typeof v === "bigint") return v.toString();
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  try {
    return JSON.stringify(v, (_k, x: unknown) => (typeof x === "bigint" ? x.toString() : x instanceof Uint8Array ? Buffer.from(x).toString("hex") : x));
  } catch {
    return "(undecoded)";
  }
}

function describeScVal(b64: string): string {
  return describeNative(nativeOf(b64));
}

/**
 * The timelock's `not_before` out of an upgrade_proposed event's data (a map `{not_before: u64}`,
 * ledger seconds), as digits and as a date; null when the data carries no readable one.
 */
function notBeforeOf(data: unknown): { seconds: string; iso: string } | null {
  if (!data || typeof data !== "object") return null;
  const raw = (data as { not_before?: unknown }).not_before;
  const n = typeof raw === "bigint" ? raw : typeof raw === "number" && Number.isFinite(raw) ? BigInt(Math.trunc(raw)) : null;
  if (n === null || n < 0n || n > 253_402_300_799n) return null; // past year 9999: not a timestamp
  return { seconds: n.toString(), iso: new Date(Number(n) * 1000).toISOString() };
}

export interface Alert {
  /**
   * `critical` is a page that is mailed first with a CRITICAL subject; `page` is mailed; `info` is
   * logged only. Critical is for what needs a person NOW: the two findings that halt the sponsor and
   * the halt itself (or its failure), a scheduled upgrade or looser limits, a change of who controls
   * the escrow, and a frozen balance. Severity decides the subject and the order, never whether the
   * sponsor halts (`isAutoHaltTripwire` does that, by title).
   */
  severity: "critical" | "page" | "info";
  title: string;
  detail: string;
  /**
   * The event this alert is about, for an alert raised ONCE per event rather than on every run while
   * a condition lasts: a governance event (the RPC's event id) or a forbidden sponsor operation (the
   * Horizon operation id). The cooldown counts such an alert by its title AND this key, so a second,
   * different event inside the cooldown is mailed too, while the same event read twice (a full
   * getEvents page re-reads its last ledger) is mailed once. Left out, the title alone counts, which
   * is right for a condition such as a low float that is raised again on every run until it clears.
   */
  key?: string;
  /**
   * For an alert with a `key`: how long the same key stays quiet once mailed, when that is not the
   * default cooldown. A state that can last for good and that nobody can clear on the spot (a link
   * whose sender cannot be paid) is mailed when it changes and then once in this long, not four
   * times a day for ever.
   */
  holdMs?: number;
}

/** Whether a page can actually leave the Worker, and what is missing if it cannot. */
export interface AlertingStatus {
  configured: boolean;
  missing: string[];
}

export interface WatchdogReport {
  checked: string[];
  alerts: Alert[];
  alerting: AlertingStatus;
  /** True when this run wrote the halt key (a key-compromise tripwire fired and autoHalt was on). */
  autoHalted: boolean;
  /** The heartbeat stamp this run wrote (ISO-8601 UTC), or null when it wrote none (heartbeat off, or no store). */
  lastRun: string | null;
  /** The same stamp, also written as `watchdog:<net>:lastfull` when every check completed; else null. */
  lastFullRun: string | null;
}

/**
 * What a caller lets one run change. Both flags default to false, so the default run is
 * read-only; `worker.scheduled` passes both and is the only caller that should.
 */
export interface WatchdogOptions {
  /** Write the halt key when a key-compromise tripwire fires. */
  autoHalt?: boolean;
  /**
   * This run is the Worker's scheduled watchdog: it writes the heartbeat stamps, keeps the scan
   * cursors and the wasm baseline in the store, and emails pages under the cooldown.
   */
  heartbeat?: boolean;
  /** The run's clock, ms since the epoch (tests pin it). */
  now?: number;
  /** The pause before the read that confirms a wasm mismatch; tests shorten it. */
  confirmDelayMs?: number;
}

/**
 * The two alert titles that mean "the SPONSOR KEY, or the escrow's UPGRADE key, is in somebody
 * else's hands". They are the only two conditions the watchdog answers by halting the sponsor on
 * its own (SOW 2, D3 item f): a halt also blocks the EXIT routes (/v2-claim, /feebump, /sweep,
 * /v2-reclaim), so a float that ran low, a capacity floor, a state-expiry warning, a governance
 * event somebody may well have meant, or a check that merely failed to run must page a person and
 * never lock recipients away from money already escrowed for them. The constants are shared by
 * the check that raises the alert and the auto-halt that reads it, so the two cannot drift apart.
 */
export const TRIPWIRE_FORBIDDEN_OP = "Sponsor SOURCED a forbidden operation";
export const TRIPWIRE_WASM_CHANGED = "Escrow WASM CHANGED - the contract was upgraded";
/** The running wasm is the one LUMENDROP_WASM_NEXT announced: an install we planned, paged once, never halted. */
export const WASM_INSTALLED_AS_ANNOUNCED = "Escrow runs the announced new code: re-pin the Worker";
export const AUTO_HALT_TITLE = "Sponsor AUTO-HALTED by the watchdog";

/* The pages around the two tripwires that must NOT halt. Each has its own title, so it can never be
 * mistaken for a tripwire by `isAutoHaltTripwire` and never shares a cooldown with one. */
/** The tripwire fired and the halt could not be written: the sponsor is still running. */
export const AUTO_HALT_FAILED_TITLE = "Sponsor auto-halt FAILED - halt by hand";
/** A tripwire fired on a run that was not allowed to halt (no autoHalt): reported, never written. */
export const AUTO_HALT_SKIPPED_TITLE = "Auto-halt not attempted (read-only run)";
/** A forbidden operation older than a day: history, such as a planned SetOptions, found after a lost cursor. */
export const FORBIDDEN_OP_OLD_TITLE = "Sponsor sourced a forbidden operation over a day ago";
/** The forbidden-operation scan could not reach the newest operation within one run. */
export const OPS_SCAN_BEHIND_TITLE = "Watchdog forbidden-operation scan is behind";
/** The governance scan could not reach the newest ledger within one run. */
export const EVENTS_SCAN_BEHIND_TITLE = "Watchdog governance scan is behind";
/** Ledgers passed unread and the RPC keeps their events no longer: what the escrow did in them was never paged. */
export const EVENTS_MISSED_TITLE = "Escrow events the watchdog can no longer read";
/** One read showed a wasm mismatch and the confirming read did not. */
export const WASM_UNCONFIRMED_TITLE = "Escrow WASM mismatch not confirmed - no auto-halt";

/** Which alerts halt on their own. Exported so the offline suite proves the scope stays this narrow. */
export function isAutoHaltTripwire(title: string): boolean {
  return title === TRIPWIRE_FORBIDDEN_OP || title === TRIPWIRE_WASM_CHANGED;
}

/**
 * Horizon page size of the forbidden-operation scan, and how many pages one run may read before
 * it says it is behind. Ten reads keep a whole worst-case run near forty subrequests, under the 50
 * a Worker on the free plan may make per invocation (developers.cloudflare.com/workers/platform/limits).
 */
export const OPS_PAGE_SIZE = 100;
export const OPS_MAX_PAGES = 10;

/**
 * How many of the sponsor's channel accounts one run reads. Each costs a Horizon request and about
 * 0.1 ms of CPU to derive its address, so the pool takes turns, set by the clock: ten a run goes
 * round the testnet pool of forty in four runs, an hour, and reads a pool of ten on every run.
 */
export const CHANNELS_PER_RUN = 10;

/** The watchdog's cron interval (wrangler.toml `crons`), which the channel turns are counted in. */
export const RUN_INTERVAL_MS = 15 * 60_000;

/** Ledger close time the day counts assume. Stellar targets 5s; the alert says which it used. */
const SECONDS_PER_LEDGER = 5;

/**
 * Subrequests the channel scan leaves for what follows it: the halt, the cursors with the blind
 * ledger, the list of live pages, the mail with its outcome and the two stamps take two each, and so
 * does the cooldown of every page (a read and a write), the one the scan may add included.
 */
function channelScanReserve(alerts: Alert[]): number {
  return 12 + 2 * alerts.filter((a) => a.severity !== "info").length;
}

/** A forbidden operation older than this pages without halting (the watchdog never saw it happen). */
export const FORBIDDEN_OP_HALT_WINDOW_MS = 24 * 60 * 60 * 1000;

/** The pause between the read that finds a wasm mismatch and the read that must confirm it. */
export const WASM_CONFIRM_DELAY_MS = 2_000;

/** getEvents page size of the governance scan. */
export const EVENTS_PAGE_SIZE = 200;

/**
 * How many getEvents calls one run of the governance scan may make. One call looks through at most
 * 10,000 ledgers, about fourteen hours (measured on both networks on 2026-12-14: a start 17,280
 * ledgers back stopped 7,281 short of the newest), so a run on time needs one. After an outage three
 * of them read about 41 hours a run, and the seven days the public RPC keeps in five runs.
 */
export const EVENTS_MAX_CALLS = 3;

/** A day of ledgers at five seconds each: a scan further behind than this first asks what the RPC still keeps. */
const DAY_LEDGERS = 86_400 / SECONDS_PER_LEDGER;

/** The RPC's window moves on while the scan asks: start this many ledgers (a minute) inside its oldest one. */
const EVENTS_WINDOW_MARGIN = 12;

/**
 * Ledgers between two runs. A read that ends this close to the newest ledger is on time: the node that
 * answered was a little behind the one that named the newest, and the next run reads the rest.
 */
const ON_TIME_LEDGERS = RUN_INTERVAL_MS / 1000 / SECONDS_PER_LEDGER;

/**
 * Subrequests the governance scan leaves, beyond `channelScanReserve`, for what follows it: the books'
 * second reading, the instance's confirming read, the code, the owner's baseline, the fee meter, the
 * return index, the Base minter's two (its store read and its Base request), the NEAR relayer and the
 * two protocol reads. (The instance and the balance with the owner's account are read before the scan.
 * A Base endpoint that turns the Worker away costs one or two requests more, out of the channel scan's
 * share: that scan runs last and takes what is left.)
 */
const GOVERNANCE_SCAN_RESERVE = 11;

/**
 * Every check a run makes; `watchdog:<net>:lastfull` is written only when all of them completed.
 * `base-minter` and `near-relayer` complete trivially on a Worker whose environment names neither key
 * (mainnet), and `channel-accounts` on one without a channel pool.
 */
const CHECKS = ["sponsor-account", "escrow-governance", "escrow-wasm", "escrow-ttl", "escrow-owner", "fee-budget", "returns", "base-minter", "near-relayer", "channel-accounts"] as const;

function networkOf(config: SponsorConfig): StellarNetwork {
  return config.networkPassphrase.includes("Public") ? "mainnet" : "testnet";
}

/** The heartbeat key: `watchdog:<network>:lastrun`, an ISO-8601 UTC stamp written at the end of every scheduled run. */
export function lastRunKey(network: StellarNetwork): string {
  return `watchdog:${network}:lastrun`;
}

/**
 * `watchdog:<network>:lastfull`: the same stamp, written only by a run in which every check
 * completed. A cron that fires while a check fails on every run (Horizon throttling the Worker, an
 * RPC that is down) keeps `lastrun` fresh and lets this one go stale, which is what the dead-man
 * workflow reads to tell "the watchdog runs" from "the watchdog sees".
 */
export function lastFullRunKey(network: StellarNetwork): string {
  return `watchdog:${network}:lastfull`;
}

/** The stamp of the last completed run, or null when there is none (or no store). */
export async function watchdogLastRun(network: StellarNetwork): Promise<string | null> {
  return kvGet(lastRunKey(network));
}

/**
 * What /health reads of this file's keys, in one round trip: both heartbeat stamps and what became of
 * the last mail to the owner. Each is null when absent, and all are with no store or no answer.
 */
export async function watchdogStamps(
  network: StellarNetwork,
): Promise<{ lastRun: string | null; lastFullRun: string | null; lastOwnerMail: OwnerMailOutcome | null }> {
  const read = await kvReadMany([lastRunKey(network), lastFullRunKey(network), ownerMailKey(network)]);
  const [lastRun = null, lastFullRun = null, mail = null] = read.ok ? read.values : [];
  return { lastRun, lastFullRun, lastOwnerMail: parseOwnerMail(mail) };
}

/**
 * Seconds since a stamp, or null for no stamp / an unreadable one. NEGATIVE for a stamp from the
 * future: clamping that to 0 made a skewed clock or a stamp the watchdog never wrote read as a run
 * that had just happened. Pure, so the heartbeat workflow's rule is testable.
 */
export function watchdogAge(lastRunIso: string | null, now = Date.now()): number | null {
  if (!lastRunIso) return null;
  const t = Date.parse(lastRunIso);
  if (!Number.isFinite(t)) return null;
  return Math.round((now - t) / 1000);
}

/* ------------------------------- cursor storage ------------------------------- */

/**
 * A store read that tells ABSENT from UNREADABLE. `value: null` means the store answered and the key
 * is not there, or there is no store at all (where nothing is ever kept, so every run is a cold
 * start by design). `ok: false` means the store could not answer: a cursor read that way must not be
 * taken for a missing one, or a single store error restarts a scan from scratch and jumps over
 * everything since the cursor (the ops scan from the newest page, the governance scan from its
 * cold-start window) and then writes the jump down as the new cursor.
 */
type KvRead = { ok: true; value: string | null } | { ok: false; error: string };

async function kvRead(key: string): Promise<KvRead> {
  const kv = kvConfigFromEnv();
  if (!kv) return { ok: true, value: null };
  try {
    const res = await storeFetch(`${kv.url}/get/${key}`, { headers: { authorization: `Bearer ${kv.token}` } });
    if (!res.ok) return { ok: false, error: `the store answered ${res.status}` };
    const body = (await res.json()) as { result?: unknown; error?: string };
    if (body.error) return { ok: false, error: body.error };
    return { ok: true, value: typeof body.result === "string" ? body.result : null };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** `kvRead` for several keys in one request; unreadable as a whole when any of them is. */
async function kvReadMany(keys: string[]): Promise<{ ok: true; values: (string | null)[] } | { ok: false; error: string }> {
  const kv = kvConfigFromEnv();
  if (!kv) return { ok: true, values: keys.map(() => null) };
  try {
    const res = await storeFetch(`${kv.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
      body: JSON.stringify(keys.map((key) => ["GET", key])),
    });
    if (!res.ok) return { ok: false, error: `the store answered ${res.status}` };
    const replies = (await res.json()) as Array<{ result?: unknown; error?: string }>;
    const bad = keys.findIndex((_, i) => !replies[i] || replies[i]!.error);
    if (bad >= 0) return { ok: false, error: replies[bad]?.error ?? "the store left a read unanswered" };
    return { ok: true, values: keys.map((_, i) => (typeof replies[i]!.result === "string" ? (replies[i]!.result as string) : null)) };
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
}

/** For reads where unreadable and absent may be treated alike (a stamp, a cooldown): null for both. */
async function kvGet(key: string): Promise<string | null> {
  const read = await kvRead(key);
  return read.ok ? read.value : null;
}

/** True when the store accepted the write; false with no store or on any failure (never throws). */
async function kvSet(key: string, value: string): Promise<boolean> {
  const kv = kvConfigFromEnv();
  if (!kv) return false;
  try {
    const res = await storeFetch(`${kv.url}/set/${key}/${encodeURIComponent(value)}`, {
      headers: { authorization: `Bearer ${kv.token}` },
    });
    return res.ok;
  } catch {
    /* a cursor we fail to persist just means the next run re-scans: never fatal */
    return false;
  }
}

/**
 * A SET the store forgets on its own after `seconds`: the mailed stamp of a one-shot event page, which
 * matters only for the cooldown and would otherwise leave one dead key behind per event. Never fatal.
 */
async function kvSetExpiring(key: string, value: string, seconds: number): Promise<boolean> {
  const kv = kvConfigFromEnv();
  if (!kv) return false;
  try {
    const res = await storeFetch(`${kv.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
      body: JSON.stringify([["SET", key, value, "EX", String(Math.max(1, Math.ceil(seconds)))]]),
    });
    if (!res.ok) return false;
    const [set] = (await res.json()) as Array<{ result?: unknown; error?: string }>;
    return set?.result === "OK";
  } catch {
    return false;
  }
}

/**
 * A SET whose value travels in the request body, for a value that holds a "/" (the owner line's
 * `thresholds=2/2/2`): `kvSet` puts the value in the URL path, and a "/" there, percent-encoded or
 * not, is one more path segment to a server that decodes before it splits. True only when the store
 * answered OK. Never throws.
 */
async function kvSetBody(key: string, value: string): Promise<boolean> {
  return kvSetMany([[key, value]]);
}

/** `kvSetBody` for several keys in one request, each for good or for `seconds`; true only when the store answered OK to every one. */
async function kvSetMany(pairs: Array<[key: string, value: string, seconds?: number]>): Promise<boolean> {
  const kv = kvConfigFromEnv();
  if (!kv) return false;
  try {
    const res = await storeFetch(`${kv.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${kv.token}`, "content-type": "application/json" },
      body: JSON.stringify(pairs.map(([key, value, seconds]) => ["SET", key, value, ...(seconds === undefined ? [] : ["EX", String(seconds)])])),
    });
    if (!res.ok) return false;
    const sets = (await res.json()) as Array<{ result?: unknown; error?: string }>;
    return pairs.every((_, i) => sets[i]?.result === "OK");
  } catch {
    return false;
  }
}

/**
 * A read the run needed (a scan cursor, the wasm pin) that the store could not answer. The check
 * that needed it is SKIPPED for the run, never restarted from scratch, and the scheduled run folds
 * every such skip into one `STORE_UNAVAILABLE_TITLE` line (see `runWatchdog`) instead of paging each
 * check at once: during a store outage the cooldown cannot be read or written either, so each check
 * paging on its own mailed about eight times an hour across the two Workers and spent the Resend
 * quota the theft and float pages need.
 */
export class StoreUnavailableError extends Error {}

/** The one line a scheduled run says about a store it cannot reach. */
export const STORE_UNAVAILABLE_TITLE = "Watchdog store unavailable";

/**
 * What this isolate remembers between scheduled runs when the STORE cannot: when the store was first
 * found unavailable and whether that outage was paged, and when each page was last mailed. A
 * Worker's module memory outlives a run only while its isolate stays warm, so this bounds the mail
 * an outage produces (at most one page per outage per isolate, the cooldown of every other page
 * kept) rather than recording anything; the heartbeat a store outage also stops
 * (`watchdog:<net>:lastrun`) is what reaches a person through the dead-man workflow when no isolate
 * lives long enough to count the grace. Keyed by network so one process serving both (the offline
 * suite, an operator's script) never answers one network's question with the other's memory.
 */
interface IsolateMemory {
  outage: { since: number; pagedAt: number | null } | null;
  /** When each CONDITION page (no `key`) was last mailed; reset when the condition clears. */
  alerted: Map<string, number>;
  /** Until when each one-shot EVENT page (with a `key`) is held; never reset, it simply runs out. */
  events: Map<string, number>;
}
const memories = new Map<StellarNetwork, IsolateMemory>();
function memoryOf(network: StellarNetwork): IsolateMemory {
  let m = memories.get(network);
  if (!m) {
    m = { outage: null, alerted: new Map(), events: new Map() };
    memories.set(network, m);
  }
  return m;
}

/** Test seam: forget what this process remembers between runs (the outage clock and the mailed stamps). */
export function resetWatchdogMemory(): void {
  memories.clear();
}

/** One run's settings and the decisions its checks hand to runWatchdog, which acts after the halt step. */
interface Run {
  network: StellarNetwork;
  now: number;
  /** Store writes (cursors, baseline) happen only on the Worker's scheduled run (`heartbeat`). */
  persist: boolean;
  confirmDelayMs: number;
  /** Where each forbidden-operation scan would move its cursor, and whether it raised the tripwire. */
  opsCursors: Array<{ key: string; to: string; tripped: boolean }>;
  /** Set when the wasm tripwire fired: what the auto-halt page tells the operator to pin first. */
  wasmRepin?: { observed: string; source: "env" | "store"; storeKey: string };
  /**
   * Write the halt for the tripwires raised so far, NOW (runWatchdog). A check calls it the moment it
   * raises one, before its next read: a run cut off later (the Free plan gives a cron run 10 ms of
   * CPU and 50 subrequests) must not take the halt down with it.
   */
  haltNow?: () => Promise<void>;
}

/* --------------------------------- the checks --------------------------------- */

/** Minimum XLM the sponsor should be holding; below it, top-ups have stopped working. */
function balanceFloor(): number {
  const raw = process.env.SPONSOR_MIN_XLM;
  const n = raw ? Number.parseFloat(raw) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : 50;
}

/**
 * How many more walletless recipients the sponsor can still onboard.
 *
 * The raw balance is the wrong thing to watch. Every account the sponsor onboards adds two
 * sponsored ledger entries — the account and its USDC trustline — and each entry raises the
 * sponsor's own MINIMUM balance by the base reserve. That minimum is not spendable, so the
 * number that decides whether the next person can be onboarded is `balance - minimum`, and
 * the two diverge fast: on mainnet on 2026-08-24 the sponsor held 109 XLM against a floor of
 * 3, looking nine hundred times over — while sponsoring 186 entries, which put its minimum at
 * 94 and left capacity for ten more recipients. A floor on the raw balance would have fired
 * long AFTER onboarding had already started failing, which is the one moment it exists for.
 *
 * Reserve per recipient: THREE entries x 0.5 XLM base reserve. A sponsored 0-XLM account costs
 * its two base reserves (1 XLM) plus one for the USDC trustline, and every account the mainnet
 * sponsor has created reports `num_sponsored = 3` on Horizon. This constant said two entries (1
 * XLM) until 2026-09-06, which is why on that day the sponsor showed 33 "recipients left" against
 * a floor of 25 and stayed quiet, while the ledger said 22.
 */
const BASE_RESERVE_XLM = 0.5;
const RESERVE_PER_RECIPIENT_XLM = 3 * BASE_RESERVE_XLM;

/** Alert when fewer than this many recipients can still be onboarded. */
function capacityFloor(): number {
  const raw = process.env.SPONSOR_MIN_RECIPIENTS;
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : 25;
}

/**
 * Alert when the escrow contract's instance or code is fewer than this many days from archival.
 *
 * Soroban state expires. When the instance or the code entry passes its `liveUntilLedgerSeq` the
 * contract is archived: the money in it is not destroyed, but every claim, reclaim and exit stops
 * working until someone pays to restore it, and nothing in the product does that on its own. The
 * deploy-time TTL was never extended on either network (found 2026-09-06: testnet had six days
 * left, mainnet about twelve weeks), so this check exists to say so with weeks of notice rather
 * than as a support ticket the morning the exits stop.
 */
function ttlFloorDays(): number {
  const raw = process.env.SPONSOR_MIN_TTL_DAYS;
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : 21;
}

/**
 * Fetch JSON from an upstream the watchdog does not control, and fail in a way a human can read.
 *
 * Every call site used to be `(await (await fetch(url)).json())`. When Horizon or the RPC answered
 * a 502 with a text body, `.json()` threw `Unexpected token 'e', "error code: 502..."` and the
 * whole check reported itself as broken. That is a page that says nothing about what went wrong,
 * for a condition that clears itself, and a monitor that cries wolf on a transient hiccup is one
 * whose next alert gets ignored.
 *
 * So: one retry with a short backoff, because these are transient by nature and this runs every
 * fifteen minutes; and on a real failure an error naming the host and the status, so the email is
 * "Horizon answered 502" rather than a parser complaint.
 */
/**
 * A source that was busy or out of reach (a throttle, a 5xx, a gateway page, no connection), as
 * opposed to an answer. A check that fails this way leaves its subject unobserved for one run, and
 * on the Worker's scheduled run it pages only once that has lasted BLIND_GRACE_MS: the public RPC
 * and Horizon both sit behind Cloudflare, Workers share their outgoing addresses, and a 15-minute
 * cron that pages on every throttled run teaches its reader to ignore pages. A considered answer (a
 * JSON-RPC error object, a 404 for the sponsor account) is not this, and still pages at once.
 */
export class SourceBusyError extends Error {}

/** How long a check may stay blind on busy sources before it pages: three missed scheduled runs. */
export const BLIND_GRACE_MS = 45 * 60_000;

/**
 * Slack on BLIND_GRACE_MS for when a cron run starts. Each run starts some seconds after its minute,
 * by a different amount every time, so without it the run 45 minutes on missed the bound whenever it
 * started less late than the first blind run had, and the page waited one more run (60 minutes). Well
 * under the 15-minute interval, so the run 30 minutes on still waits.
 */
const BLIND_START_SLACK_MS = 5 * 60_000;

/** The pause before retry `attempt` (2 or 3): 1 s then 3 s, longer when the source asks, never over 4 s. */
function retryPauseMs(attempt: number, retryAfter: string | null): number {
  const base = Number(process.env.WATCHDOG_RETRY_BASE_MS ?? "1000");
  const step = attempt <= 2 ? base : base * 3;
  const asked = retryAfter === null ? Number.NaN : Number(retryAfter) * 1000;
  return Number.isFinite(asked) && asked > step ? Math.min(asked, base * 4) : step;
}

async function fetchJson<T>(url: string): Promise<T> {
  let lastError = "";
  let retryAfter: string | null = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) await new Promise((r) => setTimeout(r, retryPauseMs(attempt, retryAfter)));
    try {
      const res = await failoverFetch(url);
      if (!res.ok) {
        lastError = `${new URL(url).host} answered ${res.status}`;
        // A 4xx other than a throttle is an answer about what was asked (a missing account), not a busy source.
        if (res.status !== 429 && res.status < 500) throw new Error(lastError);
        retryAfter = res.headers?.get?.("retry-after") ?? null;
        continue;
      }
      return (await res.json()) as T;
    } catch (e) {
      if (e instanceof Error && e.message === lastError) throw e;
      lastError = `${new URL(url).host}: ${(e as Error).message}`;
    }
  }
  throw new SourceBusyError(lastError);
}

type OpsPage = { _embedded?: { records?: Array<Record<string, unknown>> } };

/** True when the check completed; false when it could not do its job (the run is then not a full run). */
async function checkSponsorAccount(
  config: SponsorConfig,
  sponsorPublicKey: string,
  alerts: Alert[],
  run: Run,
): Promise<boolean> {
  const base = config.horizonUrl.replace(/\/$/, "");
  const acc = await fetchJson<{
    balances?: Array<{ asset_type?: string; balance?: string }>;
    subentry_count?: number;
    num_sponsoring?: number;
    status?: number;
  }>(`${base}/accounts/${sponsorPublicKey}`);
  const native = acc.balances?.find((b) => b.asset_type === "native");
  const xlm = Number.parseFloat(native?.balance ?? "0");
  if (!native) {
    alerts.push({
      severity: "page",
      title: "Sponsor account unreadable",
      detail: `Horizon returned no native balance for ${sponsorPublicKey}. The sponsor may be merged or the endpoint is down.`,
    });
    return false; // the forbidden-operation scan below did not run
  }
  const floor = balanceFloor();
  if (xlm < floor) {
    alerts.push({
      severity: "page",
      title: "Sponsor float below the floor",
      detail: `${xlm} XLM left (floor ${floor}). Top up, or find out what is spending it.`,
    });
  }

  /* The check that actually protects onboarding: spendable balance, not the headline one.
   * `num_sponsoring` counts entries whose reserve THIS account pays for, plus its own
   * subentries; both raise its minimum balance and neither can be spent. */
  const sponsoring = acc.num_sponsoring ?? 0;
  const own = acc.subentry_count ?? 0;
  const minimum = (2 + sponsoring + own) * BASE_RESERVE_XLM;
  const available = xlm - minimum;
  const recipientsLeft = Math.floor(available / RESERVE_PER_RECIPIENT_XLM);
  const capFloor = capacityFloor();
  if (recipientsLeft < capFloor) {
    /* The count stays out of the title. `alertSlug` keys the email cooldown off the title, and
     * this number ticks down with every recipient onboarded — a title carrying it would mint a
     * fresh key on each run and re-email the one condition most likely to persist for hours. */
    alerts.push({
      severity: "page",
      title: "Sponsor onboarding capacity below the floor",
      detail:
        `Only ${recipientsLeft} more recipients can be onboarded (floor ${capFloor}). ${xlm} XLM held, ` +
        `but ${minimum} is locked as the minimum balance for ${sponsoring} sponsored entries. ` +
        `${available.toFixed(4)} XLM is actually spendable, at ${RESERVE_PER_RECIPIENT_XLM} XLM per ` +
        `recipient. Top up before /create-account starts failing; the raw balance will still look ` +
        `healthy when it does.`,
    });
  }

  /* The forbidden-operation scan. /accounts/<id>/operations lists every operation that TOUCHES the
   * sponsor, payments to it included, so anyone can push a forbidden operation down the list with
   * cheap incoming traffic: with a cursor the scan therefore walks FORWARD from it page after page
   * (up to OPS_MAX_PAGES a run) and says so when it is still behind. With no cursor (a first run,
   * no store, or a key the store lost) it reads the NEWEST page: walking from the account's
   * creation re-judged months of history, and with no store it re-read the same oldest page on
   * every run and never saw a new operation. The cursor is not written here: runWatchdog writes it
   * after the halt step, so a tripwire whose halt failed is found again, and retried, next run. */
  const cursorRead = await kvRead(opsCursorKey(sponsorPublicKey));
  if (!cursorRead.ok) {
    // Skipped, not restarted: this run is then not a full run, and no cursor is written.
    throw new StoreUnavailableError(
      `the operations scan cursor could not be read (${cursorRead.error}), so the forbidden-operation scan was skipped ` +
        `rather than restarted from the newest page, which would jump over every operation since the cursor`,
    );
  }
  await scanOperations(config, { account: sponsorPublicKey, who: "The sponsor", cursor: cursorRead.value, maxPages: OPS_MAX_PAGES }, alerts, run);
  return true;
}

/** Where the scan of one account's operations stopped: the sponsor's, or one of its channels'. */
function opsCursorKey(account: string): string {
  return `watchdog:ops:${account}`;
}

interface OperationScan {
  account: string;
  /** How the page names the account: "The sponsor", or one of its channels. */
  who: string;
  /** The stored cursor; null starts from the newest page. */
  cursor: string | null;
  maxPages: number;
  /** For an account that is not read on every run: count its condition pages by this, not by title (Alert.key). */
  key?: string;
}

/** Walk one account's operations from its cursor and judge every one it SOURCED; the caller has read the cursor. */
async function scanOperations(config: SponsorConfig, scan: OperationScan, alerts: Alert[], run: Run): Promise<void> {
  const { account, who, cursor, maxPages } = scan;
  /* The one-day leniency below is for a COLD start only (no cursor: a first run, no store, a key the
     store lost), where the newest page can hold a planned SetOptions from weeks ago. A forward scan
     halts on whatever it reaches, however late: an operation reached late because incoming traffic
     buried it, or because the halt write kept failing and the cursor stayed put, is exactly the
     case that must not be downgraded (a review buried one under about 97,000 cheap payments and
     it only paged). A cursor restored from an old backup therefore halts on the old operations it
     re-walks; resume after confirming them (runbook section 4). */
  const coldStart = !cursor;
  let next = cursor;
  let tripped = false;
  const inspect = (op: Record<string, unknown>): void => {
    if (String(op.source_account ?? "") !== account) return;
    // Allowlisted, not denylisted (SPONSOR_ALLOWED_OPS): anything but the known shapes is the signal.
    const why = forbiddenSponsorOp(op, config, account);
    if (why === null) return;
    const tx = String(op.transaction_hash ?? "?");
    // One page per operation (Alert.key), so a second one inside the cooldown is mailed too.
    const once = eventKey(typeof op.id === "string" ? op.id : undefined, tx === "?" ? undefined : tx);
    const createdAt = typeof op.created_at === "string" ? op.created_at : "";
    const at = Date.parse(createdAt);
    /* Older than a day: an operation the watchdog never saw happen, typically a planned SetOptions
     * (the KMS cutover, a rotation) met again after the cursor was lost or restored from an old
     * backup. Halting every exit on it would be a false alarm, so it pages a person instead. An
     * operation without a readable time is treated as recent: a theft signal is never downgraded
     * on a missing field. */
    if (coldStart && Number.isFinite(at) && run.now - at > FORBIDDEN_OP_HALT_WINDOW_MS) {
      alerts.push({
        severity: "page",
        title: FORBIDDEN_OP_OLD_TITLE,
        ...once,
        detail:
          `${who} sourced ${why} at ${createdAt} (transaction ${tx}), more than a day ago, and the watchdog ` +
          `is only now reading it (a first run, or a scan cursor the store lost). Not halted. If it was not a ` +
          `planned SetOptions or other operation you made, treat the key as compromised: halt and rotate ` +
          `(ops/RUNBOOK_SPONSOR_KEY.md section 4).`,
      });
      return;
    }
    tripped = true;
    alerts.push({
      // CRITICAL: it halts the sponsor, and a mail filter keyed on the subject must not miss it.
      severity: "critical",
      title: TRIPWIRE_FORBIDDEN_OP,
      ...once,
      detail:
        `${who} sourced ${why}. The sponsor only opens 0-XLM accounts, sponsors their reserves, relays ` +
        `escrow calls and pays fees and rent. Transaction ${tx}${createdAt ? ` at ${createdAt}` : ""}. Treat the key ` +
        `as compromised: halt (ops/RUNBOOK_SPONSOR_KEY.md section 4) and rotate.`,
    });
  };

  const base = config.horizonUrl.replace(/\/$/, "");
  const opsUrl = `${base}/accounts/${account}/operations`;
  if (!cursor) {
    const page = await fetchJson<OpsPage>(`${opsUrl}?order=desc&limit=${OPS_PAGE_SIZE}`);
    const records = page._embedded?.records ?? [];
    for (const op of records) inspect(op);
    if (records[0]?.paging_token !== undefined) next = String(records[0].paging_token); // the newest
  } else {
    let pages = 0;
    let full = false;
    let reached = "";
    do {
      const from = next;
      const page = await fetchJson<OpsPage>(
        `${opsUrl}?order=asc&limit=${OPS_PAGE_SIZE}&cursor=${encodeURIComponent(from ?? "")}`,
      );
      const records = page._embedded?.records ?? [];
      for (const op of records) {
        inspect(op);
        if (op.paging_token !== undefined) next = String(op.paging_token);
        if (typeof op.created_at === "string") reached = op.created_at;
      }
      pages += 1;
      full = records.length >= OPS_PAGE_SIZE;
      if (next === from) break; // a page that does not move the cursor would be read again forever
      // A page that raised the tripwire halts the sponsor before the next page is read.
      if (tripped && full && pages < maxPages) await run.haltNow?.();
    } while (full && pages < maxPages);
    if (full) {
      const lagMs = run.now - Date.parse(reached);
      alerts.push({
        severity: "page",
        title: OPS_SCAN_BEHIND_TITLE,
        ...(scan.key ? { key: scan.key } : {}),
        detail:
          `This run read ${pages * OPS_PAGE_SIZE} operations of ${account} (${maxPages} ${maxPages === 1 ? "page" : "pages"}, the per-run ` +
          `bound) and more remain: it reached operations from ${reached || "an unknown time"}` +
          (Number.isFinite(lagMs) ? `, ${Math.round(lagMs / 60_000)} minutes behind the clock` : "") +
          `. Payments TO the account are listed too, so a burst of incoming operations can bury a forbidden one, ` +
          `and until the scan catches up a theft would neither page nor halt. Nothing was halted for this; its next ` +
          `scan continues from here. If it repeats, read ${opsUrl}?order=desc by hand or halt.`,
      });
    }
  }
  if (next && next !== cursor) run.opsCursors.push({ key: opsCursorKey(account), to: next, tripped });
}

/**
 * The sponsor's channel accounts, held to the sponsor's own allowlist: each has a key of its own, so
 * a stolen one spends without ever showing in the sponsor's operations. One page each, the turn set
 * by the clock, and only while the run keeps the requests it still needs (`channelScanReserve`). A
 * channel left out waits for its next turn, and a run that left one out is not a full run.
 */
async function checkChannels(config: SponsorConfig, alerts: Alert[], run: Run): Promise<boolean> {
  const pool = config.channelSecrets;
  if (pool.length === 0) return true;
  const size = Math.min(CHANNELS_PER_RUN, pool.length);
  const runs = Math.ceil(pool.length / CHANNELS_PER_RUN);
  let read = 0;
  if (subrequestsLeft() > channelScanReserve(alerts)) {
    const turn = Math.floor(run.now / RUN_INTERVAL_MS);
    // Each round begins three further on, so runs cut short do not keep missing the same ones: where
    // seven of the ten were read, the next round reads the other three.
    const from = Math.floor(turn / runs) * 3;
    const accounts = Array.from({ length: size }, (_, i) => Keypair.fromSecret(pool[(turn * CHANNELS_PER_RUN + ((from + i) % size)) % pool.length]!).publicKey());
    const cursors = await kvReadMany(accounts.map(opsCursorKey));
    if (!cursors.ok) {
      throw new StoreUnavailableError(`the channel scan cursors could not be read (${cursors.error}), so the scan was skipped rather than restarted from the newest page`);
    }
    for (const [i, account] of accounts.entries()) {
      if (subrequestsLeft() <= channelScanReserve(alerts)) break;
      try {
        await scanOperations(
          config,
          { account, who: `The sponsor's channel account ${account} (one of CHANNEL_SECRETS)`, cursor: cursors.values[i] ?? null, maxPages: 1, key: account },
          alerts,
          run,
        );
        read += 1;
      } catch (e) {
        if (e instanceof SourceBusyError) throw e; // Horizon is out of reach for all of them
        alerts.push({
          severity: "page",
          title: "Channel account unreadable",
          key: account, // not by title: the next run reads other channels, and this one would look cleared
          detail: `The operations of channel ${account} could not be read: ${(e as Error).message}. Unobserved until this clears; take it out of CHANNEL_SECRETS if it is gone.`,
        });
      }
      await run.haltNow?.(); // a forbidden operation halts before the next channel is read
    }
  }
  alerts.push({
    severity: "info",
    title: "Channel accounts",
    detail: `${read} of this run's ${size} read, ${pool.length} in the pool; a full round takes ${runs} run${runs === 1 ? "" : "s"}, ${(runs * RUN_INTERVAL_MS) / 60_000} minutes.`,
  });
  return read === size;
}

/** The `key` of a one-shot alert: the event's own id, else its transaction, else none (the title counts). */
function eventKey(id: string | undefined, txHash: string | undefined): { key?: string } {
  const key = id || txHash;
  return key ? { key } : {};
}

/** One event of a getEvents answer, as far as the governance check reads it. */
interface EscrowEvent {
  id?: string;
  topic?: string[];
  value?: string;
  ledger?: number;
  txHash?: string;
  /** False for an event of a call that was rolled back; absent from newer RPC versions, which leave those out. */
  inSuccessfulContractCall?: boolean;
}

/** What one scan of the escrow's events read. */
interface EscrowScan {
  events: EscrowEvent[];
  /** The ledger the next run starts from. */
  next: number;
  /** The last ledger whose events were ALL read (the one before the start when no answer named how far it read). */
  complete: number;
}

/** The ledger a getEvents cursor points at: the high 32 bits of its first part. Null for anything that is not one. */
export function eventsCursorLedger(cursor: unknown): number | null {
  const m = typeof cursor === "string" ? /^(\d{1,20})(?:-\d+)?$/.exec(cursor) : null;
  return m ? Number(BigInt(m[1]!) >> 32n) : null;
}

/**
 * The escrow's events from ledger `start` on, read until the newest ledger or until this run has
 * spent what it may, and the ledger the next run starts from.
 *
 * An answer says how far it READ, and that is what the cursor in the store follows. A full page stops
 * at its last event (getEvents answers in ascending order). A page that is not full stops at the end
 * of the ledgers the call looked through, which its `cursor` names, and which is the newest ledger
 * only when the scan started close to it. Until 2026-12-14 a page that was not full was taken as read
 * to the newest ledger, so after fourteen hours without a run every event past the first 10,000
 * ledgers was skipped and nothing said so. An answer without a cursor names no end; it is still taken
 * as read to the newest ledger, which is right for a run on time.
 *
 * The next run reads the ledger it stopped in once more (a repeated page is absorbed by its key), and
 * starts at least one ledger further, so a single ledger with more events than a page cannot hold the
 * scan in place forever. `complete` is the stricter answer the books need: a ledger counts there only
 * when every event in it was read, and only an answer that names its end can say so.
 */
async function readEscrowEvents(
  config: SponsorConfig,
  start: number,
  latest: number,
  alerts: Alert[],
): Promise<EscrowScan> {
  const events: EscrowEvent[] = [];
  let next = start;
  let complete = start - 1;
  let cursor: string | undefined;
  let calls = 0;
  let stopped = "";
  for (;;) {
    let answer: { events?: EscrowEvent[]; cursor?: string };
    try {
      answer = await rpcCall<{ events?: EscrowEvent[]; cursor?: string }>(config.sorobanRpcUrl, "getEvents", {
        ...(cursor === undefined ? { startLedger: start } : {}),
        filters: [{ type: "contract", contractIds: [config.lumendropContract] }],
        pagination: { limit: EVENTS_PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }) },
      });
    } catch (e) {
      if (calls === 0) throw e; // nothing was read: the check did not run
      stopped = `the RPC did not answer the next read (${(e as Error).message})`; // keep what was read
      break;
    }
    calls += 1;
    const list = answer.events ?? [];
    events.push(...list);
    const full = list.length >= EVENTS_PAGE_SIZE;
    const end = eventsCursorLedger(answer.cursor);
    const read = full
      ? list.reduce((m, ev) => (typeof ev.ledger === "number" && ev.ledger > m ? ev.ledger : m), 0)
      : (end ?? latest);
    if (full) complete = Math.max(complete, read - 1); // the last ledger of a full page may hold more
    else if (end !== null) complete = Math.max(complete, end);
    if (!full && latest - read <= ON_TIME_LEDGERS) return { events, next: Math.min(read, latest), complete };
    next = Math.max(read, next, start + 1);
    if (typeof answer.cursor !== "string" || answer.cursor === cursor) {
      stopped = "the RPC named no place to read on from";
      break;
    }
    if (calls >= EVENTS_MAX_CALLS) {
      stopped = `${calls} reads are the most one run makes`;
      break;
    }
    if (subrequestsLeft() <= GOVERNANCE_SCAN_RESERVE + channelScanReserve(alerts)) {
      stopped = "the run keeps the requests its other checks need";
      break;
    }
    cursor = answer.cursor;
  }
  const behind = Math.max(latest - next, 0);
  alerts.push({
    severity: "page",
    title: EVENTS_SCAN_BEHIND_TITLE,
    detail:
      `This run read the escrow's events up to ledger ${next}, ${behind} ledgers (about ` +
      `${((behind * SECONDS_PER_LEDGER) / 3600).toFixed(1)} hours) short of the newest, ${latest}: ${stopped}. ` +
      `The next run goes on from there, so nothing is skipped, but an upgrade or limit proposal, a pause or an ` +
      `owner transfer in the ledgers still to come is paged that much later. Either the runs before this one read ` +
      `nothing for a while, or the escrow published a burst of events. If this repeats on every run, read the ` +
      `events of ${config.lumendropContract} by hand.`,
  });
  return { events, next, complete };
}

/** The titles of the books' alerts, shared with the offline suite. None of them halts. */
export const BOOKS_SHORT_TITLE = "Escrow holds LESS USDC than its events account for";
export const BOOKS_UNCONFIRMED_TITLE = "Escrow USDC shortage seen once, not confirmed";
export const BOOKS_OVERPAID_TITLE = "Escrow paid a link MORE than it held";
export const BOOKS_UNREADABLE_TITLE = "Escrow money event could not be read";
export const BOOKS_INFO_TITLE = "Escrow books";

/** The store key of the escrow's books. */
export function escrowBooksKey(contract: string): string {
  return `watchdog:books:${contract}`;
}

/** The store key of what one link holds by its events (`linkOf`), in USDC's smallest unit. */
export function linkAccountKey(contract: string, link: string): string {
  return `watchdog:link:${contract}:${link}`;
}

/**
 * How long a link's account is remembered: a link lives a week, and what this remembers longer is that
 * it was PAID. A link still open after that is one made before the books to this check (lib/escrow-books.ts).
 */
export const LINK_ACCOUNT_TTL_SECONDS = 60 * 24 * 60 * 60;

/** What a scan's events moved, and the first one that moves money and cannot be read. */
function movementsOf(events: readonly EscrowEvent[]): { movements: Movement[]; unreadable?: EscrowEvent } {
  const movements: Movement[] = [];
  let unreadable: EscrowEvent | undefined;
  for (const ev of events) {
    if (ev.inSuccessfulContractCall === false) continue;
    const name = decodeTopic(ev.topic?.[0] ?? "");
    const amount = moneyMoved(name, typeof ev.value === "string" ? nativeOf(ev.value) : undefined);
    if (amount === null) continue;
    const link = linkOf(name, nativeOf(ev.topic?.[1] ?? ""));
    if (amount === "unreadable" || link === null || typeof ev.ledger !== "number") unreadable ??= ev;
    else movements.push({ ledger: ev.ledger, amount, link, id: ev.id, tx: ev.txHash });
  }
  return { movements, unreadable };
}

/** The escrow's balance as the books need it; null when it cannot be read, which the checks that share the read report. */
async function readEscrowBalance(readDependents: () => Promise<EscrowDependents | null>): Promise<BalanceReading | null> {
  try {
    const deps = await readDependents();
    const held = deps?.balance ? sacBalanceOf(deps.balance.xdr) : null;
    if (!deps?.balance || !held || !deps.ledger) return null;
    return { amount: held.amount, since: deps.balance.lastModifiedLedgerSeq ?? deps.ledger, at: deps.ledger };
  } catch {
    return null;
  }
}

/**
 * THE ESCROW'S BOOKS (threat model Tamper.3, monitor Tamper.3.M.1): this run's balance against this
 * run's events, and each link's payments against what was paid into it. The two rules and their
 * reasons are in lib/escrow-books.ts. Returns what the store is to keep, which is nothing when the
 * books stay as they are. The links' accounts cost one request, and only in a run that saw money move.
 *
 * CRITICAL and never a halt: money that left is gone from the escrow whatever the sponsor does, anybody
 * can call the escrow without it, and a halt would stop the people whose links can still be paid. When
 * the cause is other code in the escrow, the wasm check halts on its own.
 *
 * A shortage is paged as one only when a SECOND reading of the same ledgers still shows it, the way
 * the wasm check asks twice: one answer that left an event out would look like a theft. Until then the
 * books stay where they were, so the next run compares the same stretch again.
 */
async function checkBooks(
  config: SponsorConfig,
  alerts: Alert[],
  kept: Books | null,
  scan: EscrowScan & { start: number },
  reading: BalanceReading | null,
  latest: number,
): Promise<Array<[key: string, value: string, seconds?: number]>> {
  const contract = config.lumendropContract ?? "";
  const network = networkOf(config);
  const { movements, unreadable } = movementsOf(scan.events);
  if (unreadable) {
    alerts.push({
      severity: "page",
      title: BOOKS_UNREADABLE_TITLE,
      ...eventKey(unreadable.id, unreadable.txHash),
      detail:
        `The escrow ${contract} published "${decodeTopic(unreadable.topic?.[0] ?? "")}" at ledger ${unreadable.ledger ?? "?"}` +
        `${unreadable.txHash ? ` (tx ${unreadable.txHash})` : ""}, an event that moves USDC, without a link and an amount this ` +
        `check can read: ${typeof unreadable.value === "string" ? describeScVal(unreadable.value) : "(no data)"}. So what moved is not ` +
        `known, the balance was not compared on this run, and the next one starts the books again. If the escrow runs ` +
        `new code, teach lib/escrow-books.ts its events.`,
    });
    return [];
  }

  const span = { start: scan.start, complete: scan.complete };
  let run: BooksRun = keepBooks(kept, span, movements, reading);
  if (kept && run.kind === "compared" && run.difference < 0n) {
    const missing = usdcOf(-run.difference);
    let second: BooksRun | null = null;
    let because = "the second reading did not reach the ledger the balance last changed in";
    try {
      const again = await readEscrowEvents(config, kept.at + 1, latest, []);
      second = keepBooks({ ...kept, net: 0n, through: kept.at }, { start: kept.at + 1, complete: again.complete }, movementsOf(again.events).movements, reading);
    } catch (e) {
      because = `the second reading failed (${(e as Error).message})`;
    }
    if (second?.kind === "compared") {
      run = second;
    } else {
      alerts.push({
        severity: "page",
        title: BOOKS_UNCONFIRMED_TITLE,
        detail:
          `The escrow ${contract} holds ${missing} less than its balance at ledger ${kept.at} and its events since account ` +
          `for, by one reading of those events; ${because}. The next run compares the same ledgers again and pages it as ` +
          `confirmed if it is still so. To look now: pnpm -C apps/sponsor escrow-books --network ${network}`,
      });
      run = keepBooks(kept, span, movements, null); // not settled: only the events are added up
    }
  }

  /* Each link's account. Only movements no run has counted before: the second reading starts further
   * back, and the scan reads its last ledger twice. Their order in the store matters (checkGovernance). */
  const taken = run.taken.filter((m) => kept === null || m.ledger > kept.through);
  const links = [...new Set(taken.map((m) => m.link))];
  const keep: Array<[key: string, value: string, seconds?: number]> = [];
  if (links.length > 0) {
    const read = await kvReadMany(links.map((link) => linkAccountKey(contract, link)));
    if (!read.ok) throw new StoreUnavailableError(`what the escrow's links held could not be read (${read.error}), so this stretch is read again on the next run`);
    const before = new Map(links.flatMap((link, i) => (/^\d{1,39}$/.test(read.values[i] ?? "") ? [[link, BigInt(read.values[i]!)] as const] : [])));
    const { after, overpaid } = keepLinks(before, taken);
    for (const { movement, held: had } of overpaid) {
      const [kind, hex] = movement.link.split(":");
      const getter = kind === "p" ? "get_pool" : "get_drop";
      alerts.push({
        severity: "critical",
        title: BOOKS_OVERPAID_TITLE,
        ...eventKey(movement.id, movement.tx),
        detail:
          `At ledger ${movement.ledger}${movement.tx ? ` (tx ${movement.tx})` : ""} the escrow ${contract} paid ` +
          `${usdcOf(-movement.amount)} out of the ${kind === "p" ? "group link" : "link"} ${hex}, which held ${usdcOf(had)} by the ` +
          `escrow's own events. The contract marks a link paid before it pays, so this is a fault in it or other code ` +
          `(the wasm check on this run says which), and the difference came out of links that are still open. Nothing was ` +
          `halted: anybody can call the escrow without the sponsor, and a halt would stop the links that can still be paid. ` +
          `Do now: (1) read the link's record: stellar contract invoke --id ${contract} --network ${network} ` +
          `--source-account <any funded account> --send=no -- ${getter} --link ${hex}; (2) stop new links with the owner's ` +
          `pause (ops/RUNBOOK_GOVERNANCE.md), which never blocks an exit; (3) if the code changed, follow ` +
          `ops/RUNBOOK_SPONSOR_KEY.md section 4; (4) once the fault is understood, pay the difference in to the escrow's ` +
          `address, so that every open link can be opened. Mailed once for each such payment.`,
      });
    }
    for (const [link, left] of after) keep.push([linkAccountKey(contract, link), left.toString(), LINK_ACCOUNT_TTL_SECONDS]);
  }

  const books = run.books;
  if (books) keep.unshift([escrowBooksKey(contract), writeBooks(books)]);
  const held = books ? usdcOf(books.held) : "nothing read yet";
  if (books && books.missing > 0n) {
    alerts.push({
      severity: "critical",
      title: BOOKS_SHORT_TITLE,
      detail:
        `${usdcOf(books.missing)} left the escrow ${contract} between ledger ${books.missingFrom} and ledger ${books.missingTo} and ` +
        `no event of the escrow accounts for it. It held ${held} at ledger ${books.at}. Every function that pays USDC out ` +
        `publishes the amount, so this money left another way: other code runs there (the wasm check on this run says ` +
        `which), the contract has a fault, or the issuer took it back (the balance line carries the clawback flag). The ` +
        `open links may now ask for more than is there, and then the last ones to be opened fail. Nothing was halted: a ` +
        `halt would also stop the links that can still be paid. Do now: (1) find the movement without an event: ` +
        `pnpm -C apps/sponsor escrow-books --network ${network}; (2) stop new links with the owner's pause ` +
        `(ops/RUNBOOK_GOVERNANCE.md), which never blocks an exit; (3) if the code changed, follow ` +
        `ops/RUNBOOK_SPONSOR_KEY.md section 4. This pages until the same amount is paid in to the escrow's address, or ` +
        `until somebody who has explained it deletes ${escrowBooksKey(contract)} in the store, which starts the books ` +
        `again from the balance found.`,
    });
    return keep;
  }
  const line =
    run.kind === "compared"
      ? `${held} held at ledger ${run.books.at}, ` +
        (run.difference > 0n
          ? `${usdcOf(run.difference)} more than the escrow's events account for since ledger ${run.from}: USDC was sent ` +
            `straight to the escrow's address. It belongs to no link and no function of the contract pays it out.`
          : `exactly what the escrow's events account for since ledger ${run.from}.`)
      : run.kind === "opened"
        ? `opened at ledger ${run.books.at} on the ${held} found there` +
          `${kept ? ` (the ledgers from ${kept.through + 1} to ${scan.start - 1} are missing from the books)` : ""}; the next run compares.`
        : `not compared on this run: ${reading ? "the balance and the events do not meet in one ledger yet" : "the balance could not be read"}` +
          `${books ? `; last compared at ledger ${books.at}` : ""}.`;
  alerts.push({ severity: "info", title: BOOKS_INFO_TITLE, detail: line });
  return keep;
}

async function checkGovernance(
  config: SponsorConfig,
  alerts: Alert[],
  readDependents: () => Promise<EscrowDependents | null>,
  run: Run,
): Promise<boolean> {
  if (!config.lumendropContract) return true; // no escrow configured: nothing to watch
  const rpcUrl = config.sorobanRpcUrl;

  // Resume from the last scanned ledger; otherwise start near the current one (the RPC only
  // retains a recent window anyway, so an unbounded backfill is not possible).
  const cursorKey = `watchdog:ledger:${config.lumendropContract}`;
  const savedRead = await kvReadMany([cursorKey, escrowBooksKey(config.lumendropContract)]);
  if (!savedRead.ok) {
    throw new StoreUnavailableError(
      `the ledger cursor could not be read (${savedRead.error}), so the scan was skipped rather than restarted from ` +
        `the cold-start window, which would jump over every event since the cursor`,
    );
  }
  const [saved = null, savedBooks = null] = savedRead.values;
  const latest = (await rpcCall<{ sequence?: number }>(rpcUrl, "getLatestLedger")).sequence;
  // Without a latest ledger there is no window to scan: a check that could not run says so.
  if (!latest) throw new Error("getLatestLedger answered without a ledger sequence");
  // On a cold start (no cursor) look back a bounded window: about an hour at 5 s ledgers by default,
  // tunable so a first run after an incident can sweep further. With a cursor, go on from it.
  const lookback = Number.parseInt(process.env.WATCHDOG_LOOKBACK_LEDGERS ?? "720", 10) || 720;
  let startLedger = saved ? Number.parseInt(saved, 10) : Math.max(latest - lookback, 1);

  /* The RPC keeps a rolling window (seven days on the public nodes) and refuses a start before it. A
   * scan more than a day behind therefore asks what is still kept, starts there, and SAYS which ledgers
   * it can no longer read. Until 2026-12-14 the start was moved to a day back without a word. Any other
   * start the RPC refuses is thrown by `rpcCall`: the check did not run, and the run says so. */
  if (latest - startLedger > DAY_LEDGERS) {
    const { oldestLedger } = await rpcCall<{ oldestLedger?: number }>(rpcUrl, "getHealth");
    if (typeof oldestLedger !== "number") throw new Error("getHealth answered without the oldest ledger it keeps");
    const oldest = oldestLedger + EVENTS_WINDOW_MARGIN;
    if (startLedger < oldest) {
      alerts.push({
        severity: "page",
        title: EVENTS_MISSED_TITLE,
        detail:
          `Ledgers ${startLedger} to ${oldest - 1}, about ` +
          `${(((oldest - startLedger) * SECONDS_PER_LEDGER) / 3600).toFixed(1)} hours, passed while this watchdog was ` +
          `not reading, and the RPC keeps events only from ledger ${oldestLedger} on. Whatever the escrow announced in ` +
          `them was never paged: an upgrade or limit proposal, a pause, an owner transfer. What is still in force ` +
          `shows in the contract's state; read it now: stellar contract invoke --id ${config.lumendropContract} ` +
          `--network ${networkOf(config)} --source-account <any funded account> --send=no -- pending_upgrade, and the ` +
          `same for limits, pending_limits, paused and get_owner (an older version of the contract has only some of ` +
          `them). An explorer that keeps the history shows the events themselves (stellar.expert). The code and the ` +
          `owner's signers are checked on every run by their state, so a change of those is not hidden by this.`,
      });
      startLedger = oldest;
    }
  }

  // The balance first and the events after it, so the events reach the ledger the balance is from.
  const balance = await readEscrowBalance(readDependents);
  const scan = await readEscrowEvents(config, startLedger, latest, alerts);
  for (const ev of scan.events) {
    const topics = ev.topic ?? [];
    const names = topics.map(decodeTopic);
    const hit = names.find((n) => GOVERNANCE_EVENTS.has(n));
    if (hit) {
      /* The rest of the event, decoded, so the page carries what was scheduled or transferred (the
       * timelock's wasm hash and not-before, a transfer's new owner) without a second lookup. The
       * timelock's encoding (contracts/lumen-drop 0.3.0): topics ["upgrade_proposed", wasm_hash
       * (BytesN<32>)] with the data a map {not_before: u64} in ledger seconds; "upgrade_cancelled" and
       * "upgraded" carry the hash the same way and an EMPTY map as data, never void. The OZ events
       * carry their fields in the data map too. Nothing here assumes a void. */
      const rest = topics.slice(1).map(describeScVal);
      const data = typeof ev.value === "string" ? nativeOf(ev.value) : undefined;
      const payload = (rest.length > 0 ? `; topics: ${rest.join(", ")}` : "") + (ev.value !== undefined ? `; data: ${describeNative(data)}` : "");
      const where = `Contract ${config.lumendropContract} emitted "${hit}" at ledger ${ev.ledger ?? "?"}` + (ev.txHash ? ` (tx ${ev.txHash})` : "") + payload;
      // One page per event (Alert.key): the RPC's event id, else the transaction that emitted it.
      const once = eventKey(ev.id, ev.txHash);
      if (hit === UPGRADE_PROPOSED_EVENT) {
        const hash = rest[0] ?? "(no hash topic)";
        const notBefore = notBeforeOf(data);
        alerts.push({
          severity: "critical",
          title: `Escrow governance event: ${hit}`,
          ...once,
          detail:
            `${where}. New bytecode ${hash} is SCHEDULED for the escrow: it can be installed from ` +
            (notBefore
              ? `${notBefore.iso} (not_before ${notBefore.seconds}, the 7-day timelock)`
              : "the end of the 7-day timelock (the event carried no readable not_before)") +
            `, and the wasm-hash check confirms the install. If this was not you, cancel it now with cancel_upgrade ` +
            `from the owner multisig and treat the owner keys as compromised (ops/RUNBOOK_SPONSOR_KEY.md section 4).`,
        });
      } else if (hit === LIMITS_PROPOSED_EVENT) {
        const fields = data && typeof data === "object" ? (data as { per_link?: unknown; total?: unknown }) : {};
        const perLink = usdcOf(fields.per_link) ?? "(no readable per_link)";
        const total = usdcOf(fields.total) ?? "(no readable total)";
        const notBefore = notBeforeOf(data);
        alerts.push({
          severity: "critical",
          title: `Escrow governance event: ${hit}`,
          ...once,
          detail:
            `${where}. Looser escrow limits are SCHEDULED: ${perLink} per link and ${total} for the whole escrow, appliable from ` +
            (notBefore
              ? `${notBefore.iso} (not_before ${notBefore.seconds}, the 7-day delay)`
              : "the end of the 7-day delay (the event carried no readable not_before)") +
            `. If this was not you, withdraw it now with cancel_limits from the owner multisig and treat the owner keys as ` +
            `compromised (ops/RUNBOOK_SPONSOR_KEY.md section 4).`,
        });
      } else {
        alerts.push({
          severity: "page",
          title: `Escrow governance event: ${hit}`,
          ...once,
          detail: `${where}. If this was not you, the owner key is compromised: halt and rotate (ops/RUNBOOK_SPONSOR_KEY.md section 4).`,
        });
      }
    }
  }
  const keep = await checkBooks(config, alerts, parseBooks(savedBooks), { ...scan, start: startLedger }, balance, latest);
  /* One request, in this order: the cursor, the books, the links. Cut off after the cursor it only starts
   * the books again; cut off after the books it forgets a link's payment. Neither raises anything false. */
  if (run.persist) await kvSetMany([[cursorKey, String(scan.next)], ...keep]);
  return true;
}

/**
 * An `upgrade` emits no event, so the only reliable signal is the deployed bytecode itself:
 * read the contract instance's executable wasm hash and compare it to the expected one. Any
 * difference means the running code changed — the single most serious alert in this file.
 *
 * `LUMENDROP_WASM_HASH` pins the expected hash. On the first run with no pin, the observed hash
 * is recorded and used as the baseline from then on, so the check still works unconfigured.
 */
interface LedgerEntryRead {
  latestLedger: number;
  entries: Array<{ xdr: string; liveUntilLedgerSeq?: number; lastModifiedLedgerSeq?: number }>;
}

/** The escrow contract's instance key, shared by the wasm and expiry checks. */
function instanceKey(contractId: string): xdr.LedgerKey {
  return xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(contractId).toScAddress(),
      key: xdr.ScVal.scvLedgerKeyContractInstance(),
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
}

/**
 * How many times one JSON-RPC call is attempted before the check that made it gives up.
 *
 * Both public endpoints sit behind Cloudflare, and a throttled request answers with the
 * PLAIN-TEXT body `error code: 1015`, not JSON. A blind `.json()` turned that transient
 * throttle into `Unexpected token 'e', "error code: 1015" is not valid JSON`, paged the owner,
 * and named neither the status nor the cause. Two things follow: read the body as text and
 * report the status, and retry the transient failures, because a 15-minute cron that pages on
 * the first throttled request teaches its reader to ignore pages.
 */
const RPC_ATTEMPTS = 3;

/** The first bytes of a body that was not JSON, flattened, so the alert names what came back. */
function bodyExcerpt(body: string): string {
  const flat = body.replace(/\s+/g, " ").trim();
  if (!flat) return "(empty body)";
  return flat.length > 120 ? `${flat.slice(0, 120)}...` : flat;
}

/**
 * A 4xx other than a throttle is the source answering about the request (a key it refuses, a wrong
 * URL, a firewall block such as Cloudflare's 403 "error code: 1020"), not a busy source: it pages at
 * once, as it does from Horizon (fetchJson), and is not retried.
 */
function refusedNotBusy(status: number): boolean {
  return status >= 400 && status < 500 && status !== 429;
}

/**
 * One JSON-RPC call. Retries a body that is not JSON, an unreachable host and an answer with
 * neither result nor error; a JSON-RPC `error` object is a considered answer (a bad key, a
 * startLedger outside the retained window) so it throws on the spot, unretried, and so does a 4xx
 * other than 429 (refusedNotBusy).
 */
async function rpcCall<T>(url: string, method: string, params?: unknown): Promise<T> {
  let last = `${method}: the RPC was never reached`;
  let retryAfter: string | null = null;
  for (let attempt = 1; attempt <= RPC_ATTEMPTS; attempt += 1) {
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, retryPauseMs(attempt, retryAfter)));
    let status = 0;
    let body: string;
    try {
      const res = await failoverFetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, ...(params === undefined ? {} : { params }) }),
      });
      status = res.status;
      retryAfter = res.headers?.get?.("retry-after") ?? null;
      body = await res.text();
    } catch (e) {
      last = `${method}: the RPC could not be reached (${(e as Error).message})`;
      continue;
    }
    let parsed: { result?: T; error?: { message?: string } };
    try {
      parsed = JSON.parse(body) as { result?: T; error?: { message?: string } };
    } catch {
      // Cloudflare's throttle and every gateway error page answer in text or HTML, not JSON.
      last = `${method}: HTTP ${status}, and the body was not JSON: ${bodyExcerpt(body)}`;
      if (refusedNotBusy(status)) throw new Error(last);
      continue;
    }
    if (parsed.error) {
      throw new Error(`${method}: ${parsed.error.message ?? `the RPC returned an error (HTTP ${status})`}`);
    }
    if (parsed.result === undefined) {
      last = `${method}: HTTP ${status}, with neither a result nor an error`;
      if (refusedNotBusy(status)) throw new Error(last);
      continue;
    }
    return parsed.result;
  }
  throw new SourceBusyError(`${last} [${RPC_ATTEMPTS} attempts]`);
}

/** `getLedgerEntries`, with the RPC's own latest ledger and each entry's expiry kept. */
async function readLedgerEntries(config: SponsorConfig, keys: xdr.LedgerKey[]): Promise<LedgerEntryRead> {
  const result = await rpcCall<{
    latestLedger?: number;
    entries?: Array<{ xdr?: string; liveUntilLedgerSeq?: number; lastModifiedLedgerSeq?: number }>;
  }>(config.sorobanRpcUrl, "getLedgerEntries", { keys: keys.map((k) => k.toXDR("base64")) });
  return {
    latestLedger: result.latestLedger ?? 0,
    entries: (result.entries ?? []).flatMap((e) =>
      e.xdr ? [{ xdr: e.xdr, liveUntilLedgerSeq: e.liveUntilLedgerSeq, lastModifiedLedgerSeq: e.lastModifiedLedgerSeq }] : [],
    ),
  };
}

/**
 * The instance entry is read by BOTH the wasm check and the expiry check. Reading it twice a
 * run doubles this worker's share of a public RPC's rate limit for no new information, and
 * being throttled is precisely how both checks fail at once, so they share one read. A failed
 * read stays failed for the run on purpose: re-asking a throttle inside the same second is
 * what it is telling us not to do.
 */
function instanceReader(config: SponsorConfig, contractId: string): () => Promise<LedgerEntryRead> {
  let pending: Promise<LedgerEntryRead> | undefined;
  return () => {
    if (!pending) pending = readLedgerEntries(config, [instanceKey(contractId)]);
    return pending;
  };
}

/** What two checks need beyond the instance, fetched in ONE `getLedgerEntries`. */
interface EscrowDependents {
  /** The ledger the entries were read at. */
  ledger: number;
  /** The escrow's USDC balance entry on the Stellar Asset Contract, when the RPC holds a live one. */
  balance?: { xdr: string; liveUntilLedgerSeq?: number; lastModifiedLedgerSeq?: number };
  /** The owner the instance names: an address, null when it names none, undefined when it could not be read for one. */
  owner: string | null | undefined;
  /** The owner's account entry, when the owner is a classic account and the ledger holds it. */
  ownerAccount?: string;
}

/**
 * The escrow's USDC balance entry (the books and the expiry check) and its owner's account entry (the
 * owner check), in one request they share: the owner's address is in the instance both have already
 * read, and the RPC answers several keys in one call. So watching who can sign for the owner costs
 * this run no request of its own, which matters on a plan that allows fifty an invocation. Null
 * when there is no instance to start from. Like the instance read, a failed read stays failed for
 * the run.
 */
function dependentsReader(config: SponsorConfig, readInstance: () => Promise<LedgerEntryRead>): () => Promise<EscrowDependents | null> {
  let pending: Promise<EscrowDependents | null> | undefined;
  const read = async (): Promise<EscrowDependents | null> => {
    const instance = (await readInstance()).entries[0];
    if (!instance || !config.lumendropContract) return null;
    const owner = ownerOfInstance(instance.xdr);
    // The balance key goes first; the entries come back in the RPC's own order, so each is told by its type.
    const keys = [usdcBalanceKey(config, config.lumendropContract).ledgerKey];
    if (typeof owner === "string" && isAccountOwner(owner)) keys.push(accountLedgerKey(owner));
    const { entries, latestLedger } = await readLedgerEntries(config, keys);
    return {
      ledger: latestLedger,
      balance: entries.find((e) => !isAccountEntry(e.xdr)),
      owner,
      ownerAccount: entries.find((e) => isAccountEntry(e.xdr))?.xdr,
    };
  };
  return () => {
    if (!pending) pending = read();
    return pending;
  };
}

/** The wasm hash an instance entry runs, or null for a built-in (SAC) executable. */
function wasmHashOf(entryXdr: string): Buffer | null {
  const data = xdr.LedgerEntryData.fromXDR(entryXdr, "base64").contractData();
  const exec = data.val().instance().executable();
  if (exec.switch().name !== "contractExecutableWasm") return null;
  return Buffer.from(exec.wasmHash());
}

/**
 * The escrow's USDC balance on the USDC Stellar Asset Contract is a ledger entry of ITS OWN, with
 * its own rent: contract data on the SAC, key `["Balance", Address(escrow)]`, persistent. It was
 * written when the first deposit reached the escrow and the SAC only bumps it when its own
 * threshold is crossed, so it can archive months before the instance and the code (found on
 * 2026-11-08: the mainnet entry, holding the escrow's 1.5 USDC, had 20.5 days left while the
 * instance and the code had four months). An archived balance entry stops every claim, reclaim
 * and exit that moves USDC out of the escrow just as surely as an archived instance does.
 *
 * `--key-xdr` of `stellar contract extend` takes this `storageKey` (the ScVal, base64), with
 * `--id` naming the SAC, not the escrow; the full ledger key is what `getLedgerEntries` reads.
 */
function usdcBalanceKey(config: SponsorConfig, contractId: string): { sac: string; storageKey: xdr.ScVal; ledgerKey: xdr.LedgerKey } {
  const sac = config.usdc.contractId(config.networkPassphrase);
  const storageKey = xdr.ScVal.scvVec([xdr.ScVal.scvSymbol("Balance"), Address.fromString(contractId).toScVal()]);
  const ledgerKey = xdr.LedgerKey.contractData(
    new xdr.LedgerKeyContractData({
      contract: Address.fromString(sac).toScAddress(),
      key: storageKey,
      durability: xdr.ContractDataDurability.persistent(),
    }),
  );
  return { sac, storageKey, ledgerKey };
}

/** What a Stellar Asset Contract keeps for a contract that holds the asset. */
export interface SacBalance {
  /** In the asset's smallest unit (USDC has seven decimals on Stellar). */
  amount: bigint;
  /** False once the issuer has revoked the holder's authorization: the balance stays and cannot move. */
  authorized: boolean;
  /** True when the issuer may take the balance back. */
  clawback: boolean;
}

/**
 * The value of a contract's balance entry on a Stellar Asset Contract: a map of `amount` (i128),
 * `authorized` (bool) and `clawback` (bool). Both live escrows' entries read exactly so on
 * 2026-12-11 (testnet and mainnet, `getLedgerEntries`). Null for anything else, so the caller says
 * it could not read the flags instead of taking them for fine.
 */
export function sacBalanceOf(entryXdr: string): SacBalance | null {
  try {
    const val = xdr.LedgerEntryData.fromXDR(entryXdr, "base64").contractData().val();
    if (val.switch().name !== "scvMap") return null;
    const fields = new Map<string, xdr.ScVal>();
    for (const e of val.map() ?? []) {
      if (e.key().switch().name === "scvSymbol") fields.set(e.key().sym().toString(), e.val());
    }
    const amount = fields.get("amount");
    const authorized = fields.get("authorized");
    const clawback = fields.get("clawback");
    if (amount?.switch().name !== "scvI128" || authorized?.switch().name !== "scvBool" || clawback?.switch().name !== "scvBool") return null;
    const n: unknown = scValToNative(amount);
    return typeof n === "bigint" ? { amount: n, authorized: authorized.b(), clawback: clawback.b() } : null;
  } catch {
    return null;
  }
}

/** The titles of the issuer-control alerts, shared with the offline suite. None of them halts. */
export const USDC_FROZEN_TITLE = "Escrow USDC is FROZEN by the issuer";
export const USDC_CLAWBACK_TITLE = "Escrow USDC balance is open to an issuer clawback";
export const USDC_FLAGS_UNREAD_TITLE = "Escrow USDC balance flags could not be read";
export const USDC_BALANCE_INFO_TITLE = "Escrow USDC balance";

/**
 * WHAT THE ISSUER CAN DO TO THE ESCROW'S USDC (threat model Elevation.4, monitor Elevation.4.M.1).
 *
 * An issuer whose account has AUTH_REVOCABLE set may revoke a holder's authorization, and that holds
 * for a contract's balance as it does for a trustline (developers.stellar.org/docs/tokens/
 * stellar-asset-contract, "Revoking Authorization"). Circle's mainnet USDC issuer has the flag set
 * (Horizon, 2026-12-11). The holder keeps the balance and can neither send nor receive: the host's
 * `spend_balance` and `receive_balance` both stop at "balance is deauthorized" (soroban-env-host
 * 30.0.1, builtin_contracts/stellar_asset_contract/balance.rs). So with the escrow's entry at
 * `authorized: false` every claim, take-back and return fails, new deposits fail too, and nothing
 * the owner or the sponsor holds can undo it.
 *
 * The flags sit in the entry the expiry check has already read, so this costs no request.
 *
 * CRITICAL and never a halt. Neither key is in somebody else's hands, the sponsor can move none of
 * the frozen money whether it runs or not, and a halt would also stop the links that pay a known
 * address, which never touch this balance. `isAutoHaltTripwire` knows none of these titles.
 */
function usdcBalanceAlerts(config: SponsorConfig, entryXdr: string, sac: string): Alert[] {
  const escrow = config.lumendropContract ?? "";
  const network = networkOf(config);
  const balance = sacBalanceOf(entryXdr);
  if (!balance) {
    return [
      {
        severity: "page",
        title: USDC_FLAGS_UNREAD_TITLE,
        detail:
          `The escrow's USDC balance entry on ${sac} is live but is not the map of amount, authorized and clawback ` +
          `this check reads, so it cannot say whether the issuer has frozen the balance. Read it by hand: ` +
          `stellar contract invoke --id ${sac} --network ${network} --source-account <any funded account> --send=no ` +
          `-- authorized --id ${escrow} (false means frozen), then fix sacBalanceOf in lib/watchdog.ts for the new shape.`,
      },
    ];
  }
  const held = usdcOf(balance.amount) ?? `${balance.amount} units`;
  const alerts: Alert[] = [];
  if (!balance.authorized) {
    alerts.push({
      severity: "critical",
      title: USDC_FROZEN_TITLE,
      detail:
        `The USDC issuer has revoked the escrow's authorization: the balance entry of ${escrow} on the USDC Stellar ` +
        `Asset Contract ${sac} reads authorized = false, holding ${held}. While it stays so the escrow can neither ` +
        `pay nor receive: every claim, take-back and automatic return fails on the ledger, and so does every new ` +
        `deposit. Nobody at Lumenia can undo it; only the issuer can authorize the balance again. The money is not ` +
        `gone and no key of ours is compromised, so the watchdog has NOT halted the sponsor: a halt would also stop ` +
        `the links that pay a known address, which do not touch this balance. Do now: (1) confirm on a second ` +
        `source: stellar contract invoke --id ${sac} --network ${network} --source-account <any funded account> ` +
        `--send=no -- authorized --id ${escrow} (false confirms it); (2) tell users plainly that links are held ` +
        `and why, and consider the owner's pause so the product stops offering a path that cannot pay (pause ` +
        `stops new escrow and never an exit); (3) contact the issuer with the escrow address. ` +
        `Background: security/THREAT_MODEL.md, Elevation.4.`,
    });
  }
  if (balance.clawback) {
    alerts.push({
      severity: "page",
      title: USDC_CLAWBACK_TITLE,
      detail:
        `The balance entry of ${escrow} on the USDC Stellar Asset Contract ${sac} reads clawback = true, holding ` +
        `${held}: the issuer may take this balance back. The pilot was opened on an issuer with clawback disabled ` +
        `(Horizon, 2026-12-11), and the entry said clawback = false on both networks that day, so this is a change ` +
        `in what the issuer can do to escrowed money. Check the issuer's flags on Horizon ` +
        `(/accounts/${config.usdc.getIssuer()}, flags.auth_clawback_enabled), then correct the risk page and ` +
        `security/THREAT_MODEL.md (Elevation.4) so they say what is true.`,
    });
  }
  if (alerts.length === 0) {
    alerts.push({
      severity: "info",
      title: USDC_BALANCE_INFO_TITLE,
      detail: `${held} held by the escrow, authorized by the issuer, not open to clawback.`,
    });
  }
  return alerts;
}

/** The ledgers the runbook extends by: just under the network maximum of 3,110,400 (about 174 days at 5 s). */
const EXTEND_LEDGERS = 3_000_000;

/** The page's titles, shared with the offline suite. */
export const STATE_EXPIRY_TITLE = "Escrow contract state expiry approaching";
export const CODE_MISSING_TITLE = "Escrow contract code entry not found";
export const USDC_BALANCE_MISSING_TITLE = "Escrow USDC balance entry not found";

/**
 * Days until the instance, the code or the escrow's USDC balance entry archives, whichever is
 * sooner, and a page when that is inside the floor. The alert carries the exact commands, because
 * the moment it fires is not the moment to research them; any funded key may run them, no owner or
 * sponsor key is needed (the sponsor hot key may pay too: extend_footprint_ttl is on its allowlist).
 */
async function checkStateExpiry(
  config: SponsorConfig,
  alerts: Alert[],
  readInstance: () => Promise<LedgerEntryRead>,
  readDependents: () => Promise<EscrowDependents | null>,
): Promise<boolean> {
  if (!config.lumendropContract) return true;
  const inst = await readInstance();
  const instance = inst.entries[0];
  // A missing instance is already a page from checkWasmHash; this check has nothing to add.
  if (!instance) return true;
  const hash = wasmHashOf(instance.xdr);
  const code = hash
    ? (await readLedgerEntries(config, [xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash }))])).entries[0]
    : undefined;
  const balanceKey = usdcBalanceKey(config, config.lumendropContract);
  const balance = (await readDependents())?.balance;

  const latest = inst.latestLedger;
  const network = networkOf(config);
  const anyKey = "<any funded key>";
  const extendCommand = (target: string) =>
    `stellar contract extend ${target} --ledgers-to-extend ${EXTEND_LEDGERS} --durability persistent --source-account ${anyKey} --network ${network}`;
  const hex = hash ? hash.toString("hex") : "<wasm hash>";
  const balanceTarget = `--id ${balanceKey.sac} --key-xdr ${balanceKey.storageKey.toXDR("base64")}`;
  const entries = [
    { what: "instance", until: instance.liveUntilLedgerSeq, command: extendCommand(`--id ${config.lumendropContract}`) },
    { what: "code", until: code?.liveUntilLedgerSeq, command: extendCommand(`--wasm-hash ${hex}`) },
    { what: "USDC balance", until: balance?.liveUntilLedgerSeq, command: extendCommand(balanceTarget) },
  ];
  const lives = entries.filter((l): l is { what: string; until: number; command: string } => typeof l.until === "number");
  if (!latest || lives.length === 0) throw new Error("the RPC answered without ledger expiry data");

  const daysOf = (until: number) => ((until - latest) * SECONDS_PER_LEDGER) / 86_400;
  if (hash && !code) {
    /* The instance names this code, so it was on the ledger once, and the RPC does not return an
     * archived entry: its absence means it archived. Until 2026-12-14 the missing entry was left out
     * of the list below and the run reported the days of the other two as if all were well. Never a
     * halt: nothing moved, and the state is whole once the entry is restored. */
    alerts.push({
      severity: "page",
      title: CODE_MISSING_TITLE,
      detail:
        `The escrow's instance runs wasm ${hex} and the RPC has no live ledger entry for that code, so it has ` +
        `ARCHIVED: every claim, take-back and return fails until it is restored. Restore it from any funded key: ` +
        `stellar contract restore --wasm-hash ${hex} --durability persistent --source-account ${anyKey} ` +
        `--network ${network} (then extend it: ${extendCommand(`--wasm-hash ${hex}`)}). Nothing is lost and no key is ` +
        `compromised. Runbook: ops/RUNBOOK_STATE_EXPIRY.md.`,
    });
  }
  if (!balance) {
    /* The entry exists from the first deposit on, and the RPC does not return an archived one, so on
     * an escrow that has ever held USDC its absence means it archived. Never a halt: the money is
     * not lost, and a halt would also close the exits that do not touch this entry. */
    alerts.push({
      severity: "page",
      title: USDC_BALANCE_MISSING_TITLE,
      detail:
        `No live ledger entry for the escrow's USDC balance (contract data on the USDC Stellar Asset Contract ` +
        `${balanceKey.sac}, key ["Balance", ${config.lumendropContract}], persistent). Either the escrow has ` +
        `never held USDC, or the entry ARCHIVED and every claim, reclaim and exit that moves USDC out of the escrow ` +
        `fails until it is restored: stellar contract restore ${balanceTarget} --durability persistent ` +
        `--source-account ${anyKey} --network ${network} (then extend it: ${extendCommand(balanceTarget)}). ` +
        `Runbook: ops/RUNBOOK_STATE_EXPIRY.md.`,
    });
  } else {
    // The same entry carries the issuer's flags on the escrow's balance: read them while it is in hand.
    alerts.push(...usdcBalanceAlerts(config, balance.xdr, balanceKey.sac));
  }

  const soonest = lives.reduce((a, b) => (b.until < a.until ? b : a));
  const ledgersLeft = soonest.until - latest;
  const daysLeft = daysOf(soonest.until);
  const summary = lives.map((l) => `${l.what} until ledger ${l.until}, ${daysOf(l.until).toFixed(1)} days`).join("; ");
  const commands = lives.map((l) => `${l.what}: ${l.command}`).join(" ; ");

  if (daysLeft < ttlFloorDays()) {
    alerts.push({
      severity: "page",
      title: STATE_EXPIRY_TITLE,
      detail:
        `The ${soonest.what} entry archives in ${ledgersLeft} ledgers, about ${daysLeft.toFixed(1)} days at ` +
        `${SECONDS_PER_LEDGER}s per ledger (${summary}; latest ledger ${latest}; floor ${ttlFloorDays()} days). ` +
        `Once archived every claim and reclaim fails until the entries are restored. Extend every entry inside the ` +
        `floor now, from any funded key (ops/RUNBOOK_STATE_EXPIRY.md): ${commands}`,
    });
    return true;
  }
  alerts.push({
    severity: "info",
    title: "Escrow contract state expiry",
    detail: `${daysLeft.toFixed(0)} days of rent left (${summary}; latest ledger ${latest}).`,
  });
  return true;
}

async function checkWasmHash(
  config: SponsorConfig,
  alerts: Alert[],
  readInstance: () => Promise<LedgerEntryRead>,
  run: Run,
): Promise<boolean> {
  if (!config.lumendropContract) return true;
  const contract = config.lumendropContract;
  const entryXdr = (await readInstance()).entries[0]?.xdr;
  if (!entryXdr) {
    alerts.push({
      severity: "page",
      title: "Escrow contract instance not found",
      detail: `No instance entry for ${config.lumendropContract}: it may have been archived, or the id is wrong.`,
    });
    return true; // a finding about the escrow, reported: the check itself did its job
  }
  const running = wasmHashOf(entryXdr);
  if (!running) return true; // a SAC, not our contract
  const observed = running.toString("hex");

  const storeKey = `watchdog:wasm:${contract}`;
  // Compared in lower case, as the announced hash below is: a pin pasted in capitals is the same hash, and a
  // mismatch here halts the sponsor.
  const envPin = process.env.LUMENDROP_WASM_HASH?.trim().toLowerCase() || undefined;
  let pinned = envPin ?? null;
  if (!pinned) {
    const pinRead = await kvRead(storeKey);
    // Unreadable is not "no pin yet": taking it for one would re-pin to whatever runs now.
    if (!pinRead.ok) throw new StoreUnavailableError(`the pinned wasm hash could not be read (${pinRead.error})`);
    pinned = pinRead.value;
  }
  if (!pinned) {
    if (run.persist) await kvSet(storeKey, observed);
    return true; // first sighting becomes the baseline
  }
  if (observed === pinned) return true;

  /* An install we announced. Since 0.3.0 every install is proposed on chain seven days ahead, and
   * the operator who approved the proposal sets LUMENDROP_WASM_NEXT to its hash (and deploys) before
   * the install. Then the install itself does not halt the sponsor: it pages once, asking for the
   * re-pin. Any OTHER hash is still the tripwire below. NEXT must be a well-formed hash distinct from
   * the pin, so a mistyped or copied value cannot widen what passes. */
  const next = (process.env.LUMENDROP_WASM_NEXT ?? "").trim().toLowerCase();
  if (/^[0-9a-f]{64}$/.test(next) && next !== pinned && observed === next) {
    alerts.push({
      severity: "page",
      title: WASM_INSTALLED_AS_ANNOUNCED,
      key: `installed:${observed}`,
      detail:
        `${contract} now runs wasm ${observed}, the hash LUMENDROP_WASM_NEXT announced; the pin still says ${pinned}. ` +
        `Not halted: this is the planned install. Re-pin now: set LUMENDROP_WASM_HASH = "${observed}", remove ` +
        `LUMENDROP_WASM_NEXT, and deploy this Worker.`,
    });
    return true;
  }

  /* This tripwire halts the sponsor, exits included, so one answer from one RPC node is not enough
   * to act on: right after an intended upgrade and its re-pin, a lagging node behind the public RPC
   * can still serve the old instance. Read again after a short pause and halt only when the second
   * read still disagrees with the pin; when the two reads disagree with each other, page and wait. */
  await new Promise((resolve) => setTimeout(resolve, run.confirmDelayMs));
  let confirmed: string | null = null;
  let unconfirmedBecause = "";
  try {
    const again = (await readLedgerEntries(config, [instanceKey(contract)])).entries[0]?.xdr;
    confirmed = again ? (wasmHashOf(again)?.toString("hex") ?? null) : null;
    if (!confirmed) unconfirmedBecause = "the second read returned no wasm instance";
  } catch (e) {
    unconfirmedBecause = `the second read failed (${(e as Error).message})`;
  }
  const seconds = run.confirmDelayMs / 1000;
  if (confirmed && confirmed !== pinned) {
    run.wasmRepin = { observed: confirmed, source: envPin ? "env" : "store", storeKey };
    alerts.push({
      // CRITICAL, as ops/RUNBOOK_GOVERNANCE.md section 7 grades it: the code under the escrow changed unannounced.
      severity: "critical",
      title: TRIPWIRE_WASM_CHANGED,
      detail:
        `${contract} now runs wasm ${confirmed}, expected ${pinned}; two reads ${seconds} s apart agree` +
        (confirmed === observed ? "" : ` (the first one saw ${observed})`) +
        `. An upgrade emits no event, so this is the only signal. If you did not just upgrade, ` +
        `the owner key is compromised.`,
    });
    return true;
  }
  alerts.push({
    severity: "page",
    title: WASM_UNCONFIRMED_TITLE,
    detail:
      `One read of ${contract} returned wasm ${observed}, expected ${pinned}, but ` +
      (confirmed === pinned ? `a second read ${seconds} s later returned the pinned hash` : unconfirmedBecause) +
      `. A lagging RPC node is the likely cause, so nothing was halted; the next run reads again. If this ` +
      `repeats, read the instance by hand before trusting it.`,
  });
  return true;
}

/* ------------------------------ who controls the escrow ------------------------------ */

/** The titles of the owner alerts, shared with the offline suite. None of them halts. */
export const OWNER_CHANGED_TITLE = "Escrow OWNER changed";
export const OWNER_SIGNERS_CHANGED_TITLE = "Escrow owner's signers or thresholds CHANGED";
export const OWNER_ACCOUNT_MISSING_TITLE = "Escrow owner account not found on the ledger";
export const OWNER_PIN_INVALID_TITLE = "Escrow owner pin does not parse";
export const OWNER_UNREAD_TITLE = "Escrow owner could not be read";
export const OWNER_INFO_TITLE = "Escrow owner";

/** The store key of the owner baseline, used when LUMENDROP_OWNER_PIN is unset. */
export function ownerBaselineKey(contract: string): string {
  return `watchdog:owner:${contract}`;
}

/**
 * WHO CONTROLS THE ESCROW, as state (threat model Elevation.1, monitor Elevation.1.M.7; the pure
 * half and the reasons are in lib/owner-watch.ts).
 *
 * The owner the instance names, and for a classic account its master weight, thresholds and
 * signers, are put in one line and compared with the line we expect:
 *
 *   - LUMENDROP_OWNER_PIN, the line itself in wrangler.toml. Like the wasm pin it is the stronger
 *     form: whoever can write the store cannot move it, and it costs no request. A deliberate
 *     change of signers is followed by a re-pin and a deploy, and pages until then by design;
 *   - with no pin, a baseline in the store: the first sighting is recorded and later runs compare.
 *
 * CRITICAL and never a halt, for the reason the governance events do not halt: a halt closes the
 * exits too, and what a changed owner can do to escrowed money is what the escrow lets an owner do
 * (pause new escrow, and since 0.3.0 an upgrade only seven days after it was proposed in the open).
 * An upgrade that does land trips the wasm check, which halts.
 *
 * The read is `dependentsReader`'s: nothing is fetched here that the expiry check did not fetch.
 */
async function checkOwner(
  config: SponsorConfig,
  alerts: Alert[],
  readDependents: () => Promise<EscrowDependents | null>,
  run: Run,
): Promise<boolean> {
  if (!config.lumendropContract) return true;
  const contract = config.lumendropContract;
  const deps = await readDependents();
  // A missing instance is already a page from checkWasmHash; this check has nothing to add.
  if (!deps) return true;
  // What the ledger says now, by the same rules the `owner-pin` CLI prints a pin with.
  const seen = observeOwner(deps.owner, deps.ownerAccount);
  if (seen.state === "owner-unread") {
    alerts.push({
      severity: "page",
      title: OWNER_UNREAD_TITLE,
      detail:
        `The instance entry of ${contract} is not one this check can read an owner from (the storage key ["Owner"] ` +
        `holds no address), so who controls the escrow is unobserved. Read it by hand: stellar contract invoke --id ` +
        `${contract} --network ${run.network} --source-account <any funded account> --send=no -- get_owner, then fix ` +
        `ownerOfInstance in lib/owner-watch.ts for the new shape.`,
    });
    return true;
  }
  if (seen.state === "account-unread") {
    alerts.push({
      severity: "page",
      title: OWNER_UNREAD_TITLE,
      detail:
        `The RPC answered the account entry of the escrow's owner ${seen.owner} with something this check cannot read ` +
        `as that account, so its signers and thresholds are unobserved on this run. Read them by hand on Horizon ` +
        `(/accounts/${seen.owner}: signers, thresholds).`,
    });
    return true;
  }
  // `missing`: the owner is an account the ledger has no entry for.
  const missing = seen.state === "account-missing";
  const observed: OwnerControl | null = seen.state === "read" ? seen.control : null;
  const observedLine = observed ? describeControl(observed) : `v1 owner=${deps.owner ?? "none"} (no account entry)`;

  // What we expect: the pin, or the baseline the store keeps.
  const storeKey = ownerBaselineKey(contract);
  const envPin = (process.env.LUMENDROP_OWNER_PIN ?? "").trim();
  let expectedLine = envPin;
  if (!expectedLine) {
    const read = await kvRead(storeKey);
    // Unreadable is not "no baseline yet": taking it for one would re-baseline to whatever is there now.
    if (!read.ok) throw new StoreUnavailableError(`the owner baseline could not be read (${read.error})`);
    expectedLine = (read.value ?? "").trim();
  }
  const source = envPin ? "LUMENDROP_OWNER_PIN" : `the store's baseline (${storeKey})`;
  const repin = envPin
    ? `set LUMENDROP_OWNER_PIN = "${observedLine}" in wrangler.toml and deploy this Worker`
    : `SET ${storeKey} to "${observedLine}" in the store, or better pin it: LUMENDROP_OWNER_PIN = "${observedLine}" in wrangler.toml`;
  if (!expectedLine) {
    // With no store there is nothing to keep a baseline in: say so instead of claiming one.
    const kept = observed && run.persist ? await kvSetBody(storeKey, observedLine) : false;
    const sighting = !run.persist
      ? "would be the baseline on a scheduled run"
      : kept
        ? "is now the baseline"
        : "could NOT be kept as the baseline (no store, or the store refused the write), so a later change would not be noticed";
    alerts.push({
      severity: missing ? "page" : "info",
      title: missing ? OWNER_ACCOUNT_MISSING_TITLE : OWNER_INFO_TITLE,
      detail: missing
        ? `The escrow ${contract} names ${deps.owner} as its owner and the ledger has no such account, and there is no pin or baseline to compare with. Nobody can act as the owner until the account exists.`
        : `${observedLine}. No pin and no baseline yet: this first sighting ${sighting}. Pin it so the store cannot move it: LUMENDROP_OWNER_PIN = "${observedLine}".`,
    });
    return true;
  }
  const expected = parseControl(expectedLine);
  if (!expected) {
    alerts.push({
      severity: "page",
      title: OWNER_PIN_INVALID_TITLE,
      detail:
        `${source} holds "${expectedLine.slice(0, 200)}", which is not a line this check wrote, so who controls the ` +
        `escrow is compared with nothing. The ledger says: ${observedLine}. If that is right, ${repin}.`,
    });
    return true;
  }

  const ifNotYou =
    `If this was not you, the owner keys are in somebody else's hands: follow ops/RUNBOOK_SPONSOR_KEY.md section 4, ` +
    `and remember that an upgrade proposed on the escrow installs only after its seven-day notice and only the ` +
    `owner can cancel it. If it was you, ${repin}.`;
  if (missing) {
    const sameOwner = expected.kind !== "none" && expected.owner === deps.owner;
    alerts.push({
      severity: "critical",
      title: sameOwner ? OWNER_ACCOUNT_MISSING_TITLE : OWNER_CHANGED_TITLE,
      detail: sameOwner
        ? `The escrow ${contract} names ${deps.owner} as its owner and the ledger no longer has that account (it was ` +
          `merged away, or this is the wrong network). Nobody can pause or propose an upgrade until it exists, and an ` +
          `account created again at that address starts with its master key ALONE in control: the signers and ` +
          `thresholds we expected (${expectedLine}) are gone. ${ifNotYou}`
        : `The escrow ${contract} now names ${deps.owner} as its owner, expected ${expected.kind === "none" ? "none" : expected.owner} ` +
          `(${source}), and the ledger has no account at the new address. ${ifNotYou}`,
    });
    return true;
  }
  const control = observed as OwnerControl;
  const changes = controlChanges(expected, control);
  if (changes.length === 0) {
    alerts.push({ severity: "info", title: OWNER_INFO_TITLE, detail: `${observedLine}; ${describeActing(control)}. As expected (${envPin ? "pinned" : "the store's baseline"}).` });
    return true;
  }
  const ownerMoved = (expected.kind === "none" ? "none" : expected.owner) !== (control.kind === "none" ? "none" : control.owner);
  alerts.push({
    severity: "critical",
    title: ownerMoved ? OWNER_CHANGED_TITLE : OWNER_SIGNERS_CHANGED_TITLE,
    detail:
      `Who controls the escrow ${contract} is not what ${source} expects: ${changes.join("; ")}. ` +
      `Expected: ${expectedLine}. On the ledger: ${observedLine}. ` +
      (ownerMoved
        ? ``
        : `No contract event marks a change of signers, so this reading is the only signal. `) +
      ifNotYou,
  });
  return true;
}

/**
 * The day's sponsor fee budget (lib/caps.ts, SOW 2 D3 item b): a page at 75 percent, so a top-up
 * or a look at who is spending it happens before new links are refused (from 80 percent on) and,
 * at the whole of it, every value route, with "today's sponsor fee budget is spent". The title carries no number (the cooldown keys off the title).
 */
async function checkFeeBudget(alerts: Alert[], run: Run): Promise<boolean> {
  const reading = await readSponsorFeeDay(feeBudgetFromEnv(run.network), run.now);
  if (reading.spentStroops === null) {
    alerts.push({
      severity: "info",
      title: "Sponsor fee budget unreadable",
      detail: `The fee counter for ${reading.day} could not be read; the routes bound it per isolate meanwhile.`,
    });
    return true; // informational by design: the routes bound the spend per isolate meanwhile
  }
  const spent = stroopsToXlm(reading.spentStroops);
  const max = stroopsToXlm(reading.maxStroops);
  // Below the four fifths at which new links are refused (lib/caps.ts, valueInFeeBudget): the page
  // has to come before people are turned away, not after.
  if ((reading.used ?? 0) >= 0.75) {
    alerts.push({
      severity: "page",
      title: "Sponsor fee budget nearly spent",
      detail:
        `${spent} of ${max} XLM in fee bids used on ${reading.day} (${Math.round((reading.used ?? 0) * 100)} percent). ` +
        `From four fifths on new links are refused, and at the whole of it every value route, until UTC midnight. ` +
        `Raise MAX_DAY_FEE_XLM only if the spend is honest; ` +
        `otherwise find who is spending it (the rate limiter and the halt switch are the stops).`,
    });
    return true;
  }
  alerts.push({ severity: "info", title: "Sponsor fee budget", detail: `${spent} of ${max} XLM used on ${reading.day}.` });
  return true;
}

/* ------------------------------ the return sweep's backlog ------------------------------ */

/** The titles of the return alerts, shared with the offline suite. None of them halts. */
export const RETURNS_PARKED_TITLE = "Expired links could not be returned and are PARKED";
export const RETURNS_OVERDUE_TITLE = "Expired links are overdue for their return";
export const RETURNS_WAIT_FOR_UPGRADE_TITLE = "Returns wait for the escrow upgrade";
export const RETURNS_INFO_TITLE = "Return sweep";

/** A waiting link this far past its time means the sweep is not keeping up: 24 scheduled runs. */
export const RETURNS_OVERDUE_AFTER_SECONDS = 6 * 60 * 60;
/** The sweep runs every fifteen minutes; a stamp older than this means it has stopped running. */
export const RETURN_SWEEP_STALE_AFTER_SECONDS = 60 * 60;
/** A parked count that has not changed is mailed again after this long. */
export const RETURNS_PARKED_HOLD_MS = 7 * 24 * 60 * 60 * 1000;

/** One line about the last scheduled sweep, from its stamp. */
function describeSweep(stamp: Record<string, unknown> | null, nowSeconds: number): { line: string; ageSeconds: number | null; stopped: string | null } {
  if (!stamp) return { line: "no scheduled sweep has left a stamp", ageSeconds: null, stopped: null };
  const at = typeof stamp.at === "string" ? Date.parse(stamp.at) : Number.NaN;
  const ageSeconds = Number.isFinite(at) ? Math.max(0, nowSeconds - Math.floor(at / 1000)) : null;
  const n = (k: string): string => (typeof stamp[k] === "number" ? String(stamp[k]) : "?");
  const stopped = typeof stamp.stopped === "string" && stamp.stopped ? stamp.stopped : null;
  const when = ageSeconds === null ? "at an unreadable time" : `${Math.round(ageSeconds / 60)} minutes ago (${String(stamp.at)})`;
  return {
    line:
      `the last sweep ran ${when}: looked at ${n("looked")}, returned ${n("returned")}, unconfirmed ${n("unconfirmed")}, ` +
      `parked ${n("parked")}${stopped ? `, and stopped early because ${stopped}` : ""}`,
    ageSeconds,
    stopped,
  };
}

/**
 * THE RETURN SWEEP'S BACKLOG (threat model DoS.8, monitor DoS.8.M.1).
 *
 * "The money comes back by itself" is a scheduled job (lib/return-sweep.ts), and until 2026-12-12 a
 * job that fell behind told nobody: `/health` counted the parked and the due links and no alert read
 * the count. Two states need a person:
 *
 *   - PARKED. A link is parked after twenty tries six hours apart (five days) at paying its sender
 *     back: the sender's account cannot receive USDC, the entry archived, or the fee stayed over its
 *     ceiling. No scheduled run reads a parked row again. The money is still in the escrow for that
 *     sender and nothing here can move it anywhere else. It can stay so for good, so the page is
 *     counted by the NUMBER parked: mailed when that changes and once a week while it does not.
 *   - OVERDUE. A link past its time for more than six hours, with the sweep due every quarter hour:
 *     the sweep is halted, out of its day's budget, failing, or behind a queue longer than two
 *     returns a run can drain. A condition, raised until it clears, with the last run's own words.
 *
 * ONE planned state is not a page: an escrow older than LumenDrop 0.4.0 has no return entrypoint,
 * every run says so in its stamp, and senders take expired links back themselves as they always
 * could. That is an info line until the upgrade is installed.
 *
 * One store round trip, no ledger read: the index is not a record of money, and a wrong row in it
 * can delay a return and never move one (lib/return-index.ts). A store that cannot answer is the
 * store outage's one line, not a page of its own.
 */
async function checkReturns(config: SponsorConfig, alerts: Alert[], run: Run): Promise<boolean> {
  // No escrow, or no store: there is no index, so the sweep returns nothing and there is nothing to read.
  if (!config.lumendropContract || !kvConfigFromEnv()) return true;
  const scope = { network: run.network, contract: config.lumendropContract };
  const nowSeconds = Math.floor(run.now / 1000);
  let backlog;
  try {
    backlog = await returnBacklog(scope, nowSeconds);
  } catch (e) {
    throw new StoreUnavailableError(`the return index could not be read (${(e as Error).message})`);
  }
  const sweep = describeSweep(backlog.lastSweep, nowSeconds);
  const counts = `${backlog.waiting} waiting, ${backlog.due} due now, ${backlog.parked} parked`;

  if (backlog.parked > 0) {
    alerts.push({
      severity: "page",
      title: RETURNS_PARKED_TITLE,
      key: `parked-${backlog.parked}`,
      holdMs: RETURNS_PARKED_HOLD_MS,
      detail:
        `${backlog.parked} expired ${backlog.parked === 1 ? "link has" : "links have"} used up twenty tries at going back to ` +
        `${backlog.parked === 1 ? "its sender" : "their senders"} and no scheduled run looks at ${backlog.parked === 1 ? "it" : "them"} again. ` +
        `The money is still in the escrow for the sender, and nothing can pay it to anybody else. The usual cause is a ` +
        `sender whose account can no longer receive USDC (closed, or its trustline removed); an archived entry or a fee ` +
        `over its ceiling look the same from here. Which links: the store's sorted set ${parkedKey(scope)} (members ` +
        `d:<link id> and p:<link id>, the score is when each was parked), and the sweep's log line for each says why. ` +
        `What helps: once the sender can receive again, their own take-back works, and POST /v2-return {linkHex, kind} ` +
        `tries the return at once and, if it is still refused, gives the link twenty more scheduled tries. Mailed when ` +
        `the number changes and once a week while it does not. (${counts}; ${sweep.line}.)`,
    });
  }

  const overdueSeconds = backlog.oldestDueAt !== null && backlog.oldestDueAt <= nowSeconds ? nowSeconds - backlog.oldestDueAt : 0;
  const sweepRuns = sweep.ageSeconds !== null && sweep.ageSeconds <= RETURN_SWEEP_STALE_AFTER_SECONDS;
  if (overdueSeconds > RETURNS_OVERDUE_AFTER_SECONDS) {
    const hours = (overdueSeconds / 3600).toFixed(1);
    const oldest = new Date((backlog.oldestDueAt ?? 0) * 1000).toISOString();
    if (sweepRuns && sweep.stopped === SWEEP_STOPPED_UNSUPPORTED) {
      alerts.push({
        severity: "info",
        title: RETURNS_WAIT_FOR_UPGRADE_TITLE,
        detail:
          `${backlog.due} expired ${backlog.due === 1 ? "link waits" : "links wait"} for a return the installed escrow cannot make ` +
          `yet (it is older than LumenDrop 0.4.0); the oldest has waited ${hours} hours, since ${oldest}. Until the upgrade ` +
          `is installed each sender takes an expired link back themselves, as before. (${counts}; ${sweep.line}.)`,
      });
    } else {
      const cause = !sweepRuns
        ? `The sweep itself has stopped: ${sweep.line}. It is skipped while the sponsor is halted, and it needs its own ` +
          `Cron Trigger (lib/schedule.ts)`
        : sweep.stopped
          ? `The sweep runs and ends early: ${sweep.line}`
          : `The sweep runs and the queue is longer than it drains (two returns a run): ${sweep.line}`;
      alerts.push({
        severity: "page",
        title: RETURNS_OVERDUE_TITLE,
        detail:
          `${backlog.due} expired ${backlog.due === 1 ? "link is" : "links are"} past ${backlog.due === 1 ? "its" : "their"} time and still in the ` +
          `escrow; the oldest has waited ${hours} hours, since ${oldest} (the sweep is due every 15 minutes and this pages ` +
          `past ${RETURNS_OVERDUE_AFTER_SECONDS / 3600} hours). ${cause}. Nothing is lost: each sender can take their link ` +
          `back themselves at any time, and anybody may call the escrow's return for an expired link. Check the halt ` +
          `(/health), the day's fee budget, and the Worker's log for [return-sweep] lines. (${counts}.)`,
      });
    }
  } else if (backlog.parked === 0) {
    alerts.push({ severity: "info", title: RETURNS_INFO_TITLE, detail: `${counts}; ${sweep.line}.` });
  }
  return true;
}

/** The Worker's own key on Base holds less than the mints it has to be good for. */
export const BASE_MINTER_LOW_TITLE = "Base minter balance LOW";
/** Transfers that left Stellar over an hour ago and that nobody has minted on Base. */
export const BASE_MINTS_OWED_TITLE = "Transfers to Base are waiting for their mint";
/** CCTP_BASE_MINTER_KEY holds something no account derives from: the Worker mints nothing with it. */
export const BASE_MINTER_KEY_TITLE = "Base minter key is set and unusable";
export const BASE_MINTER_INFO_TITLE = "Base minter";

/** Wei as ETH with six decimals, cut and never rounded up: a balance is not shown as more than it is. */
function eth(wei: bigint): string {
  const [whole, frac = ""] = formatEther(wei).split(".");
  return `${whole}.${frac.slice(0, 6).padEnd(6, "0")}`;
}

/**
 * The Worker's own key on Base (lib/cctp-base-mint.ts): the account that pays for the second half of a
 * transfer to Base when Circle's forwarding does not. Two things about it are nobody's to see otherwise:
 *
 *   - LOW. Under what CCTP_BASE_MIN_FUNDED_MINTS mints can cost, the quote stops offering such a
 *     transfer. Nobody sees an error, so nobody tells the operator.
 *   - OWED. A transfer that left Stellar (the USDC is burned there) and has not arrived on Base. Circle
 *     attests one in seconds and the sweep mints it within a quarter of an hour, so an hour is far
 *     outside the ordinary: Base turns the Worker away, gas is over its ceiling, the day's limit is
 *     spent, the sponsor is halted, or the Worker declined the burn or had its mint revert and will not
 *     try again. Raised until somebody mints it, by hand if need be: nothing else can be lost here.
 *
 * Only a Worker that holds the key has anything to check: the mainnet Worker has none. A page, never a
 * halt: stopping the sponsor would stop the very mint the recipient waits for. Burns that Circle
 * forwards are not in the list (lib/cctp-base-mint.ts `owed`).
 */
async function checkBaseMinter(config: SponsorConfig, alerts: Alert[], run: Run): Promise<boolean> {
  const cfg = baseMintConfigFromEnv(run.network);
  const address = minterAddress(cfg);
  if (cfg.keyMalformed || (cfg.key && !address)) {
    alerts.push({
      severity: "page",
      title: BASE_MINTER_KEY_TITLE,
      detail:
        `CCTP_BASE_MINTER_KEY is set and is not a private key any account has (64 hex characters, with or without 0x), so this ` +
        `Worker mints nothing on Base and the claim screen offers a transfer there only where Circle forwards it. Set the ` +
        `secret again (wrangler secret put CCTP_BASE_MINTER_KEY), or delete it to switch the feature off.`,
    });
    return true;
  }
  if (!address || !kvConfigFromEnv()) return true; // off: no key, or no store to keep its records in

  let minter: MinterReading;
  try {
    minter = await readMinter(config, cfg, address, run.now);
  } catch (e) {
    throw new StoreUnavailableError(`the transfers waiting for their mint on Base could not be read (${(e as Error).message})`);
  }
  const base = `${cfg.pins.base.name} (chain ${cfg.pins.base.chainId})`;

  const owed = minter.owed;
  if (owed.length > 0) {
    const hours = ((run.now - owed[0]!.at) / 3_600_000).toFixed(1);
    const named = owed.slice(0, 3).map((o) => o.hash);
    const more = owed.length - named.length;
    const full = owed.length === OWED_READ_MAX; // the reading stops there
    alerts.push({
      severity: "page",
      title: BASE_MINTS_OWED_TITLE,
      detail:
        (owed.length === 1
          ? `A transfer to ${base} left Stellar ${hours} hours ago and has not been minted there. Its burn on Stellar: ${named[0]}. `
          : `${full ? "At least " : ""}${owed.length} transfers to ${base} left Stellar more than an hour ago and have not been minted ` +
            `there; the oldest ${hours} hours ago. Their burns on Stellar, oldest first: ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}. `) +
        (minter.why === null
          ? `Nothing this check reads stands in the way of a mint now: the Worker's log lines [base-mint] and [base-mint-sweep], every ` +
            `quarter of an hour, say what does. A burn it declined and a mint that reverted are not tried again. `
          : `This Worker offers no mint right now: ${minter.why}. `) +
        `Nothing is lost: once Circle has attested a burn anybody can finish it. GET /cctp-burn/status?hash=<burn> then answers ` +
        `with the message and the attestation that receiveMessage on Circle's MessageTransmitterV2 ` +
        `(${cfg.pins.base.messageTransmitterV2}) takes. One the Worker no longer tries is taken off this list by hand once it is ` +
        `minted: ZREM ${baseMintKeys(run.network, run.now).owed} <burn>.`,
    });
  }

  if (minter.balance === null) {
    const why = minter.unread?.why ?? "Base did not say what it holds";
    throw minter.unread?.busy === false ? new Error(why) : new SourceBusyError(why);
  }
  const held = `${address} holds ${eth(minter.balance)} ETH on ${base}`;
  const floor = `${cfg.minFundedMints === 1 ? "one mint" : `${cfg.minFundedMints} mints`} can cost ${eth(minter.needed)} ETH at the gas ceiling (CCTP_BASE_MIN_FUNDED_MINTS)`;
  if (minter.balance < minter.needed) {
    alerts.push({
      severity: "page",
      title: BASE_MINTER_LOW_TITLE,
      detail:
        `${held}, and ${floor}. Under that the Worker offers no mint of its own: a new transfer to Base goes only where Circle ` +
        `forwards it, and one already on its way may wait. Send ETH to that address on ${base}.`,
    });
  } else if (owed.length === 0) {
    alerts.push({
      severity: "info",
      title: BASE_MINTER_INFO_TITLE,
      detail: `${held}; ${floor}. No transfer waits for its mint.${minter.why === null ? "" : ` None would be offered right now: ${minter.why}.`}`,
    });
  }
  return true;
}

/** The NEAR relayer's float is under NEAR_RELAYER_MIN_NEAR. The number stays out of the title (the cooldown keys off it). */
export const NEAR_RELAYER_LOW_TITLE = "NEAR relayer balance below the floor";

/**
 * The NEAR rail's relayer float (lib/near-relay.ts): the account that pays NEAR gas for relayed link
 * creations and reclaims, read through the NEAR JSON-RPC with the same retry and busy-source rules
 * as the Soroban reads (rpcCall). Only a Worker whose environment names the NEAR rail has anything
 * to check: the mainnet Worker has none, and this completes with nothing to do, so the full-run
 * stamp never waits on a rail that is not there. A page, never a halt: a relayer that cannot pay
 * refuses on its own, and a halt here would also stop the Stellar exits.
 */
export async function checkNearRelayer(alerts: Alert[]): Promise<boolean> {
  const near = nearConfigFromEnv();
  if (!near.configured) return true;
  const { rpcUrl, relayerAccountId, minNear } = near.config;
  const view = await rpcCall<{ amount?: unknown }>(rpcUrl, "query", {
    request_type: "view_account",
    finality: "final",
    account_id: relayerAccountId,
  });
  const amount = view.amount;
  if (typeof amount !== "string" && typeof amount !== "number") {
    throw new Error(`view_account ${relayerAccountId}: the RPC answered without an amount`);
  }
  let yocto: bigint;
  try {
    yocto = typeof amount === "number" ? BigInt(Math.trunc(amount)) : BigInt(amount);
  } catch {
    throw new Error(`view_account ${relayerAccountId}: the amount is not an integer (${String(amount).slice(0, 40)})`);
  }
  const held = formatNear(yocto);
  if (yocto < minNearYocto(minNear)) {
    alerts.push({
      severity: "page",
      title: NEAR_RELAYER_LOW_TITLE,
      detail:
        `${relayerAccountId} holds ${held} NEAR (floor ${minNear}, NEAR_RELAYER_MIN_NEAR). Top it up from the testnet ` +
        `faucet or a funded account, or /near/relay starts failing on the relayer's own balance; the caps ` +
        `(NEAR_RELAY_PER_DAY, NEAR_RELAY_PER_SENDER_PER_DAY) bound how fast it drains.`,
    });
  } else {
    alerts.push({ severity: "info", title: "NEAR relayer balance", detail: `${relayerAccountId} holds ${held} NEAR (floor ${minNear}).` });
  }
  return true;
}

/* ---------------------------------- alerting ---------------------------------- */

/**
 * How long a given alert stays quiet after it has been emailed once.
 *
 * The watchdog runs every 15 minutes, and a condition worth paging about is usually one that
 * persists for hours: a float that needs topping up, a wasm hash that no longer matches. With
 * no memory between runs, every one of those emailed the same paragraph four times an hour
 * until someone fixed it — which does not make the problem more visible, it makes the next
 * alert easier to ignore. The condition is still logged on every run; only the email is held.
 */
function alertCooldownMs(): number {
  const raw = process.env.ALERT_COOLDOWN_MINUTES;
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN;
  return (Number.isFinite(n) && n > 0 ? n : 360) * 60_000;
}

/** A stable identity for an alert: the title, which does not carry the changing numbers. */
function alertSlug(title: string): string {
  return title.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
}

/**
 * What the cooldown counts an alert by: its title, or for an alert raised once per event (`key`) the
 * title and that event. Counting a one-shot alert by its title alone lost pages: on 2026-12-11 a
 * second upgrade proposal (a different wasm hash) was raised fifteen minutes after the first one was
 * mailed, the cooldown held it as a repeat, and since an event is raised only in the run that scans
 * its ledger, that page was never sent at all.
 */
export function cooldownSlug(alert: Alert): string {
  const title = alertSlug(alert.title);
  if (!alert.key) return title;
  const key = alert.key.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 64);
  return key ? `${title.slice(0, 40)}-${key}` : title;
}

/**
 * Drop alerts that were already emailed inside the cooldown, and reset the clock for any that
 * have since cleared, so a problem that comes back pages immediately instead of serving out a
 * stale silence. Fails OPEN: if the store is unreachable we send, because a missed page is
 * worse than a duplicate one.
 *
 * An alert is counted by `cooldownSlug`: its title, or for a one-shot event alert the title and the
 * event, so a different event under the same title is never mistaken for a repeat.
 *
 * It does NOT start the cooldown: `markAlerted` does, once Resend has accepted the email. Stamping
 * here, before the send, let one failed send silence that page for six hours. `force` lets an alert
 * through whatever its cooldown says: the watchdog forces a halt that is NEW (the halt key was absent
 * before this run wrote it), because the email of the previous halt says nothing about this one.
 */
export async function withoutRepeats(
  alerts: Alert[],
  network: StellarNetwork,
  opts: { now?: number; force?: (a: Alert) => boolean } = {},
): Promise<Alert[]> {
  const now = opts.now ?? Date.now();
  /* Only CONDITIONS take part in the clear-and-reset bookkeeping below. A one-shot event is raised in
   * the one run that reads it and absent from the next, so resetting its stamp on absence would make
   * its cooldown last a single run: a scan that reads the same ledgers again (a lost cursor) mailed
   * the same proposal twice. Its stamp lives under its own expiring key instead (`markAlerted`). */
  const active = new Set(alerts.filter((a) => !a.key).map(cooldownSlug));
  const memory = memoryOf(network);

  /* Namespaced by network (D3). These keys were `watchdog:alerting` and `watchdog:alerted:<slug>`
   * for both Workers, and the two very likely share one store: a testnet float alert stamped the
   * cooldown that the MAINNET float alert then read, and the mainnet email stayed unsent for six
   * hours. Each network now keeps its own clock. */
  const prefix = `watchdog:${network}`;
  const previousRead = await kvRead(`${prefix}:alerting`);
  const previous = previousRead.ok ? (previousRead.value ?? "") : "";
  /* A page that cleared resets its clock, in the store and in this isolate's memory alike: the
   * memory's stamps are listed too, because a page mailed during a store outage was never written
   * to the store's list, and once the outage is over it must be free to page again when it recurs. */
  for (const slug of new Set([...previous.split(",").filter(Boolean), ...memory.alerted.keys()])) {
    if (!active.has(slug)) {
      await kvSet(`${prefix}:alerted:${slug}`, "0");
      memory.alerted.delete(slug);
    }
  }
  await kvSet(`${prefix}:alerting`, [...active].join(","));

  const due: Alert[] = [];
  for (const a of alerts) {
    if (opts.force?.(a)) {
      due.push(a);
      continue;
    }
    const slug = cooldownSlug(a);
    if (a.key) {
      if (await eventDue(a, network, now, a.holdMs ?? alertCooldownMs())) due.push(a);
      continue;
    }
    /* The stamp the store keeps, or, while the store cannot be read, the one this isolate kept when
     * it mailed (markAlerted): the store's outage is exactly when a page would otherwise be mailed on
     * every run. The later of the two counts; a stamp the store has reset to 0 wins nothing. */
    const stored = Number.parseInt((await kvGet(`${prefix}:alerted:${slug}`)) ?? "0", 10);
    const remembered = memory.alerted.get(slug) ?? 0;
    const last = Math.max(Number.isFinite(stored) && stored > 0 ? stored : 0, remembered);
    if (last > 0 && now - last < alertCooldownMs()) continue;
    due.push(a);
  }
  return due;
}

/**
 * Start the cooldown of alerts that were DELIVERED: only after Resend answered 2xx, so a failed send
 * is retried next run. Kept in the store and in this isolate's memory, so a store that cannot be
 * written does not re-mail the same page on every run while it lasts.
 */
export async function markAlerted(alerts: Alert[], network: StellarNetwork, now = Date.now(), holdMs = alertCooldownMs()): Promise<void> {
  const memory = memoryOf(network);
  // An event is held until its hold runs out; the ones that have are dropped so the map stays small.
  for (const [slug, until] of memory.events) if (until <= now) memory.events.delete(slug);
  // An alert that names its own hold keeps it; the caller's `holdMs` is for the ones that do not.
  const slugs = new Map(alerts.map((a) => [cooldownSlug(a), a.key ? (a.holdMs ?? holdMs) : null] as const));
  for (const [slug, eventHoldMs] of slugs) {
    if (eventHoldMs !== null) {
      memory.events.set(slug, now + eventHoldMs);
      await kvSetExpiring(`watchdog:${network}:event:${slug}`, String(now), eventHoldMs / 1000);
    } else {
      memory.alerted.set(slug, now);
      await kvSet(`watchdog:${network}:alerted:${slug}`, String(now));
    }
  }
}

/**
 * Whether a one-shot event page is due: not mailed inside `holdMs`, by the store's stamp (which also
 * expires on its own) or by this isolate's, which is what holds it while the store cannot be read.
 */
async function eventDue(a: Alert, network: StellarNetwork, now: number, holdMs: number): Promise<boolean> {
  const slug = cooldownSlug(a);
  if ((memoryOf(network).events.get(slug) ?? 0) > now) return false;
  const stored = Number.parseInt((await kvGet(`watchdog:${network}:event:${slug}`)) ?? "0", 10);
  return !(Number.isFinite(stored) && stored > 0 && now - stored < holdMs);
}

/**
 * Mail one-shot event pages (each with a `key`) from a job that is not the watchdog run, such as the
 * state-expiry keeper (lib/expiry-keeper.ts). Only the events' own stamps are read and written:
 * `withoutRepeats` would count every watchdog condition this caller knows nothing about as cleared
 * and reset its clock, so the next watchdog run would mail it again. A page without a key is a
 * condition, which belongs to the watchdog, and is not mailed from here. `holdMs` is how long the same
 * event stays quiet (a key that carries the day and a 24-hour hold mail once a day). Returns what was
 * mailed; nothing when delivery is not configured.
 */
export async function mailEventAlerts(
  alerts: Alert[],
  network: StellarNetwork,
  opts: { now?: number; holdMs?: number } = {},
): Promise<Alert[]> {
  const now = opts.now ?? Date.now();
  const holdMs = opts.holdMs ?? alertCooldownMs();
  const events = alerts.filter((a) => a.key && a.severity !== "info");
  if (events.length === 0 || !alertingStatus().configured) return [];
  const due: Alert[] = [];
  for (const a of events) if (await eventDue(a, network, now, holdMs)) due.push(a);
  if (due.length === 0 || !(await emailAlerts(due, network))) return [];
  await markAlerted(due, network, now, holdMs);
  return due;
}

/**
 * Whether the email path is wired at all. Exported so an operator can read it from /health
 * instead of inferring it from an inbox that has been quiet for a month: a watchdog with no
 * delivery keys is silent for exactly the same reason a healthy one is, and the two have to be
 * told apart from the outside. Whether the provider TAKES the mail is `lastOwnerMail` beside it.
 */
export function alertingStatus(): AlertingStatus {
  const missing: string[] = [];
  if (!process.env.RESEND_API_KEY) missing.push("RESEND_API_KEY");
  if (!(process.env.ALERT_NOTIFY_TO ?? process.env.FEEDBACK_NOTIFY_TO)) {
    missing.push("ALERT_NOTIFY_TO (or FEEDBACK_NOTIFY_TO)");
  }
  return { configured: missing.length === 0, missing };
}

/** True only when Resend accepted the email (2xx); the caller starts the cooldown on nothing less. */
async function emailAlerts(alerts: Alert[], network: string): Promise<boolean> {
  const key = process.env.RESEND_API_KEY;
  const to = process.env.ALERT_NOTIFY_TO ?? process.env.FEEDBACK_NOTIFY_TO;
  if (!key || !to || alerts.length === 0) return false;
  // Critical first: the subject names the first alert, and a scheduled upgrade must not sit behind a float line.
  const rank = (a: Alert) => (a.severity === "critical" ? 0 : a.severity === "page" ? 1 : 2);
  const ordered = [...alerts].sort((a, b) => rank(a) - rank(b));
  const first = ordered[0]!;
  const body = ordered.map((a) => `[${a.severity.toUpperCase()}] ${a.title}\n${a.detail}`).join("\n\n");
  try {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${key}`, "content-type": "application/json" },
      body: JSON.stringify({
        from: process.env.RESEND_FROM ?? "Lumenia Watchdog <onboarding@resend.dev>",
        to: [to],
        subject:
          `${first.severity === "critical" ? "CRITICAL: " : ""}Lumenia ${network} alert: ${first.title}` +
          (ordered.length > 1 ? ` (+${ordered.length - 1} more)` : ""),
        text: body,
      }),
    });
    if (!res.ok) console.log(`[watchdog] resend returned ${res.status}`);
    await recordOwnerMail(res.status, network); // never throws, so the catch below is the mail's alone
    return res.ok;
  } catch (e) {
    console.log(`[watchdog] alert email failed: ${(e as Error).message}`);
    await recordOwnerMail(null, network);
    return false;
  }
}

/** The auto-halt page when the halt landed: how to resume, and for a wasm change what to pin FIRST. */
function haltedDetail(network: StellarNetwork, why: string, run: Run, forbiddenOp: boolean, scanMoved: boolean): string {
  const del = (key: string) => `curl -H "authorization: Bearer $KV_REST_API_TOKEN" "$KV_REST_API_URL/del/${key}"`;
  const parts = [`Every value route on ${network} answers 503 from now (key ${haltKey(network)}). Tripwire: ${why}.`];
  if (run.wasmRepin) {
    /* The env pin wins over everything (checkWasmHash), so deleting the halt key while it still
     * names the old hash buys fifteen minutes: the next run compares again and halts again. */
    const r = run.wasmRepin;
    parts.push(
      r.source === "env"
        ? `If the upgrade was yours: FIRST set LUMENDROP_WASM_HASH = "${r.observed}" in the ` +
            `${network === "mainnet" ? "[env.mainnet.vars]" : "[vars]"} block of apps/sponsor/wrangler.toml and deploy ` +
            `this Worker, THEN resume. Resuming first only lasts until the next run, which sees the old pin and halts again.`
        : `If the upgrade was yours: FIRST record the new baseline ` +
            `(curl -H "authorization: Bearer $KV_REST_API_TOKEN" "$KV_REST_API_URL/set/${r.storeKey}/${r.observed}", ` +
            `or pin LUMENDROP_WASM_HASH and deploy), THEN resume. Resuming first only lasts until the next run.`,
    );
  }
  if (forbiddenOp) {
    parts.push(
      `For the sponsor-sourced operation: confirm it was not you (the KMS cutover's and every rotation's SetOptions ` +
        `trip this by design).` +
        (scanMoved
          ? ` This run has already moved its scan past that operation, so resuming does not trip on it again; the next SetOptions will.`
          : ` The scan cursor did not move past that operation, so the next run finds it again and re-halts.`),
    );
  }
  parts.push(`To resume: ${del(haltKey(network))} and ${del(haltReasonKey(network))}. Runbook: ops/RUNBOOK_SPONSOR_KEY.md section 4.`);
  return parts.join(" ");
}

/**
 * Run every check. Never throws: a watchdog that crashes is a watchdog that stops watching, so
 * a failing check becomes its own PAGE. A check that cannot run leaves the thing it watches
 * unobserved, and an unobserved contract reads exactly like a quiet one — only `page` is
 * emailed, so anything less would leave the blind spot in a log nobody reads.
 */
export async function runWatchdog(
  config: SponsorConfig,
  sponsorPublicKey: string,
  opts: WatchdogOptions = {},
): Promise<WatchdogReport> {
  const alerts: Alert[] = [];
  const checked: string[] = [];
  /* Every key this run writes, the halt included, follows the CONFIG it was handed, never the
   * process environment: the page names the key the run wrote, whatever shell started it. */
  const network = networkOf(config);
  const now = opts.now ?? Date.now();
  const run: Run = {
    network,
    now,
    persist: opts.heartbeat === true,
    confirmDelayMs: opts.confirmDelayMs ?? WASM_CONFIRM_DELAY_MS,
    opsCursors: [],
  };
  const readInstance = instanceReader(config, config.lumendropContract ?? "");
  const readDependents = dependentsReader(config, readInstance);

  /* AUTO-HALT, on the two key-compromise tripwires and nothing else (see the constants), and only
   * when the caller allows it (`autoHalt`, which only the Worker's scheduled run passes). The halt
   * goes through the same store key the kill switch reads, namespaced to the network of the CONFIG,
   * so a testnet watchdog can never stop the mainnet sponsor. A store without a key, or a store that
   * refuses the write, leaves the page as the only answer, and the page says so.
   *
   * It is WRITTEN the moment a tripwire is raised, before any remaining read: right after the page
   * of operations that raised it (checkSponsorAccount), and right after the check that raised it.
   * On the Workers Free plan a cron run gets 10 ms of CPU and 50 subrequests, and the run that
   * finds a theft is the long one (a backlog of pages, the wasm confirm read, the emails); written
   * at the end, the halt died with any run cut off before it. The PAGE is still built at the end,
   * from everything the run found. One write per distinct tripwire list: a second tripwire later in
   * the run rewrites the halt so its reason names both, and a store that refuses is not asked again
   * on every page (the next run retries, as before). */
  let autoHalted = false;
  let attemptedWhy = "";
  let haltFailure = "";
  /** The halt key before this run's first write (undefined: not read yet). A halt is NEW when it was absent. */
  let before: boolean | null | undefined;
  const tripwireWhy = (): string =>
    [...new Set(alerts.filter((a) => isAutoHaltTripwire(a.title)).map((a) => a.title))].join("; ");
  const haltNow = async (): Promise<void> => {
    if (!opts.autoHalt) return;
    const why = tripwireWhy();
    if (!why || why === attemptedWhy) return;
    attemptedWhy = why;
    if (before === undefined) before = await storeHaltIsSet(network); // asked before the write
    try {
      if (await setHalt(network, `watchdog auto-halt: ${why}`, now)) {
        autoHalted = true;
        haltFailure = "";
      }
    } catch (e) {
      haltFailure = (e as Error).message;
    }
  };
  run.haltNow = haltNow;

  /* BLIND CHECKS (see SourceBusyError). When each check began failing on busy sources, in ONE store
   * key, so a run costs one read and, only when something changed, one write. A store that cannot be
   * read, or no store at all, leaves no memory of earlier runs, and then a failed check pages at once,
   * as before: the grace never outlives the record it depends on (and a store that refuses the write
   * pages the failures that waited on it, below). Only the Worker's scheduled run (persist) uses it;
   * an operator's run reports every failure as a page. */
  const blindKey = `watchdog:${network}:blind`;
  let blindKnown = false;
  let blindBefore: Record<string, number> = {};
  /** The store could not answer the blind ledger: evidence of a store outage even if no check needed a cursor. */
  let blindUnreadable = false;
  if (run.persist && kvConfigFromEnv()) {
    const read = await kvRead(blindKey);
    if (read.ok) {
      blindKnown = true;
      try {
        const parsed = JSON.parse(read.value ?? "{}") as unknown;
        if (parsed && typeof parsed === "object") blindBefore = parsed as Record<string, number>;
      } catch {
        blindBefore = {};
      }
    } else {
      blindUnreadable = true;
    }
  }
  const blindNow: Record<string, number> = {};
  /** The failures this run let wait as info lines, each resting on its start time in the ledger. */
  const waiting: Array<{ alert: Alert; slug: string; since: number; lead: string; why: string }> = [];
  /** The checks this scheduled run skipped because the STORE could not answer (StoreUnavailableError), folded into one line below. */
  const storeSkipped: Array<{ check: string; why: string }> = [];
  const checkFailed = (title: string, lead: string, e: unknown): void => {
    const why = (e as Error).message;
    if (e instanceof StoreUnavailableError && run.persist) {
      storeSkipped.push({ check: title.replace(/^Watchdog check failed: /, ""), why });
      return;
    }
    if (!(e instanceof SourceBusyError) || !run.persist || !blindKnown) {
      alerts.push({ severity: "page", title, detail: `${lead}: ${why}` });
      return;
    }
    const slug = alertSlug(title);
    const seen = Number(blindBefore[slug]);
    const since = Number.isFinite(seen) && seen > 0 && seen <= now ? seen : now;
    blindNow[slug] = since;
    const minutes = Math.round((now - since) / 60_000);
    if (now - since >= BLIND_GRACE_MS - BLIND_START_SLACK_MS) {
      alerts.push({
        severity: "page",
        title,
        detail:
          `${lead}: ${why}. Every run for ${minutes} minutes (since ${new Date(since).toISOString()}) found the ` +
          `source busy or out of reach.`,
      });
      return;
    }
    const alert: Alert = {
      severity: "info",
      title,
      detail:
        `${lead}: ${why}. A busy or unreachable source ${minutes > 0 ? `for ${minutes} minutes so far` : "on this run"}; ` +
        `it pages if this lasts ${BLIND_GRACE_MS / 60_000} minutes, and the heartbeat opens an issue after 3 hours ` +
        `without a full run.`,
    };
    waiting.push({ alert, slug, since, lead, why });
    alerts.push(alert);
  };

  try {
    if (await checkSponsorAccount(config, sponsorPublicKey, alerts, run)) checked.push("sponsor-account");
  } catch (e) {
    checkFailed("Watchdog check failed: sponsor account", "The sponsor float check or forbidden-op scan did not complete", e);
  }
  await haltNow(); // a forbidden operation halts before the next check reads anything

  try {
    if (await checkGovernance(config, alerts, readDependents, run)) checked.push("escrow-governance");
  } catch (e) {
    checkFailed("Watchdog check failed: escrow governance", "Governance events are unobserved until this clears", e);
  }

  try {
    if (await checkWasmHash(config, alerts, readInstance, run)) checked.push("escrow-wasm");
  } catch (e) {
    checkFailed("Watchdog check failed: escrow wasm hash", "An upgrade would go unnoticed until this clears", e);
  }
  await haltNow(); // a confirmed wasm change halts before the expiry and fee reads

  try {
    if (await checkStateExpiry(config, alerts, readInstance, readDependents)) checked.push("escrow-ttl");
  } catch (e) {
    checkFailed("Watchdog check failed: escrow state expiry", "Archival would arrive unannounced until this clears", e);
  }

  try {
    if (await checkOwner(config, alerts, readDependents, run)) checked.push("escrow-owner");
  } catch (e) {
    checkFailed("Watchdog check failed: escrow owner", "A change of the escrow's owner or of its signers would go unnoticed until this clears", e);
  }

  try {
    if (await checkFeeBudget(alerts, run)) checked.push("fee-budget");
  } catch (e) {
    checkFailed("Watchdog check failed: fee budget", "The day's fee spend is unobserved until this clears", e);
  }

  try {
    if (await checkReturns(config, alerts, run)) checked.push("returns");
  } catch (e) {
    checkFailed("Watchdog check failed: return sweep", "Parked and overdue returns are unobserved until this clears", e);
  }

  try {
    if (await checkBaseMinter(config, alerts, run)) checked.push("base-minter");
  } catch (e) {
    checkFailed("Watchdog check failed: Base minter", "The balance of the Worker's own key on Base is unobserved until this clears", e);
  }

  try {
    if (await checkNearRelayer(alerts)) checked.push("near-relayer");
  } catch (e) {
    checkFailed("Watchdog check failed: NEAR relayer", "The NEAR relayer's float is unobserved until this clears", e);
  }

  /* THE PROTOCOL TRIPWIRE (lib/protocol-tripwire.ts), on the testnet Worker only: the signal is the
   * same for every deployment and one mail is enough. The heads-up (testnet ahead of mainnet) is a
   * one-shot event mailed through the event path with its own two-week hold, so a gap of weeks is
   * one mail; it is logged here as info. The unverified-protocol page is a condition and goes
   * through the run's normal alerts, repeating until VERIFIED_PROTOCOL is raised. */
  if (network === "testnet") {
    try {
      for (const a of protocolAlerts(await readProtocols({ testnet: config.sorobanRpcUrl }))) {
        if (a.key) {
          alerts.push({ severity: "info", title: a.title, detail: a.detail });
          if (run.persist) await mailEventAlerts([a], network, { now, holdMs: PROTOCOL_HEADS_UP_HOLD_MS });
        } else {
          alerts.push(a);
        }
      }
      checked.push("protocol");
    } catch (e) {
      checkFailed("Watchdog check failed: protocol tripwire", "A protocol upgrade would arrive unannounced until this clears", e);
    }
  }

  try {
    if (await checkChannels(config, alerts, run)) checked.push("channel-accounts");
  } catch (e) {
    checkFailed("Watchdog check failed: channel accounts", "Channel accounts are unobserved until this clears", e);
  }

  /* THE STORE OUTAGE, as one line. A store that cannot be read is the blind source every check
   * rests on at once: the scans above were skipped (never restarted), the cooldown and the heartbeat
   * below cannot be written. Paging each skipped check at once, with no cooldown to hold it, mailed
   * on every run of both Workers (about eight mails an hour) until the Resend quota was spent, and
   * the theft and float pages the outage might mask were then refused. So the outage gets the grace
   * every other blind source gets, counted in this isolate's memory because the store cannot keep
   * it, and ONE page per outage once it has lasted BLIND_GRACE_MS; before that, and after, an info
   * line. A cold isolate on every run counts no grace and pages nothing: the heartbeat it cannot
   * write is then the alarm, through the dead-man workflow. An operator's run (no heartbeat) still
   * pages every failure at once, as before. */
  const memory = memoryOf(network);
  if (run.persist) {
    if (storeSkipped.length > 0 || blindUnreadable) {
      if (!memory.outage || memory.outage.since > now) memory.outage = { since: now, pagedAt: null };
      const since = memory.outage.since;
      const minutes = Math.round((now - since) / 60_000);
      const skipped = storeSkipped.length > 0 ? storeSkipped.map((s) => `${s.check} (${s.why})`).join("; ") : "no scan needed it on this run";
      const lead =
        `The store could not be read, so the scans that rest on it were SKIPPED, never restarted: ${skipped}. Every ` +
        `cursor stays where it was and the next readable run continues from it. The alert cooldown and the heartbeat ` +
        `cannot be written while this lasts, and the dead-man workflow opens an issue when the heartbeat goes stale`;
      if (memory.outage.pagedAt === null && now - since >= BLIND_GRACE_MS - BLIND_START_SLACK_MS) {
        memory.outage.pagedAt = now;
        alerts.push({
          severity: "page",
          title: STORE_UNAVAILABLE_TITLE,
          detail: `${lead}. Every run for ${minutes} minutes (since ${new Date(since).toISOString()}) found the store unavailable. Paged once per outage.`,
        });
      } else {
        alerts.push({
          severity: "info",
          title: STORE_UNAVAILABLE_TITLE,
          detail:
            `${lead}. ${minutes > 0 ? `For ${minutes} minutes so far` : "On this run"}; ` +
            (memory.outage.pagedAt === null ? `it pages once if this lasts ${BLIND_GRACE_MS / 60_000} minutes.` : `already paged at ${new Date(memory.outage.pagedAt).toISOString()}.`),
        });
      }
    } else {
      memory.outage = null; // the store answered: a later outage is a new one
    }
  }

  /* The halt step's REPORT. Every write already happened as its tripwire was raised (`haltNow`);
   * this call only covers a tripwire some later check might one day raise, and writes nothing new. */
  await haltNow();
  // A halt is NEW when its key was absent before this run wrote it (unknown counts as absent).
  const freshHalt = autoHalted && before !== true;
  /* The forbidden-operation cursors move only once the halt step is decided. Past a tripwire one
   * moves only after the halt has landed (or when this run was never going to halt), so a halt
   * write that failed is retried by the next run instead of being scanned past for good. */
  let cursorsDone = false;
  const moveOpsCursors = async (): Promise<boolean> => {
    if (cursorsDone) return false;
    cursorsDone = true;
    const movable = run.persist ? run.opsCursors.filter((c) => !(c.tripped && opts.autoHalt && !autoHalted)) : [];
    return movable.length > 0 && kvSetMany(movable.map((c) => [c.key, c.to]));
  };
  const tripped = alerts.filter((a) => isAutoHaltTripwire(a.title));
  if (tripped.length > 0 && opts.autoHalt) {
    const why = tripwireWhy();
    const scanMoved = autoHalted ? await moveOpsCursors() : false;
    alerts.push(
      autoHalted
        ? {
            severity: "critical",
            title: AUTO_HALT_TITLE,
            detail: haltedDetail(network, why, run, tripped.some((a) => a.title === TRIPWIRE_FORBIDDEN_OP), scanMoved),
          }
        : {
            // The worst case this file knows: a tripwire fired and the sponsor is STILL running.
            severity: "critical",
            title: AUTO_HALT_FAILED_TITLE,
            detail:
              `The tripwire fired (${why}) but the halt could NOT be written (${haltFailure || "no store configured"}), so the ` +
              `sponsor is still running. Halt by hand NOW: SPONSOR_HALT=1 and deploy, or SET ${haltKey(network)} to 1 in ` +
              `the store. Every run until a halt lands finds the tripwire again and retries the write (the scan does not ` +
              `move past the operation before then). Runbook: ops/RUNBOOK_SPONSOR_KEY.md section 4.`,
          },
    );
  } else if (tripped.length > 0) {
    alerts.push({
      severity: "info",
      title: AUTO_HALT_SKIPPED_TITLE,
      detail:
        `${tripped.map((a) => a.title).join("; ")}: this run was started without autoHalt, so it wrote no halt ` +
        `(${haltKey(network)}). Only the Worker's scheduled run halts on its own.`,
    });
  }

  await moveOpsCursors(); // no-op when the halt branch above already moved them

  /* The blind ledger, written BEFORE anything is logged or mailed: a failure this run let wait rests
   * on the start time this write keeps. When the store refuses it, the next run would find no start
   * and wait again, and again on every run after that, so each failure whose start was not already
   * in the store pages now instead. */
  if (run.persist && blindKnown) {
    const norm = (m: Record<string, number>) => JSON.stringify(Object.keys(m).sort().map((k) => [k, Number(m[k])]));
    if (norm(blindNow) !== norm(blindBefore) && !(await kvSet(blindKey, JSON.stringify(blindNow)))) {
      for (const w of waiting) {
        if (Number(blindBefore[w.slug]) === w.since) continue; // its start is already kept from an earlier run
        w.alert.severity = "page";
        w.alert.detail = `${w.lead}: ${w.why}. The store could not save when this began, so the grace cannot be counted and it pages now.`;
      }
    }
  }

  const alerting = alertingStatus();
  if (!alerting.configured) {
    alerts.push({
      severity: "page",
      title: "Watchdog cannot deliver alerts",
      detail:
        `${alerting.missing.join(" and ")} unset, so every alert on this run, including any above, ` +
        `exists only in \`wrangler tail\`. Set them (wrangler secret put) or the sponsor is ` +
        `running unmonitored.`,
    });
  }

  for (const a of alerts) {
    const line = `[watchdog:${a.severity}] ${a.title} - ${a.detail}`;
    if (a.severity === "info") console.log(line);
    else console.error(line);
  }
  /* With no delivery there is nothing to de-duplicate, and running the cooldown anyway would
   * stamp every live condition as "already sent" (buying hours of silence on the first run
   * after someone finally sets the keys). A read-only run (no heartbeat) sends nothing either: its
   * email would read exactly like the Worker's, and its cooldown stamps would silence the Worker's. */
  if (run.persist && alerting.configured) {
    const force = freshHalt ? (a: Alert) => a.title === AUTO_HALT_TITLE || isAutoHaltTripwire(a.title) : undefined;
    const due = await withoutRepeats(alerts.filter((a) => a.severity !== "info"), network, { now, force });
    if (due.length > 0 && (await emailAlerts(due, network))) await markAlerted(due, network, now);
  }

  /* The heartbeat, written LAST and on every scheduled run: a run that got this far completed,
   * whatever it found. The dead-man workflow (.github/workflows/watchdog-heartbeat.yml) reads it
   * through /health and raises an issue when it is older than 45 minutes, which is the one failure
   * this file cannot report about itself: not running at all. The full-run stamp goes stale while
   * any check keeps failing, which is the other one: running, but blind. */
  let lastRun: string | null = null;
  let lastFullRun: string | null = null;
  if (opts.heartbeat) {
    const stamp = new Date(now).toISOString();
    if (await kvSet(lastRunKey(network), stamp)) lastRun = stamp;
    if (CHECKS.every((c) => checked.includes(c)) && (await kvSet(lastFullRunKey(network), stamp))) lastFullRun = stamp;
  }

  return { checked, alerts, alerting, autoHalted, lastRun, lastFullRun };
}
