/**
 * THE SECOND WATCHER'S HEARTBEAT (SOW 3 D3 (b)): a dead-man check on both sponsors that really
 * runs every 15 minutes, from a host that is not Cloudflare and not GitHub.
 *
 * The first dead-man check is .github/workflows/watchdog-heartbeat.yml. GitHub's scheduler fired
 * it about a tenth as often as its cron said, so "the watchdog stopped" could go unseen for hours.
 * This module is the same check, evaluated on a Linux host under a systemd timer
 * (ops/monitor/second-watcher/), with the thresholds the SOW names:
 *
 *   - GET /health unreachable (after retries), not 200, or not JSON;
 *   - /health names another network than the one asked;
 *   - a halt is on (env `SPONSOR_HALT` or the `sponsor:halt` KV key);
 *   - the sponsor cannot sign (`ok` is false, or `signer.available` is false: a KMS outage, a disabled
 *     key), so every value route fails. A Worker too old to report either is not a finding;
 *   - `watchdog.lastRun` missing, unparseable, in the future, or older than 35 minutes (the Worker's
 *     watchdog cron is every 15 minutes, so one missed run is tolerated and two are not);
 *   - `watchdog.lastFullRun` missing, in the future, or older than 3 hours;
 *   - mainnet only, as in the workflow: `alerting.configured` is not true (the Worker cannot mail);
 *   - `alerting.lastOwnerMail.accepted` is false: the provider refused the last mail to the owner, so
 *     a page may never have arrived. A Worker that has mailed nothing yet reports null and is healthy.
 *
 * AGES ARE MEASURED AGAINST THE SPONSOR'S OWN CLOCK: the HTTP `Date` header of the /health answer,
 * which Cloudflare sets, so a drifting VPS clock cannot make a fresh stamp look stale or a stale
 * one look fresh. The local clock is used only when the header is missing, and a local clock more
 * than 5 minutes off the sponsor's is itself a finding: the canary on the same host builds its
 * link expiry from that clock.
 *
 * Stamps are parsed strictly (ISO-8601 UTC, as the workflow's jq filter does): a stamp that does
 * not parse is "missing", never "fresh".
 */

export type HeartbeatNetwork = "testnet" | "mainnet";

export interface HeartbeatTarget {
  network: HeartbeatNetwork;
  url: string;
  /** Page when /health says the Worker cannot send mail (mainnet, as in the workflow). */
  requireAlerting: boolean;
}

export const DEFAULT_TARGETS: HeartbeatTarget[] = [
  { network: "testnet", url: "https://lumenia-sponsor.avakit.workers.dev/health", requireAlerting: false },
  { network: "mainnet", url: "https://lumenia-sponsor-mainnet.avakit.workers.dev/health", requireAlerting: true },
];

export interface HeartbeatThresholds {
  stampMaxAgeMs: number;
  fullMaxAgeMs: number;
  futureSkewMs: number;
  clockSkewMs: number;
}

export const DEFAULT_THRESHOLDS: HeartbeatThresholds = {
  stampMaxAgeMs: 35 * 60_000,
  fullMaxAgeMs: 3 * 3600_000,
  futureSkewMs: 5 * 60_000,
  clockSkewMs: 5 * 60_000,
};

export type FindingCode =
  | "unreachable"
  | "not_json"
  | "wrong_network"
  | "halted"
  | "signer_unavailable"
  | "watchdog_missing"
  | "watchdog_future"
  | "watchdog_stale"
  | "full_run_missing"
  | "full_run_future"
  | "full_run_stale"
  | "alerting_unconfigured"
  | "owner_mail_refused"
  | "clock_skew";

export interface Finding {
  network: HeartbeatNetwork;
  code: FindingCode;
  detail: string;
}

/** What one GET /health returned. */
export interface HealthReading {
  network: HeartbeatNetwork;
  /** HTTP status, null when no answer arrived. */
  status: number | null;
  /** Parsed JSON body, null when absent or not JSON. */
  body: unknown;
  /** The answer's `Date` header in unix ms, null when absent or unparseable. */
  serverDate: number | null;
  /** Why no answer arrived. */
  error?: string;
}

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/;

/** A strict ISO-8601 UTC stamp in unix ms, or null. */
export function parseStamp(v: unknown): number | null {
  if (typeof v !== "string" || !ISO_UTC.test(v)) return null;
  const ms = Date.parse(v);
  return Number.isFinite(ms) ? ms : null;
}

function age(ms: number): string {
  const s = Math.round(ms / 1000);
  if (Math.abs(s) < 120) return `${s} s`;
  const m = Math.round(s / 60);
  if (Math.abs(m) < 120) return `${m} min`;
  return `${(m / 60).toFixed(1)} h`;
}

/** Everything wrong with one sponsor's /health reading. Empty means healthy. */
export function evaluateHealth(target: HeartbeatTarget, r: HealthReading, nowMs: number, th: HeartbeatThresholds = DEFAULT_THRESHOLDS): Finding[] {
  const out: Finding[] = [];
  const f = (code: FindingCode, detail: string) => out.push({ network: target.network, code, detail });
  if (r.status === null) {
    f("unreachable", `GET ${target.url} did not answer: ${r.error ?? "no answer"}`);
    return out;
  }
  if (r.status !== 200) {
    f("unreachable", `GET ${target.url} answered HTTP ${r.status}`);
    return out;
  }
  if (!r.body || typeof r.body !== "object") {
    f("not_json", `GET ${target.url} did not answer a JSON object`);
    return out;
  }
  const h = r.body as Record<string, unknown>;
  if (h.network !== target.network) f("wrong_network", `/health says network ${JSON.stringify(h.network ?? null)}, expected ${target.network}`);

  const halt = (h.halt ?? null) as { halted?: unknown; source?: unknown; reason?: unknown } | null;
  if (halt && halt.halted === true) {
    f("halted", `halt is ON (source ${String(halt.source ?? "unknown")}${typeof halt.reason === "string" && halt.reason ? `, reason: ${halt.reason}` : ""})`);
  }

  const signer = (h.signer ?? null) as { available?: unknown } | null;
  if (h.ok === false || signer?.available === false) {
    f("signer_unavailable", `the sponsor cannot sign (ok=${String(h.ok)}, signer.available=${String(signer?.available)}): every value route fails until the signer is back`);
  }

  const ref = r.serverDate ?? nowMs;
  const wd = (h.watchdog ?? null) as { lastRun?: unknown; lastFullRun?: unknown } | null;
  const last = parseStamp(wd?.lastRun);
  if (last === null) f("watchdog_missing", `watchdog.lastRun is missing or not an ISO-8601 UTC stamp (${JSON.stringify(wd?.lastRun ?? null)})`);
  else if (last - ref > th.futureSkewMs) f("watchdog_future", `watchdog.lastRun ${wd!.lastRun} is ${age(last - ref)} in the future`);
  else if (ref - last > th.stampMaxAgeMs) f("watchdog_stale", `watchdog.lastRun ${wd!.lastRun} is ${age(ref - last)} old (limit ${age(th.stampMaxAgeMs)})`);

  const full = parseStamp(wd?.lastFullRun);
  if (full === null) f("full_run_missing", `watchdog.lastFullRun is missing or not an ISO-8601 UTC stamp (${JSON.stringify(wd?.lastFullRun ?? null)})`);
  else if (full - ref > th.futureSkewMs) f("full_run_future", `watchdog.lastFullRun ${wd!.lastFullRun} is ${age(full - ref)} in the future`);
  else if (ref - full > th.fullMaxAgeMs) f("full_run_stale", `watchdog.lastFullRun ${wd!.lastFullRun} is ${age(ref - full)} old (limit ${age(th.fullMaxAgeMs)})`);

  if (target.requireAlerting) {
    const al = (h.alerting ?? null) as { configured?: unknown; missing?: unknown } | null;
    if (al?.configured !== true) {
      const missing = Array.isArray(al?.missing) ? (al!.missing as unknown[]).map(String).join(", ") : "";
      f("alerting_unconfigured", `alerting.configured is not true${missing ? ` (missing: ${missing})` : ""}: the Worker cannot send its own pages`);
    }
  }
  const mail = (h.alerting as { lastOwnerMail?: { accepted?: unknown; at?: unknown; status?: unknown } | null } | null | undefined)?.lastOwnerMail;
  if (mail?.accepted === false) {
    const when = parseStamp(mail.at) === null ? "at an unreadable time" : `at ${String(mail.at)}`;
    f("owner_mail_refused", `the last mail to the owner was refused ${when} (${typeof mail.status === "number" ? `HTTP ${mail.status}` : "the provider did not answer"}): a page may not have arrived`);
  }

  if (r.serverDate !== null && Math.abs(nowMs - r.serverDate) > th.clockSkewMs) {
    f("clock_skew", `this host's clock is ${age(nowMs - r.serverDate)} off the sponsor's (fix NTP on the watcher host: the canary's link expiry is built from it)`);
  }
  return out;
}

/** GET /health with retries, so a single network blip from the watcher host is not a page. */
export async function readHealth(
  target: HeartbeatTarget,
  deps: { fetch: typeof fetch; sleep(ms: number): Promise<void> },
  opts: { attempts?: number; spacingMs?: number; timeoutMs?: number } = {},
): Promise<HealthReading> {
  const attempts = opts.attempts ?? 3;
  let lastError = "no attempt made";
  for (let i = 0; i < attempts; i++) {
    if (i > 0) await deps.sleep(opts.spacingMs ?? 10_000);
    try {
      const res = await deps.fetch(target.url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
      const dateHeader = res.headers.get("date");
      const serverDate = dateHeader ? Date.parse(dateHeader) : NaN;
      let body: unknown = null;
      try {
        body = await res.json();
      } catch {
        body = null;
      }
      // a 5xx is retried like no answer; anything else is the sponsor's word
      if (res.status >= 500 && i < attempts - 1) {
        lastError = `HTTP ${res.status}`;
        continue;
      }
      return { network: target.network, status: res.status, body, serverDate: Number.isFinite(serverDate) ? serverDate : null };
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
  }
  return { network: target.network, status: null, body: null, serverDate: null, error: lastError };
}

/** What is wrong, without ages: stable while the same things stay wrong, so repeats can be suppressed. */
export function fingerprint(findings: Finding[]): string {
  return [...new Set(findings.map((f) => `${f.network}:${f.code}`))].sort().join(",");
}

/** The issue's title and body (the repository is public: nothing here is a secret or a host name). */
export function renderIssue(findings: Finding[], checkedAt: string, th: HeartbeatThresholds = DEFAULT_THRESHOLDS): { title: string; body: string } {
  const nets = [...new Set(findings.map((f) => f.network))];
  const codes = [...new Set(findings.map((f) => f.code))];
  const title = `Second watcher: ${nets.join(" + ")} sponsor ${codes.join(", ").replaceAll("_", " ")}`;
  const lines = findings.map((f) => `- **${f.network}** \`${f.code}\`: ${f.detail}`);
  const body = [
    `The second watcher (the VPS heartbeat, every 15 minutes) found a problem at ${checkedAt}:`,
    "",
    ...lines,
    "",
    `Limits: watchdog stamp ${Math.round(th.stampMaxAgeMs / 60_000)} min, full run ${Math.round(th.fullMaxAgeMs / 3_600_000)} h, future skew ${Math.round(th.futureSkewMs / 60_000)} min; ages are measured against the sponsor's own Date header.`,
    "",
    "What to do: `ops/monitor/README.md` (watchdog) and `ops/monitor/second-watcher/README.md`. This issue is commented on while the problem lasts (a repeat of the same problem at most every 6 hours) and closes itself when a check passes.",
  ].join("\n");
  return { title, body };
}
