/**
 * THE SECOND WATCHER'S HEARTBEAT, one check (SOW 3 D3 (b)). Reads both sponsors' /health, pages
 * through one GitHub issue (label `vps-heartbeat`) when something is wrong and closes it when all
 * is well. Run every 15 minutes by lumenia-heartbeat.timer (ops/monitor/second-watcher/).
 *
 *   RUN: pnpm --filter @lumenia/sponsor heartbeat -- --no-page
 *
 *   FLAGS
 *     --networks testnet,mainnet  which sponsors to read (default both)
 *     --testnet-url URL --mainnet-url URL   override the /health URLs
 *     --env-file FILE             the pager's env file (LUMENIA_PAGER_TOKEN, LUMENIA_PAGER_REPO), chmod 600
 *     --state-dir DIR             last result + the pager's memory (default ./.heartbeat)
 *     --repeat-hours N            re-comment an unchanged problem at most every N hours (default 6)
 *     --no-page                   never touch GitHub
 *
 *   EXIT: 0 healthy, 1 a problem was found, 2 usage, 3 the pager failed.
 */
import { join, resolve as resolvePath } from "node:path";
import { DEFAULT_TARGETS, evaluateHealth, fingerprint, readHealth, renderIssue, type Finding, type HeartbeatTarget } from "../lib/heartbeat.js";
import { page, resolve, tokenDaysLeft, type PagerConfig } from "../lib/github-issue.js";
import { flag, has, pagerSetup, sleep, UsageError, writePrivateJson } from "./watcher-common.js";

const LABEL = "vps-heartbeat";
const TOKEN_LABEL = "vps-pager-token";
const TOKEN_WARN_DAYS = 14;

async function main(argv: string[]): Promise<number> {
  const wanted = flag(argv, "networks", "testnet,mainnet").split(",").map((s) => s.trim()).filter(Boolean);
  const targets: HeartbeatTarget[] = DEFAULT_TARGETS.filter((t) => wanted.includes(t.network)).map((t) => ({ ...t, url: flag(argv, `${t.network}-url`, t.url) }));
  if (targets.length === 0) throw new UsageError("--networks names no known network (testnet, mainnet)");
  const stateDir = resolvePath(flag(argv, "state-dir", ".heartbeat"));
  const repeatMs = Number(flag(argv, "repeat-hours", "6")) * 3600_000;
  if (!Number.isFinite(repeatMs) || repeatMs < 0) throw new UsageError("--repeat-hours must be a number >= 0");
  const noPage = has(argv, "no-page");
  const { pager, memory } = await pagerSetup(argv.includes("--env-file") ? flag(argv, "env-file") : undefined, stateDir);
  if (!noPage && !pager) console.warn("[heartbeat] no LUMENIA_PAGER_TOKEN configured: a problem will not page (pass --no-page to silence this)");

  const readings = await Promise.all(targets.map((t) => readHealth(t, { fetch, sleep })));
  const now = Date.now();
  const findings: Finding[] = targets.flatMap((t, i) => evaluateHealth(t, readings[i]!, now));
  const checkedAt = new Date(now).toISOString();
  for (const t of targets) {
    const mine = findings.filter((f) => f.network === t.network);
    console.log(`[heartbeat] ${t.network}: ${mine.length === 0 ? "ok" : mine.map((f) => `${f.code} (${f.detail})`).join("; ")}`);
  }
  await writePrivateJson(join(stateDir, "heartbeat-last.json"), { checkedAt, findings, fingerprint: fingerprint(findings) });

  if (noPage || !pager) return findings.length > 0 ? 1 : 0;
  try {
    let expires: string | null;
    if (findings.length > 0) {
      const { title, body } = renderIssue(findings, checkedAt);
      const out = await page(pager, { label: LABEL, title, body, fingerprint: fingerprint(findings), labelDescription: "The second watcher's heartbeat (VPS, every 15 minutes) found a problem" }, memory, now, repeatMs);
      console.log(`[heartbeat] page: ${out.action} ${out.issues.join(",")}`);
      expires = out.tokenExpiresAt;
    } else {
      const out = await resolve(pager, LABEL, `Healthy again at ${checkedAt}: both sponsors answer, no halt, watchdog stamps fresh.`, memory);
      if (out.action === "closed") console.log(`[heartbeat] closed ${out.issues.join(",")}`);
      expires = out.tokenExpiresAt;
    }
    await warnTokenExpiry(pager, expires, now, memory);
  } catch (e) {
    console.error(`[heartbeat] the pager failed: ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
  return findings.length > 0 ? 1 : 0;
}

/** The pager's own dead-man: page while the token still works, two weeks before it stops working. */
async function warnTokenExpiry(pager: PagerConfig, expires: string | null, now: number, memory: Parameters<typeof page>[2]): Promise<void> {
  const days = tokenDaysLeft(expires, now);
  if (days !== null && days <= TOKEN_WARN_DAYS) {
    await page(pager, {
      label: TOKEN_LABEL,
      title: `Second watcher: the pager token expires in ${Math.max(days, 0)} days`,
      fingerprint: `expires:${expires}`,
      body: `The GitHub token the second watcher pages with expires at ${expires}. After that no VPS page can be opened. Create a new fine-grained token (getlumenia/lumenia only, Issues: read and write) and replace LUMENIA_PAGER_TOKEN in /opt/lumenia-monitor/etc/pager.env (ops/monitor/second-watcher/README.md).`,
    }, memory, now, 24 * 3600_000);
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[heartbeat] ${e instanceof UsageError ? "usage: " : ""}${e instanceof Error ? e.message : String(e)}`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
