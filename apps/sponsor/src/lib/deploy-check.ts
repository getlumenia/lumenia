/**
 * The live checks after a sponsor deploy (SOW 3 D1: "on mainnet /health, one full watchdog cycle
 * and one $0.10 link claimed end to end"), as one pure function over the Worker's /health answer
 * plus a poller that waits for the watchdog's first full run on the new version.
 *
 * What a deploy must show before anyone sends money through it:
 *   - /health answers, on the expected network, from the expected version (or one uploaded after
 *     the deploy started);
 *   - the sponsor is not halted, its signer is available (and of the expected kind), and its
 *     account and escrow are the expected ones when given;
 *   - mainnet runs in pilot mode, alerting is configured, and the mail provider did not refuse the
 *     last mail to the owner (a page that cannot be mailed is a page nobody reads);
 *   - the build reports the return index (`returns`), which only the hardened build has;
 *   - the watchdog has completed one FULL run (every check finished) after the deploy: the
 *     scheduled half of the Worker works on the new code, not only the fetch half;
 *   - the return run (the second schedule) has run once after the deploy as well. Cloudflare sets
 *     the schedules after the code, so a refused one leaves new code live without it;
 *   - the version has no address of its own. With Cloudflare's Version URLs on, every version ever
 *     uploaded answers at `<version>-<worker>...` with the secrets it came with, the one just replaced
 *     included (PK-79); asking for the new one's shows whether they are off.
 * The $0.10 claim is the owner's step (real money) and is printed as the next step, not faked.
 */

export type DeployNetwork = "testnet" | "mainnet";

export interface HealthSnapshot {
  ok?: boolean;
  network?: string;
  version?: { id?: string | null; timestamp?: string | null } | null;
  account?: string;
  contract?: string;
  pilotMode?: boolean;
  signer?: { kind?: string; publicKey?: string; available?: boolean } | null;
  halt?: { halted?: boolean; source?: string | null; reason?: string | null } | null;
  watchdog?: { lastRun?: string | null; lastFullRun?: string | null } | null;
  alerting?: { configured?: boolean; missing?: string[]; lastOwnerMail?: { accepted?: boolean; at?: string; status?: number | null } | null } | null;
  returns?: { lastSweep?: { at?: string | null } | null } | null;
}

export interface DeployExpectations {
  network: DeployNetwork;
  /** Epoch ms the deploy started; the watchdog's full run must come after it. */
  since: number;
  versionId?: string;
  account?: string;
  contract?: string;
  signerKind?: "env" | "kms";
  /** What asking the version at an address of its own came back with; left out, nothing is said about it. */
  versionUrlStatus?: number | null;
}

/** The address one version would have of its own, beside the Worker's. */
export function versionUrl(base: string, versionId: string): string {
  const u = new URL(base);
  return `${u.protocol}//${versionId.slice(0, 8)}-${u.host}`;
}

export interface CheckLine {
  name: string;
  ok: boolean;
  detail: string;
  /** True for a check that only time can satisfy (the watchdog's next full run). */
  waitable?: boolean;
}

const iso = (ms: number) => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");

/** Every check against one /health answer (pure). */
export function checkHealth(h: HealthSnapshot | null, e: DeployExpectations): CheckLine[] {
  if (!h) return [{ name: "/health answers", ok: false, detail: "no answer, or not JSON" }];
  const out: CheckLine[] = [];
  const add = (name: string, ok: boolean, detail: string, waitable = false) => out.push({ name, ok, detail, ...(waitable ? { waitable } : {}) });
  add("/health answers ok", h.ok === true, `ok=${String(h.ok)}`);
  add("on the expected network", h.network === e.network, `network=${String(h.network)}`);
  const vid = h.version?.id ?? null;
  const vts = h.version?.timestamp ? Date.parse(h.version.timestamp) : Number.NaN;
  if (e.versionId) {
    add("runs the deployed version", vid === e.versionId, `version=${String(vid)}`);
  } else {
    add(
      "runs a version uploaded after the deploy started",
      Number.isFinite(vts) && vts >= e.since - 60_000,
      `version=${String(vid)} uploaded ${h.version?.timestamp ?? "?"}`,
    );
  }
  if (e.versionUrlStatus !== undefined) {
    add("no version has an address of its own", e.versionUrlStatus === 404, `asked for this one: ${e.versionUrlStatus === null ? "no answer" : `HTTP ${e.versionUrlStatus}`}`);
  }
  add("not halted", h.halt?.halted === false, `halted=${String(h.halt?.halted)}${h.halt?.reason ? ` (${h.halt.reason})` : ""}`);
  add("the signer is available", h.signer?.available === true, `kind=${String(h.signer?.kind)} available=${String(h.signer?.available)}`);
  if (e.signerKind) add(`the signer is ${e.signerKind}`, h.signer?.kind === e.signerKind, `kind=${String(h.signer?.kind)}`);
  if (e.account) add("the expected sponsor account", h.account === e.account, `account=${String(h.account)}`);
  if (e.contract) add("the expected escrow", h.contract === e.contract, `contract=${String(h.contract)}`);
  if (e.network === "mainnet") add("mainnet is in pilot mode", h.pilotMode === true, `pilotMode=${String(h.pilotMode)}`);
  add(
    "alerting is configured",
    h.alerting?.configured === true,
    h.alerting?.configured === true ? "configured" : `missing: ${(h.alerting?.missing ?? ["?"]).join(", ")}`,
  );
  const mail = h.alerting?.lastOwnerMail;
  add(
    "the last mail to the owner was not refused",
    mail?.accepted !== false,
    mail ? `${mail.accepted === false ? `refused (${typeof mail.status === "number" ? `HTTP ${mail.status}` : "no answer"})` : "accepted"} at ${mail.at ?? "?"}` : "none sent yet",
  );
  add("the hardened build (return index reported)", h.returns !== undefined && h.returns !== null, h.returns ? "returns present" : "no returns field: an older build");
  const full = h.watchdog?.lastFullRun ? Date.parse(h.watchdog.lastFullRun) : Number.NaN;
  add(
    "one full watchdog run after the deploy",
    Number.isFinite(full) && full > e.since,
    `last full run ${h.watchdog?.lastFullRun ?? "never"}, deploy ${iso(e.since)}`,
    true,
  );
  // The watchdog's stamp can still come from the version before, in the minutes both are up; the return run's
  // cannot, and a second schedule that was never set shows here and nowhere else.
  const sweep = h.returns?.lastSweep?.at ? Date.parse(h.returns.lastSweep.at) : Number.NaN;
  add("one return run after the deploy", Number.isFinite(sweep) && sweep > e.since, `last return run ${h.returns?.lastSweep?.at ?? "never"}`, true);
  return out;
}

/** True when every check passed. */
export function allPassed(lines: CheckLine[]): boolean {
  return lines.length > 0 && lines.every((l) => l.ok);
}

/** True when the only failures are ones time can fix. */
export function onlyWaiting(lines: CheckLine[]): boolean {
  const failed = lines.filter((l) => !l.ok);
  return failed.length > 0 && failed.every((l) => l.waitable);
}

export interface WaitDeps {
  read(): Promise<HealthSnapshot | null>;
  now(): number;
  sleep(ms: number): Promise<void>;
}

/**
 * Read /health until every check passes, a non-waitable check fails, or `timeoutMs` runs out
 * (default 35 minutes: both schedules run every 15, and Cloudflare takes up to 15 more to set a new
 * one). Returns the last reading's lines.
 */
export async function waitForDeploy(
  deps: WaitDeps,
  e: DeployExpectations,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<{ lines: CheckLine[]; waitedMs: number; passed: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 35 * 60_000;
  const pollMs = opts.pollMs ?? 30_000;
  const start = deps.now();
  for (;;) {
    const lines = checkHealth(await deps.read(), e);
    const waited = deps.now() - start;
    if (allPassed(lines)) return { lines, waitedMs: waited, passed: true };
    if (!onlyWaiting(lines) || waited >= timeoutMs) return { lines, waitedMs: waited, passed: false };
    await deps.sleep(pollMs);
  }
}

/** The lines as a markdown table, for the evidence file. */
export function formatChecks(lines: CheckLine[]): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|");
  return ["| Check | Result | Detail |", "|---|---|---|", ...lines.map((l) => `| ${esc(l.name)} | ${l.ok ? "pass" : "FAIL"} | ${esc(l.detail)} |`)].join("\n");
}
