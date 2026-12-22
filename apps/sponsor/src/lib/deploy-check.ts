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
 *
 * `deployVerdict` is the question before it: may this checkout be deployed at all?
 */

export type DeployNetwork = "testnet" | "mainnet";

export interface HealthSnapshot {
  ok?: boolean;
  network?: string;
  version?: { id?: string | null; tag?: string | null; timestamp?: string | null } | null;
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
  /** The code the escrow runs, against what the deployed commit expects; left out, nothing is said about it. */
  code?: CodePin & { commit: string | null };
}

/** The code tripwire's two settings in one commit's wrangler.toml, and what the escrow runs (null: not read). */
export interface CodePin {
  /** LUMENDROP_WASM_HASH: any other code halts the sponsor. */
  expected?: string;
  /** LUMENDROP_WASM_NEXT: the one other code that only pages, asking for a new pin. */
  announced?: string;
  running: string | null;
}

/** What a preflight run of the watchdog found (cli/watchdog-preflight.ts). */
export interface PreflightRun extends CodePin {
  /** The checks that completed, by the watchdog's own names. */
  checked: readonly string[];
  /** The alerts a halt answers to (`isAutoHaltTripwire`), by title. */
  halts: readonly string[];
  /** A first read saw other code and the second did not confirm it (`WASM_UNCONFIRMED_TITLE`). */
  unconfirmed: boolean;
}

/** The two checks whose findings halt: "no halt" is only an answer when both were made. */
const HALTING_CHECKS = ["sponsor-account", "escrow-wasm"] as const;
const code12 = (hash?: string | null) => (hash ? `${hash.slice(0, 12)}...` : "nothing");
const sameCode = (a?: string | null, b?: string | null) => !!a && !!b && a.trim().toLowerCase() === b.trim().toLowerCase();

/**
 * Before a deploy: would the watchdog of this checkout halt the sponsor, and may it be deployed (pure)?
 * A watchdog that could not read the ledger finds nothing, and nothing found is not "no": the halt is then
 * unknown and the answer is to run again. A checkout that expects the code of yesterday and announces the
 * code of today halts nothing and is still not the one to deploy: it leaves the re-pin undone.
 */
export function deployVerdict(r: PreflightRun): { halt: "yes" | "no" | "unknown"; deploy: boolean; why: string } {
  if (r.halts.length > 0) return { halt: "yes", deploy: false, why: r.halts.join("; ") };
  const missing = HALTING_CHECKS.filter((c) => !r.checked.includes(c));
  if (missing.length > 0) return { halt: "unknown", deploy: false, why: `not looked at: ${missing.join(", ")}. Run this again` };
  if (r.unconfirmed || !r.running) return { halt: "unknown", deploy: false, why: "the code the escrow runs could not be read twice alike. Run this again" };
  if (sameCode(r.running, r.expected)) {
    return { halt: "no", deploy: true, why: `it expects ${code12(r.expected)}, which the escrow runs${r.announced ? `, and announces ${code12(r.announced)}` : ""}` };
  }
  if (sameCode(r.running, r.announced)) {
    return { halt: "no", deploy: false, why: `the escrow runs ${code12(r.running)} already and this checkout still expects ${code12(r.expected)}: deploy the commit that expects the new code` };
  }
  return { halt: "unknown", deploy: false, why: `the escrow runs ${code12(r.running)} and this checkout expects ${code12(r.expected)}. Run this again` };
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
  if (e.code) {
    const { commit, expected, running } = e.code;
    add(
      "expects the code the escrow runs",
      sameCode(expected, running),
      commit === null ? "the version names no commit this checkout knows (deploy with --tag)" : `commit ${commit} expects ${code12(expected)}, the escrow runs ${running ? code12(running) : "code that could not be read"}`,
    );
  }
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
 * one). An answer that was lost on the way says nothing about the deploy, so it is asked for again;
 * the fifth in a row is the finding. Returns the last reading's lines.
 */
export async function waitForDeploy(
  deps: WaitDeps,
  e: DeployExpectations,
  opts: { timeoutMs?: number; pollMs?: number } = {},
): Promise<{ lines: CheckLine[]; waitedMs: number; passed: boolean }> {
  const timeoutMs = opts.timeoutMs ?? 35 * 60_000;
  const pollMs = opts.pollMs ?? 30_000;
  const start = deps.now();
  let lost = 0;
  for (;;) {
    const h = await deps.read();
    lost = h ? 0 : lost + 1;
    if (!h && lost < 5 && deps.now() - start < timeoutMs) {
      await deps.sleep(pollMs);
      continue;
    }
    const lines = checkHealth(h, e);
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
