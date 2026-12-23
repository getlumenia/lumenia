/**
 * The /safety page's pure half: everything that turns a raw answer (the sponsor's /health, a
 * Horizon account, a contract view, a ledger entry, a wasm module, a GitHub attestation) into what
 * the page may say. No network, no clock, no Next: every input is an argument, so
 * lib/safety/safety.selftest.ts holds each rule offline.
 *
 * One rule runs through all of it: a value we could not read is never shown as a value. Each
 * reader returns null (or throws, for a contract view) on anything missing or malformed, and the
 * page says "not reported" or "could not be read" in its place. Nothing here falls back to a
 * number typed into the code.
 */

/* ------------------------------------ results ------------------------------------ */

/** One source's answer: the value, or the plain reason it is not here. */
export type Read<T> = { ok: true; value: T } | { ok: false; reason: string };

export const got = <T>(value: T): Read<T> => ({ ok: true, value });
export const missed = (reason: string): Read<never> => ({ ok: false, reason });

/**
 * A contract view, read by simulation. Three answers kept apart: the view answered, the running
 * code has no such view (an older version: a definite "this version cannot do that"), or we could
 * not ask. The last two must never be confused: "no limits in this version" is a fact about the
 * code, "could not read the limits" is a fact about our connection.
 */
export type ViewRead<T> = { state: "value"; value: T } | { state: "absent" } | { state: "error"; reason: string };

/**
 * What a failed simulation says about a view. The VM's missing-function error is the running code
 * saying it has no such entry point (seen on the live 0.2.0 escrow for pending_upgrade, limits and
 * pending_limits, 2026-12-11; the same token lib/lumendrop.ts reads for return_drop). Anything else
 * is a failure to ask.
 */
export function viewErrorKind(error: string): "absent" | "error" {
  return /Error\(WasmVm, MissingValue\)/.test(error) ? "absent" : "error";
}

/* ------------------------------------ small readers ------------------------------------ */

const obj = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;

/** A non-empty string, trimmed and cut to `max` characters; anything else is null. */
function text(v: unknown, max = 200): string | null {
  if (typeof v !== "string") return null;
  const t = v.trim();
  return t ? t.slice(0, max) : null;
}

const bool = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);

/** A whole, non-negative number (a count, a ledger, a weight). */
function count(v: unknown): number | null {
  return typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : null;
}

/** A plain decimal amount as the sponsor writes them ("50", "0.0200293"); anything else is null. */
function decimal(v: unknown): string | null {
  return typeof v === "string" && /^\d{1,15}(\.\d{1,7})?$/.test(v) ? v : null;
}

/** An ISO-8601 instant, normalized; anything a Date cannot read is null. */
function instant(v: unknown): string | null {
  if (typeof v !== "string" || v.length > 40) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

const G_ADDRESS = /^G[A-Z2-7]{55}$/;
const C_ADDRESS = /^C[A-Z2-7]{55}$/;
export const isAccountId = (v: unknown): v is string => typeof v === "string" && G_ADDRESS.test(v);
export const isContractId = (v: unknown): v is string => typeof v === "string" && C_ADDRESS.test(v);
const address = (v: unknown): string | null => (isAccountId(v) || isContractId(v) ? v : null);

/* ------------------------------------ the sponsor's /health ------------------------------------ */

/**
 * The sponsor Worker's /health, as far as it reports it. Every field is optional on purpose: the
 * two Workers run different builds (the mainnet one is older), and a field an older build does not
 * send is shown as "not reported", never as a zero.
 */
export interface HealthView {
  /** False only while the signer cannot be built (a key-service outage). */
  ok: boolean | null;
  network: string | null;
  version: { id: string | null; tag: string | null; timestamp: string | null } | null;
  account: string | null;
  signer: { kind: string | null; publicKey: string | null; available: boolean | null } | null;
  pilotMode: boolean | null;
  contract: string | null;
  usdcIssuer: string | null;
  halt: { halted: boolean | null; source: string | null; reason: string | null } | null;
  watchdog: { lastRun: string | null; lastFullRun: string | null } | null;
  alerting: { configured: boolean | null; missing: string[] } | null;
  fees: { day: string | null; spentXlm: string | null; grossXlm: string | null; maxXlm: string | null } | null;
  counters: {
    day: string | null;
    /** The most one link may hold, and the most one sender may put into links in a day; null from a build that does not report them. */
    maxDropUsdc: string | null;
    maxDaySenderUsdc: string | null;
    maxDayUsdc: string | null;
    escrowUsdc: string | null;
    accounts: number | null;
    maxDayAccounts: number | null;
    maxDaySourceAccounts: number | null;
  } | null;
  returns: {
    waiting: number | null;
    due: number | null;
    parked: number | null;
    maxDayReturns: number | null;
    lastSweep: { at: string | null; returned: number | null; stopped: string | null } | null;
  } | null;
  /** The canary's accounts (public keys), as the service names them; null from a build that does not report them. */
  canary: { accounts: string[] } | null;
}

/** Read /health's JSON. Null when it is not an object at all; otherwise every field it carries. */
export function parseHealth(raw: unknown): HealthView | null {
  const h = obj(raw);
  if (!h) return null;
  const version = obj(h.version);
  const signer = obj(h.signer);
  const halt = obj(h.halt);
  const watchdog = obj(h.watchdog);
  const alerting = obj(h.alerting);
  const fees = obj(h.fees);
  const counters = obj(h.counters);
  const returns = obj(h.returns);
  const sweep = obj(returns?.lastSweep);
  const canary = obj(h.canary);
  const day = (v: unknown) => (typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v : null);
  return {
    ok: bool(h.ok),
    network: text(h.network, 20),
    version: version ? { id: text(version.id, 64), tag: text(version.tag, 64), timestamp: instant(version.timestamp) } : null,
    account: address(h.account ?? h.sponsorPublicKey),
    signer: signer ? { kind: text(signer.kind, 20), publicKey: address(signer.publicKey), available: bool(signer.available) } : null,
    pilotMode: bool(h.pilotMode),
    contract: address(h.contract),
    usdcIssuer: address(h.usdcIssuer),
    halt: halt ? { halted: bool(halt.halted), source: text(halt.source, 20), reason: text(halt.reason, 300) } : null,
    watchdog: watchdog ? { lastRun: instant(watchdog.lastRun), lastFullRun: instant(watchdog.lastFullRun) } : null,
    alerting: alerting
      ? {
          configured: bool(alerting.configured),
          missing: Array.isArray(alerting.missing) ? alerting.missing.map((m) => text(m, 60)).filter((m): m is string => m !== null) : [],
        }
      : null,
    fees: fees ? { day: day(fees.day), spentXlm: decimal(fees.spentXlm), grossXlm: decimal(fees.grossXlm), maxXlm: decimal(fees.maxXlm) } : null,
    counters: counters
      ? {
          day: day(counters.day),
          maxDropUsdc: decimal(counters.maxDropUsdc),
          maxDaySenderUsdc: decimal(counters.maxDaySenderUsdc),
          maxDayUsdc: decimal(counters.maxDayUsdc),
          escrowUsdc: decimal(counters.escrowUsdc),
          accounts: count(counters.accounts),
          maxDayAccounts: count(counters.maxDayAccounts),
          maxDaySourceAccounts: count(counters.maxDaySourceAccounts),
        }
      : null,
    returns: returns
      ? {
          waiting: count(returns.waiting),
          due: count(returns.due),
          parked: count(returns.parked),
          maxDayReturns: count(returns.maxDayReturns),
          lastSweep: sweep ? { at: instant(sweep.at), returned: count(sweep.returned), stopped: text(sweep.stopped, 300) } : null,
        }
      : null,
    canary: canary
      ? {
          // Accounts only (G...), each once, at most a handful: anything else in the list is dropped, never guessed at.
          accounts: Array.isArray(canary.accounts)
            ? [...new Set(canary.accounts.filter((a): a is string => typeof a === "string" && /^G[A-Z2-7]{55}$/.test(a)))].slice(0, 8)
            : [],
        }
      : null,
  };
}

/** What kind of key signs for the service, in plain words. */
export function signerWords(kind: string | null): string {
  if (kind === "kms") {
    return "a key held in AWS Key Management Service. The key never leaves that service, which signs for us.";
  }
  if (kind === "env") {
    return "a key kept as a secret in the service's hosting settings (Cloudflare). It is not held in a separate key service yet.";
  }
  return kind ? `a key the service describes as "${kind}".` : "a key the service did not describe.";
}

/* ------------------------------------ the owner account ------------------------------------ */

export interface OwnerSigner {
  key: string;
  weight: number;
  type: string;
}

export interface OwnerRules {
  /** Signers that count (weight above zero), heaviest first. */
  signers: OwnerSigner[];
  thresholds: { low: number; med: number; high: number };
  /**
   * The fewest signers whose weights together reach the MEDIUM threshold, the one Soroban checks
   * when a classic account authorizes a contract call ("This supports the Stellar multisig with
   * medium threshold", developers.stellar.org, Authorization). Null when even all of them fall
   * short: then nobody can sign for this account at all.
   */
  needed: number | null;
  /** True when every counting signer carries the same weight, so "any N of M" is exact. */
  equalWeights: boolean;
}

/** A Horizon account record's signing rules, or null when the record does not carry them. */
export function ownerRules(account: unknown): OwnerRules | null {
  const a = obj(account);
  const th = obj(a?.thresholds);
  if (!a || !th || !Array.isArray(a.signers)) return null;
  const low = count(th.low_threshold);
  const med = count(th.med_threshold);
  const high = count(th.high_threshold);
  if (low === null || med === null || high === null) return null;
  const signers: OwnerSigner[] = [];
  for (const s of a.signers) {
    const r = obj(s);
    const key = text(r?.key, 80);
    const weight = count(r?.weight);
    if (!key || weight === null) return null;
    if (weight > 0) signers.push({ key, weight, type: text(r?.type, 40) ?? "unknown" });
  }
  signers.sort((x, y) => y.weight - x.weight || (x.key < y.key ? -1 : 1));
  // A threshold of zero still takes one valid signature.
  const target = Math.max(med, 1);
  let sum = 0;
  let needed: number | null = null;
  for (let i = 0; i < signers.length; i++) {
    sum += signers[i]!.weight;
    if (sum >= target) {
      needed = i + 1;
      break;
    }
  }
  const equalWeights = signers.every((s) => s.weight === signers[0]?.weight);
  return { signers, thresholds: { low, med, high }, needed, equalWeights };
}

/** "Any 2 of 3 keys", "One key", "All 3 keys": who must sign, in plain words (capitalized). */
export function signaturesWords(rules: OwnerRules): string {
  const n = rules.signers.length;
  if (rules.needed === null) return n === 0 ? "No key" : `No combination of its ${n} keys`;
  if (n === 1) return "One key";
  if (rules.needed === n) return `All ${n} keys`;
  if (rules.equalWeights) return `Any ${rules.needed} of ${n} keys`;
  return `At least ${rules.needed} of ${n} keys`;
}

/** Circle's (or any issuer's) power over its asset, from the issuer's Horizon flags. */
export function issuerPowers(account: unknown): { canFreeze: boolean; canClawBack: boolean } | null {
  const f = obj(obj(account)?.flags);
  const revocable = bool(f?.auth_revocable);
  const clawback = bool(f?.auth_clawback_enabled);
  return revocable === null || clawback === null ? null : { canFreeze: revocable, canClawBack: clawback };
}

/* ------------------------------------ contract views ------------------------------------ */

function hexOf(v: unknown): string | null {
  return v instanceof Uint8Array && v.length === 32 ? Buffer.from(v).toString("hex") : null;
}

/** A u64 or i128 out of scValToNative (bigint, or a small number), as a bigint; null otherwise. */
function bigOf(v: unknown): bigint | null {
  if (typeof v === "bigint") return v;
  if (typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
  return null;
}

/** Ledger seconds (a u64) as a number, refused past the year 9999. */
function secondsOf(v: unknown): number | null {
  const b = bigOf(v);
  return b !== null && b >= 0n && b <= 253_402_300_799n ? Number(b) : null;
}

export interface PendingUpgradeView {
  /** The wasm sha256 that would be installed (hex). */
  wasmHash: string;
  /** Ledger seconds: the install is refused before this. */
  notBefore: number;
  proposedAt: number;
}

/**
 * `pending_upgrade()` (LumenDrop 0.3.0 on): Option<PendingUpgrade>. Null is a definite "nothing is
 * pending" (the view answered None); a shape this code does not know throws, and the page then says
 * it could not read the proposal rather than saying there is none.
 */
export function parsePendingUpgrade(native: unknown): PendingUpgradeView | null {
  if (native === null || native === undefined) return null;
  const r = obj(native);
  const wasmHash = hexOf(r?.wasm_hash);
  const notBefore = secondsOf(r?.not_before);
  const proposedAt = secondsOf(r?.proposed_at);
  if (!wasmHash || notBefore === null || proposedAt === null) throw new Error("pending_upgrade answered in a shape this page does not know");
  return { wasmHash, notBefore, proposedAt };
}

export interface LimitsView {
  /** In the token's smallest unit (USDC has seven decimals), as a decimal string. */
  perLink: string;
  total: string;
}

export interface PendingLimitsView extends LimitsView {
  notBefore: number;
  proposedAt: number;
}

function limitsOf(r: Record<string, unknown> | null): LimitsView | null {
  const perLink = bigOf(r?.per_link);
  const total = bigOf(r?.total);
  return perLink === null || total === null || perLink < 0n || total < 0n ? null : { perLink: perLink.toString(), total: total.toString() };
}

/** `limits()` (0.4.0 on): Option<Limits>. Null: none set, so the contract itself caps nothing. */
export function parseLimits(native: unknown): LimitsView | null {
  if (native === null || native === undefined) return null;
  const l = limitsOf(obj(native));
  if (!l) throw new Error("limits answered in a shape this page does not know");
  return l;
}

/** `pending_limits()` (0.4.0 on): Option<PendingLimits>. */
export function parsePendingLimits(native: unknown): PendingLimitsView | null {
  if (native === null || native === undefined) return null;
  const r = obj(native);
  const l = limitsOf(r);
  const notBefore = secondsOf(r?.not_before);
  const proposedAt = secondsOf(r?.proposed_at);
  if (!l || notBefore === null || proposedAt === null) throw new Error("pending_limits answered in a shape this page does not know");
  return { ...l, notBefore, proposedAt };
}

/** `get_owner()`: the owner's address, or null when the owner role was given up. */
export function parseOwner(native: unknown): string | null {
  if (native === null || native === undefined) return null;
  const a = address(native);
  if (!a) throw new Error("get_owner answered in a shape this page does not know");
  return a;
}

/** `paused()`: a plain bool. */
export function parsePaused(native: unknown): boolean {
  if (typeof native !== "boolean") throw new Error("paused answered in a shape this page does not know");
  return native;
}

/** A Stellar Asset Contract balance record, `{amount, authorized, clawback}`. */
export interface BalanceView {
  /** In the token's smallest unit, as a decimal string. */
  amount: string;
  /** False when the issuer has frozen this holder's balance. */
  authorized: boolean | null;
  clawback: boolean | null;
}

export function parseBalance(native: unknown): BalanceView | null {
  const r = obj(native);
  const amount = bigOf(r?.amount);
  if (amount === null || amount < 0n) return null;
  return { amount: amount.toString(), authorized: bool(r?.authorized), clawback: bool(r?.clawback) };
}

/** The upgrade notice a version is known to enforce (contracts/lumen-drop/src/lib.rs UPGRADE_DELAY, 0.3.0 on). */
const KNOWN_UPGRADE_DELAY: Record<string, number> = { "0.3.0": 604_800, "0.4.0": 604_800 };

/** The hard-coded upgrade delay of a released version, in seconds; null for a version this page does not know. */
export function knownUpgradeDelay(binver: string | null): number | null {
  return binver ? (KNOWN_UPGRADE_DELAY[binver] ?? null) : null;
}

/* ------------------------------------ amounts ------------------------------------ */

const STROOPS = 10_000_000n;

/** Seven-decimal units as a plain decimal: 15000000 -> "1.5". Null for anything that is not a whole number. */
export function unitsToDecimal(units: string | bigint): string | null {
  let n: bigint;
  try {
    n = typeof units === "bigint" ? units : BigInt(units);
  } catch {
    return null;
  }
  const neg = n < 0n;
  const abs = neg ? -n : n;
  const frac = (abs % STROOPS).toString().padStart(7, "0").replace(/0+$/, "");
  return `${neg ? "-" : ""}${abs / STROOPS}${frac ? `.${frac}` : ""}`;
}

/** A decimal amount for a person: thousands grouped, at least two decimals, never rounded away ("0.002" stays). */
export function groupDecimal(dec: string): string {
  const m = /^(-?)(\d+)(?:\.(\d+))?$/.exec(dec);
  if (!m) return dec;
  const whole = m[2]!.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  const frac = (m[3] ?? "").replace(/0+$/, "").padEnd(2, "0");
  return `${m[1]}${whole}.${frac}`;
}

/** Money in words for the page: "$1.50" on real money, "1.50 practice dollars" on practice. */
export function moneyWords(dec: string, mainnet: boolean): string {
  const g = groupDecimal(dec);
  return mainnet ? `$${g}` : `${g} practice dollars`;
}

/** How full the escrow is against its total limit, one decimal ("0.3%"); null without a usable total. */
export function fullness(balanceUnits: string, totalUnits: string): string | null {
  try {
    const b = BigInt(balanceUnits);
    const t = BigInt(totalUnits);
    if (t <= 0n || b < 0n) return null;
    const permille = (b * 1000n) / t; // tenths of a percent, rounded down
    return `${permille / 10n}.${permille % 10n}%`;
  } catch {
    return null;
  }
}

/* ------------------------------------ ledgers and time ------------------------------------ */

/** The project counts five-second ledgers everywhere it has no better number (lib/expiry-keeper.ts, LEDGERS_PER_DAY). */
export const FALLBACK_SECONDS_PER_LEDGER = 5;

export interface LedgerClock {
  latest: number;
  /** The latest ledger's close time, unix seconds, when the RPC said. */
  latestClose: number | null;
  /** Seconds per ledger: measured over the RPC's retention window when it reports both ends, else 5. */
  secondsPerLedger: number;
  measured: boolean;
}

/**
 * The ledger's clock from RPC `getHealth` (latestLedger, latestLedgerCloseTime, oldestLedger,
 * oldestLedgerCloseTime). The pace is the average over the RPC's retention window (about seven
 * days), used only when the window is wide enough to mean something.
 */
export function ledgerClock(health: unknown): LedgerClock | null {
  const h = obj(health);
  const latest = count(h?.latestLedger);
  if (latest === null || latest === 0) return null;
  const close = (v: unknown) => {
    const n = typeof v === "string" && /^\d{1,12}$/.test(v) ? Number(v) : count(v);
    return n !== null && n > 0 ? n : null;
  };
  const latestClose = close(h?.latestLedgerCloseTime);
  const oldest = count(h?.oldestLedger);
  const oldestClose = close(h?.oldestLedgerCloseTime);
  if (latestClose !== null && oldest !== null && oldestClose !== null && latest - oldest >= 1000 && latestClose > oldestClose) {
    const pace = (latestClose - oldestClose) / (latest - oldest);
    if (pace >= 1 && pace <= 30) return { latest, latestClose, secondsPerLedger: pace, measured: true };
  }
  return { latest, latestClose, secondsPerLedger: FALLBACK_SECONDS_PER_LEDGER, measured: false };
}

/** When a future (or past) ledger closes, unix seconds, at the clock's pace. `nowSeconds` stands in for an unreported close time. */
export function ledgerTime(clock: LedgerClock, ledger: number, nowSeconds: number): number {
  return Math.round((clock.latestClose ?? nowSeconds) + (ledger - clock.latest) * clock.secondsPerLedger);
}

/** A span of seconds in words: "4 minutes", "7 hours", "6 days", "about 4 months". */
export function spanWords(seconds: number): string {
  const s = Math.abs(seconds);
  const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (s < 90) return "about a minute";
  if (s < 90 * 60) return plural(Math.round(s / 60), "minute");
  if (s < 36 * 3600) return plural(Math.round(s / 3600), "hour");
  if (s < 60 * 86_400) return plural(Math.round(s / 86_400), "day");
  if (s < 730 * 86_400) return `about ${plural(Math.round(s / (30.44 * 86_400)), "month")}`;
  return `about ${plural(Math.round(s / (365.25 * 86_400)), "year")}`;
}

const DATE_FMT = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const TIME_FMT = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", hourCycle: "h23", timeZone: "UTC" });

/** "18 Dec 2026" (UTC). */
export function dayWords(unixSeconds: number): string {
  return DATE_FMT.format(new Date(unixSeconds * 1000));
}

/** "18 Dec 2026, 18:09 UTC". */
export function momentWords(unixSeconds: number): string {
  const d = new Date(unixSeconds * 1000);
  return `${DATE_FMT.format(d)}, ${TIME_FMT.format(d)} UTC`;
}

/** Unix seconds as an ISO-8601 instant without milliseconds. */
export function isoSeconds(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().replace(".000Z", "Z");
}

/* ------------------------------------ how old an answer is ------------------------------------ */

/** How old a source's own answer may be, in seconds, before the page stops showing it as this read's. */
export const ANSWER_MAX_AGE_S = 300;
/** The owner's recent actions are kept five minutes on purpose (thirteen-odd calls a scan), so their bound is wider. */
export const HISTORY_MAX_AGE_S = 900;

/**
 * When an HTTP answer was made, in unix milliseconds, from its own Date header (the answering
 * server's clock). A stored copy of an answer keeps the header it was stored with, so this is the
 * answer's age and not the page's. Null: no header, not a date, or a time more than a minute ahead
 * of the reader (a clock nobody should count from).
 */
export function answeredAt(dateHeader: string | null | undefined, nowMs: number): number | null {
  if (typeof dateHeader !== "string" || !dateHeader.trim()) return null;
  const t = Date.parse(dateHeader);
  if (!Number.isFinite(t) || t <= 0) return null;
  return t - nowMs > 60_000 ? null : t;
}

/**
 * The page reads on one clock, and some sources can answer from a stored copy (the framework keeps
 * GET answers and hands back an old one while it fetches the next). Null while the answer is recent
 * enough to stand for this read; otherwise the words the section says in place of the value, naming
 * the answer's own time. On 2026-12-11 a month-old /health was shown under "Read just now": a risk
 * page may say "could not be read", never an old state as the current one.
 *
 * An answer that carries no time is taken as read now: only an answer that proves itself old is
 * refused.
 */
export function tooOld(readAtMs: number, answeredAtMs: number | null, maxAgeS: number, what: string): string | null {
  if (answeredAtMs === null) return null;
  const ageS = Math.floor((readAtMs - answeredAtMs) / 1000);
  if (ageS <= maxAgeS) return null;
  return `the only ${what} on hand is from ${momentWords(Math.floor(answeredAtMs / 1000))}, ${spanWords(ageS)} old`;
}

/* ------------------------------------ the wasm's own metadata ------------------------------------ */

export interface MetaEntry {
  key: string;
  val: string;
}

/** One unsigned LEB128 (u32) at `at`; returns the value and the offset after it. */
function leb128(bytes: Uint8Array, at: number): [number, number] {
  let value = 0;
  let shift = 0;
  for (let i = at; i < bytes.length && shift < 35; i += 1) {
    const b = bytes[i]!;
    value += (b & 0x7f) * 2 ** shift;
    if ((b & 0x80) === 0) return [value, i + 1];
    shift += 7;
  }
  throw new Error("wasm: a truncated or overlong LEB128 length");
}

/** Every custom section (id 0) of a wasm module, with its name and content (the same walk as the sponsor's lib/build-attestation.ts). */
export function customSections(wasm: Uint8Array): Array<{ name: string; content: Uint8Array }> {
  const magic = [0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00];
  if (wasm.length < 8 || magic.some((b, i) => wasm[i] !== b)) throw new Error("wasm: not a version-1 wasm module");
  const out: Array<{ name: string; content: Uint8Array }> = [];
  let at = 8;
  while (at < wasm.length) {
    const id = wasm[at]!;
    const [size, body] = leb128(wasm, at + 1);
    const end = body + size;
    if (end > wasm.length) throw new Error(`wasm: section ${id} runs past the end of the module`);
    if (id === 0) {
      const [nameLen, nameAt] = leb128(wasm, body);
      if (nameAt + nameLen > end) throw new Error("wasm: a custom section's name runs past the section");
      const name = new TextDecoder("utf-8", { fatal: true }).decode(wasm.subarray(nameAt, nameAt + nameLen));
      out.push({ name, content: wasm.subarray(nameAt + nameLen, end) });
    }
    at = end;
  }
  return out;
}

/** XDR `string<>` at `at`: a big-endian u32 length, the bytes, zero padding to 4. */
function xdrString(bytes: Uint8Array, at: number): [string, number] {
  if (at + 4 > bytes.length) throw new Error("contractmetav0: truncated string length");
  const len = new DataView(bytes.buffer, bytes.byteOffset + at, 4).getUint32(0);
  const start = at + 4;
  const end = start + len;
  if (end > bytes.length) throw new Error("contractmetav0: truncated string");
  const s = new TextDecoder("utf-8", { fatal: true }).decode(bytes.subarray(start, end));
  return [s, end + ((4 - (len % 4)) % 4)];
}

/** The `contractmetav0` entries a Soroban wasm carries (SEP-46): binver, source_repo, cliver, rsver... */
export function contractMeta(wasm: Uint8Array): MetaEntry[] {
  const out: MetaEntry[] = [];
  for (const s of customSections(wasm)) {
    if (s.name !== "contractmetav0") continue;
    let at = 0;
    while (at < s.content.length) {
      if (at + 4 > s.content.length) throw new Error("contractmetav0: truncated entry kind");
      const kind = new DataView(s.content.buffer, s.content.byteOffset + at, 4).getUint32(0);
      if (kind !== 0) throw new Error(`contractmetav0: unknown entry kind ${kind}`);
      const [key, afterKey] = xdrString(s.content, at + 4);
      const [val, next] = xdrString(s.content, afterKey);
      out.push({ key, val });
      at = next;
    }
  }
  return out;
}

export const metaValue = (meta: MetaEntry[], key: string): string | null => meta.find((m) => m.key === key)?.val ?? null;

export interface SourceRepo {
  owner: string;
  repo: string;
}

/** The repository a wasm names in `source_repo` (SEP-55: only the `github:` form today). */
export function sourceRepo(meta: MetaEntry[]): SourceRepo | null {
  const v = metaValue(meta, "source_repo");
  const m = v ? /^github:([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(v) : null;
  return m ? { owner: m[1]!, repo: m[2]! } : null;
}

/* ------------------------------------ GitHub build attestations ------------------------------------ */

export interface BuildProvenance {
  sha256: string;
  repository: string;
  commit: string;
  ref: string | null;
  workflow: string | null;
  run: string | null;
}

export type AttestationResult =
  | { status: "attested"; provenance: BuildProvenance }
  | { status: "none" }
  | { status: "invalid"; reason: string }
  | { status: "unreachable"; reason: string };

/**
 * SEP-55 steps 6 to 9 on one attestation (the sponsor's lib/build-attestation.ts, the reading side):
 * the DSSE payload is an in-toto statement whose subject is this hash, whose first resolved
 * dependency is this repository, and which names a commit. The Sigstore signature itself is not
 * checked here; `gh attestation verify` does that, and the page says so.
 */
export function checkAttestation(attestation: unknown, sha256: string, repo: SourceRepo): AttestationResult {
  const want = sha256.toLowerCase();
  const payload = text(obj(obj(obj(attestation)?.bundle)?.dsseEnvelope)?.payload, 1_000_000);
  if (!payload) return { status: "invalid", reason: "the attestation carries no DSSE payload" };
  let statement: Record<string, unknown> | null;
  try {
    statement = obj(JSON.parse(Buffer.from(payload, "base64").toString("utf8")));
  } catch {
    return { status: "invalid", reason: "the DSSE payload is not base64 JSON" };
  }
  if (!statement) return { status: "invalid", reason: "the DSSE payload is not a JSON object" };
  const subjects = Array.isArray(statement.subject) ? statement.subject : [];
  const digest = text(obj(obj(subjects[0])?.digest)?.sha256, 80)?.toLowerCase();
  if (digest !== want) return { status: "invalid", reason: `the attested subject is ${digest ?? "missing"}, not this code` };
  const build = obj(obj(statement.predicate)?.buildDefinition);
  const deps = Array.isArray(build?.resolvedDependencies) ? build.resolvedDependencies : [];
  const uri = text(obj(deps[0])?.uri, 300);
  const repoUri = `git+https://github.com/${repo.owner}/${repo.repo}`;
  if (!uri || !(uri === repoUri || uri.startsWith(`${repoUri}@`))) return { status: "invalid", reason: `the build's source is ${uri ?? "missing"}, not ${repoUri}` };
  const commit = text(obj(obj(deps[0])?.digest)?.gitCommit, 80);
  if (!commit || !/^[0-9a-f]{40}$/.test(commit)) return { status: "invalid", reason: "the attestation names no git commit" };
  const wf = obj(obj(build?.externalParameters)?.workflow);
  return {
    status: "attested",
    provenance: {
      sha256: want,
      repository: `${repo.owner}/${repo.repo}`,
      commit,
      ref: text(wf?.ref, 200),
      workflow: text(wf?.path, 200),
      run: text(obj(obj(obj(statement.predicate)?.runDetails)?.metadata)?.invocationId, 300),
    },
  };
}

/** GitHub's attestation list for a hash: the first attestation, or a definite "none". */
export function firstAttestation(body: unknown): { first: unknown } | { none: true } {
  const list = obj(body)?.attestations;
  return Array.isArray(list) && list.length > 0 ? { first: list[0] } : { none: true };
}

/** Where an attestation's bundle can be fetched when the list left it out (https only), else null. */
export function bundleUrlOf(attestation: unknown): string | null {
  const a = obj(attestation);
  if (obj(a?.bundle)) return null;
  const url = text(a?.bundle_url, 500);
  return url && url.startsWith("https://") ? url : null;
}
