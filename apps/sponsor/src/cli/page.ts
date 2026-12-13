/**
 * Open, comment on or close the second watcher's GitHub issue for one label (lib/github-issue.ts).
 * The OpenZeppelin Monitor trigger (ops/monitor/triggers/scripts/github_issue.js) calls this, so
 * every page from the watcher host goes through one implementation with one dedup rule.
 *
 *   page --label oz-monitor-mainnet --title "..." [--fingerprint F] [--repeat-hours H] < body.md
 *   page --label oz-monitor-mainnet --resolve "comment"
 *
 *   FLAGS: --env-file FILE (LUMENIA_PAGER_TOKEN, chmod 600), --state-dir DIR (the pager's memory,
 *   default ./.heartbeat), --repeat-hours N (default 6; 0 comments every time).
 *
 *   EXIT: 0 done, 2 usage (or no token configured), 3 GitHub refused or did not answer.
 */
import { resolve as resolvePath } from "node:path";
import { page, resolve } from "../lib/github-issue.js";
import { flag, pagerSetup, UsageError } from "./watcher-common.js";

async function readStdin(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const c of process.stdin) chunks.push(c as Buffer);
  return Buffer.concat(chunks).toString("utf8");
}

async function main(argv: string[]): Promise<number> {
  const label = flag(argv, "label");
  const stateDir = resolvePath(flag(argv, "state-dir", ".heartbeat"));
  const { pager, memory } = await pagerSetup(argv.includes("--env-file") ? flag(argv, "env-file") : undefined, stateDir);
  if (!pager) throw new UsageError("no LUMENIA_PAGER_TOKEN in the environment or the env file");
  try {
    if (argv.includes("--resolve")) {
      const out = await resolve(pager, label, flag(argv, "resolve"), memory);
      console.log(`[page] ${label}: ${out.action} ${out.issues.join(",")}`);
      return 0;
    }
    const title = flag(argv, "title");
    const body = (await readStdin()).trim() || title;
    const repeatMs = Number(flag(argv, "repeat-hours", "6")) * 3600_000;
    if (!Number.isFinite(repeatMs) || repeatMs < 0) throw new UsageError("--repeat-hours must be a number >= 0");
    const out = await page(pager, { label, title, body, fingerprint: flag(argv, "fingerprint", title) }, memory, Date.now(), repeatMs);
    console.log(`[page] ${label}: ${out.action} ${out.issues.join(",")}`);
    return 0;
  } catch (e) {
    if (e instanceof UsageError) throw e;
    console.error(`[page] ${e instanceof Error ? e.message : String(e)}`);
    return 3;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(`[page] ${e instanceof UsageError ? "usage: " : ""}${e instanceof Error ? e.message : String(e)}`);
    process.exit(e instanceof UsageError ? 2 : 1);
  },
);
