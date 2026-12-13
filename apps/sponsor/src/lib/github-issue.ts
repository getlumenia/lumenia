/**
 * PAGING FROM THE SECOND WATCHER (SOW 3 D3 (b)): one GitHub issue per alarm label, opened on the
 * first failure, commented on while the failure lasts, closed when the check is green again.
 *
 * The same channel and the same dedup as .github/workflows/watchdog-heartbeat.yml, which pages by
 * keeping ONE open issue under its label: an open issue gets a comment (and its title follows the
 * newest failure), no open issue gets a new one, and a passing run comments and closes every open
 * issue under the label. Each watcher here has its OWN label (`vps-heartbeat`, `canary-testnet`,
 * `canary-mainnet`, `oz-monitor-testnet`, `oz-monitor-mainnet`), so the workflow's resolve step
 * never closes a page the VPS opened, and the other way round.
 *
 * One addition the workflow never needed: it fired rarely, while the VPS heartbeat runs every
 * 15 minutes, so a failure that lasts a night would leave ~40 identical comments. A comment is
 * therefore skipped when the failure's fingerprint (what is wrong, not how old it is) matches the
 * last page under that label and that page is younger than `repeatMs` (6 hours by default). The
 * memory of the last page lives in a local file on the watcher's host (`fileMemory`).
 *
 * THE TOKEN. A fine-grained personal access token with repository access to getlumenia/lumenia
 * only and one permission, Issues: read and write (Metadata: read is added by GitHub on its own).
 * Every call this module makes is in GitHub's "Repository permissions for Issues" table:
 * list/create/update issues, comment, read and create a label. The token never appears in an
 * error message or a log line. The repository is PUBLIC, so whatever a caller puts in a title or
 * body is public: hashes, public keys and sponsor answers, never a secret or a host name.
 */
import { chmod, mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

export const DEFAULT_REPO = "getlumenia/lumenia";
export const DEFAULT_REPEAT_MS = 6 * 3600_000;

export interface PagerConfig {
  token: string;
  /** owner/name */
  repo: string;
  api?: string;
  fetch?: typeof fetch;
}

export interface PageMemoryEntry {
  fingerprint: string;
  at: number;
}

/** Where the last page per label is remembered (a file per label on the watcher's host). */
export interface PageMemory {
  read(label: string): Promise<PageMemoryEntry | null>;
  write(label: string, entry: PageMemoryEntry | null): Promise<void>;
}

export interface OpenPage {
  label: string;
  title: string;
  body: string;
  /** What is wrong, stable across runs while the same thing stays wrong (no ages, no timestamps). */
  fingerprint: string;
  labelDescription?: string;
}

export interface PageOutcome {
  action: "created" | "commented" | "suppressed" | "closed" | "none";
  issues: number[];
  /** From GitHub's `github-authentication-token-expiration` header, when the token has an expiry. */
  tokenExpiresAt: string | null;
}

interface GhAnswer {
  status: number;
  json: unknown;
  expires: string | null;
}

const LABEL_RE = /^[a-z0-9][a-z0-9-]{0,49}$/;

function assertLabel(label: string): void {
  if (!LABEL_RE.test(label)) throw new Error(`not a pager label: ${label}`);
}

async function gh(cfg: PagerConfig, method: string, path: string, body?: unknown, okStatuses: number[] = []): Promise<GhAnswer> {
  const f = cfg.fetch ?? fetch;
  const api = (cfg.api ?? "https://api.github.com").replace(/\/$/, "");
  const res = await f(`${api}${path}`, {
    method,
    headers: {
      accept: "application/vnd.github+json",
      authorization: `Bearer ${cfg.token}`,
      "x-github-api-version": "2022-11-28",
      "user-agent": "lumenia-second-watcher",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(30_000),
  });
  let json: unknown = null;
  try {
    json = await res.json();
  } catch {
    /* an empty or non-JSON body */
  }
  const expires = res.headers.get("github-authentication-token-expiration");
  if (!res.ok && !okStatuses.includes(res.status)) {
    const msg = json && typeof json === "object" && typeof (json as { message?: unknown }).message === "string" ? (json as { message: string }).message : "";
    throw new Error(`GitHub ${method} ${path.split("?")[0]} -> ${res.status}${msg ? `: ${msg}` : ""}`);
  }
  return { status: res.status, json, expires };
}

/** Open issues (not pull requests) under a label, oldest first. */
export async function openIssues(cfg: PagerConfig, label: string): Promise<{ issues: { number: number; title: string }[]; expires: string | null }> {
  assertLabel(label);
  const a = await gh(cfg, "GET", `/repos/${cfg.repo}/issues?state=open&labels=${encodeURIComponent(label)}&per_page=100&sort=created&direction=asc`);
  const rows = Array.isArray(a.json) ? (a.json as { number?: unknown; title?: unknown; pull_request?: unknown }[]) : [];
  return {
    issues: rows
      .filter((r) => r.pull_request === undefined && typeof r.number === "number")
      .map((r) => ({ number: r.number as number, title: String(r.title ?? "") })),
    expires: a.expires,
  };
}

/** Make sure the label exists, so the new issue carries it (GitHub drops an unknown label silently for some callers). */
export async function ensureLabel(cfg: PagerConfig, label: string, description = "Opened and closed by the Lumenia second watcher"): Promise<void> {
  assertLabel(label);
  const got = await gh(cfg, "GET", `/repos/${cfg.repo}/labels/${encodeURIComponent(label)}`, undefined, [404]);
  if (got.status !== 404) return;
  await gh(cfg, "POST", `/repos/${cfg.repo}/labels`, { name: label, color: "b60205", description: description.slice(0, 100) }, [422]);
}

/**
 * Page: comment on the open issue under `p.label` (renaming it to the newest title), or open one.
 * A repeat of the same fingerprint inside `repeatMs` of the last page is suppressed.
 */
export async function page(cfg: PagerConfig, p: OpenPage, memory?: PageMemory, now = Date.now(), repeatMs = DEFAULT_REPEAT_MS): Promise<PageOutcome> {
  const { issues, expires } = await openIssues(cfg, p.label);
  if (issues.length > 0) {
    const last = memory ? await memory.read(p.label) : null;
    if (last && last.fingerprint === p.fingerprint && now - last.at < repeatMs) {
      return { action: "suppressed", issues: issues.map((i) => i.number), tokenExpiresAt: expires };
    }
    const target = issues[0]!;
    if (target.title !== p.title) await gh(cfg, "PATCH", `/repos/${cfg.repo}/issues/${target.number}`, { title: p.title });
    await gh(cfg, "POST", `/repos/${cfg.repo}/issues/${target.number}/comments`, { body: p.body });
    await memory?.write(p.label, { fingerprint: p.fingerprint, at: now });
    return { action: "commented", issues: [target.number], tokenExpiresAt: expires };
  }
  await ensureLabel(cfg, p.label, p.labelDescription);
  const created = await gh(cfg, "POST", `/repos/${cfg.repo}/issues`, { title: p.title, body: p.body, labels: [p.label] });
  const number = (created.json as { number?: unknown } | null)?.number;
  await memory?.write(p.label, { fingerprint: p.fingerprint, at: now });
  return { action: "created", issues: typeof number === "number" ? [number] : [], tokenExpiresAt: created.expires ?? expires };
}

/** Resolve: comment on and close every open issue under the label. */
export async function resolve(cfg: PagerConfig, label: string, comment: string, memory?: PageMemory): Promise<PageOutcome> {
  const { issues, expires } = await openIssues(cfg, label);
  for (const i of issues) {
    await gh(cfg, "POST", `/repos/${cfg.repo}/issues/${i.number}/comments`, { body: comment });
    await gh(cfg, "PATCH", `/repos/${cfg.repo}/issues/${i.number}`, { state: "closed", state_reason: "completed" });
  }
  await memory?.write(label, null);
  return { action: issues.length > 0 ? "closed" : "none", issues: issues.map((i) => i.number), tokenExpiresAt: expires };
}

/** Days left on the token, from the expiration header ("2027-01-01 00:00:00 UTC"); null when it has none or it cannot be read. */
export function tokenDaysLeft(expiresAt: string | null, now = Date.now()): number | null {
  if (!expiresAt) return null;
  const m = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) UTC$/.exec(expiresAt.trim());
  const ms = m ? Date.parse(`${m[1]}T${m[2]}Z`) : Date.parse(expiresAt);
  return Number.isFinite(ms) ? Math.floor((ms - now) / 86_400_000) : null;
}

/* -- configuration on the watcher's host ---------------------------------------------------- */

/**
 * Read KEY=VALUE lines from an env file (systemd EnvironmentFile syntax, the simple subset: no
 * `export`, optional matching quotes, `#` comments). Refuses a file anyone but its owner can read,
 * because it holds the pager token.
 */
export async function loadEnvFile(path: string): Promise<Record<string, string>> {
  const st = await stat(path);
  if ((st.mode & 0o077) !== 0) throw new Error(`${path} must be readable by its owner only (chmod 600)`);
  const out: Record<string, string> = {};
  for (const raw of (await readFile(path, "utf8")).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (value.length >= 2 && (value[0] === '"' || value[0] === "'") && value.endsWith(value[0]!)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

/** The pager from `LUMENIA_PAGER_TOKEN` (+ optional `LUMENIA_PAGER_REPO`), or null when no token is configured. */
export function pagerFromEnv(env: Record<string, string | undefined>): PagerConfig | null {
  const token = env.LUMENIA_PAGER_TOKEN?.trim();
  if (!token) return null;
  const repo = env.LUMENIA_PAGER_REPO?.trim() || DEFAULT_REPO;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) throw new Error(`LUMENIA_PAGER_REPO is not owner/name: ${repo}`);
  return { token, repo };
}

/** A PageMemory kept as one small JSON file per label in `dir` (0600; nothing in it is secret, it is just private). */
export function fileMemory(dir: string): PageMemory {
  const file = (label: string) => {
    assertLabel(label);
    return join(dir, `pager-${label}.json`);
  };
  return {
    async read(label) {
      try {
        const v = JSON.parse(await readFile(file(label), "utf8")) as Partial<PageMemoryEntry>;
        return typeof v.fingerprint === "string" && typeof v.at === "number" ? { fingerprint: v.fingerprint, at: v.at } : null;
      } catch {
        return null;
      }
    },
    async write(label, entry) {
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const f = file(label);
      const tmp = `${f}.tmp`;
      await writeFile(tmp, JSON.stringify(entry ?? { cleared: true }), { mode: 0o600 });
      await chmod(tmp, 0o600);
      await rename(tmp, f);
    },
  };
}
